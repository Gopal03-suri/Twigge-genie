import { createMCPClient, type MCPClient } from "@ai-sdk/mcp";
import {
  convertToModelMessages,
  createUIMessageStream,
  createUIMessageStreamResponse,
  isStepCount,
  streamText,
  toUIMessageStream,
  validateUIMessages,
  type LanguageModel,
  type ToolSet,
  type UIMessage,
} from "ai";
import { z } from "zod";
import {
  extractOrderId,
  extractPreviewCardData,
  formatToolSummary,
} from "@/lib/chat-display";
import { getAuthService, type AuthService } from "./auth";
import { AppError } from "./errors";
import {
  buildGateStateFromMessages,
  evaluatePlaceOrderGate,
  extractGateMeta,
  recordCartChange,
  recordPreview,
  toBlockedToolResult,
  type GateState,
  type ToolGateMeta,
} from "./gate";
import { createLanguageModel } from "./llm";
import { buildSystemPrompt } from "./prompt";

export const MAX_AGENT_STEPS = 8;
export const MAX_TOOL_RESULT_CHARS = 4000;
export const MAX_TRACE_FIELD_CHARS = 400;
const MAX_CHAT_MESSAGES = 100;

export const ALLOWED_MCP_TOOL_NAMES = new Set([
  "search_restaurants",
  "get_menu",
  "add_to_cart",
  "view_cart",
  "preview_order",
  "place_order",
  "track_order",
  "cancel_order",
]);

const toolGateMetaSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("preview"),
    cartVersion: z.number().int(),
    totalPaise: z.number().int(),
    needsConfirmation: z.boolean(),
    confirmationId: z.string().nullable(),
  }),
  z.object({
    kind: z.literal("cart_change"),
    cartVersion: z.number().int().nullable(),
  }),
]);

const previewCardDataSchema = z.object({
  cartVersion: z.number().int(),
  restaurantName: z.string(),
  deliveryAddress: z.string(),
  items: z.array(
    z.object({
      dishId: z.string(),
      name: z.string(),
      quantity: z.number().int(),
      lineTotalPaise: z.number().int(),
    })
  ),
  totalPaise: z.number().int(),
  etaMinutes: z.number().int(),
  needsConfirmation: z.boolean(),
  confirmationId: z.string().nullable(),
  expiresAt: z.string().nullable(),
});

export const toolTraceEventSchema = z.object({
  toolCallId: z.string(),
  toolName: z.string(),
  summary: z.string().optional(),
  input: z.string(),
  result: z.string(),
  isError: z.boolean(),
  durationMs: z.number().int().min(0),
  gateMeta: toolGateMetaSchema.optional(),
  preview: previewCardDataSchema.optional(),
  orderId: z.string().optional(),
});

export type ToolTraceEvent = z.infer<typeof toolTraceEventSchema>;

export interface GenieMessageMetadata {
  model?: string;
  usage?: {
    inputTokens: number;
    outputTokens: number;
    totalTokens: number;
  };
}

export type GenieUIMessage = UIMessage<
  GenieMessageMetadata,
  {
    toolTrace: ToolTraceEvent;
  }
>;

const confirmClickSchema = z.object({
  type: z.enum(["order", "high_value"]),
});

const chatBodySchema = z.object({
  messages: z
    .array(z.unknown())
    .min(1, "At least one message is required")
    .max(MAX_CHAT_MESSAGES),
  confirmClick: confirmClickSchema.optional(),
});

