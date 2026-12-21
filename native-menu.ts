// Starred Models: native model picker enhancer.
//
// BB's model picker menu (`ModelReasoningMenu`) is host-owned, so plugins have
// no official slot inside it. This content script observes open model dialogs
// and safely enhances them in-place:
//   - adds a star toggle inside each native model row (appended to its right
//     icon wrapper so React reconciliation stays untouched);
//   - appends a pinned «Избранные» section at the end of the scrollable list
//     and places it visually at the very top via CSS (`order: -1`) without ever
//     moving or reparenting React-owned DOM nodes.
import type { PluginComposerApi } from "@get-bb/plugin-sdk/app";
import type { StarredEdit, StarredEntry, StarredGroup } from "./contract";
import { quotaFor, type QuotaMap } from "./quotas";
import { MenuActions, iconButton } from "./menu-actions";

export interface NativeMenuBridgeState {
  starred: readonly StarredEntry[];
  groups?: readonly StarredGroup[];
  edit?: (change: StarredEdit) => Promise<void>;
  quotas?: QuotaMap;
  select?: (composer: PluginComposerApi, entry: StarredEntry) => Promise<void>;
  providerLabels: ReadonlyMap<string, string>;
  composers: readonly PluginComposerApi[];
  toggleStar: ((entry: StarredEntry) => Promise<void>) | null;
}

interface ModelMenuProps {
  providerId: string;
  providerLabel: string;
  modelValue: string;
  isPreviewing: boolean;
  onModelSelect: (model: string) => void;
}

interface ModelOptionInfo {
  model: string;
  displayName: string;
  qualifier?: string;
  selected: boolean;
}

interface RowStarMeta {
  providerId: string;
  model: string;
  displayName: string;
  isStarred: boolean;
}

interface ReactFiberLike {
  key: string | null;
  return: ReactFiberLike | null;
  memoizedProps: Record<string, unknown> | null | undefined;
}

const SVG_NS = "http://www.w3.org/2000/svg";
const STAR_PATH =
  "m12 3.6 2.6 5.3 5.9.9-4.3 4.1 1 5.8-5.2-2.7-5.2 2.7 1-5.8-4.3-4.1 5.9-.9Z";
const CHECK_PATH = "M5 14L8.5 17.5L19 6.5";

// Host-owned DOM contract of BB's model picker, checked against the live
// renderer: the main picker is a `[role="dialog"]` mounted inside a
// `[data-radix-popper-content-wrapper]` portal, the "More models" submenu is
// another radix popper wrapper, and some builds wrap the list in a
// `[data-bb-portaled-overlay]` container. A mutation that cannot reach one of
// these cannot change the picker.
const MENU_SCOPE_SELECTOR = [
  '[role="dialog"]',
  "[data-radix-popper-content-wrapper]",
  "[data-bb-portaled-overlay] div.overflow-y-auto.overscroll-contain",
].join(", ");

let bridgeState: NativeMenuBridgeState = {
  starred: [],
  providerLabels: new Map(),
  composers: [],
  toggleStar: null,
};

const bridgeListeners = new Set<() => void>();
const rowStarMeta = new WeakMap<HTMLElement, RowStarMeta>();

export function updateNativeMenuBridge(next: NativeMenuBridgeState): void {
  bridgeState = next;
  for (const listener of bridgeListeners) {
    listener();
  }
}

function modelKey(providerId: string, model: string): string {
  return `${providerId}::${model}`;
}

function getReactFiber(el: Element): ReactFiberLike | null {
  const keys = Object.keys(el);
  for (const key of keys) {
    if (key.startsWith("__reactFiber$")) {
      const value = (el as unknown as Record<string, unknown>)[key];
      if (value && typeof value === "object") {
        return value as ReactFiberLike;
      }
    }
  }
  return null;
}

