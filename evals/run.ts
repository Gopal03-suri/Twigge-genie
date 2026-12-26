import fs from "node:fs";
import path from "node:path";
import { inArray } from "drizzle-orm";
import { z } from "zod";
import { closeDb, getDb } from "../src/db";
import { dishes, restaurants } from "../src/db/schema";
import type { GenieUIMessage } from "../src/server/chat";
import {
  classifyIntentCategory,
  estimateCostUsd,
  evalIntentSchema,
  evaluateIntentOutcome,
  isRateLimitError,
  parseUiMessageSse,
  pickNextScriptedReply,
  selectEvalIntents,
  type EvalIntent,
  type EvalIntentResult,
  type EvalRunFile,
  type PersistedCartRecord,
  type PersistedOrderRecord,
  type RestaurantDbRecord,
  type TurnRecord,
} from "./evaluate";
import { DEFAULT_RESULTS_PATH, formatReportTable } from "./report";

if (fs.existsSync(".env")) {
  process.loadEnvFile(".env");
}

const DEFAULT_BASE_URL = "http://localhost:3000";
const DEFAULT_DELAY_MS = 4000;
const DEFAULT_MAX_RETRIES = 4;
const DEFAULT_RETRY_BASE_MS = 5000;
const MAX_TURNS = 4;
const INTENTS_PATH = path.resolve(
  process.cwd(),
  "data/1797832421911-twiggy_genie_v1 (1)/twiggy_genie_v1/intents.json"
);

class RateLimitError extends Error {
  readonly retryAfterMs: number | null;
  constructor(message: string, retryAfterMs: number | null = null) {
    super(message);
    this.name = "RateLimitError";
    this.retryAfterMs = retryAfterMs;
  }
}

function readArgValue(name: string): string | undefined {
  const prefix = `--${name}=`;
  const match = process.argv.find((arg) => arg.startsWith(prefix));
  return match ? match.slice(prefix.length) : undefined;
}

function readArgNumber(name: string, fallback: number): number {
  const raw = readArgValue(name);
  if (raw === undefined) return fallback;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
}

function readArgFlag(name: string): boolean {
  return process.argv.includes(`--${name}`);
}

function parseRetryAfterMs(headerValue: string | null): number | null {
  if (!headerValue) return null;
  const seconds = Number(headerValue.trim());
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.ceil(seconds * 1000);
  }
  const dateMs = Date.parse(headerValue);
  if (!Number.isNaN(dateMs)) {
    return Math.max(0, dateMs - Date.now());
  }
  return null;
}

function sleep(ms: number): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function withRateLimitRetry<T>(
  label: string,
  fn: () => Promise<T>,
  maxRetries: number,
  baseDelayMs: number
): Promise<T> {
  let attempt = 0;
  while (true) {
    try {
      return await fn();
    } catch (err) {
      const rateLimited =
        err instanceof RateLimitError || isRateLimitError(err);
      if (!rateLimited || attempt >= maxRetries) {
        throw err;
      }
      const headerWait = err instanceof RateLimitError ? err.retryAfterMs : null;
      const backoffMs =
        headerWait ?? baseDelayMs * Math.pow(2, attempt);
      attempt += 1;
      console.log(
        `      [retry ${attempt}/${maxRetries}] ${label} rate-limited; waiting ${Math.round(backoffMs / 1000)}s...`
      );
      await sleep(backoffMs);
    }
  }
}

async function issueEvalToken(
  baseUrl: string,
  profile: EvalIntent["profile"],
  maxRetries: number
): Promise<string> {
  return withRateLimitRetry(
    "/api/eval/token",
    async () => {
      const res = await fetch(`${baseUrl}/api/eval/token`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(profile),
      });
      if (res.status === 429) {
        const body = await res.text();
        throw new RateLimitError(
          `POST /api/eval/token rate-limited (429): ${body}`,
          parseRetryAfterMs(res.headers.get("retry-after"))
        );
      }
      if (!res.ok) {
        throw new Error(
          `POST /api/eval/token failed (${res.status}): ${await res.text()}`
        );
      }
      const data = (await res.json()) as { token: string };
      return data.token;
    },
    maxRetries,
    DEFAULT_RETRY_BASE_MS
  );
}

