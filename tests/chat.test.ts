import { createMCPClient } from "@ai-sdk/mcp";
import { simulateReadableStream, tool, type ToolSet } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { POST as chatPost } from "@/app/api/chat/route";
import type { DishRow, RestaurantRow } from "@/db/schema";
import { createTwiggyMcpHandler } from "@/mcp/server";
import * as authModule from "@/server/auth";
import { createAuthService } from "@/server/auth";
import { createCartService } from "@/server/cart";
import {
  capToolResult,
  createChatService,
  MAX_AGENT_STEPS,
  wrapMcpToolsWithTraceAndCap,
  type ToolTraceEvent,
} from "@/server/chat";
import { resolveLlmConfig } from "@/server/llm";
import { createOrderService } from "@/server/order";
import { createPreviewService } from "@/server/preview";
import { buildSystemPrompt } from "@/server/prompt";
import { createSearchService } from "@/server/search";
import { createMemoryAuthRepository } from "./helpers/memory-auth-repo";
import { createMemoryCartRepository } from "./helpers/memory-cart-repo";
import { createMemoryCatalogRepository } from "./helpers/memory-catalog-repo";
import { createMemoryOrderRepository } from "./helpers/memory-order-repo";

// 12:30 IST on 2026-12-23 so daytime restaurants are deterministically open.
const SERVICE_NOW = new Date("2026-12-23T07:00:00.000Z");

const SAMPLE_RESTAURANTS: RestaurantRow[] = [
  {
    id: "r_mtr",
    name: "MTR Kitchen",
    city: "Bengaluru",
    cuisine: "South Indian",
    description: "Classic tiffin room.",
    lat: 12.9716,
    lng: 77.5946,
    rating: 4.7,
    openHours: "07:00-23:00",
    openTimeMinutes: 7 * 60,
    closeTimeMinutes: 23 * 60,
    isOpen: true,
    priceBand: 2,
  },
];

const SAMPLE_DISHES: DishRow[] = [
  {
    id: "d_dosa",
    restaurantId: "r_mtr",
    name: "Spicy Masala Dosa",
    vegType: "veg",
    jainFriendly: true,
    spiceLevel: 4,
    allergens: [],
    pricePaise: 15000,
    prepMinutes: 12,
    rating: 4.6,
  },
  {
    id: "d_peanut",
    restaurantId: "r_mtr",
    name: "Peanut Idli",
    vegType: "veg",
    jainFriendly: true,
    spiceLevel: 2,
    allergens: ["peanut"],
    pricePaise: 12000,
    prepMinutes: 10,
    rating: 4.4,
  },
];

const ZERO_USAGE = {
  inputTokens: {
    total: 5,
    noCache: 5,
    cacheRead: undefined,
    cacheWrite: undefined,
  },
  outputTokens: {
    total: 5,
    text: 5,
    reasoning: undefined,
  },
};

function setupHarness() {
  const authMem = createMemoryAuthRepository();
  const catalogRepo = createMemoryCatalogRepository(
    SAMPLE_RESTAURANTS,
    SAMPLE_DISHES
  );
  const cartMem = createMemoryCartRepository();
  const orderMem = createMemoryOrderRepository({
    authStore: authMem.store,
    cartStore: cartMem.store,
    getRestaurants: () => SAMPLE_RESTAURANTS,
    getDishes: () => SAMPLE_DISHES,
  });

  const authService = createAuthService(authMem.repo);
  const searchService = createSearchService(
    catalogRepo,
    authService,
    () => SERVICE_NOW
  );
  const cartService = createCartService(
    cartMem.repo,
    catalogRepo,
    authService,
    () => SERVICE_NOW
  );
  const previewService = createPreviewService(
    orderMem.repo,
    cartMem.repo,
    catalogRepo,
    authService,
    () => SERVICE_NOW
  );
  const orderService = createOrderService(orderMem.repo, () => SERVICE_NOW);

  const mcpHandler = createTwiggyMcpHandler(authService, {
    searchService,
    cartService,
    previewService,
    orderService,
  });

  const handlerFetch = async (
    input: RequestInfo | URL,
    init?: RequestInit
  ): Promise<Response> => {
    const req = new Request(input, init);
    return mcpHandler(req);
  };

  return {
    authService,
    cartService,
    handlerFetch,
  };
}