function findModelMenuProps(el: Element): ModelMenuProps | null {
  let fiber = getReactFiber(el);
  for (let hop = 0; hop < 14 && fiber; hop += 1) {
    const props = fiber.memoizedProps;
    if (
      props &&
      typeof props.providerId === "string" &&
      typeof props.onModelSelect === "function" &&
      Array.isArray(props.navRows)
    ) {
      return {
        providerId: props.providerId,
        providerLabel:
          typeof props.providerLabel === "string" ? props.providerLabel : props.providerId,
        modelValue: typeof props.modelValue === "string" ? props.modelValue : "",
        isPreviewing: Boolean(props.isPreviewing),
        onModelSelect: props.onModelSelect as (model: string) => void,
      };
    }
    fiber = fiber.return;
  }
  return null;
}

function readModelOptionFromButton(btn: HTMLButtonElement): ModelOptionInfo | null {
  if (!btn.querySelector('svg[data-icon="Check"]')) {
    return null;
  }
  let fiber = getReactFiber(btn);
  for (let hop = 0; hop < 4 && fiber; hop += 1) {
    const props = fiber.memoizedProps;
    if (
      typeof fiber.key === "string" &&
      fiber.key.length > 0 &&
      props &&
      typeof props.label === "string" &&
      typeof props.onClick === "function"
    ) {
      return {
        model: fiber.key,
        displayName: props.label,
        qualifier: typeof props.qualifier === "string" ? props.qualifier : undefined,
        selected: Boolean(props.selected),
      };
    }
    fiber = fiber.return;
  }
  return null;
}

function createStarSvg(filled: boolean): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("class", filled ? "sm-native-star is-on" : "sm-native-star");
  svg.setAttribute("fill", filled ? "currentColor" : "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.7");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");

  const path = document.createElementNS(SVG_NS, "path");
  path.setAttribute("d", STAR_PATH);
  svg.appendChild(path);
  return svg;
}

function createCheckSvg(visible: boolean): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.6");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("class", visible ? "sm-native-check-icon is-on" : "sm-native-check-icon");

  const path = document.createElementNS(SVG_NS, "path");
  path.setAttribute("d", CHECK_PATH);
  svg.appendChild(path);
  return svg;
}

function updateStarElement(el: HTMLElement, isStarred: boolean, label: string): void {
  const nextAttr = isStarred ? "true" : "false";
  if (
    el.getAttribute("data-starred") === nextAttr &&
    el.getAttribute("aria-label") === label
  ) {
    return;
  }
  el.setAttribute("data-starred", nextAttr);
  el.setAttribute("aria-pressed", nextAttr);
  el.setAttribute("aria-label", label);
  el.setAttribute("title", label);
  el.replaceChildren(createStarSvg(isStarred));
}

function isInsideOurUi(node: Node | null): boolean {
  const el = node instanceof Element ? node : node?.parentElement ?? null;
  if (!el) return false;
  return Boolean(el.closest("[data-sm-starred-section], [data-sm-row-star]"));
}

/**
 * Ancestor-only check: is this node itself inside (or the root of) an open menu?
 * Used for `MutationRecord.target`, which is usually a huge container (the
 * transcript host) — walking descendants of it per record is the hot path.
 */
function isInsideMenuScope(node: Node | null): boolean {
  const el = node instanceof Element ? node : node?.parentElement ?? null;
  return el ? el.closest(MENU_SCOPE_SELECTOR) !== null : false;
}

/**
 * Added/removed nodes are the only place a descendant scan is justified: a
 * portal is mounted or unmounted as one subtree, so the node that carries it is
 * rarely the selector root itself.
 */
function touchesMenu(node: Node | null): boolean {
  if (!(node instanceof Element)) return false;
  if (node.closest(MENU_SCOPE_SELECTOR)) return true;
  // Leaf nodes (streaming text, badges) can never hold a portal, so skip the
  // scan — they are the bulk of chat churn.
  return node.firstElementChild !== null && node.querySelector(MENU_SCOPE_SELECTOR) !== null;
}

/**
 * The observer watches `<body>` as a whole, so it also sees every chat render:
 * a streaming transcript appends and replaces nodes every frame. Re-syncing the
 * picker for those mutations is pure waste — it cannot change any menu. A
 * record is worth a sync only when it reaches an open menu or mounts one, and
 * never when the change is just this plugin writing its own stars/section into
 * a host row (that would otherwise re-arm the observer on each sync).
 */
