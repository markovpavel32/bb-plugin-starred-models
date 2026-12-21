// Pure reasoning-change tracker for the app bridge. No React, SDK or DOM
// imports so the whole state machine can be tested in isolation.

export interface ReasoningSelection {
  providerId?: string;
  model?: string;
  reasoningLevel?: string;
}

export interface ComposerObservation {
  key: string;
  selection: ReasoningSelection | null | undefined;
}

export interface ReasoningEdit {
  type: "reasoning";
  key: string;
  reasoningLevel: string;
}

export interface ReasoningEntry {
  providerId: string;
  model: string;
  reasoningLevel?: string;
}

export interface ReasoningComposer {
  key: string;
  selection: ReasoningSelection | null;
  setSelection(selection: ReasoningSelection): Promise<ReasoningSelection>;
}

export interface ReasoningTracker {
  /** Mark a programmatic setSelection as pending and return its token. */
  beginApply(composerKey: string): number;
  /** Accept only the latest pending apply; stale tokens are ignored. */
  completeApply(
    composerKey: string,
    token: number,
    selection: ReasoningSelection | null | undefined,
  ): void;
  /** Clear a failed apply only when its token is still the latest one. */
  failApply(composerKey: string, token: number): void;
  /** Observe all composers and return manual reasoning edits to persist. */
  observe(
    composers: readonly ComposerObservation[],
    isStarred: (modelKey: string) => boolean,
  ): ReasoningEdit[];
}

interface SelectionSnapshot {
  providerId: string;
  model: string;
  reasoningLevel?: string;
}

interface ApplyingState {
  token: number;
  preApply?: SelectionSnapshot;
  seen: Set<string>;
}

interface PendingApplied {
  applied: SelectionSnapshot;
  preApply?: SelectionSnapshot;
}

function snapshotSignature(snapshot: SelectionSnapshot): string {
  return `${snapshot.providerId}\u0000${snapshot.model}\u0000${snapshot.reasoningLevel ?? ""}`;
}

function sameSnapshot(a: SelectionSnapshot, b: SelectionSnapshot): boolean {
  return snapshotSignature(a) === snapshotSignature(b);
}

function samePair(a: SelectionSnapshot, b: SelectionSnapshot): boolean {
  return a.providerId === b.providerId && a.model === b.model;
}

function snapshotOf(selection: ReasoningSelection | null | undefined): SelectionSnapshot | null {
  if (
    !selection ||
    typeof selection.providerId !== "string" ||
    selection.providerId.length === 0 ||
    typeof selection.model !== "string" ||
    selection.model.length === 0
  ) {
    return null;
  }
  const snapshot: SelectionSnapshot = {
    providerId: selection.providerId,
    model: selection.model,
  };
  if (typeof selection.reasoningLevel === "string" && selection.reasoningLevel.length > 0) {
    snapshot.reasoningLevel = selection.reasoningLevel;
  }
  return snapshot;
}

