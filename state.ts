// Pure state helpers for starred entries and menu groups. No SDK or storage
// imports here: server.ts persists the returned values and RPC output is
// validated against the shared contract.
import {
  starredEntryKey,
  type StarredEdit,
  type StarredEntry,
  type StarredGroup,
  type StarredState,
} from "./contract";

const emptyState = (): StarredState => ({ starred: [], groups: [] });

function sanitizeEntry(raw: unknown): StarredEntry | null {
  if (!raw || typeof raw !== "object") return null;
  const value = raw as Record<string, unknown>;
  if (
    typeof value.providerId !== "string" ||
    typeof value.model !== "string" ||
    typeof value.displayName !== "string" ||
    value.providerId.length === 0 ||
    value.model.length === 0 ||
    value.displayName.length === 0
  ) {
    return null;
  }
  const entry: StarredEntry = {
    providerId: value.providerId,
    model: value.model,
    displayName: value.displayName,
  };
  if (typeof value.alias === "string" && value.alias.length > 0) entry.alias = value.alias;
  if (typeof value.groupId === "string" && value.groupId.length > 0) entry.groupId = value.groupId;
  if (typeof value.reasoningLevel === "string" && value.reasoningLevel.length > 0) {
    entry.reasoningLevel = value.reasoningLevel;
  }
  return entry;
}

function sanitizeGroup(raw: unknown): StarredGroup | null {
  if (!raw || typeof raw !== "object") return null;
  const value = raw as Record<string, unknown>;
  if (
    typeof value.id !== "string" ||
    value.id.length === 0 ||
    typeof value.name !== "string" ||
    value.name.length === 0 ||
    typeof value.collapsed !== "boolean"
  ) {
    return null;
  }
  return { id: value.id, name: value.name, collapsed: value.collapsed };
}

/**
 * Accepts both the legacy bare `StarredEntry[]` and the current
 * `{ starred, groups }` shape, dropping rows that would violate the RPC
 * output contract instead of breaking the popup.
 */
export function normalizeStarredState(raw: unknown): StarredState {
  if (Array.isArray(raw)) {
    const starred = raw
      .map(sanitizeEntry)
      .filter((entry): entry is StarredEntry => entry !== null);
    return { starred, groups: [] };
  }
  if (!raw || typeof raw !== "object") return emptyState();

  const value = raw as Record<string, unknown>;
  const groups: StarredGroup[] = [];
  const seenGroups = new Set<string>();
  if (Array.isArray(value.groups)) {
    for (const rawGroup of value.groups) {
      const group = sanitizeGroup(rawGroup);
      if (!group || seenGroups.has(group.id)) continue;
      seenGroups.add(group.id);
      groups.push(group);
    }
  }

  const starred: StarredEntry[] = [];
  if (Array.isArray(value.starred)) {
    for (const rawEntry of value.starred) {
      const entry = sanitizeEntry(rawEntry);
      if (!entry) continue;
      if (entry.groupId && !seenGroups.has(entry.groupId)) delete entry.groupId;
      starred.push(entry);
    }
  }
  return { starred, groups };
}

export function applyToggle(state: StarredState, input: StarredEntry): StarredState {
  const key = starredEntryKey(input.providerId, input.model);
  const index = state.starred.findIndex(
    (entry) => starredEntryKey(entry.providerId, entry.model) === key,
  );
  if (index >= 0) {
    return {
      ...state,
      starred: state.starred.filter((_, position) => position !== index),
    };
  }

  const entry = sanitizeEntry(input);
  if (!entry) return state;
  if (entry.groupId && !state.groups.some((group) => group.id === entry.groupId)) {
    delete entry.groupId;
  }
  return { ...state, starred: [...state.starred, entry] };
}

function replaceEntry(state: StarredState, index: number, entry: StarredEntry): StarredState {
  const starred = state.starred.slice();
  starred[index] = entry;
  return { ...state, starred };
}

