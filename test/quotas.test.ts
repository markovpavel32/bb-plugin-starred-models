import { describe, expect, test } from "bun:test";
import { quotaFor, type QuotaMap } from "../quotas";

const codex = { remaining: 73.5, detail: "Codex 5h", stale: false };
const grok = { remaining: 40, detail: "Grok 2h", stale: true };
const antigravityGemini = {
  remaining: 88,
  detail: "Antigravity Gemini",
  stale: false,
};
const antigravityClaude = {
  remaining: 55,
  detail: "Antigravity Claude/GPT",
  stale: true,
};
const openCodeGo = { remaining: 61, detail: "opencode-go", stale: false };

const quotas: QuotaMap = {
  codex,
  "acp-grok": grok,
  "acp-antigravity:gemini": antigravityGemini,
  "acp-antigravity:claude-gpt": antigravityClaude,
  "opencode-go": openCodeGo,
};

describe("quotaFor", () => {
  test("codex and acp-grok providers read their exact quota entries", () => {
    expect(quotaFor({ providerId: "codex", model: "gpt-6-sol" }, quotas)).toEqual(codex);
    expect(quotaFor({ providerId: "acp-grok", model: "grok-4" }, quotas)).toEqual(grok);
  });

  test("acp-antigravity selects gemini, claude-gpt or nothing for unknown models", () => {
    expect(
      quotaFor({ providerId: "acp-antigravity", model: "gemini-2.5-pro" }, quotas),
    ).toEqual(antigravityGemini);
    expect(
      quotaFor({ providerId: "acp-antigravity", model: "GEMINI-3-FLASH" }, quotas),
    ).toEqual(antigravityGemini);
    expect(
      quotaFor({ providerId: "acp-antigravity", model: "claude-sonnet-4-6" }, quotas),
    ).toEqual(antigravityClaude);
    expect(
      quotaFor({ providerId: "acp-antigravity", model: "gpt-6-terra" }, quotas),
    ).toEqual(antigravityClaude);
    expect(quotaFor({ providerId: "acp-antigravity", model: "llama-4" }, quotas)).toBeUndefined();
    expect(quotaFor({ providerId: "acp-antigravity", model: "o3" }, quotas)).toBeUndefined();
  });

  test("pi only maps opencode-go/* and leaves openai-codex and llama-swap unassigned", () => {
    expect(
      quotaFor({ providerId: "pi", model: "opencode-go/kimi-k3" }, quotas),
    ).toEqual(openCodeGo);
    expect(
      quotaFor({ providerId: "pi", model: "opencode-go/deepseek-v4" }, quotas),
    ).toEqual(openCodeGo);

    expect(
      quotaFor({ providerId: "pi", model: "openai-codex/gpt-6-sol" }, quotas),
    ).toBeUndefined();
    expect(
      quotaFor({ providerId: "pi", model: "codex/gpt-6-sol" }, quotas),
    ).toBeUndefined();
    expect(
      quotaFor({ providerId: "pi", model: "llama-swap/qwen-local" }, quotas),
    ).toBeUndefined();
    expect(quotaFor({ providerId: "pi", model: "opencode-go" }, quotas)).toBeUndefined();
    expect(quotaFor({ providerId: "pi", model: "other/model" }, quotas)).toBeUndefined();
  });

  test("other providers, missing keys and invalid quota maps return undefined", () => {
    expect(quotaFor({ providerId: "llama-swap", model: "qwen-local" }, quotas)).toBeUndefined();
    expect(quotaFor({ providerId: "openai-codex", model: "gpt-6-sol" }, quotas)).toBeUndefined();
    expect(quotaFor({ providerId: "anthropic", model: "claude-sonnet-5-5" }, quotas)).toBeUndefined();
    expect(quotaFor({ providerId: "unknown", model: "model" }, quotas)).toBeUndefined();

    expect(quotaFor({ providerId: "codex", model: "gpt-6-sol" }, {})).toBeUndefined();
    expect(quotaFor({ providerId: "acp-grok", model: "grok-4" }, {})).toBeUndefined();
    expect(
      quotaFor({ providerId: "acp-antigravity", model: "gemini-2.5-pro" }, {}),
    ).toBeUndefined();
    expect(quotaFor({ providerId: "pi", model: "opencode-go/kimi-k3" }, {})).toBeUndefined();

    // Defensive runtime guard despite the QuotaMap TypeScript type.
    expect(
      quotaFor({ providerId: "codex", model: "gpt-6-sol" }, null as unknown as QuotaMap),
    ).toBeUndefined();
  });
});