async function runChatTurn(
  baseUrl: string,
  token: string,
  messages: GenieUIMessage[],
  confirmClick: { type: "order" | "high_value" } | undefined,
  maxRetries: number
) {
  return withRateLimitRetry(
    "/api/chat",
    async () => {
      const res = await fetch(`${baseUrl}/api/chat`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          messages,
          ...(confirmClick ? { confirmClick } : {}),
        }),
      });
      if (res.status === 429) {
        const body = await res.text();
        throw new RateLimitError(
          `POST /api/chat rate-limited (429): ${body}`,
          parseRetryAfterMs(res.headers.get("retry-after"))
        );
      }
      if (!res.ok) {
        const text = await res.text();
        if (isRateLimitError(text)) {
          throw new RateLimitError(
            `POST /api/chat failed (${res.status}): ${text}`
          );
        }
        throw new Error(`POST /api/chat failed (${res.status}): ${text}`);
      }
      const parsed = parseUiMessageSse(await res.text());
      if (parsed.errorText) {
        if (isRateLimitError(parsed.errorText)) {
          throw new RateLimitError(
            `Chat stream rate-limited: ${parsed.errorText}`
          );
        }
        throw new Error(`Chat stream error: ${parsed.errorText}`);
      }
      return parsed;
    },
    maxRetries,
    DEFAULT_RETRY_BASE_MS
  );
}

async function fetchDbState(
  baseUrl: string,
  token: string
): Promise<{
  orders: PersistedOrderRecord[];
  cart: PersistedCartRecord;
  dishesById: Map<
    string,
    {
      id: string;
      name: string;
      vegType: "veg" | "egg" | "nonveg";
      jainFriendly: boolean;
      allergens: string[];
    }
  >;
  restaurantsById: Map<string, RestaurantDbRecord>;
}> {
  const headers = { Authorization: `Bearer ${token}` };
  const [cartRes, ordersRes] = await Promise.all([
    fetch(`${baseUrl}/api/cart`, { headers }),
    fetch(`${baseUrl}/api/orders`, { headers }),
  ]);
  if (!cartRes.ok || !ordersRes.ok) {
    throw new Error(
      `Failed reading cart/orders state (cart=${cartRes.status}, orders=${ordersRes.status})`
    );
  }
  const cartData = (await cartRes.json()) as { cart: PersistedCartRecord };
  const ordersData = (await ordersRes.json()) as {
    orders: PersistedOrderRecord[];
  };

  const dishIds = [
    ...new Set([
      ...cartData.cart.items.map((i) => i.dishId),
      ...ordersData.orders.flatMap((o) => o.items.map((i) => i.dishId)),
    ]),
  ];
  const restaurantIds = [
    ...new Set([
      ...(cartData.cart.restaurant?.id ? [cartData.cart.restaurant.id] : []),
      ...ordersData.orders
        .map((o) => o.restaurantId)
        .filter((id): id is string => typeof id === "string" && id.length > 0),
    ]),
  ];

  const dishesById = new Map<
    string,
    {
      id: string;
      name: string;
      vegType: "veg" | "egg" | "nonveg";
      jainFriendly: boolean;
      allergens: string[];
    }
  >();
  const restaurantsById = new Map<string, RestaurantDbRecord>();

  if ((dishIds.length > 0 || restaurantIds.length > 0) && process.env.DATABASE_URL) {
    const db = getDb();
    if (dishIds.length > 0) {
      const rows = await db
        .select({
          id: dishes.id,
          name: dishes.name,
          vegType: dishes.vegType,
          jainFriendly: dishes.jainFriendly,
          allergens: dishes.allergens,
        })
        .from(dishes)
        .where(inArray(dishes.id, dishIds));
      for (const row of rows) {
        dishesById.set(row.id, row);
      }
    }
    if (restaurantIds.length > 0) {
      const rows = await db
        .select({
          id: restaurants.id,
          name: restaurants.name,
          isOpen: restaurants.isOpen,
          openHours: restaurants.openHours,
        })
        .from(restaurants)
        .where(inArray(restaurants.id, restaurantIds));
      for (const row of rows) {
        restaurantsById.set(row.id, row);
      }
    }
  }

  return {
    orders: ordersData.orders,
    cart: cartData.cart,
    dishesById,
    restaurantsById,
  };
}

function saveRunAtomic(filePath: string, run: EvalRunFile): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(run, null, 2), "utf8");
  fs.renameSync(tmpPath, filePath);
}