function newGroupId(groups: readonly StarredGroup[]): string {
  const used = new Set(groups.map((group) => group.id));
  let id: string;
  do {
    const uuid = globalThis.crypto?.randomUUID?.();
    id = `g-${uuid ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`}`;
  } while (used.has(id));
  return id;
}

export function applyEdit(state: StarredState, change: StarredEdit): StarredState {
  switch (change.type) {
    case "alias": {
      const index = state.starred.findIndex(
        (entry) => starredEntryKey(entry.providerId, entry.model) === change.key,
      );
      if (index < 0) return state;
      const entry: StarredEntry = { ...state.starred[index]! };
      const alias = change.alias.trim();
      if (alias.length > 0) entry.alias = alias;
      else delete entry.alias;
      return replaceEntry(state, index, entry);
    }

    case "move": {
      const index = state.starred.findIndex(
        (entry) => starredEntryKey(entry.providerId, entry.model) === change.key,
      );
      if (index < 0) return state;
      if (change.groupId !== null && !state.groups.some((group) => group.id === change.groupId)) {
        return state;
      }

      const entry: StarredEntry = { ...state.starred[index]! };
      if (change.groupId === null) delete entry.groupId;
      else entry.groupId = change.groupId;

      const rest = state.starred.filter((_, position) => position !== index);
      let insertAt = rest.length;
      if (change.before !== null) {
        const beforeIndex = rest.findIndex(
          (item) => starredEntryKey(item.providerId, item.model) === change.before,
        );
        if (beforeIndex >= 0) insertAt = beforeIndex;
      }
      const starred = [...rest.slice(0, insertAt), entry, ...rest.slice(insertAt)];
      return { ...state, starred };
    }

    case "groupCreate": {
      const name = change.name.trim();
      if (name.length === 0) return state;
      const group: StarredGroup = {
        id: newGroupId(state.groups),
        name,
        collapsed: false,
      };
      return { ...state, groups: [...state.groups, group] };
    }

    case "groupRename": {
      const name = change.name.trim();
      if (name.length === 0) return state;
      if (!state.groups.some((group) => group.id === change.id)) return state;
      return {
        ...state,
        groups: state.groups.map((group) =>
          group.id === change.id ? { ...group, name } : group,
        ),
      };
    }

    case "groupDelete": {
      if (!state.groups.some((group) => group.id === change.id)) return state;
      const groups = state.groups.filter((group) => group.id !== change.id);
      const starred = state.starred.map((entry) => {
        if (entry.groupId !== change.id) return entry;
        const next: StarredEntry = { ...entry };
        delete next.groupId;
        return next;
      });
      return { starred, groups };
    }

    case "groupToggle": {
      if (!state.groups.some((group) => group.id === change.id)) return state;
      return {
        ...state,
        groups: state.groups.map((group) =>
          group.id === change.id ? { ...group, collapsed: !group.collapsed } : group,
        ),
      };
    }

    case "groupMove": {
      if (change.before === change.id) return state;
      const moving = state.groups.find((group) => group.id === change.id);
      if (!moving) return state;
      const rest = state.groups.filter((group) => group.id !== change.id);
      let insertAt = rest.length;
      if (change.before !== null) {
        const beforeIndex = rest.findIndex((group) => group.id === change.before);
        if (beforeIndex >= 0) insertAt = beforeIndex;
      }
      const groups = [...rest.slice(0, insertAt), moving, ...rest.slice(insertAt)];
      return { ...state, groups };
    }

    case "reasoning": {
      const index = state.starred.findIndex(
        (entry) => starredEntryKey(entry.providerId, entry.model) === change.key,
      );
      if (index < 0) return state;
      const entry: StarredEntry = { ...state.starred[index]! };
      const level = change.reasoningLevel.trim();
      if (level.length > 0) entry.reasoningLevel = level;
      else delete entry.reasoningLevel;
      return replaceEntry(state, index, entry);
    }
  }
}
