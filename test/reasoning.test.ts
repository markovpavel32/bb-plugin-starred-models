import { describe, expect, test } from "bun:test";
import {
  createReasoningTracker,
  persistManualReasoning,
  selectStarred,
  type ReasoningComposer,
  type ReasoningEdit,
  type ReasoningSelection,
} from "../reasoning";

const entry = { providerId: "openai-codex", model: "gpt-6-sol", displayName: "Sol" };
const selection = (reasoningLevel?: string): ReasoningSelection => ({
  providerId: entry.providerId,
  model: entry.model,
  ...(reasoningLevel !== undefined ? { reasoningLevel } : {}),
});

function mockComposer(initial: ReasoningSelection | null = null) {
  const mock = {
    key: "composer-1",
    selection: initial,
    requests: [] as ReasoningSelection[],
    result: null as ReasoningSelection | null,
    error: null as Error | null,
    async setSelection(next: ReasoningSelection): Promise<ReasoningSelection> {
      mock.requests.push(next);
      if (mock.error) throw mock.error;
      const applied = mock.result ?? next;
      mock.selection = applied;
      return applied;
    },
  } satisfies ReasoningComposer;
  return mock;
}

function collectEdits() {
  const edits: ReasoningEdit[] = [];
  const edit = async (change: ReasoningEdit) => {
    edits.push(change);
  };
  return { edits, edit };
}

describe("reasoning orchestration", () => {
  test("initial hydration and model switch do not persist reasoning", () => {
    const tracker = createReasoningTracker();
    const { edits, edit } = collectEdits();

    persistManualReasoning(tracker, [{ key: "c1", selection: selection() }], () => true, edit);
    persistManualReasoning(tracker, [{ key: "c1", selection: selection("high") }], () => true, edit);
    persistManualReasoning(
      tracker,
      [{ key: "c1", selection: { providerId: "anthropic", model: "m", reasoningLevel: "high" } }],
      () => true,
      edit,
    );
    expect(edits).toEqual([]);
  });

  test("selectStarred sends saved reasoning and baselines on reconciled result", async () => {
    const tracker = createReasoningTracker();
    const composer = mockComposer(selection("low"));
    tracker.observe([{ key: composer.key, selection: composer.selection }], () => true);

    composer.result = selection("medium");
    await selectStarred(tracker, composer, { ...entry, reasoningLevel: "high" });

    expect(composer.requests).toEqual([selection("high")]);
    expect(composer.selection).toEqual(selection("medium"));
    const { edits, edit } = collectEdits();
    persistManualReasoning(
      tracker,
      [{ key: composer.key, selection: composer.selection }],
      () => true,
      edit,
    );
    expect(edits).toEqual([]);
  });

  test("failApply clears baseline so the next selection is treated as initial", async () => {
    const tracker = createReasoningTracker();
    const composer = mockComposer(selection("low"));
    tracker.observe([{ key: composer.key, selection: composer.selection }], () => true);

    composer.error = new Error("composer gone");
    await expect(
      selectStarred(tracker, composer, { ...entry, reasoningLevel: "high" }),
    ).rejects.toThrow("composer gone");

    composer.error = null;
    composer.selection = selection("high");
    const { edits, edit } = collectEdits();
    persistManualReasoning(
      tracker,
      [{ key: composer.key, selection: composer.selection }],
      () => true,
      edit,
    );
    expect(edits).toEqual([]);
  });

  test("manual change persists once via edit and does not repeat", () => {
    const tracker = createReasoningTracker();
    const { edits, edit } = collectEdits();
    const composerKey = "composer-1";

    persistManualReasoning(
      tracker,
      [{ key: composerKey, selection: selection("low") }],
      () => true,
      edit,
    );
    persistManualReasoning(
      tracker,
      [{ key: composerKey, selection: selection("high") }],
      () => true,
      edit,
    );
    persistManualReasoning(
      tracker,
      [{ key: composerKey, selection: selection("high") }],
      () => true,
      edit,
    );

    expect(edits).toEqual([
      { type: "reasoning", key: "openai-codex::gpt-6-sol", reasoningLevel: "high" },
    ]);
  });

  test("non-starred model changes are not persisted", () => {
    const tracker = createReasoningTracker();
    const { edits, edit } = collectEdits();

    persistManualReasoning(
      tracker,
      [{ key: "c1", selection: selection("low") }],
      () => false,
      edit,
    );
    persistManualReasoning(
      tracker,
      [{ key: "c1", selection: selection("high") }],
      () => false,
      edit,
    );
    expect(edits).toEqual([]);
  });

  test("delayed pre-apply snapshot is ignored, then next manual change persists", async () => {
    const tracker = createReasoningTracker();
    const composer = mockComposer(selection("low"));
    tracker.observe([{ key: composer.key, selection: composer.selection }], () => true);

    composer.result = selection("medium");
    await selectStarred(tracker, composer, { ...entry, reasoningLevel: "high" });

    const { edits, edit } = collectEdits();
    persistManualReasoning(
      tracker,
      [{ key: composer.key, selection: selection("low") }],
      () => true,
      edit,
    );
    expect(edits).toEqual([]);

    persistManualReasoning(
      tracker,
      [{ key: composer.key, selection: selection("medium") }],
      () => true,
      edit,
    );
    expect(edits).toEqual([]);

    persistManualReasoning(
      tracker,
      [{ key: composer.key, selection: selection("high") }],
      () => true,
      edit,
    );
    expect(edits).toEqual([
      { type: "reasoning", key: "openai-codex::gpt-6-sol", reasoningLevel: "high" },
    ]);
  });

  test("stale apply tokens cannot overwrite a newer apply", () => {
    const tracker = createReasoningTracker();
    tracker.observe([{ key: "c1", selection: selection("low") }], () => true);

    const older = tracker.beginApply("c1");
    const newer = tracker.beginApply("c1");
    tracker.completeApply("c1", older, selection("low"));
    tracker.completeApply("c1", newer, selection("high"));

    const { edits, edit } = collectEdits();
    persistManualReasoning(tracker, [{ key: "c1", selection: selection("high") }], () => true, edit);
    expect(edits).toEqual([]);
  });

  test("null selection and disappeared composers clear baselines", () => {
    const tracker = createReasoningTracker();
    tracker.observe([{ key: "c1", selection: selection("low") }], () => true);
    tracker.observe([{ key: "c1", selection: null }], () => true);
    expect(tracker.observe([{ key: "c1", selection: selection("high") }], () => true)).toEqual([]);

    tracker.observe([{ key: "c1", selection: selection("low") }], () => true);
    tracker.observe([], () => true);
    expect(tracker.observe([{ key: "c1", selection: selection("high") }], () => true)).toEqual([]);
  });
});
