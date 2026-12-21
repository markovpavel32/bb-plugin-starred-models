// End-to-end v2 server checks through a minimal fake bb host: a JSON-backed
// in-memory KV, contract-driven RPC dispatcher and invalidation log. This
// avoids the SDK testing package's better-sqlite3 dependency while still
// exercising the real server.ts/state.ts/contract.ts.
import { describe, expect, test } from "bun:test";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import {
  starredEntryKey,
  type StarredEdit,
  type StarredEntry,
  type StarredState,
} from "../contract";
import plugin from "../server";

type Schema = { parse: (value: unknown) => unknown };
type MethodContract = { input: Schema; output: Schema };
type Handler = (input: unknown, context?: unknown) => unknown;

function createTestHost(seed: Record<string, unknown> = {}, usageResponse?: unknown) {
  const rows = new Map<string, string>();
  for (const [key, value] of Object.entries(seed)) {
    rows.set(key, JSON.stringify(value));
  }
  const invalidations: (readonly string[] | null)[] = [];
  const usageCalls: Array<{ pluginId?: string; method?: string; input?: unknown }> = [];
  let contract: Record<string, MethodContract> | null = null;
  let handlers: Record<string, Handler> = {};

  const kv = {
    async get<T>(key: string): Promise<T | undefined> {
      const raw = rows.get(key);
      return raw === undefined ? undefined : (JSON.parse(raw) as T);
    },
    async set(key: string, value: unknown): Promise<void> {
      const json = JSON.stringify(value);
      if (json === undefined) {
        throw new Error(`kv value for "${key}" is not JSON-serializable`);
      }
      rows.set(key, json);
    },
    async delete(key: string): Promise<void> {
      rows.delete(key);
    },
    async list(prefix?: string): Promise<string[]> {
      return [...rows.keys()]
        .filter((key) => prefix === undefined || key.startsWith(prefix))
        .sort();
    },
  };

  const bb = {
    storage: { kv },
    rpc: {
      register(nextContract: Record<string, MethodContract>, nextHandlers: Record<string, Handler>) {
        contract = nextContract;
        handlers = nextHandlers;
      },
      experimental_invalidate(tags: readonly string[]) {
        invalidations.push([...tags]);
      },
      experimental_invalidateAll() {
        invalidations.push(null);
      },
    },
    log: { debug() {}, info() {}, warn() {}, error() {} },
    sdk: {
      plugins: {
        callRpc: async (request: { pluginId?: string; method?: string; input?: unknown }) => {
          usageCalls.push(request);
          if (usageResponse === undefined) {
            throw new Error("usage-tracker is not available in this test");
          }
          return usageResponse;
        },
      },
    },
  } as unknown as BbPluginApi;

  async function call<T = unknown>(method: string, input: unknown): Promise<T> {
    const record = contract?.[method];
    const handler = handlers[method];
    if (!record || !handler) throw new Error(`plugin has no rpc method "${method}"`);
    // Mirror the host's strict JSON input/output boundary and schema validation.
    const jsonInput = input === undefined ? null : JSON.parse(JSON.stringify(input));
    const parsedInput = record.input.parse(jsonInput);
    const result = await handler(parsedInput, {
      experimental_caller: { kind: "client" },
      experimental_user: { id: "usr_test" },
      experimental_signal: new AbortController().signal,
    });
    const parsedOutput = record.output.parse(result);
    return JSON.parse(JSON.stringify(parsedOutput)) as T;
  }

  async function start(): Promise<void> {
    await plugin(bb);
  }

  return { bb, kv, rows, invalidations, usageCalls, call, start };
}

type TestHost = Awaited<ReturnType<typeof boot>>;

async function boot(seed: Record<string, unknown> = {}, usageResponse?: unknown) {
  const host = createTestHost(seed, usageResponse);
  await host.start();
  return host;
}

const call = <T = unknown>(host: TestHost, method: string, input: unknown): Promise<T> =>
  host.call<T>(method, input);

const stateOf = (host: TestHost) => call<StarredState>(host, "state", {});
const toggle = (host: TestHost, entry: StarredEntry) =>
  call<StarredState>(host, "toggle", entry);
const edit = (host: TestHost, change: StarredEdit) =>
  call<StarredState>(host, "edit", change);

const entry = (providerId: string, model: string, displayName = model): StarredEntry => ({
  providerId,
  model,
  displayName,
});
const keyOf = (value: StarredEntry) => starredEntryKey(value.providerId, value.model);

