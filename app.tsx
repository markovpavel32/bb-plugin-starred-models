// Starred Models: frontend bridge.
//
// Connects the plugin's RPC state, provider catalog labels, quota snapshots,
// and live composers to the native model picker enhancer in `native-menu.ts`,
// without adding any extra buttons or duplicate popups to the composer bar.
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  definePluginApp,
  experimental_useProviders,
  experimental_useRpcQuery,
  useComposers,
  useRpc,
  type PluginComposerApi,
} from "@get-bb/plugin-sdk/app";
import {
  rpcContract,
  starredEntryKey,
  type QuotaMap,
  type StarredEdit,
  type StarredEntry,
  type StarredState,
} from "./contract";
import {
  createReasoningTracker,
  persistManualReasoning,
  selectStarred,
} from "./reasoning";
import { mountNativeModelMenu, updateNativeMenuBridge } from "./native-menu";
import "./app.css";

const QUOTA_POLL_MS = 60_000;

function StarredModelsBridge() {
  const starredQuery = experimental_useRpcQuery({
    contract: rpcContract,
    method: "state",
    input: {},
  });
  const rpc = useRpc<typeof rpcContract>();
  const providersState = experimental_useProviders();
  const composers = useComposers();

  const [state, setState] = useState<StarredState>({ starred: [], groups: [] });
  const [quotas, setQuotas] = useState<QuotaMap>(() => ({} as QuotaMap));
  const [tracker] = useState(() => createReasoningTracker());

  useEffect(() => {
    if (starredQuery.data) {
      setState(starredQuery.data);
    }
  }, [starredQuery.data]);

  // Quotas are a best-effort side channel: never block state, edits, or the
  // composer bridge, and retry silently on the next minute tick.
  useEffect(() => {
    let active = true;
    let inFlight = false;

    const poll = async () => {
      if (inFlight) return;
      inFlight = true;
      try {
        const next = await rpc.call("quotas", {});
        if (active) setQuotas(next);
      } catch (error) {
        if (active) console.warn("[plugin:starred-models] quotas failed", error);
      } finally {
        inFlight = false;
      }
    };

    void poll();
    const timer = setInterval(() => {
      void poll();
    }, QUOTA_POLL_MS);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [rpc]);

  const providerLabels = useMemo(() => {
    const map = new Map<string, string>();
    for (const provider of providersState.providers) {
      map.set(provider.id, provider.displayName);
    }
    return map;
  }, [providersState.providers]);

  const toggleStar = useCallback(
    async (entry: StarredEntry) => {
      const next = await rpc.call("toggle", entry);
      setState(next);
    },
    [rpc],
  );

  const edit = useCallback(
    async (change: StarredEdit) => {
      const next = await rpc.call("edit", change);
      setState(next);
    },
    [rpc],
  );

  // Picking a starred entry applies its model and saved reasoning level.
  const select = useCallback(
    (composer: PluginComposerApi, entry: StarredEntry) =>
      selectStarred(tracker, composer, entry),
    [tracker],
  );

  // Manual reasoning changes on the same composer/model become reasoning edits.
  useEffect(() => {
    const observations = composers.map((composer) => ({
      key: composer.key,
      selection: composer.selection,
    }));
    const starredKeys = new Set(
      state.starred.map((entry) => starredEntryKey(entry.providerId, entry.model)),
    );
    persistManualReasoning(tracker, observations, (key) => starredKeys.has(key), edit);
  }, [composers, edit, state.starred, tracker]);

  useEffect(() => {
    updateNativeMenuBridge({
      starred: state.starred,
      groups: state.groups,
      providerLabels,
      composers,
      toggleStar,
      edit,
      quotas,
      select,
    });
  }, [
    composers,
    edit,
    providerLabels,
    quotas,
    select,
    state.groups,
    state.starred,
    toggleStar,
  ]);

  return null;
}

export default definePluginApp((app) => {
  app.slots.experimental_appOverlay({
    id: "starred-models-bridge",
    component: StarredModelsBridge,
  });

  app.contentScripts.register({
    id: "starred-models-native-menu",
    mount: ({ signal }) => mountNativeModelMenu(signal),
  });
});
