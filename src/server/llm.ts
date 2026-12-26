import { createGoogle } from "@ai-sdk/google";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import type { LanguageModel } from "ai";
import { AppError } from "./errors";

export type LlmProviderName = "google" | "openai-compatible";

export interface LlmConfig {
  provider: LlmProviderName;
  apiKey: string;
  modelName: string;
  baseURL?: string;
}

export interface ResolvedLlm {
  model: LanguageModel;
  provider: LlmProviderName;
  modelName: string;
}

const DEFAULT_PROVIDER: LlmProviderName = "google";
const DEFAULT_GOOGLE_MODEL = "gemini-3.5-flash-lite";

export function resolveLlmConfig(
  env: NodeJS.ProcessEnv = process.env
): LlmConfig {
  const rawProvider = (env.LLM_PROVIDER ?? DEFAULT_PROVIDER)
    .trim()
    .toLowerCase();
  if (rawProvider !== "google" && rawProvider !== "openai-compatible") {
    throw new AppError(
      500,
      "INVALID_LLM_CONFIG",
      `Unsupported LLM_PROVIDER "${rawProvider}". Use "google" or "openai-compatible".`
    );
  }

  const apiKey = (
    env.LLM_API_KEY ??
    (rawProvider === "google"
      ? env.GOOGLE_GENERATIVE_AI_API_KEY
      : env.OPENAI_API_KEY) ??
    ""
  ).trim();
  if (!apiKey) {
    throw new AppError(
      500,
      "LLM_NOT_CONFIGURED",
      "LLM_API_KEY is missing. Set LLM_API_KEY (and LLM_MODEL) in your environment."
    );
  }

  const modelName = (
    env.LLM_MODEL ?? (rawProvider === "google" ? DEFAULT_GOOGLE_MODEL : "")
  ).trim();
  if (!modelName) {
    throw new AppError(
      500,
      "LLM_NOT_CONFIGURED",
      "LLM_MODEL is missing. Set LLM_MODEL in your environment."
    );
  }

  const baseURL = env.LLM_BASE_URL?.trim() || undefined;
  if (rawProvider === "openai-compatible" && !baseURL) {
    throw new AppError(
      500,
      "INVALID_LLM_CONFIG",
      "LLM_BASE_URL is required when LLM_PROVIDER=openai-compatible."
    );
  }

  return {
    provider: rawProvider,
    apiKey,
    modelName,
    baseURL,
  };
}

export function createLanguageModel(
  env: NodeJS.ProcessEnv = process.env
): ResolvedLlm {
  const config = resolveLlmConfig(env);

  if (config.provider === "google") {
    const provider = createGoogle({
      apiKey: config.apiKey,
      baseURL: config.baseURL,
    });
    return {
      model: provider(config.modelName),
      provider: config.provider,
      modelName: config.modelName,
    };
  }

  const provider = createOpenAICompatible({
    name: "openai-compatible",
    apiKey: config.apiKey,
    baseURL: config.baseURL!,
    includeUsage: true,
  });
  return {
    model: provider(config.modelName),
    provider: config.provider,
    modelName: config.modelName,
  };
}