const a = entry("openai-codex", "gpt-6-sol", "GPT-6 Sol");
const b = entry("openai-codex", "gpt-5-6-luna", "GPT-5.6 Luna");
const c = entry("anthropic", "claude-sonnet-5-5", "Claude Sonnet 5.5");

describe("starred v2 storage and migration", () => {
  test("empty state; toggle stars/unstars and persists only to starred-v2", async () => {
    const host = await boot();

    expect(await stateOf(host)).toEqual({ starred: [], groups: [] });
    expect(await host.kv.get("starred-v2")).toBeUndefined();
    expect(await host.kv.get("starred")).toBeUndefined();
    expect(host.invalidations).toEqual([]);

    expect(await toggle(host, a)).toEqual({ starred: [a], groups: [] });
    expect(await host.kv.get("starred-v2")).toEqual({ starred: [a], groups: [] });
    expect(await host.kv.get("starred")).toBeUndefined();
    expect(host.invalidations).toEqual([null]);

    // Same provider+model pair with another display name still unstars it.
    expect(await toggle(host, { ...a, displayName: "Changed label" })).toEqual({
      starred: [],
      groups: [],
    });
    expect(await host.kv.get("starred-v2")).toEqual({ starred: [], groups: [] });
    expect(host.invalidations).toEqual([null, null]);
  });

  test("legacy starred array migrates once, old KV survives writes", async () => {
    const legacy = [a, b];
    const host = await boot({ starred: legacy });

    expect(await stateOf(host)).toEqual({ starred: legacy, groups: [] });
    expect(await host.kv.get("starred")).toEqual(legacy);
    expect(await host.kv.get("starred-v2")).toEqual({ starred: legacy, groups: [] });

    await toggle(host, c);
    expect(await host.kv.get("starred")).toEqual(legacy);
    expect(await host.kv.get("starred-v2")).toEqual({
      starred: [...legacy, c],
      groups: [],
    });
  });

  test("malformed legacy rows are dropped, but the old key stays untouched", async () => {
    const legacy = [
      a,
      { providerId: "broken", model: "", displayName: "No model" },
      { providerId: "broken", model: "m", displayName: "" },
      null,
      "not an entry",
      c,
    ];
    const host = await boot({ starred: legacy });

    expect(await stateOf(host)).toEqual({ starred: [a, c], groups: [] });
    expect(await host.kv.get("starred")).toEqual(legacy);
  });

  test("existing starred-v2 wins over legacy, even when empty", async () => {
    const v2 = {
      starred: [c],
      groups: [{ id: "g-1", name: "Work", collapsed: true }],
    };
    const host = await boot({ starred: [a], "starred-v2": v2 });

    expect(await stateOf(host)).toEqual(v2);
    expect(await host.kv.get("starred")).toEqual([a]);

    const emptyV2 = await boot({
      starred: [a],
      "starred-v2": { starred: [], groups: [] },
    });
    expect(await stateOf(emptyV2)).toEqual({ starred: [], groups: [] });
    expect(await emptyV2.kv.get("starred")).toEqual([a]);
  });

  test("serialization drops empty optional fields, unknown properties and dangling groups", async () => {
    const host = await boot({
      "starred-v2": {
        starred: [
          { ...a, alias: "", groupId: "missing", reasoningLevel: "", extra: "drop" },
          { ...b, alias: "Luna", groupId: "g-1", reasoningLevel: "high", extra: "drop" },
          { providerId: "bad", model: "", displayName: "Broken" },
        ],
        groups: [
          { id: "g-1", name: "Work", collapsed: false },
          { id: "g-1", name: "Duplicate", collapsed: true },
          { id: "", name: "Empty id", collapsed: false },
          { id: "g-2", name: "Bad collapsed", collapsed: "yes" },
        ],
      },
    });

    expect(await stateOf(host)).toEqual({
      starred: [a, { ...b, alias: "Luna", groupId: "g-1", reasoningLevel: "high" }],
      groups: [{ id: "g-1", name: "Work", collapsed: false }],
    });
  });

  test("toggle sanitizes optional metadata and drops unknown groups", async () => {
    const host = await boot();
    expect(
      await toggle(host, {
        ...a,
        alias: "Sol",
        groupId: "missing",
        reasoningLevel: "high",
      }),
    ).toEqual({
      starred: [{ ...a, alias: "Sol", reasoningLevel: "high" }],
      groups: [],
    });
  });
});

