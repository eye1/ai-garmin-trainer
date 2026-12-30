import { generateText, NoObjectGeneratedError, Output } from "ai";
import { z } from "zod";
import { selectedModel } from "../ai/providers";
import { chatgptText } from "../ai/chatgpt-generation";
import { providerFailureDiagnostic } from "../ai/provider-errors";
import { ChatgptRequestError } from "../ai/chatgpt-transport";
import { connectPhaseFailed } from "../diagnostics/provider-failure";
import type { ProviderFailureDiagnostic } from "../ai/debug-types";
import { getOptionalEnv, type AppEnv } from "../env";
import {
  summaryConfiguration,
  summaryConnectionCurrent,
} from "./summary-configuration";
import { summaryCap } from "./summary-policy";
import type { SummaryGeneration } from "./summary-application";

const summarySchema = z.strictObject({ summary: z.string() });
const maintenanceSchema = z.strictObject({
  summary: z.string(),
  exclude: z.array(z.number().int().nonnegative()),
});
const titleSchema = z.strictObject({ title: z.string() });
const incrementSchema = z.strictObject({
  action: z.enum(["update", "unchanged", "uncertain"]),
  edits: z.array(z.strictObject({ before: z.string(), after: z.string() })),
  addition: z.string(),
});

const TITLE_REASONING_EFFORT: Readonly<Record<string, "none" | "low">> = {
  "gpt-6-luna": "none",
  "gpt-6.1-terra": "none",
  "gpt-6-astra": "low",
  "gpt-6.1-sol": "low",
};
export function titleRequestPolicy(entry: {
  provider: string;
  modelId: string;
}): { reasoningEffort?: "none" | "low"; deadlineMs: number } {
  const reasoningEffort =
    entry.provider === "chatgpt" || entry.provider === "openai"
      ? TITLE_REASONING_EFFORT[entry.modelId]
      : undefined;
  return {
    ...(reasoningEffort ? { reasoningEffort } : {}),
    deadlineMs:
      entry.provider === "chatgpt" || reasoningEffort === "low" ? 15000 : 3000,
  };
}

class SummaryPreSendFailure extends Error {
  constructor(readonly diagnostic: ProviderFailureDiagnostic) {
    super(diagnostic.category);
  }
}

function summaryPreSendDiagnostic(error: unknown) {
  for (
    let depth = 0;
    depth < 5 && error instanceof Error;
    depth++, error = error.cause
  ) {
    if (error instanceof SummaryPreSendFailure) return error.diagnostic;
  }
  return undefined;
}