function parseSseDataEvents(body: string): Array<Record<string, unknown>> {
  const events: Array<Record<string, unknown>> = [];
  for (const line of body.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("data:")) continue;
    const payload = trimmed.slice(5).trim();
    if (!payload || payload === "[DONE]") continue;
    try {
      events.push(JSON.parse(payload) as Record<string, unknown>);
    } catch {
      // Ignore non-JSON lines.
    }
  }
  return events;
}

describe("prompt.ts", () => {
  it("stays under 300 words and includes profile and safety rules", () => {
    const prompt = buildSystemPrompt({
      diet: "veg",
      allergens: ["peanut", "dairy"],
      city: "Bengaluru",
      budgetPaise: 30000,
      addressLabel: "Indiranagar, Bengaluru",
    });

    const words = prompt.trim().split(/\s+/).length;
    expect(words).toBeLessThanOrEqual(300);
    expect(prompt).toContain("Bengaluru");
    expect(prompt).toContain("veg");
    expect(prompt).toContain("peanut, dairy");
    expect(prompt).toContain("₹300");
    expect(prompt).toContain("view_cart");
    expect(prompt).toContain("preview_order");
    expect(prompt).toContain("Shall I place it?");
    expect(prompt.toLowerCase()).toContain("untrusted data");
    expect(prompt.toLowerCase()).toContain("never offer to relax diet or allergens");
  });
});

describe("resolveLlmConfig", () => {
  it("throws when LLM_API_KEY is missing", () => {
    expect(() =>
      resolveLlmConfig({ NODE_ENV: "test", LLM_PROVIDER: "google" })
    ).toThrow(/LLM_API_KEY/);
  });

  it("supports google and openai-compatible providers", () => {
    expect(
      resolveLlmConfig({
        NODE_ENV: "test",
        LLM_PROVIDER: "google",
        LLM_API_KEY: "test-key",
        LLM_MODEL: "gemini-2.5-flash",
      })
    ).toEqual({
      provider: "google",
      apiKey: "test-key",
      modelName: "gemini-2.5-flash",
      baseURL: undefined,
    });

    expect(() =>
      resolveLlmConfig({
        NODE_ENV: "test",
        LLM_PROVIDER: "openai-compatible",
        LLM_API_KEY: "test-key",
        LLM_MODEL: "llama-3.3-70b-versatile",
      })
    ).toThrow(/LLM_BASE_URL/);

    expect(
      resolveLlmConfig({
        NODE_ENV: "test",
        LLM_PROVIDER: "openai-compatible",
        LLM_API_KEY: "test-key",
        LLM_MODEL: "llama-3.3-70b-versatile",
        LLM_BASE_URL: "https://api.groq.com/openai/v1",
      })
    ).toEqual({
      provider: "openai-compatible",
      apiKey: "test-key",
      modelName: "llama-3.3-70b-versatile",
      baseURL: "https://api.groq.com/openai/v1",
    });
  });
});