export function createReasoningTracker(): ReasoningTracker {
  const baselines = new Map<string, SelectionSnapshot>();
  const applying = new Map<string, ApplyingState>();
  const pendingApplied = new Map<string, PendingApplied>();
  let nextToken = 0;

  return {
    beginApply(composerKey) {
      const token = ++nextToken;
      pendingApplied.delete(composerKey);
      applying.set(composerKey, {
        token,
        preApply: baselines.get(composerKey),
        seen: new Set(),
      });
      return token;
    },

    completeApply(composerKey, token, selection) {
      const pending = applying.get(composerKey);
      if (!pending || pending.token !== token) return;
      applying.delete(composerKey);
      const applied = snapshotOf(selection);
      if (!applied) {
        pendingApplied.delete(composerKey);
        baselines.delete(composerKey);
        return;
      }
      baselines.set(composerKey, applied);
      const alreadyObserved = pending.seen.has(snapshotSignature(applied));
      const matchesPreApply = pending.preApply
        ? sameSnapshot(pending.preApply, applied)
        : false;
      if (alreadyObserved || matchesPreApply) {
        pendingApplied.delete(composerKey);
      } else {
        pendingApplied.set(composerKey, { applied, preApply: pending.preApply });
      }
    },

    failApply(composerKey, token) {
      const pending = applying.get(composerKey);
      if (!pending || pending.token !== token) return;
      applying.delete(composerKey);
      pendingApplied.delete(composerKey);
      // Re-baseline on the next observation instead of treating the failed
      // programmatic change as a manual reasoning edit.
      baselines.delete(composerKey);
    },

    observe(composers, isStarred) {
      const edits: ReasoningEdit[] = [];
      const present = new Set<string>();
      for (const composer of composers) present.add(composer.key);

      for (const key of [...baselines.keys()]) {
        if (!present.has(key)) baselines.delete(key);
      }
      for (const key of [...applying.keys()]) {
        if (!present.has(key)) applying.delete(key);
      }
      for (const key of [...pendingApplied.keys()]) {
        if (!present.has(key)) pendingApplied.delete(key);
      }

      for (const composer of composers) {
        const { key } = composer;
        const current = snapshotOf(composer.selection);
        if (!current) {
          // A null/cleared selection drops the baseline, so the next value is
          // treated as an initial observation rather than a manual change.
          baselines.delete(key);
          pendingApplied.delete(key);
          continue;
        }

        const applyingState = applying.get(key);
        if (applyingState) {
          baselines.set(key, current);
          applyingState.seen.add(snapshotSignature(current));
          continue;
        }

        const guard = pendingApplied.get(key);
        if (guard) {
          if (sameSnapshot(current, guard.applied)) {
            pendingApplied.delete(key);
            baselines.set(key, current);
            continue;
          }
          if (samePair(current, guard.applied)) {
            // A delayed pre-apply snapshot for the same model is not a manual
            // choice: stay protected until the applied selection is observed.
            if (!guard.preApply || sameSnapshot(current, guard.preApply)) continue;
          }
          // Any other selection is a new choice: drop the protection.
          pendingApplied.delete(key);
        }

        const previous = baselines.get(key);
        baselines.set(key, current);
        if (!previous) continue;
        if (previous.providerId !== current.providerId || previous.model !== current.model) {
          continue;
        }
        if (previous.reasoningLevel === current.reasoningLevel) continue;
        // Initial hydration often goes from no level to the default level;
        // that is not a user choice.
        if (previous.reasoningLevel === undefined) continue;

        const level = current.reasoningLevel;
        if (!level) continue;
        const modelKey = `${current.providerId}::${current.model}`;
        if (!isStarred(modelKey)) continue;
        edits.push({ type: "reasoning", key: modelKey, reasoningLevel: level });
      }

      return edits;
    },
  };
}

export async function selectStarred(
  tracker: ReasoningTracker,
  composer: ReasoningComposer,
  entry: ReasoningEntry,
): Promise<void> {
  const token = tracker.beginApply(composer.key);
  const request: ReasoningSelection = {
    providerId: entry.providerId,
    model: entry.model,
  };
  if (entry.reasoningLevel) request.reasoningLevel = entry.reasoningLevel;

  try {
    const result = await composer.setSelection(request);
    const applied = result.providerId && result.model ? result : composer.selection;
    tracker.completeApply(composer.key, token, applied);
  } catch (error) {
    tracker.failApply(composer.key, token);
    throw error;
  }
}

export function persistManualReasoning(
  tracker: ReasoningTracker,
  composers: readonly ComposerObservation[],
  isStarred: (modelKey: string) => boolean,
  edit: (change: ReasoningEdit) => Promise<void>,
): void {
  for (const change of tracker.observe(composers, isStarred)) {
    void edit(change).catch((error) => {
      console.warn("[plugin:starred-models] reasoning edit failed", error);
    });
  }
}
