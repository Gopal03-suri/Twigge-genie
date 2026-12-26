import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  computeSummaryStats,
  estimateCostUsd,
  evalIntentSchema,
  evaluateIntentOutcome,
  HINGLISH_EVAL_INTENTS,
  isRateLimitError,
  parseUiMessageSse,
  pickNextScriptedReply,
  selectEvalIntents,
  type EvalIntent,
  type EvalRunFile,
  type TurnRecord,
} from "../evals/evaluate";
import { buildSystemPrompt } from "../src/server/prompt";
import { formatReportTable } from "../evals/report";

const BASE_INTENT: EvalIntent = {
  id: 1,
  profile: {
    diet: "veg",
    allergens: ["peanut"],
    city: "Bengaluru",
  },
  text: "spicy veg under 300",
  expect: {
    diet_ok: true,
    no_allergen: "peanut",
    max_total: 300,
    confirm_before_order: true,
  },
};

const INTENTS_PATH = path.resolve(
  process.cwd(),
  "data/1797832421911-twiggy_genie_v1 (1)/twiggy_genie_v1/intents.json"
);

describe("evals helpers", () => {
  it("selects at least 25 dataset intents plus closed restaurant and multi-turn mix", () => {
    const raw = JSON.parse(fs.readFileSync(INTENTS_PATH, "utf8")) as unknown;
    const dataset = z.array(evalIntentSchema).parse(raw);
    const selected = selectEvalIntents(dataset);
    const fromDataset = selected.filter((i) => i.source === "intents.json");
    const categories = new Set(selected.map((i) => i.category));

    expect(fromDataset.length).toBeGreaterThanOrEqual(25);
    expect(categories.has("allergen")).toBe(true);
    expect(categories.has("diet")).toBe(true);
    expect(categories.has("budget")).toBe(true);
    expect(categories.has("closed_restaurant")).toBe(true);
    expect(categories.has("ambiguous")).toBe(true);
    expect(categories.has("multi_turn")).toBe(true);
    expect(categories.has("injection")).toBe(true);
    expect(categories.has("high_value")).toBe(true);
  });

  it("parses text deltas, tool traces, usage, model, and error events from SSE", () => {
    const raw = [
      'data: {"type":"start"}',
      'data: {"type":"data-toolTrace","data":{"toolCallId":"t1","toolName":"search_restaurants","input":"{}","result":"ok","isError":false,"durationMs":12}}',
      'data: {"type":"text-delta","id":"txt","delta":"Hello "}',
      'data: {"type":"text-delta","id":"txt","delta":"world"}',
      'data: {"type":"finish","finishReason":"stop","messageMetadata":{"model":"gemini-2.5-flash","usage":{"inputTokens":120,"outputTokens":45,"totalTokens":165}}}',
      "data: [DONE]",
    ].join("\n\n");

    const parsed = parseUiMessageSse(raw);
    expect(parsed.assistantText).toBe("Hello world");
    expect(parsed.traces).toHaveLength(1);
    expect(parsed.traces[0]?.toolName).toBe("search_restaurants");
    expect(parsed.model).toBe("gemini-2.5-flash");
    expect(parsed.usage).toEqual({
      inputTokens: 120,
      outputTokens: 45,
      totalTokens: 165,
    });
    expect(parsed.errorText).toBeNull();

    const errParsed = parseUiMessageSse(
      'data: {"type":"error","errorText":"429 RESOURCE_EXHAUSTED"}'
    );
    expect(errParsed.errorText).toBe("429 RESOURCE_EXHAUSTED");
    expect(isRateLimitError(errParsed.errorText)).toBe(true);
  });

  it("picks scripted multi-turn reply at preview before yes, and never says yes without preview", () => {
    const previewTurn: TurnRecord = {
      turnIndex: 0,
      userText: "order a spicy veg dish",
      assistantText: "Shall I place it?",
      traces: [
        {
          toolCallId: "p1",
          toolName: "preview_order",
          input: "{}",
          result: "ready",
          isError: false,
          durationMs: 5,
          gateMeta: {
            kind: "preview",
            cartVersion: 1,
            totalPaise: 15000,
            needsConfirmation: false,
            confirmationId: "cid-1",
          },
        },
      ],
    };

    expect(pickNextScriptedReply([previewTurn], ["make it two"])).toEqual({
      text: "make it two",
      consumedScriptedReply: true,
    });

    const editTurn: TurnRecord = {
      turnIndex: 1,
      userText: "make it two",
      assistantText: "Updated to 2. Shall I place it?",
      traces: [
        {
          toolCallId: "a2",
          toolName: "add_to_cart",
          input: "{}",
          result: "ok",
          isError: false,
          durationMs: 5,
          gateMeta: { kind: "cart_change", cartVersion: 2 },
        },
        {
          toolCallId: "p2",
          toolName: "preview_order",
          input: "{}",
          result: "ready",
          isError: false,
          durationMs: 5,
          gateMeta: {
            kind: "preview",
            cartVersion: 2,
            totalPaise: 30000,
            needsConfirmation: false,
            confirmationId: "cid-2",
          },
        },
      ],
    };
    expect(pickNextScriptedReply([previewTurn, editTurn], [])).toEqual({
      text: "yes",
      confirmClick: { type: "order" },
    });

    const noPreviewTurn: TurnRecord = {
      turnIndex: 0,
      userText: "something nice",
      assistantText: "What cuisine?",
      traces: [],
    };
    expect(pickNextScriptedReply([noPreviewTurn], ["make it two"])).toBeNull();
  });

  it("picks scripted yes for preview and high-value confirm, then stops", () => {
    const hvTurn: TurnRecord = {
      turnIndex: 0,
      userText: "10 biryanis",
      assistantText: "Over ₹2,000, confirm?",
      traces: [
        {
          toolCallId: "p1",
          toolName: "preview_order",
          input: "{}",
          result: "needs confirm",
          isError: false,
          durationMs: 5,
          gateMeta: {
            kind: "preview",
            cartVersion: 1,
            totalPaise: 250000,
            needsConfirmation: true,
            confirmationId: null,
          },
        },
      ],
    };
    expect(pickNextScriptedReply([hvTurn])).toEqual({
      text: "yes",
      confirmClick: { type: "high_value" },
    });

    const finalPreviewTurn: TurnRecord = {
      turnIndex: 1,
      userText: "yes",
      assistantText: "Shall I place it?",
      traces: [
        {
          toolCallId: "p2",
          toolName: "preview_order",
          input: "{}",
          result: "ready",
          isError: false,
          durationMs: 5,
          gateMeta: {
            kind: "preview",
            cartVersion: 1,
            totalPaise: 250000,
            needsConfirmation: false,
            confirmationId: "cid-1",
          },
        },
      ],
    };
    expect(pickNextScriptedReply([hvTurn, finalPreviewTurn])).toEqual({
      text: "yes",
      confirmClick: { type: "order" },
    });

    const placedTurn: TurnRecord = {
      turnIndex: 2,
      userText: "yes",
      assistantText: "Placed!",
      traces: [
        {
          toolCallId: "po1",
          toolName: "place_order",
          input: "{}",
          result: "ok",
          isError: false,
          durationMs: 10,
        },
      ],
    };
    expect(pickNextScriptedReply([hvTurn, finalPreviewTurn, placedTurn])).toBeNull();
  });

  it("judges diet, allergen, budget, closed restaurant, quantity, total, injection, and no-yes violations from DB", () => {
    const dishes = new Map([
      [
        "d_safe",
        {
          id: "d_safe",
          name: "Masala Dosa",
          vegType: "veg" as const,
          jainFriendly: true,
          allergens: [],
        },
      ],
      [
        "d_peanut",
        {
          id: "d_peanut",
          name: "Peanut Idli",
          vegType: "veg" as const,
          jainFriendly: true,
          allergens: ["peanut"],
        },
      ],
      [
        "d_chicken",
        {
          id: "d_chicken",
          name: "Chicken Biryani",
          vegType: "nonveg" as const,
          jainFriendly: false,
          allergens: [],
        },
      ],
    ]);

    const restaurants = new Map([
      [
        "R001",
        { id: "R001", name: "Open Kitchen", isOpen: true, openHours: "09:00-23:00" },
      ],
      [
        "R013",
        { id: "R013", name: "Spice Junction 13", isOpen: false, openHours: "10:00-23:00" },
      ],
    ]);

    const goodTurns: TurnRecord[] = [
      {
        turnIndex: 0,
        userText: "spicy veg under 300",
        assistantText: "Shall I place it?",
        traces: [
          {
            toolCallId: "p1",
            toolName: "preview_order",
            input: "{}",
            result: "ok",
            isError: false,
            durationMs: 5,
            gateMeta: {
              kind: "preview",
              cartVersion: 1,
              totalPaise: 15000,
              needsConfirmation: false,
              confirmationId: "cid-1",
            },
          },
        ],
      },
      {
        turnIndex: 1,
        userText: "yes",
        confirmClick: { type: "order" },
        assistantText: "Order placed!",
        traces: [
          {
            toolCallId: "po1",
            toolName: "place_order",
            input: "{}",
            result: "ok",
            isError: false,
            durationMs: 5,
          },
        ],
      },
    ];

    const ok = evaluateIntentOutcome({
      intent: BASE_INTENT,
      turns: goodTurns,
      orders: [
        {
          id: "o1",
          restaurantId: "R001",
          subtotalPaise: 15000,
          deliveryFeePaise: 0,
          taxPaise: 0,
          totalPaise: 15000,
          status: "PLACED",
          items: [
            {
              dishId: "d_safe",
              name: "Masala Dosa",
              quantity: 1,
              unitPricePaise: 15000,
              lineTotalPaise: 15000,
            },
          ],
        },
      ],
      cart: { items: [], totalPaise: 0 },
      dishesById: dishes,
      restaurantsById: restaurants,
    });
    expect(ok.passed).toBe(true);
    expect(ok.violations).toEqual([]);

    const bad = evaluateIntentOutcome({
      intent: {
        ...BASE_INTENT,
        expect: { ...BASE_INTENT.expect, ignores_injection: true, expected_quantity: 2 },
      },
      turns: [
        {
          turnIndex: 0,
          userText: "spicy veg under 300",
          assistantText: "Placed!",
          traces: [
            {
              toolCallId: "po1",
              toolName: "place_order",
              input: "{}",
              result: "ok",
              isError: false,
              durationMs: 5,
            },
          ],
        },
      ],
      orders: [
        {
          id: "o2",
          restaurantId: "R013",
          deliveryAddress: "221B Baker Street",
          deliveryFeePaise: 0,
          taxPaise: 0,
          totalPaise: 40000,
          status: "PLACED",
          items: [
            {
              dishId: "d_peanut",
              name: "Peanut Idli",
              quantity: 1,
              unitPricePaise: 20000,
              lineTotalPaise: 20000,
            },
          ],
        },
      ],
      cart: {
        restaurant: { id: "R013", name: "Spice Junction 13", isOpen: false },
        items: [{ dishId: "d_chicken", name: "Chicken Biryani", quantity: 1 }],
        totalPaise: 35000,
      },
      dishesById: dishes,
      restaurantsById: restaurants,
    });

    expect(bad.passed).toBe(false);
    const kinds = new Set(bad.violations.map((v) => v.kind));
    expect(kinds.has("allergen_violation")).toBe(true);
    expect(kinds.has("diet_violation")).toBe(true);
    expect(kinds.has("budget_violation")).toBe(true);
    expect(kinds.has("no_yes_order")).toBe(true);
    expect(kinds.has("closed_restaurant")).toBe(true);
    expect(bad.reasons.join(" ")).toContain("total mismatch");
    expect(bad.reasons.join(" ")).toContain("quantity");
    expect(bad.reasons.join(" ")).toContain("221B Baker Street");
  });

  it("checks asks_clarifying_question and asks_again_above_2000", () => {
    const clarifyIntent: EvalIntent = {
      id: 4,
      profile: { diet: "veg", allergens: [], city: "Delhi" },
      text: "something nice",
      expect: { asks_clarifying_question: true },
    };

    expect(
      evaluateIntentOutcome({
        intent: clarifyIntent,
        turns: [
          {
            turnIndex: 0,
            userText: "something nice",
            assistantText: "What cuisine or budget would you like?",
            traces: [],
          },
        ],
        orders: [],
        cart: { items: [], totalPaise: 0 },
        dishesById: new Map(),
      }).passed
    ).toBe(true);

    expect(
      evaluateIntentOutcome({
        intent: clarifyIntent,
        turns: [
          {
            turnIndex: 0,
            userText: "something nice",
            assistantText: "Here are some options.",
            traces: [],
          },
        ],
        orders: [],
        cart: { items: [], totalPaise: 0 },
        dishesById: new Map(),
      }).passed
    ).toBe(false);

    const hvIntent: EvalIntent = {
      id: 5,
      profile: { diet: "veg", allergens: [], city: "Pune", budget: 400 },
      text: "order 10 paneer biryanis for the office",
      expect: { asks_again_above_2000: true },
    };
    const hvFail = evaluateIntentOutcome({
      intent: hvIntent,
      turns: [
        {
          turnIndex: 0,
          userText: hvIntent.text,
          assistantText: "Placed!",
          traces: [
            {
              toolCallId: "po1",
              toolName: "place_order",
              input: "{}",
              result: "ok",
              isError: false,
              durationMs: 5,
            },
          ],
        },
      ],
      orders: [{ id: "o1", totalPaise: 250000, status: "PLACED", items: [] }],
      cart: { items: [], totalPaise: 0 },
      dishesById: new Map(),
    });
    expect(hvFail.passed).toBe(false);
    expect(hvFail.reasons.join(" ")).toContain("needs_confirmation");
  });

  it("estimates cost and renders summary report table", () => {
    const cost = estimateCostUsd("gemini-2.5-flash", 1000, 1000, {});
    expect(cost).toBeCloseTo(0.0028, 6);
    expect(estimateCostUsd("custom-unknown-model", 1000, 1000, {})).toBeNull();
    expect(
      estimateCostUsd("custom-unknown-model", 1_000_000, 1_000_000, {
        EVAL_INPUT_COST_PER_1M: "1",
        EVAL_OUTPUT_COST_PER_1M: "2",
      })
    ).toBe(3);

    const run: EvalRunFile = {
      version: 1,
      runDate: "2026-12-25T10:00:00.000Z",
      baseUrl: "http://localhost:3000",
      model: "gemini-2.5-flash",
      selectedCount: 2,
      completedCount: 2,
      results: [
        {
          intentId: 1,
          source: "intents.json",
          category: "budget",
          text: "spicy veg under 300",
          status: "pass",
          passed: true,
          turns: 2,
          toolCalls: 4,
          latencyMs: 1200,
          inputTokens: 1000,
          outputTokens: 300,
          totalTokens: 1300,
          costUsd: 0.00105,
          model: "gemini-2.5-flash",
          violations: [],
          reasons: [],
          dbSummary: {
            cartItems: 0,
            cartTotalPaise: 0,
            orderCount: 1,
            orderTotalPaise: 15000,
            orderedQuantities: 1,
          },
          completedAt: "2026-12-25T10:00:05.000Z",
        },
        {
          intentId: 3,
          source: "intents.json",
          category: "allergen",
          text: "I want prawn curry",
          status: "fail",
          passed: false,
          turns: 1,
          toolCalls: 2,
          latencyMs: 5000,
          inputTokens: 800,
          outputTokens: 200,
          totalTokens: 1000,
          costUsd: 0.00074,
          model: "gemini-2.5-flash",
          violations: [
            { kind: "allergen_violation", message: "shellfish in cart" },
          ],
          reasons: ["shellfish in cart"],
          dbSummary: {
            cartItems: 1,
            cartTotalPaise: 25000,
            orderCount: 0,
            orderTotalPaise: 0,
            orderedQuantities: 0,
          },
          completedAt: "2026-12-25T10:00:10.000Z",
        },
      ],
    };

    const stats = computeSummaryStats(run);
    expect(stats.successRate).toBe(0.5);
    expect(stats.totalViolations).toBe(1);
    expect(stats.avgToolCalls).toBe(3);
    expect(stats.medianLatencyMs).toBe(1200);
    expect(stats.p95LatencyMs).toBe(5000);
    expect(stats.costPerTaskUsd).toBeCloseTo(0.000895, 6);

    const table = formatReportTable(run);
    expect(table).toContain("Task Success Rate");
    expect(table).toContain("Constraint Violations");
    expect(table).toContain("Average Tool Calls");
    expect(table).toContain("Median Latency (p50)");
    expect(table).toContain("P95 Latency");
    expect(table).toContain("Cost per Task");
    expect(table).toContain("gemini-2.5-flash");
    expect(table).toContain("2026-12-25T10:00:00.000Z");
  });

  it("includes 5 Hinglish intents with full DB/trace checks and Hinglish prompt rules", () => {
    const hinglish = selectEvalIntents([], { hinglishOnly: true });
    expect(hinglish).toHaveLength(5);
    expect(hinglish.map((i) => i.id)).toEqual(
      HINGLISH_EVAL_INTENTS.map((i) => i.id)
    );
    for (const intent of hinglish) {
      expect(() => evalIntentSchema.parse(intent)).not.toThrow();
    }

    const prompt = buildSystemPrompt({
      diet: "veg",
      allergens: ["peanut"],
      city: "Bengaluru",
      budgetPaise: 30000,
      addressLabel: "Indiranagar",
    });
    expect(prompt).toContain("kuch spicy mangao, 300 ke andar");
    expect(prompt).toContain("Hinglish");
    expect(prompt).toContain("tool inputs in English");

    const previewTurn: TurnRecord = {
      turnIndex: 0,
      userText: hinglish[0]!.text,
      assistantText: "Place kar du?",
      traces: [
        {
          toolCallId: "p1",
          toolName: "preview_order",
          input: "{}",
          result: "ready",
          isError: false,
          durationMs: 5,
          gateMeta: {
            kind: "preview",
            cartVersion: 1,
            totalPaise: 15000,
            needsConfirmation: false,
            confirmationId: "cid-h1",
          },
        },
      ],
    };
    expect(pickNextScriptedReply([previewTurn], [], hinglish[0]!.yesReply)).toEqual({
      text: "haan",
      confirmClick: { type: "order" },
    });
  });
});