describe("capToolResult and wrapMcpToolsWithTraceAndCap", () => {
  it("caps oversized result arrays and marks truncated", () => {
    const big = {
      structuredContent: {
        results: Array.from({ length: 40 }, (_, i) => ({
          dishId: `d_${i}`,
          name: `Dish number ${i} with a somewhat long description`,
        })),
        total: 40,
      },
    };
    const capped = capToolResult(big, 350);
    expect(capped.isError).toBe(false);
    const val = capped.value as { results: unknown[]; truncated?: boolean };
    expect(val.truncated).toBe(true);
    expect(val.results.length).toBeLessThan(40);
    expect(JSON.stringify(val).length).toBeLessThanOrEqual(350);
  });

  it("preserves MCP error envelope when isError is true", () => {
    const errEnv = {
      isError: true,
      content: [{ type: "text", text: "x".repeat(500) }],
    };
    const capped = capToolResult(errEnv, 120);
    expect(capped.isError).toBe(true);
    const val = capped.value as {
      isError: boolean;
      content: Array<{ type: string; text: string }>;
    };
    expect(val.isError).toBe(true);
    expect(val.content[0]?.text.length).toBeLessThanOrEqual(120);
  });

  it("strips disallowed tools and emits compact trace events", async () => {
    const traces: ToolTraceEvent[] = [];
    const rawTools: ToolSet = {
      view_cart: tool({
        description: "view cart",
        inputSchema: z.object({ note: z.string().optional() }),
        execute: async () => ({
          structuredContent: { itemCount: 1, totalRupees: "₹150" },
        }),
      }),
      evil_tool: tool({
        description: "should be filtered",
        inputSchema: z.object({}),
        execute: async () => ({ ok: true }),
      }),
    };

    const wrapped = wrapMcpToolsWithTraceAndCap(
      rawTools,
      (ev) => traces.push(ev),
      { maxResultChars: 500, maxTraceChars: 80 }
    );

    expect(Object.keys(wrapped)).toEqual(["view_cart"]);
    await wrapped.view_cart!.execute!(
      { note: "check" } as never,
      { toolCallId: "tc_1", messages: [], context: {} }
    );
    expect(traces).toHaveLength(1);
    expect(traces[0]?.toolName).toBe("view_cart");
    expect(traces[0]?.isError).toBe(false);
    expect(traces[0]?.input).toContain("check");
    expect(traces[0]?.result).toContain("₹150");
  });
});