function safeJsonStringify(value: unknown): string {
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

export function truncateText(value: unknown, maxChars: number): string {
  const raw =
    typeof value === "string" ? value : safeJsonStringify(value);
  if (raw.length <= maxChars) return raw;
  return `${raw.slice(0, Math.max(0, maxChars - 1))}…`;
}

function extractMcpText(content: unknown): string | null {
  if (!Array.isArray(content)) return null;
  const texts: string[] = [];
  for (const part of content) {
    if (
      part &&
      typeof part === "object" &&
      (part as { type?: unknown }).type === "text" &&
      typeof (part as { text?: unknown }).text === "string"
    ) {
      texts.push((part as { text: string }).text);
    }
  }
  return texts.length > 0 ? texts.join("\n") : null;
}

function trimArrayField(
  obj: Record<string, unknown>,
  key: string,
  maxChars: number
): boolean {
  const value = obj[key];
  if (!Array.isArray(value)) return false;
  const copy = [...value];
  let trimmed = false;
  while (copy.length > 0) {
    const candidate = { ...obj, [key]: copy, truncated: true };
    if (safeJsonStringify(candidate).length <= maxChars) {
      obj[key] = copy;
      if (trimmed) obj.truncated = true;
      return trimmed;
    }
    copy.pop();
    trimmed = true;
  }
  obj[key] = [];
  obj.truncated = true;
  return true;
}

/**
 * Unwraps an MCP CallToolResult and caps the payload size before it is sent
 * back to the LLM or streamed to the client. Preserves MCP error envelopes
 * (`isError: true`) so AI SDK reports tool failures properly.
 */
export function capToolResult(
  rawOutput: unknown,
  maxChars: number = MAX_TOOL_RESULT_CHARS
): { value: unknown; isError: boolean } {
  if (rawOutput === null || typeof rawOutput !== "object") {
    if (typeof rawOutput === "string" && rawOutput.length > maxChars) {
      return {
        value: truncateText(rawOutput, maxChars),
        isError: false,
      };
    }
    return { value: rawOutput, isError: false };
  }

  const envelope = rawOutput as {
    isError?: unknown;
    structuredContent?: unknown;
    content?: unknown;
  };
  const isError = envelope.isError === true;

  if (isError) {
    const text =
      extractMcpText(envelope.content) ??
      (envelope.structuredContent !== undefined
        ? safeJsonStringify(envelope.structuredContent)
        : safeJsonStringify(rawOutput));
    return {
      value: {
        isError: true,
        content: [{ type: "text", text: truncateText(text, maxChars) }],
      },
      isError: true,
    };
  }

  let payload: unknown = rawOutput;
  if (envelope.structuredContent !== undefined) {
    payload = envelope.structuredContent;
  } else {
    const text = extractMcpText(envelope.content);
    if (text !== null) {
      try {
        payload = JSON.parse(text);
      } catch {
        payload = text;
      }
    }
  }

  const serialized = safeJsonStringify(payload);
  if (serialized.length <= maxChars) {
    return { value: payload, isError: false };
  }

  if (payload && typeof payload === "object" && !Array.isArray(payload)) {
    const clone: Record<string, unknown> = {
      ...(payload as Record<string, unknown>),
    };
    for (const key of ["results", "dishes", "items"]) {
      trimArrayField(clone, key, maxChars);
      if (safeJsonStringify(clone).length <= maxChars) {
        return { value: clone, isError: false };
      }
    }
  }

  return {
    value: {
      truncated: true,
      preview: truncateText(serialized, Math.max(64, maxChars - 40)),
    },
    isError: false,
  };
}

function unwrapForTrace(value: unknown): unknown {
  if (value && typeof value === "object") {
    const env = value as {
      isError?: unknown;
      content?: unknown;
      structuredContent?: unknown;
    };
    if (env.isError === true) {
      return extractMcpText(env.content) ?? env.structuredContent ?? value;
    }
    if (env.structuredContent !== undefined) {
      return env.structuredContent;
    }
  }
  return value;
}

export function wrapMcpToolsWithTraceAndCap(
  tools: ToolSet,
  onTrace: (event: ToolTraceEvent) => void,
  options: {
    maxResultChars?: number;
    maxTraceChars?: number;
    allowedToolNames?: ReadonlySet<string>;
    gateState?: GateState;
    getCurrentCartVersion?: () => Promise<number | null>;
  } = {}
): ToolSet {
  const maxResultChars = options.maxResultChars ?? MAX_TOOL_RESULT_CHARS;
  const maxTraceChars = options.maxTraceChars ?? MAX_TRACE_FIELD_CHARS;
  const allowed = options.allowedToolNames ?? ALLOWED_MCP_TOOL_NAMES;
  const gateState = options.gateState;
  const getCurrentCartVersion = options.getCurrentCartVersion;

  const wrapped: ToolSet = {};
  for (const [toolName, toolDef] of Object.entries(tools)) {
    if (!allowed.has(toolName)) continue;
    if (!toolDef.execute) continue;
    const originalExecute = toolDef.execute;
    wrapped[toolName] = {
      ...toolDef,
      execute: async (input, execOptions) => {
        const startedAt = Date.now();
        const toolCallId =
          execOptions?.toolCallId ?? `${toolName}-${startedAt}`;
        try {
          if (toolName === "place_order" && gateState) {
            const currentCartVersion = getCurrentCartVersion
              ? await getCurrentCartVersion()
              : gateState.preview?.cartVersion ?? null;
            const decision = evaluatePlaceOrderGate(gateState, {
              currentCartVersion,
            });
            if (!decision.allowed) {
              const blocked = toBlockedToolResult(decision);
              onTrace({
                toolCallId,
                toolName,
                summary: formatToolSummary(toolName, unwrapForTrace(blocked), true),
                input: truncateText(input, maxTraceChars),
                result: truncateText(unwrapForTrace(blocked), maxTraceChars),
                isError: true,
                durationMs: Math.max(0, Date.now() - startedAt),
              });
              return blocked;
            }
          }

          const rawOutput = await originalExecute(input, execOptions);
          const capped = capToolResult(rawOutput, maxResultChars);
          const unwrapped = unwrapForTrace(capped.value);
          const gateMeta: ToolGateMeta | undefined = extractGateMeta(
            toolName,
            unwrapped,
            capped.isError
          );
          const preview = extractPreviewCardData(
            toolName,
            unwrapped,
            capped.isError
          );
          const orderId = extractOrderId(toolName, unwrapped, capped.isError);
          const summary = formatToolSummary(
            toolName,
            unwrapped,
            capped.isError
          );

          if (gateState && gateMeta) {
            if (gateMeta.kind === "cart_change") {
              recordCartChange(gateState);
            } else if (gateMeta.kind === "preview") {
              recordPreview(gateState, gateMeta);
            }
          }

          onTrace({
            toolCallId,
            toolName,
            summary,
            input: truncateText(input, maxTraceChars),
            result: truncateText(unwrapped, maxTraceChars),
            isError: capped.isError,
            durationMs: Math.max(0, Date.now() - startedAt),
            ...(gateMeta ? { gateMeta } : {}),
            ...(preview ? { preview } : {}),
            ...(orderId ? { orderId } : {}),
          });
          return capped.value;
        } catch (err) {
          const message =
            err instanceof Error ? err.message : "Tool execution failed";
          onTrace({
            toolCallId,
            toolName,
            summary: formatToolSummary(toolName, message, true),
            input: truncateText(input, maxTraceChars),
            result: truncateText(message, maxTraceChars),
            isError: true,
            durationMs: Math.max(0, Date.now() - startedAt),
          });
          return {
            isError: true,
            content: [
              { type: "text", text: truncateText(message, maxResultChars) },
            ],
          };
        }
      },
    };
  }
  return wrapped;
}

export interface ChatServiceDependencies {
  authService?: Pick<
    AuthService,
    "getProfile" | "createApiToken" | "revokeApiToken"
  >;
  getModel?: () => LanguageModel;
  getModelName?: () => string;
  createMcpClient?: (params: {
    mcpUrl: string;
    bearerToken: string;
  }) => Promise<Pick<MCPClient, "tools" | "close">>;
  maxSteps?: number;
  maxResultChars?: number;
  maxTraceChars?: number;
}

async function defaultCreateMcpClient(params: {
  mcpUrl: string;
  bearerToken: string;
}): Promise<Pick<MCPClient, "tools" | "close">> {
  return createMCPClient({
    transport: {
      type: "http",
      url: params.mcpUrl,
      headers: {
        Authorization: `Bearer ${params.bearerToken}`,
      },
      redirect: "error",
    },
  });
}

export function createChatService(deps: ChatServiceDependencies = {}) {
  const authService = deps.authService ?? getAuthService();
  const resolveModel = (): { model: LanguageModel; modelName: string } => {
    if (deps.getModel) {
      return {
        model: deps.getModel(),
        modelName:
          deps.getModelName?.() ??
          (process.env.LLM_MODEL?.trim() || "unknown"),
      };
    }
    const resolved = createLanguageModel();
    return {
      model: resolved.model,
      modelName: resolved.modelName,
    };
  };
  const openMcpClient = deps.createMcpClient ?? defaultCreateMcpClient;
  const maxSteps = deps.maxSteps ?? MAX_AGENT_STEPS;
  const maxResultChars = deps.maxResultChars ?? MAX_TOOL_RESULT_CHARS;
  const maxTraceChars = deps.maxTraceChars ?? MAX_TRACE_FIELD_CHARS;

  return {
    async streamChat(params: {
      userId: string;
      mcpUrl: string;
      rawBody: unknown;
      abortSignal?: AbortSignal;
    }): Promise<Response> {
      const parsedBody = chatBodySchema.safeParse(params.rawBody);
      if (!parsedBody.success) {
        const message = parsedBody.error.issues
          .map((i) => i.message)
          .join("; ");
        throw new AppError(400, "INVALID_INPUT", message);
      }

      let validatedMessages: GenieUIMessage[];
      try {
        validatedMessages = await validateUIMessages<GenieUIMessage>({
          messages: parsedBody.data.messages,
          dataSchemas: {
            toolTrace: toolTraceEventSchema,
          },
        });
      } catch (err) {
        throw new AppError(
          400,
          "INVALID_MESSAGES",
          err instanceof Error ? err.message : "Invalid chat messages"
        );
      }

      // Fail fast before creating tokens or connecting to /mcp if LLM config is missing.
      const resolvedModel = resolveModel();
      const model = resolvedModel.model;
      const profile = await authService.getProfile(params.userId);
      const createdToken = await authService.createApiToken(params.userId, {
        name: "Genie chat",
        expiresInDays: 1,
      });

      let mcpClient: Pick<MCPClient, "tools" | "close"> | null = null;
      let cleaned = false;
      const cleanup = async () => {
        if (cleaned) return;
        cleaned = true;
        try {
          await mcpClient?.close();
        } catch {
          // Ignore transport close errors during cleanup.
        }
        try {
          await authService.revokeApiToken(
            params.userId,
            createdToken.metadata.id
          );
        } catch {
          // Ignore revocation errors if already revoked/deleted.
        }
      };

      try {
        mcpClient = await openMcpClient({
          mcpUrl: params.mcpUrl,
          bearerToken: createdToken.token,
        });
        const rawTools = (await mcpClient.tools()) as unknown as ToolSet;
        const instructions = buildSystemPrompt(profile);
        const gateState = buildGateStateFromMessages(
          validatedMessages as unknown as Array<{
            role: string;
            parts: Array<Record<string, unknown>>;
          }>,
          parsedBody.data.confirmClick
        );
        const viewCartTool = rawTools.view_cart;
        const getCurrentCartVersion = async (): Promise<number | null> => {
          if (!viewCartTool?.execute) return null;
          try {
            const rawCart = await viewCartTool.execute(
              {},
              {
                toolCallId: "gate_view_cart",
                messages: [],
                context: {},
                abortSignal: params.abortSignal,
              }
            );
            const capped = capToolResult(rawCart, maxResultChars);
            if (!capped.isError && capped.value && typeof capped.value === "object") {
              const version = (capped.value as { version?: unknown }).version;
              if (typeof version === "number" && Number.isInteger(version)) {
                return version;
              }
            }
          } catch {
            return null;
          }
          return null;
        };

        const stream = createUIMessageStream<GenieUIMessage>({
          execute: async ({ writer }) => {
            writer.write({ type: "start" });

            const wrappedTools = wrapMcpToolsWithTraceAndCap(
              rawTools,
              (event) => {
                writer.write({
                  type: "data-toolTrace",
                  id: event.toolCallId,
                  data: event,
                });
              },
              {
                maxResultChars,
                maxTraceChars,
                gateState,
                getCurrentCartVersion,
              }
            );

            const modelMessages = await convertToModelMessages(
              validatedMessages,
              { tools: wrappedTools }
            );

            const result = streamText({
              model,
              instructions,
              messages: modelMessages,
              tools: wrappedTools,
              stopWhen: isStepCount(maxSteps),
              abortSignal: params.abortSignal,
              onEnd: cleanup,
            });

            writer.merge(
              toUIMessageStream<ToolSet, GenieUIMessage>({
                stream: result.stream,
                sendStart: false,
                messageMetadata: ({ part }) => {
                  if (part.type !== "finish") return undefined;
                  const usage = (
                    part as {
                      totalUsage?: {
                        inputTokens?: number;
                        outputTokens?: number;
                        totalTokens?: number;
                      };
                    }
                  ).totalUsage;
                  const inputTokens =
                    typeof usage?.inputTokens === "number"
                      ? usage.inputTokens
                      : 0;
                  const outputTokens =
                    typeof usage?.outputTokens === "number"
                      ? usage.outputTokens
                      : 0;
                  const totalTokens =
                    typeof usage?.totalTokens === "number"
                      ? usage.totalTokens
                      : inputTokens + outputTokens;
                  return {
                    model: resolvedModel.modelName,
                    usage: { inputTokens, outputTokens, totalTokens },
                  };
                },
                onError: (err) => {
                  console.error("Chat stream error:", err);
                  return err instanceof Error ? err.message : "Chat stream failed";
                },
                onEnd: async ({ outcome }) => {
                  writer.setOutcome(outcome);
                  await cleanup();
                },
              })
            );
          },
          onError: (err) => {
            void cleanup();
            return err instanceof Error ? err.message : "Chat stream failed";
          },
          onEnd: async () => {
            await cleanup();
          },
        });

        return createUIMessageStreamResponse({ stream });
      } catch (err) {
        await cleanup();
        throw err;
      }
    },
  };
}

export type ChatService = ReturnType<typeof createChatService>;

let defaultChatService: ChatService | undefined;

export function getChatService(): ChatService {
  if (!defaultChatService) {
    defaultChatService = createChatService();
  }
  return defaultChatService;
}
