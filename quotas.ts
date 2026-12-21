// Quotas for Starred Models.
//
// The usage-tracker plugin owns the sanitized cached snapshot (including the
// Russian window details). Reading it is one read-only loopback RPC; any
// failure returns an empty map so the picker just shows no quota.
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";

export type QuotaMap = Record<
  string,
  { remaining: number; detail: string; stale: boolean }
>;

const USAGE_TRACKER_PLUGIN_ID = "usage-tracker";
const USAGE_TRACKER_METHOD = "getQuotas";
const QUOTA_RPC_TIMEOUT_MS = 2_500;

const quotaEntrySchema = z
  .object({
    remaining: z.number().finite().min(0).max(100),
    detail: z.string(),
    stale: z.boolean(),
  })
  .strict();

const quotaMapSchema = z.record(z.string(), quotaEntrySchema);

export const quotaRpc = {
  quotas: {
    input: z.object({}),
    output: quotaMapSchema,
  },
};

function antigravityFamily(model: string): "gemini" | "claude-gpt" | null {
  const lower = model.toLowerCase();
  if (lower.includes("gemini")) return "gemini";
  if (lower.includes("claude") || lower.includes("gpt")) {
    return "claude-gpt";
  }
  return null;
}

export function quotaFor(
  entry: { providerId: string; model: string },
  quotas: QuotaMap,
): { remaining: number; detail: string; stale: boolean } | undefined {
  if (quotas === null || typeof quotas !== "object") return undefined;
  const { providerId, model } = entry;

  if (providerId === "codex") return quotas.codex;
  if (providerId === "acp-grok") return quotas["acp-grok"];

  if (providerId === "acp-antigravity") {
    const family = antigravityFamily(model);
    // Unknown model family cannot pick between Gemini and Claude/GPT groups.
    return family === null
      ? undefined
      : quotas[`acp-antigravity:${family}`];
  }

  if (providerId === "pi" && model.startsWith("opencode-go/")) {
    return quotas["opencode-go"];
  }

  // pi openai-codex/* may use a different login than bb's Codex collector;
  // llama-swap and every other route have no metered quota.
  return undefined;
}

async function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error("Quota request timed out")),
          ms,
        );
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export async function readQuotas(bb: BbPluginApi): Promise<QuotaMap> {
  try {
    if (
      bb === null ||
      typeof bb !== "object" ||
      bb.sdk?.plugins === undefined ||
      typeof bb.sdk.plugins.callRpc !== "function"
    ) {
      return {};
    }
    const response = await withTimeout(
      bb.sdk.plugins.callRpc({
        pluginId: USAGE_TRACKER_PLUGIN_ID,
        method: USAGE_TRACKER_METHOD,
        input: {},
        outputSchema: quotaMapSchema,
      }),
      QUOTA_RPC_TIMEOUT_MS,
    );
    return quotaMapSchema.parse(response);
  } catch {
    return {};
  }
}
