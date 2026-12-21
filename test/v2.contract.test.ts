// Runtime contract checks for starred-models v2: the shared wire schemas must
// accept every v2 edit variant while keeping the old entry shape intact.
import { describe, expect, test } from "bun:test";
import {
  rpcContract,
  starredEditSchema,
  starredEntryKey,
  starredEntrySchema,
  starredGroupSchema,
  starredStateSchema,
  type StarredEdit,
} from "../contract";

const baseEntry = {
  providerId: "openai-codex",
  model: "gpt-6-sol",
  displayName: "GPT-6 Sol",
};

describe("starred v2 contract", () => {
  test("entry keeps the previous fields and accepts optional menu metadata", () => {
    expect(starredEntrySchema.parse(baseEntry)).toEqual(baseEntry);
    expect(
      starredEntrySchema.parse({
        ...baseEntry,
        alias: "Sol",
        groupId: "g-1",
        reasoningLevel: "high",
      }),
    ).toEqual({
      ...baseEntry,
      alias: "Sol",
      groupId: "g-1",
      reasoningLevel: "high",
    });

    expect(starredEntrySchema.safeParse({ ...baseEntry, providerId: "" }).success).toBe(false);
    expect(starredEntrySchema.safeParse({ ...baseEntry, model: "" }).success).toBe(false);
    expect(starredEntrySchema.safeParse({ ...baseEntry, displayName: "" }).success).toBe(false);
    expect(starredEntrySchema.safeParse({ ...baseEntry, alias: 3 }).success).toBe(false);
  });

  test("group and state schemas match the v2 wire shape", () => {
    const group = { id: "g-1", name: "Work", collapsed: false };
    expect(starredGroupSchema.parse(group)).toEqual(group);
    expect(starredGroupSchema.safeParse({ id: "g-1", name: "Work" }).success).toBe(false);
    expect(
      starredGroupSchema.safeParse({ id: "g-1", name: "Work", collapsed: "no" }).success,
    ).toBe(false);

    expect(
      starredStateSchema.parse({ starred: [baseEntry], groups: [group] }),
    ).toEqual({ starred: [baseEntry], groups: [group] });
    expect(starredStateSchema.safeParse({ starred: [baseEntry] }).success).toBe(false);
  });

  test("every StarredEdit variant parses and unknown/incomplete edits fail", () => {
    const edits: StarredEdit[] = [
      { type: "alias", key: "openai-codex::gpt-6-sol", alias: "Sol" },
      {
        type: "move",
        key: "openai-codex::gpt-6-sol",
        groupId: "g-1",
        before: "openai-codex::gpt-5-6-luna",
      },
      { type: "move", key: "openai-codex::gpt-6-sol", groupId: null, before: null },
      { type: "groupCreate", name: "Work" },
      { type: "groupRename", id: "g-1", name: "Renamed" },
      { type: "groupDelete", id: "g-1" },
      { type: "groupToggle", id: "g-1" },
      { type: "groupMove", id: "g-1", before: null },
      { type: "reasoning", key: "openai-codex::gpt-6-sol", reasoningLevel: "high" },
    ];

    for (const edit of edits) {
      expect(starredEditSchema.parse(edit)).toEqual(edit);
    }

    expect(starredEditSchema.safeParse({ type: "alias", key: "k" }).success).toBe(false);
    expect(
      starredEditSchema.safeParse({ type: "move", key: "k", groupId: null }).success,
    ).toBe(false);
    expect(starredEditSchema.safeParse({ type: "groupMove", id: "g" }).success).toBe(false);
    expect(starredEditSchema.safeParse({ type: "unknown", id: "g" }).success).toBe(false);
  });

  test("model key stays providerId::model as used by native-menu.ts", () => {
    expect(starredEntryKey("openai-codex", "gpt-6-sol")).toBe("openai-codex::gpt-6-sol");
    expect(starredEntryKey("anthropic", "claude-sonnet-5-5")).toBe(
      "anthropic::claude-sonnet-5-5",
    );
  });

  test("RPC contract exposes state, toggle, edit and quotas", () => {
    for (const method of ["state", "toggle", "edit", "quotas"]) {
      expect(rpcContract).toHaveProperty(method);
    }
  });
});