describe("starred v2 edit operations", () => {
  test("alias sets trimmed text, clears on empty/whitespace and ignores missing keys", async () => {
    const host = await boot();
    await toggle(host, a);
    await toggle(host, b);

    expect(
      (await edit(host, { type: "alias", key: keyOf(a), alias: "  Work  " })).starred[0],
    ).toEqual({
      ...a,
      alias: "Work",
    });

    const cleared = await edit(host, { type: "alias", key: keyOf(a), alias: "   " });
    expect(cleared.starred[0]).toEqual(a);
    expect("alias" in cleared.starred[0]!).toBe(false);

    const invalidations = host.invalidations.length;
    expect(await edit(host, { type: "alias", key: "missing::model", alias: "Nope" })).toEqual(
      cleared,
    );
    expect(host.invalidations.length).toBe(invalidations);
  });

  test("reasoning sets trimmed level, clears when empty and ignores missing keys", async () => {
    const host = await boot();
    await toggle(host, a);

    expect(
      (await edit(host, { type: "reasoning", key: keyOf(a), reasoningLevel: "  high  " }))
        .starred[0],
    ).toEqual({ ...a, reasoningLevel: "high" });

    const cleared = await edit(host, {
      type: "reasoning",
      key: keyOf(a),
      reasoningLevel: "",
    });
    expect(cleared.starred[0]).toEqual(a);
    expect("reasoningLevel" in cleared.starred[0]!).toBe(false);

    const invalidations = host.invalidations.length;
    expect(
      await edit(host, { type: "reasoning", key: "missing::model", reasoningLevel: "low" }),
    ).toEqual(cleared);
    expect(host.invalidations.length).toBe(invalidations);
  });

  test("move reorders with modelKey anchors and changes/clears groupId", async () => {
    const host = await boot();
    await toggle(host, a);
    await toggle(host, b);
    await toggle(host, c);

    const g1 = (await edit(host, { type: "groupCreate", name: "G1" })).groups[0]!;
    const g2 = (await edit(host, { type: "groupCreate", name: "G2" })).groups[1]!;

    await edit(host, { type: "move", key: keyOf(c), groupId: g1.id, before: keyOf(a) });
    let state = await stateOf(host);
    expect(state.starred.map(keyOf)).toEqual([keyOf(c), keyOf(a), keyOf(b)]);
    expect(state.starred[0]!.groupId).toBe(g1.id);

    await edit(host, { type: "move", key: keyOf(a), groupId: g2.id, before: null });
    state = await stateOf(host);
    expect(state.starred.map(keyOf)).toEqual([keyOf(c), keyOf(b), keyOf(a)]);
    expect(state.starred[2]!.groupId).toBe(g2.id);

    await edit(host, { type: "move", key: keyOf(a), groupId: null, before: keyOf(b) });
    state = await stateOf(host);
    expect(state.starred.map(keyOf)).toEqual([keyOf(c), keyOf(a), keyOf(b)]);
    expect("groupId" in state.starred[1]!).toBe(false);

    const invalidations = host.invalidations.length;
    expect(
      await edit(host, { type: "move", key: keyOf(a), groupId: "missing", before: null }),
    ).toEqual(state);
    expect(host.invalidations.length).toBe(invalidations);
  });

  test("group lifecycle: create, rename, toggle, move, delete keeps models ungrouped", async () => {
    const host = await boot();
    await toggle(host, a);
    await toggle(host, b);
    await toggle(host, c);

    const created = await edit(host, { type: "groupCreate", name: "  Work  " });
    expect(created.groups).toHaveLength(1);
    const g1 = created.groups[0]!;
    expect(g1.name).toBe("Work");
    expect(g1.collapsed).toBe(false);
    expect(g1.id.length).toBeGreaterThan(0);

    const invalidations = host.invalidations.length;
    expect(await edit(host, { type: "groupCreate", name: "   " })).toEqual(created);
    expect(host.invalidations.length).toBe(invalidations);

    const withG2 = await edit(host, { type: "groupCreate", name: "Later" });
    const g2 = withG2.groups[1]!;
    expect(g2.id).not.toBe(g1.id);
    const withG3 = await edit(host, { type: "groupCreate", name: "Third" });
    const g3 = withG3.groups[2]!;

    const renamed = await edit(host, { type: "groupRename", id: g1.id, name: "  Renamed  " });
    expect(renamed.groups[0]).toEqual({ id: g1.id, name: "Renamed", collapsed: false });
    expect((await edit(host, { type: "groupRename", id: "missing", name: "X" })).groups).toEqual(
      renamed.groups,
    );

    expect((await edit(host, { type: "groupToggle", id: g1.id })).groups[0]!.collapsed).toBe(true);
    expect((await edit(host, { type: "groupToggle", id: g1.id })).groups[0]!.collapsed).toBe(false);

    expect(
      (await edit(host, { type: "groupMove", id: g3.id, before: g1.id })).groups.map((g) => g.id),
    ).toEqual([g3.id, g1.id, g2.id]);
    expect(
      (await edit(host, { type: "groupMove", id: g3.id, before: null })).groups.map((g) => g.id),
    ).toEqual([g1.id, g2.id, g3.id]);

    await edit(host, { type: "move", key: keyOf(a), groupId: g1.id, before: null });
    await edit(host, { type: "move", key: keyOf(b), groupId: g1.id, before: null });
    await edit(host, { type: "move", key: keyOf(c), groupId: g2.id, before: null });

    const deleted = await edit(host, { type: "groupDelete", id: g1.id });
    expect(deleted.groups.map((g) => g.id)).toEqual([g2.id, g3.id]);
    expect(deleted.starred.filter((value) => "groupId" in value)).toEqual([
      { ...c, groupId: g2.id },
    ]);
    expect(deleted.starred.find((value) => keyOf(value) === keyOf(a))).toEqual(a);
    expect(deleted.starred.find((value) => keyOf(value) === keyOf(b))).toEqual(b);
  });

  test("no-op edits do not rewrite KV or invalidate", async () => {
    const host = await boot();
    await toggle(host, a);

    const persisted = await host.kv.get("starred-v2");
    const invalidations = host.invalidations.length;
    const noops: StarredEdit[] = [
      { type: "alias", key: "missing::model", alias: "Alias" },
      { type: "move", key: keyOf(a), groupId: "missing", before: null },
      { type: "groupCreate", name: "  " },
      { type: "groupRename", id: "missing", name: "Name" },
      { type: "groupDelete", id: "missing" },
      { type: "groupToggle", id: "missing" },
      { type: "groupMove", id: "missing", before: null },
      { type: "reasoning", key: "missing::model", reasoningLevel: "high" },
    ];

    for (const change of noops) {
      expect(await edit(host, change)).toEqual({ starred: [a], groups: [] });
    }
    expect(await host.kv.get("starred-v2")).toEqual(persisted);
    expect(host.invalidations.length).toBe(invalidations);
  });

  test("concurrent toggles and edits serialize without losing updates", async () => {
    const host = await boot();
    const entries = Array.from({ length: 8 }, (_, index) =>
      entry("provider", `model-${index}`, `Model ${index}`),
    );

    await Promise.all(entries.map((value) => toggle(host, value)));
    let state = await stateOf(host);
    expect(state.starred.map(keyOf).sort()).toEqual(entries.map(keyOf).sort());
    expect(await host.kv.get("starred-v2")).toEqual(state);

    await Promise.all([
      ...entries.map((value, index) =>
        edit(host, { type: "alias", key: keyOf(value), alias: `A${index}` }),
      ),
      edit(host, { type: "groupCreate", name: "Bulk" }),
    ]);
    state = await stateOf(host);
    expect(state.starred.map((value) => value.alias).sort()).toEqual(
      entries.map((_, index) => `A${index}`).sort(),
    );
    expect(state.groups.map((group) => group.name)).toEqual(["Bulk"]);
    expect(await host.kv.get("starred-v2")).toEqual(state);
  });

  test("quotas RPC is registered and fails safe when the host call is unavailable", async () => {
    const host = await boot();
    expect(await call(host, "quotas", {})).toEqual({});
    expect(host.usageCalls).toHaveLength(1);
    expect(host.usageCalls[0]).toMatchObject({
      pluginId: "usage-tracker",
      method: "getQuotas",
      input: {},
    });
  });

  test("quotas RPC returns the validated usage-tracker quota map", async () => {
    const usageResponse = {
      codex: { remaining: 73.5, detail: "Осталось 73,5%. Окно 5h, сброс через час.", stale: false },
      "acp-grok": { remaining: 40, detail: "Старый снимок", stale: true },
    };
    const host = await boot({}, usageResponse);

    const quotas = await call<Record<string, { remaining: number; detail: string; stale: boolean }>>(
      host,
      "quotas",
      {},
    );
    expect(quotas).toEqual(usageResponse);
    expect(host.usageCalls).toHaveLength(1);
    expect(host.usageCalls[0]).toMatchObject({
      pluginId: "usage-tracker",
      method: "getQuotas",
      input: {},
    });
  });
});