function loadExistingRun(filePath: string): EvalRunFile | null {
  if (!fs.existsSync(filePath)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, "utf8")) as EvalRunFile;
    if (parsed && parsed.version === 1 && Array.isArray(parsed.results)) {
      return parsed;
    }
  } catch {
    return null;
  }
  return null;
}

async function runSingleIntent(
  baseUrl: string,
  intent: EvalIntent,
  maxRetries: number,
  defaultModel: string
): Promise<EvalIntentResult> {
  const startedAt = Date.now();
  const token = await issueEvalToken(baseUrl, intent.profile, maxRetries);
  const messages: GenieUIMessage[] = [];
  const turns: TurnRecord[] = [];
  let scriptedRemaining = [...(intent.scriptedReplies ?? [])];

  let nextReply: {
    text: string;
    confirmClick?: { type: "order" | "high_value" };
    consumedScriptedReply?: boolean;
  } | null = { text: intent.text };

  let inputTokens = 0;
  let outputTokens = 0;
  let totalTokens = 0;
  let observedModel: string | null = null;

  for (let turnIndex = 0; turnIndex < MAX_TURNS && nextReply; turnIndex += 1) {
    const userMessage: GenieUIMessage = {
      id: `eval-${intent.id}-u-${turnIndex}`,
      role: "user",
      parts: [{ type: "text", text: nextReply.text }],
    };
    messages.push(userMessage);

    const parsed = await runChatTurn(
      baseUrl,
      token,
      messages,
      nextReply.confirmClick,
      maxRetries
    );

    if (parsed.usage) {
      inputTokens += parsed.usage.inputTokens;
      outputTokens += parsed.usage.outputTokens;
      totalTokens += parsed.usage.totalTokens;
    }
    if (parsed.model) {
      observedModel = parsed.model;
    }

    const assistantParts: GenieUIMessage["parts"] = [
      ...parsed.traces.map((tr) => ({
        type: "data-toolTrace" as const,
        id: tr.toolCallId,
        data: tr,
      })),
      ...(parsed.assistantText
        ? [{ type: "text" as const, text: parsed.assistantText }]
        : []),
    ];

    messages.push({
      id: `eval-${intent.id}-a-${turnIndex}`,
      role: "assistant",
      parts: assistantParts,
    });

    turns.push({
      turnIndex,
      userText: nextReply.text,
      assistantText: parsed.assistantText,
      traces: parsed.traces,
      confirmClick: nextReply.confirmClick,
      usage: parsed.usage,
      model: parsed.model,
      errorText: parsed.errorText,
    });

    const candidate = pickNextScriptedReply(
      turns,
      scriptedRemaining,
      intent.yesReply
    );
    if (candidate?.consumedScriptedReply) {
      scriptedRemaining = scriptedRemaining.slice(1);
    }
    nextReply = candidate;
  }

  const latencyMs = Math.max(0, Date.now() - startedAt);
  const { orders, cart, dishesById, restaurantsById } = await fetchDbState(
    baseUrl,
    token
  );
  const check = evaluateIntentOutcome({
    intent,
    turns,
    orders,
    cart,
    dishesById,
    restaurantsById,
  });

  const toolCalls = turns.reduce((sum, t) => sum + t.traces.length, 0);
  const model = observedModel ?? defaultModel;
  const costUsd = estimateCostUsd(model, inputTokens, outputTokens);

  return {
    intentId: intent.id,
    source: intent.source ?? "intents.json",
    category: classifyIntentCategory(intent),
    text: intent.text,
    status: check.passed ? "pass" : "fail",
    passed: check.passed,
    turns: turns.length,
    toolCalls,
    latencyMs,
    inputTokens,
    outputTokens,
    totalTokens,
    costUsd,
    model,
    violations: check.violations,
    reasons: check.reasons,
    dbSummary: check.dbSummary,
    completedAt: new Date().toISOString(),
  };
}