export function isMenuRelevantMutation(mutation: MutationRecord): boolean {
  if (isInsideOurUi(mutation.target)) return false;

  const touched = [...mutation.addedNodes, ...mutation.removedNodes];
  if (touched.length > 0 && touched.every(isInsideOurUi)) return false;

  // Target: ancestors only (see isInsideMenuScope).
  if (isInsideMenuScope(mutation.target)) return true;
  return touched.some((node) => !isInsideOurUi(node) && touchesMenu(node));
}

function closeOpenDialog(listbox: Element): void {
  const dialog = listbox.closest('[role="dialog"]');
  const target: EventTarget = dialog ?? document;
  target.dispatchEvent(
    new KeyboardEvent("keydown", {
      key: "Escape",
      code: "Escape",
      bubbles: true,
      cancelable: true,
    }),
  );

  queueMicrotask(() => {
    const stillOpen = dialog ? dialog.isConnected : false;
    if (!stillOpen) return;
    const expanded = document.querySelector<HTMLButtonElement>(
      '[data-app-composer] button[aria-expanded="true"]',
    );
    expanded?.click();
  });
}

export function mountNativeModelMenu(signal: AbortSignal): void {
  let lastInteractedComposerEl: HTMLElement | null = null;
  let lastActiveMenuProps: ModelMenuProps | null = null;
  let rafId = 0;
  const actions = new MenuActions(() => scheduleSync(), (change) => bridgeState.edit?.(change));
  const signatures = new WeakMap<HTMLElement, string>();

  const resolveActiveComposer = (menuProps: ModelMenuProps): PluginComposerApi | null => {
    const { composers } = bridgeState;
    if (composers.length === 0) return null;
    if (composers.length === 1) return composers[0];

    const expandedTrigger = document.querySelector<HTMLElement>(
      '[data-app-composer] button[aria-expanded="true"]',
    );
    const activeComposerEl =
      expandedTrigger?.closest<HTMLElement>("[data-app-composer]") ?? lastInteractedComposerEl;

    if (activeComposerEl) {
      const scopeKind = activeComposerEl.querySelector("[data-follow-up-composer]")
        ? "thread"
        : "new-thread";
      const scoped = composers.filter((c) => c.scope.kind === scopeKind);
      if (scoped.length === 1) return scoped[0];
      if (scoped.length > 1) {
        const matched = scoped.find(
          (c) =>
            c.selection?.providerId === menuProps.providerId &&
            c.selection?.model === menuProps.modelValue,
        );
        return matched ?? scoped[0];
      }
    }

    const bySelection = composers.find(
      (c) =>
        c.selection?.providerId === menuProps.providerId &&
        c.selection?.model === menuProps.modelValue,
    );
    return bySelection ?? composers[0];
  };

  const enhanceModelButton = (btn: HTMLButtonElement, providerId: string, starredSet: Set<string>) => {
    const opt = readModelOptionFromButton(btn);
    if (!opt) return;
    const checkIcon = btn.querySelector('svg[data-icon="Check"]');
    const iconWrapper = checkIcon?.parentElement;
    if (!iconWrapper) return;

    const isStarred = starredSet.has(modelKey(providerId, opt.model));
    const label = isStarred ? "Убрать из избранного" : "Добавить в избранное";

    let starBtn = iconWrapper.querySelector<HTMLSpanElement>(':scope > [data-sm-row-star="true"]');
    if (!starBtn) {
      starBtn = document.createElement("span");
      starBtn.setAttribute("role", "button");
      starBtn.setAttribute("tabindex", "-1");
      starBtn.setAttribute("data-sm-row-star", "true");
      starBtn.className = "sm-native-row-star";

      const stopOnly = (event: Event) => {
        event.preventDefault();
        event.stopPropagation();
      };
      starBtn.addEventListener("pointerdown", stopOnly);
      starBtn.addEventListener("mousedown", stopOnly);
      starBtn.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        const meta = rowStarMeta.get(starBtn!);
        if (!meta || !bridgeState.toggleStar) return;
        void bridgeState.toggleStar({
          providerId: meta.providerId,
          model: meta.model,
          displayName: meta.displayName,
        });
      });

      iconWrapper.appendChild(starBtn);
    }

    rowStarMeta.set(starBtn, {
      providerId,
      model: opt.model,
      displayName: opt.displayName,
      isStarred,
    });
    updateStarElement(starBtn, isStarred, label);
  };

  const syncStarredSection = (
    listbox: HTMLElement,
    menuProps: ModelMenuProps,
  ) => {
    const dialog = listbox.closest('[role="dialog"]');
    const searchInput = dialog?.querySelector<HTMLInputElement>('input[aria-label="Search models"]');
    const query = searchInput?.value.trim().toLowerCase() ?? "";

    const activeComposer = resolveActiveComposer(menuProps);
    const activeSel = activeComposer?.selection ?? null;

    const { groups = [], quotas = {}, edit, providerLabels } = bridgeState;
    const matching = bridgeState.starred.filter((entry) => {
      if (!query) return true;
      const pLabel = (bridgeState.providerLabels.get(entry.providerId) ?? entry.providerId).toLowerCase();
      return (
        entry.alias?.toLowerCase().includes(query) ||
        entry.displayName.toLowerCase().includes(query) ||
        entry.model.toLowerCase().includes(query) ||
        pLabel.includes(query)
      );
    });

    const existingSection = listbox.querySelector<HTMLDivElement>(
      ':scope > [data-sm-starred-section="true"]',
    );

    if (existingSection && actions.busy(existingSection)) return;
    if (!matching.length && (query || !groups.length)) {
      existingSection?.remove();
      return;
    }

    const section = existingSection ?? document.createElement("div");
    if (!existingSection) {
      section.setAttribute("data-sm-starred-section", "true");
      section.className = "sm-native-section";
      // Keep BB's typeahead and Enter handler out of our controls.
      section.addEventListener("keydown", (event) => {
        if (event.key !== "Escape") event.stopPropagation();
      });
      section.addEventListener("click", (event) => event.stopPropagation());
      listbox.appendChild(section);
    }

    const rows = matching.map((entry) => ({
      entry,
      label: providerLabels.get(entry.providerId) ?? entry.providerId,
      quota: quotaFor(entry, quotas),
    }));
    const sig = JSON.stringify({
      rows,
      groups,
      searching: Boolean(query),
      editable: Boolean(edit),
      reasoning: activeSel?.reasoningLevel,
      providerId: menuProps.providerId,
      modelValue: menuProps.modelValue,
      isPreviewing: menuProps.isPreviewing,
      selProvider: activeSel?.providerId ?? null,
      selModel: activeSel?.model ?? null,
    });
    if (signatures.get(section) === sig) return;
    signatures.set(section, sig);

    const fragment = document.createDocumentFragment();

    const header = document.createElement("div");
    header.className = "sm-native-header";
    const caption = document.createElement("span");
    caption.textContent = "Избранные";
    header.append(caption);
    const count = document.createElement("span");
    count.className = "sm-native-count";
    count.textContent = String(matching.length);
    header.appendChild(count);
    if (edit) {
      const add = iconButton("add", "Создать группу");
      add.onclick = () => actions.create(header, add);
      header.append(add);
    }
    fragment.appendChild(header);

    // Empty and collapsed groups remain valid drop targets. Search reveals
    // matches temporarily, without persisting an expansion.
    const buckets = new Map<string, typeof rows>();
    for (const group of groups) buckets.set(group.id, []);
    const loose: typeof rows = [];
    for (const row of rows) (buckets.get(row.entry.groupId ?? "") ?? loose).push(row);

    const addRow = (parent: HTMLElement, { entry, label: pLabel, quota }: typeof rows[number]) => {
      const key = modelKey(entry.providerId, entry.model);
      const isCurrent = activeSel
        ? activeSel.providerId === entry.providerId && activeSel.model === entry.model
        : !menuProps.isPreviewing &&
          menuProps.providerId === entry.providerId &&
          menuProps.modelValue === entry.model;

      const row = document.createElement("div");
      row.className = "sm-native-item";
      row.dataset.smKey = key;
      row.setAttribute("data-current", isCurrent ? "true" : "false");

      const pickBtn = document.createElement("button");
      pickBtn.type = "button";
      pickBtn.className = "sm-native-pick";

      const titleSpan = document.createElement("span");
      titleSpan.className = "sm-native-name";
      const name = document.createElement("span");
      name.className = "sm-native-label";
      name.textContent = entry.alias || entry.displayName;
      titleSpan.append(name);
      const details = [entry.displayName, pLabel];
      if (entry.alias && entry.alias !== entry.displayName) details.unshift(entry.alias);
      if (entry.reasoningLevel) details.push(`Reasoning · ${entry.reasoningLevel}`);

      const badge = document.createElement("span");
      badge.className = "sm-native-badge";
      badge.textContent = pLabel;
      const meta = document.createElement("span");
      meta.className = "sm-native-meta";
      meta.append(badge);
      if (entry.reasoningLevel) {
        const level = document.createElement("span");
        level.className = "sm-native-level";
        level.textContent = entry.reasoningLevel;
        meta.append(level);
      }
      if (quota) {
        const remaining = document.createElement("span");
        remaining.className = "sm-native-quota";
        remaining.dataset.stale = String(quota.stale);
        remaining.textContent = `${quota.stale ? "≈" : ""}${Math.round(quota.remaining)}%`;
        remaining.title = `Осталось ${remaining.textContent}${quota.stale ? " (данные устарели)" : ""}\n${quota.detail}`;
        details.push(remaining.title);
        meta.append(remaining);
      }
      titleSpan.append(meta);
      pickBtn.title = details.join("\n");

      const checkWrap = document.createElement("span");
      checkWrap.className = "sm-native-check";
      checkWrap.appendChild(createCheckSvg(isCurrent));

      pickBtn.appendChild(titleSpan);
      pickBtn.appendChild(checkWrap);

      pickBtn.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        const sameProvider = entry.providerId === menuProps.providerId;
        if (sameProvider && !(entry.reasoningLevel && bridgeState.select)) {
          menuProps.onModelSelect(entry.model);
          return;
        }
        const composer = resolveActiveComposer(menuProps);
        if (!composer) return;
        const selection = bridgeState.select
          ? bridgeState.select(composer, entry)
          : composer.setSelection({ providerId: entry.providerId, model: entry.model });
        void selection
          .then(() => {
            if (listbox.isConnected && !signal.aborted) closeOpenDialog(listbox);
          })
          .catch((error) => {
            console.warn("[plugin:starred-models] setSelection failed", error);
          });
      });

      const unstarBtn = document.createElement("button");
      unstarBtn.type = "button";
      unstarBtn.className = "sm-native-unstar";
      unstarBtn.setAttribute("aria-label", "Убрать из избранного");
      unstarBtn.setAttribute("title", "Убрать из избранного");
      unstarBtn.appendChild(createStarSvg(true));

      const stopOnly = (event: Event) => {
        event.preventDefault();
        event.stopPropagation();
      };
      unstarBtn.addEventListener("pointerdown", stopOnly);
      unstarBtn.addEventListener("mousedown", stopOnly);
      unstarBtn.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        if (!bridgeState.toggleStar) return;
        void bridgeState.toggleStar(entry);
      });

      row.appendChild(pickBtn);
      if (edit) {
        actions.model(row, key, entry, groups, details.join("\n"), isCurrent ? activeSel?.reasoningLevel : undefined);
      }
      row.appendChild(unstarBtn);
      parent.append(row);
    };

    const addGroup = (group: StarredGroup | null, items: typeof rows) => {
      if (query && !items.length) return;
      const block = document.createElement("div");
      block.dataset.smGroup = group?.id ?? "";
      if (groups.length) {
        const heading = document.createElement("div");
        heading.className = "sm-native-group";
        const title = document.createElement("span");
        title.className = "sm-native-label";
        title.textContent = group?.name ?? "Без группы";
        const size = document.createElement("span");
        size.className = "sm-native-count";
        size.textContent = String(items.length);
        if (group && edit) actions.group(heading, group, title, size, Boolean(query));
        else heading.append(title, size);
        block.append(heading);
      }
      if (!group?.collapsed || query) {
        for (const item of items) addRow(block, item);
      }
      fragment.append(block);
    };
    for (const group of groups) addGroup(group, buckets.get(group.id)!);
    addGroup(null, loose);

    section.replaceChildren(fragment);
  };

  const syncAllMenus = () => {
    actions.cleanupDetached();
    const starredSet = new Set(
      bridgeState.starred.map((entry) => modelKey(entry.providerId, entry.model)),
    );

    const enhancedListboxes = new Set<HTMLElement>();
    const candidates = document.querySelectorAll<HTMLElement>(
      '[role="dialog"] div.overflow-y-auto.overscroll-contain, [data-bb-portaled-overlay] div.overflow-y-auto.overscroll-contain',
    );

    for (const container of candidates) {
      const menuProps = findModelMenuProps(container);
      if (!menuProps) continue;

      lastActiveMenuProps = menuProps;
      enhancedListboxes.add(container);
      if (container.getAttribute("data-sm-enhanced-listbox") !== "true") {
        container.setAttribute("data-sm-enhanced-listbox", "true");
      }

      const buttons = container.querySelectorAll<HTMLButtonElement>(':scope > button[type="button"]');
      for (const btn of buttons) {
        enhanceModelButton(btn, menuProps.providerId, starredSet);
      }

      syncStarredSection(container, menuProps);
    }

    // Also enhance any open "More models" submenu popper that belongs to the active menu.
    if (lastActiveMenuProps && enhancedListboxes.size > 0) {
      const poppers = document.querySelectorAll<HTMLElement>("[data-radix-popper-content-wrapper]");
      for (const popper of poppers) {
        const buttons = popper.querySelectorAll<HTMLButtonElement>('button[type="button"]');
        for (const btn of buttons) {
          if (enhancedListboxes.has(btn.parentElement as HTMLElement)) continue;
          const closestBox = btn.closest<HTMLElement>("div.overflow-y-auto.overscroll-contain");
          if (closestBox && enhancedListboxes.has(closestBox)) continue;
          const ownProps = findModelMenuProps(btn);
          const pid = ownProps?.providerId ?? lastActiveMenuProps.providerId;
          enhanceModelButton(btn, pid, starredSet);
        }
      }
    }
  };

  const scheduleSync = () => {
    if (rafId !== 0) return;
    rafId = requestAnimationFrame(() => {
      rafId = 0;
      if (!signal.aborted) {
        syncAllMenus();
      }
    });
  };

  const onComposerActivity = (event: Event) => {
    const target = event.target instanceof Element ? event.target : null;
    const composerEl = target?.closest<HTMLElement>("[data-app-composer]") ?? null;
    if (composerEl) {
      lastInteractedComposerEl = composerEl;
    }
  };

  const onSearchInput = (event: Event) => {
    const target = event.target;
    if (
      target instanceof HTMLInputElement &&
      target.getAttribute("aria-label") === "Search models"
    ) {
      scheduleSync();
    }
  };

  const observer = new MutationObserver((mutations) => {
    for (const mutation of mutations) {
      if (!isMenuRelevantMutation(mutation)) continue;
      scheduleSync();
      return;
    }
  });

  observer.observe(document.body, { childList: true, subtree: true });
  document.addEventListener("pointerdown", onComposerActivity, true);
  document.addEventListener("keydown", onComposerActivity, true);
  document.addEventListener("input", onSearchInput, true);
  bridgeListeners.add(scheduleSync);

  syncAllMenus();

  signal.addEventListener(
    "abort",
    () => {
      observer.disconnect();
      actions.close();
      if (rafId !== 0) {
        cancelAnimationFrame(rafId);
        rafId = 0;
      }
      document.removeEventListener("pointerdown", onComposerActivity, true);
      document.removeEventListener("keydown", onComposerActivity, true);
      document.removeEventListener("input", onSearchInput, true);
      bridgeListeners.delete(scheduleSync);

      for (const el of document.querySelectorAll("[data-sm-starred-section], [data-sm-row-star]")) {
        el.remove();
      }
      for (const box of document.querySelectorAll("[data-sm-enhanced-listbox]")) {
        box.removeAttribute("data-sm-enhanced-listbox");
      }
    },
    { once: true },
  );
}
