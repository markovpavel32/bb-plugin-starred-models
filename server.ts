// Starred Models: backend.
//
// The whole server is one state row. It lives in the plugin's namespaced KV so
// it survives bb upgrades, reloads and the app closing mid-popup. The current
// shape is stored under `starred-v2`; the pre-groups bare array under
// `starred` is read only when `starred-v2` is absent and is never modified, so
// rolling back to the previous plugin version stays safe.
//
// All state reads and writes are serialized through one queue so concurrent
// edits cannot lose each other's changes.
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { rpcContract, type StarredState } from "./contract";
import { readQuotas } from "./quotas";
import { applyEdit, applyToggle, normalizeStarredState } from "./state";

const STORAGE_KEY = "starred-v2";
const LEGACY_STORAGE_KEY = "starred";

export default async function plugin(bb: BbPluginApi) {
  let queue: Promise<unknown> = Promise.resolve();
  function enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = queue.then(task, task);
    queue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  async function readState(): Promise<StarredState> {
    const stored = await bb.storage.kv.get<unknown>(STORAGE_KEY);
    if (stored === undefined || stored === null) {
      const legacy = await bb.storage.kv.get<unknown>(LEGACY_STORAGE_KEY);
      if (!Array.isArray(legacy)) return { starred: [], groups: [] };
      const migrated = normalizeStarredState(legacy);
      // Migrate forward only: old `starred` stays untouched for rollback.
      await bb.storage.kv.set(STORAGE_KEY, migrated);
      return migrated;
    }
    return normalizeStarredState(stored);
  }

  async function persist(next: StarredState): Promise<StarredState> {
    await bb.storage.kv.set(STORAGE_KEY, next);
    // The chip and every open popup read the same state; a write makes them
    // re-read instead of guessing what changed.
    bb.rpc.experimental_invalidateAll();
    return next;
  }

  bb.rpc.register(rpcContract, {
    state: () => enqueue(() => readState()),

    toggle: (entry) =>
      enqueue(async () => {
        const state = await readState();
        const next = applyToggle(state, entry);
        return persist(next);
      }),

    edit: (change) =>
      enqueue(async () => {
        const state = await readState();
        const next = applyEdit(state, change);
        if (next === state) return state;
        return persist(next);
      }),

    quotas: () => readQuotas(bb),
  });

  bb.log.info("loaded");
}