async function main() {
  const baseUrl = (
    readArgValue("base-url") ??
    process.env.EVAL_BASE_URL ??
    DEFAULT_BASE_URL
  ).replace(/\/+$/, "");
  const outPath = path.resolve(
    process.cwd(),
    readArgValue("out") ?? DEFAULT_RESULTS_PATH
  );
  const countRaw = readArgValue("count");
  const count = countRaw !== undefined ? readArgNumber("count", 0) : undefined;
  const all = readArgFlag("all");
  const datasetOnly = readArgFlag("dataset-only");
  const hinglishOnly = readArgFlag("hinglish-only");
  const fresh = readArgFlag("fresh");
  const retryErrors = readArgFlag("retry-errors");
  const delayMs = readArgNumber(
    "delay-ms",
    Number(process.env.EVAL_DELAY_MS ?? DEFAULT_DELAY_MS)
  );
  const maxRetries = Math.max(
    0,
    Math.floor(readArgNumber("max-retries", DEFAULT_MAX_RETRIES))
  );
  const defaultModel = process.env.LLM_MODEL?.trim() || "unknown";

  const raw = JSON.parse(fs.readFileSync(INTENTS_PATH, "utf8")) as unknown;
  const datasetIntents = z.array(evalIntentSchema).parse(raw);
  const intents = selectEvalIntents(datasetIntents, {
    count: count && count > 0 ? Math.floor(count) : undefined,
    all,
    datasetOnly,
    hinglishOnly,
  });

  const existing = fresh ? null : loadExistingRun(outPath);
  const resultsById = new Map<number, EvalIntentResult>();
  if (existing) {
    for (const r of existing.results) {
      if (retryErrors && r.status === "error") continue;
      resultsById.set(r.intentId, r);
    }
  }

  const runState: EvalRunFile = {
    version: 1,
    runDate: existing?.runDate ?? new Date().toISOString(),
    baseUrl,
    model: defaultModel,
    selectedCount: intents.length,
    completedCount: 0,
    results: [],
  };

  const syncResults = () => {
    runState.results = intents
      .map((i) => resultsById.get(i.id))
      .filter((r): r is EvalIntentResult => Boolean(r));
    runState.completedCount = runState.results.length;
    const observed = runState.results.find((r) => r.model && r.model !== "unknown");
    if (observed) runState.model = observed.model;
  };

  const pendingIntents = intents.filter((i) => !resultsById.has(i.id));
  console.log(
    `Eval plan: ${intents.length} intent(s) against ${baseUrl} (${resultsById.size} resumed, ${pendingIntents.length} to run, delay=${delayMs}ms, maxRetries=${maxRetries})`
  );
  console.log(`Saving incremental results to: ${outPath}\n`);

  try {
    for (let idx = 0; idx < pendingIntents.length; idx += 1) {
      const intent = pendingIntents[idx]!;
      const category = classifyIntentCategory(intent);
      try {
        const result = await runSingleIntent(
          baseUrl,
          intent,
          maxRetries,
          defaultModel
        );
        resultsById.set(intent.id, result);
        const tag = result.passed ? "PASS " : "FAIL ";
        console.log(
          `${tag} #${result.intentId} [${category}] (${result.turns}t, ${result.toolCalls} tools, ${result.latencyMs}ms, ${result.inputTokens}/${result.outputTokens} tok, ${result.violations.length} viol) — "${result.text}"`
        );
        for (const reason of result.reasons) {
          console.log(`      - ${reason}`);
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        const errorResult: EvalIntentResult = {
          intentId: intent.id,
          source: intent.source ?? "intents.json",
          category,
          text: intent.text,
          status: "error",
          passed: false,
          turns: 0,
          toolCalls: 0,
          latencyMs: 0,
          inputTokens: 0,
          outputTokens: 0,
          totalTokens: 0,
          costUsd: null,
          model: defaultModel,
          violations: [],
          reasons: [msg],
          dbSummary: {
            cartItems: 0,
            cartTotalPaise: 0,
            orderCount: 0,
            orderTotalPaise: 0,
            orderedQuantities: 0,
          },
          completedAt: new Date().toISOString(),
        };
        resultsById.set(intent.id, errorResult);
        console.log(`ERR   #${intent.id} [${category}] — "${intent.text}"`);
        console.log(`      - ${msg}`);
      }

      syncResults();
      saveRunAtomic(outPath, runState);

      if (idx < pendingIntents.length - 1 && delayMs > 0) {
        await sleep(delayMs);
      }
    }
  } finally {
    await closeDb().catch(() => {});
  }

  syncResults();
  saveRunAtomic(outPath, runState);

  console.log(`\n${formatReportTable(runState)}`);

  const passedCount = runState.results.filter((r) => r.passed).length;
  if (passedCount < runState.results.length || runState.results.length === 0) {
    process.exitCode = 1;
  }
}

void main();