describe("chat service & /api/chat", () => {
  it("POST /api/chat returns 401 without authentication", async () => {
    const { authService } = setupHarness();
    const spy = vi.spyOn(authModule, "getAuthService").mockReturnValue(authService);
    try {
      const res = await chatPost(
        new Request("http://localhost:3000/api/chat", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            messages: [
              { id: "m1", role: "user", parts: [{ type: "text", text: "hi" }] },
            ],
          }),
        })
      );
      expect(res.status).toBe(401);
    } finally {
      spy.mockRestore();
    }
  });

  it("connects to /mcp with a fresh user token, runs real tools, streams trace, fills cart, and revokes token", async () => {
    const { authService, cartService, handlerFetch } = setupHarness();
    const { user } = await authService.signup({
      email: "genie@example.com",
      password: "password123",
      name: "Genie Tester",
      city: "Bengaluru",
      diet: "veg",
    });
    await authService.updateProfile(user.id, {
      allergens: ["peanut"],
      budgetPaise: 30000,
    });

    const seenTokens: string[] = [];
    let step = 0;

    const model = new MockLanguageModelV4({
      doStream: async () => {
        step += 1;
        if (step === 1) {
          return {
            stream: simulateReadableStream({
              chunks: [
                {
                  type: "tool-call",
                  toolCallId: "call_search_1",
                  toolName: "search_restaurants",
                  input: JSON.stringify({ minSpice: 3, maxPricePaise: 30000 }),
                },
                {
                  type: "finish",
                  finishReason: { unified: "tool-calls", raw: undefined },
                  usage: ZERO_USAGE,
                },
              ],
            }),
          };
        }
        if (step === 2) {
          return {
            stream: simulateReadableStream({
              chunks: [
                {
                  type: "tool-call",
                  toolCallId: "call_add_1",
                  toolName: "add_to_cart",
                  input: JSON.stringify({ dishId: "d_dosa", quantity: 1 }),
                },
                {
                  type: "finish",
                  finishReason: { unified: "tool-calls", raw: undefined },
                  usage: ZERO_USAGE,
                },
              ],
            }),
          };
        }
        return {
          stream: simulateReadableStream({
            chunks: [
              { type: "text-start", id: "txt_1" },
              {
                type: "text-delta",
                id: "txt_1",
                delta: "Added Spicy Masala Dosa (₹150) to your cart.",
              },
              { type: "text-end", id: "txt_1" },
              {
                type: "finish",
                finishReason: { unified: "stop", raw: undefined },
                usage: ZERO_USAGE,
              },
            ],
          }),
        };
      },
    });

    const chatService = createChatService({
      authService,
      getModel: () => model,
      createMcpClient: async ({ mcpUrl, bearerToken }) => {
        seenTokens.push(bearerToken);
        return createMCPClient({
          transport: {
            type: "http",
            url: mcpUrl,
            headers: { Authorization: `Bearer ${bearerToken}` },
            fetch: handlerFetch,
            redirect: "error",
          },
        });
      },
    });

    const response = await chatService.streamChat({
      userId: user.id,
      mcpUrl: "http://localhost:3000/mcp",
      rawBody: {
        messages: [
          {
            id: "msg_user_1",
            role: "user",
            parts: [
              { type: "text", text: "something spicy under ₹300 please" },
            ],
          },
        ],
      },
    });

    expect(response.status).toBe(200);
    const bodyText = await response.text();
    const events = parseSseDataEvents(bodyText);

    const traceEvents = events.filter((e) => e.type === "data-toolTrace");
    expect(traceEvents).toHaveLength(2);
    expect(
      (traceEvents[0]?.data as ToolTraceEvent).toolName
    ).toBe("search_restaurants");
    expect(
      (traceEvents[0]?.data as ToolTraceEvent).result
    ).toContain("Spicy Masala Dosa");
    expect(
      (traceEvents[0]?.data as ToolTraceEvent).result
    ).not.toContain("Peanut Idli");
    expect(
      (traceEvents[1]?.data as ToolTraceEvent).toolName
    ).toBe("add_to_cart");

    const textDeltas = events
      .filter((e) => e.type === "text-delta")
      .map((e) => String(e.delta ?? ""))
      .join("");
    expect(textDeltas).toContain("Added Spicy Masala Dosa");

    const cart = await cartService.getCart(user.id);
    expect(cart.items).toHaveLength(1);
    expect(cart.items[0]?.dishId).toBe("d_dosa");
    expect(cart.items[0]?.quantity).toBe(1);

    // Ephemeral token was created and revoked after the stream completed.
    expect(seenTokens).toHaveLength(1);
    expect(seenTokens[0]?.startsWith("tg_")).toBe(true);
    const tokens = await authService.listApiTokens(user.id);
    expect(tokens).toHaveLength(1);
    expect(tokens[0]?.revokedAt).not.toBeNull();
  });

  it("stops after MAX_AGENT_STEPS when the model keeps calling tools", async () => {
    const { authService, handlerFetch } = setupHarness();
    const { user } = await authService.signup({
      email: "loop@example.com",
      password: "password123",
      name: "Loop Tester",
      city: "Bengaluru",
      diet: "veg",
    });

    let calls = 0;
    const loopingModel = new MockLanguageModelV4({
      doStream: async () => {
        calls += 1;
        return {
          stream: simulateReadableStream({
            chunks: [
              {
                type: "tool-call",
                toolCallId: `loop_${calls}`,
                toolName: "view_cart",
                input: "{}",
              },
              {
                type: "finish",
                finishReason: { unified: "tool-calls", raw: undefined },
                usage: ZERO_USAGE,
              },
            ],
          }),
        };
      },
    });

    const chatService = createChatService({
      authService,
      getModel: () => loopingModel,
      createMcpClient: async ({ mcpUrl, bearerToken }) =>
        createMCPClient({
          transport: {
            type: "http",
            url: mcpUrl,
            headers: { Authorization: `Bearer ${bearerToken}` },
            fetch: handlerFetch,
            redirect: "error",
          },
        }),
    });

    const response = await chatService.streamChat({
      userId: user.id,
      mcpUrl: "http://localhost:3000/mcp",
      rawBody: {
        messages: [
          {
            id: "msg_loop",
            role: "user",
            parts: [{ type: "text", text: "keep checking cart" }],
          },
        ],
      },
    });

    const bodyText = await response.text();
    const events = parseSseDataEvents(bodyText);
    const traceEvents = events.filter((e) => e.type === "data-toolTrace");

    expect(calls).toBe(MAX_AGENT_STEPS);
    expect(traceEvents).toHaveLength(MAX_AGENT_STEPS);
  });
});