export function createSummaryGeneration(
  configuration: string | AppEnv,
  transport: typeof fetch = fetch,
  current: () => boolean = () => true,
  purpose: "summary" | "rebuild" | "title" | "densify" = "summary",
  cap?: number,
): SummaryGeneration {
  const env =
    typeof configuration === "string"
      ? getOptionalEnv({
          OPENAI_API_KEY: configuration,
          SUMMARY_MODEL: "gpt-6-luna",
        })
      : configuration;
  const selected = summaryConfiguration(env);
  if (!selected) throw new Error("summary_model_unselected");
  const applicationCurrent = current;
  current = () => applicationCurrent() && summaryConnectionCurrent(env);
  summaryCap(cap ?? Number(env.SUMMARY_CHAR_LIMIT));
  const guardedFetch: typeof fetch = async (url, init) => {
    if (init?.signal?.aborted) throw new Error("summary_configuration_changed");
    if (!current()) {
      if (purpose !== "summary")
        throw new Error("summary_configuration_changed");
      const failure = {
        category: "admission_invalidated",
        stage: "local_admission",
      } as const;
      if (selected.entry.provider === "chatgpt")
        throw new ChatgptRequestError(
          failure.category,
          undefined,
          undefined,
          failure,
        );
      throw new SummaryPreSendFailure(failure);
    }
    if (typeof init?.body !== "string")
      throw new Error("summary_transport_unsupported");
    const body = JSON.parse(init.body) as Record<string, unknown>;
    if (
      body.model !== selected.entry.modelId ||
      (selected.entry.provider === "openai" && body.store !== false) ||
      body.previous_response_id ||
      body.conversation ||
      body.background ||
      body.tools ||
      body.service_tier
    )
      throw new Error("summary_transport_unsupported");
    if (purpose !== "summary" || selected.entry.provider === "chatgpt")
      return transport(url, init);
    try {
      return await transport(url, { ...init, redirect: "error" });
    } catch (error) {
      if (!init.signal?.aborted && connectPhaseFailed(error))
        throw new SummaryPreSendFailure({
          category: "request_interrupted",
          stage: "upstream_request",
          connectFailed: true,
        });
      throw error;
    }
  };
  const model = selectedModel(selected.env, undefined, guardedFetch)
    .model as Parameters<typeof generateText>[0]["model"];
  const titleEffort =
    purpose === "title"
      ? titleRequestPolicy(selected.entry).reasoningEffort
      : undefined;
  return {
    failure: (error) =>
      purpose === "densify" && NoObjectGeneratedError.isInstance(error)
        ? { category: "response_decoding_failed", stage: "sdk_decode" }
        : ((purpose === "summary"
            ? summaryPreSendDiagnostic(error)
            : undefined) ??
          providerFailureDiagnostic(selected.entry.provider, error)),
    async generate(system, prompt, signal, format = "replacement") {
      const schema =
        purpose === "title"
          ? titleSchema
          : format === "maintenance"
            ? maintenanceSchema
            : format === "incremental"
              ? incrementSchema
              : summarySchema;
      const output =
        purpose === "title"
          ? Output.object({ schema: titleSchema, name: "chat_title" })
          : format === "maintenance"
            ? Output.object({
                schema: maintenanceSchema,
                name: "summary_maintenance",
              })
            : format === "incremental"
              ? Output.object({
                  schema: incrementSchema,
                  name: "summary_increment",
                })
              : Output.object({ schema: summarySchema, name: "summary_text" });
      const result =
        selected.entry.provider === "chatgpt"
          ? await chatgptText({
              model,
              system,
              prompt,
              output,
              abortSignal: signal,
              ...(titleEffort ? { reasoningEffort: titleEffort } : {}),
            }).then((result) => ({
              ...result,
              steps: [{ usage: result.usage }],
            }))
          : await generateText({
              model,
              system,
              prompt,
              output:
                purpose === "title"
                  ? Output.object({ schema: titleSchema, name: "chat_title" })
                  : format === "maintenance"
                    ? Output.object({
                        schema: maintenanceSchema,
                        name: "summary_maintenance",
                      })
                    : format === "incremental"
                      ? Output.object({
                          schema: incrementSchema,
                          name: "summary_increment",
                        })
                      : Output.object({
                          schema: summarySchema,
                          name: "summary_text",
                        }),
              maxRetries: 0,
              abortSignal: signal,
              ...(selected.entry.provider === "openai"
                ? {
                    providerOptions: {
                      openai: {
                        store: false,
                        ...(selected.entry.modelId === "gpt-6-luna"
                          ? {
                              forceReasoning: true,
                              reasoningEffort: "none",
                              systemMessageMode: "system",
                            }
                          : titleEffort
                            ? {
                                forceReasoning: true,
                                reasoningEffort: titleEffort,
                                reasoningSummary: null,
                              }
                            : {}),
                      },
                    },
                  }
                : {}),
            }).catch((error: unknown) => {
              if (
                format === "maintenance" &&
                NoObjectGeneratedError.isInstance(error)
              )
                return {
                  text: "",
                  finishReason: "error",
                  steps: [{ usage: { raw: error.usage?.raw } }],
                };
              throw error;
            });
      signal.throwIfAborted();
      if (!current()) throw new Error("summary_configuration_changed");
      const raw = result.steps[0]?.usage.raw;
      const counter = (value: unknown): number | null =>
        typeof value === "number" && Number.isSafeInteger(value) && value >= 0
          ? value
          : null;
      const responses = raw && "input_tokens" in raw;
      const details = responses
        ? raw?.input_tokens_details
        : raw?.prompt_tokens_details;
      const cached =
        details && typeof details === "object"
          ? (details as Record<string, unknown>).cached_tokens
          : undefined;
      const usage = {
        input: counter(responses ? raw?.input_tokens : raw?.prompt_tokens),
        output: counter(
          responses ? raw?.output_tokens : raw?.completion_tokens,
        ),
        cached: counter(raw?.prompt_cache_hit_tokens ?? cached),
      };
      if (result.text.length > 1024 * 1024 || result.finishReason !== "stop")
        return { patch: null, usage };
      try {
        const raw: unknown = JSON.parse(result.text);
        const parsed = schema.safeParse(raw);
        return { patch: parsed.success ? parsed.data : null, usage };
      } catch {
        return { patch: null, usage };
      }
    },
  };
}
