import type { StarredEdit, StarredEntry, StarredGroup } from "./contract";
import { startDrag, stepMove } from "./menu-drag";

const paths = {
  add: "M3 8h10M8 3v10",
  more: "M3 8h.1M8 8h.1M13 8h.1",
  grip: "M6 3h.1M10 3h.1M6 8h.1M10 8h.1M6 13h.1M10 13h.1",
  toggle: "M6 4l4 4-4 4",
  save: "M3 8l3 3 7-7",
  cancel: "M4 4l8 8M12 4l-8 8",
};

export function iconButton(icon: keyof typeof paths, label: string) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = `sm-native-control sm-native-${icon}`;
  button.title = label;
  button.setAttribute("aria-label", label);
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS(ns, "path");
  path.setAttribute("d", paths[icon]);
  path.setAttribute("stroke-width", icon === "more" || icon === "grip" ? "2.4" : "1.5");
  svg.append(path);
  button.append(svg);
  return button;
}

type AddAction = (label: string, run: () => void) => void;

// One transient interaction per picker. Hold off replacing its DOM on a
// background bridge update, then sync once on dismissal.
export class MenuActions {
  private active?: { node: HTMLElement; controller: AbortController };
  private deferred = false;

  constructor(
    private sync: () => void,
    private edit: (change: StarredEdit) => Promise<void> | undefined,
  ) {}

  busy(section: HTMLElement) {
    if (!this.active || !section.contains(this.active.node)) return false;
    this.deferred = true;
    return true;
  }

  cleanupDetached() {
    if (!this.active?.node.isConnected) this.close();
  }

  close() {
    this.active?.controller.abort();
    this.active = undefined;
    if (this.deferred) this.sync();
    this.deferred = false;
  }

  private begin(node: HTMLElement, trigger: HTMLElement) {
    this.close();
    const controller = new AbortController();
    this.active = { node, controller };
    const options = { capture: true, signal: controller.signal };
    const outside = (event: Event) => {
      if (event.target instanceof Node && !node.contains(event.target) && !trigger.contains(event.target)) {
        this.close();
      }
    };
    window.addEventListener("pointerdown", outside, options);
    window.addEventListener("focusin", outside, options);
    window.addEventListener("keydown", (event) => {
      if (event.key !== "Escape" || event.isComposing) return;
      event.stopPropagation();
      event.preventDefault();
      this.close();
      trigger.focus({ preventScroll: true });
    }, options);
    return controller.signal;
  }

  private apply(row: HTMLElement, change: StarredEdit) {
    const section = row.closest<HTMLElement>("[data-sm-starred-section]")!;
    section.querySelector(".sm-native-error")?.remove();
    void this.edit(change)?.catch((error) => {
      console.warn("[plugin:starred-models] edit failed", error);
      if (!section.isConnected || section.querySelector(".sm-native-error")) return;
      const message = document.createElement("div");
      message.className = "sm-native-error";
      message.setAttribute("role", "alert");
      message.textContent = "Не удалось сохранить. Попробуйте ещё раз.";
      row.after(message);
    });
  }

  create(header: HTMLElement, trigger: HTMLElement) {
    this.rename(header, trigger, "Название группы", "", (name) => ({ type: "groupCreate", name }));
  }

  private rename(
    row: HTMLElement, trigger: HTMLElement, placeholder: string, value: string,
    change: (value: string) => StarredEdit, allowEmpty = false,
  ) {
    const editor = document.createElement("div");
    editor.className = "sm-native-editor";
    const field = document.createElement("input");
    field.type = "text";
    field.autocomplete = "off";
    field.placeholder = placeholder;
    field.setAttribute("aria-label", allowEmpty ? "Псевдоним модели" : placeholder);
    field.value = value;
    const save = iconButton("save", "Сохранить");
    const cancel = iconButton("cancel", "Отменить");
    const validate = () => { save.disabled = !allowEmpty && !field.value.trim(); };
    validate();
    field.oninput = validate;
    const finish = () => {
      this.close();
      trigger.focus({ preventScroll: true });
    };
    cancel.onclick = finish;
    save.onclick = () => {
      const next = field.value.trim();
      finish();
      if (next !== value) this.apply(row, change(next));
    };
    field.onkeydown = (event) => {
      if (event.key === "Enter" && !event.isComposing) {
        event.preventDefault();
        save.click();
      }
    };
    editor.append(field, save, cancel);
    const signal = this.begin(editor, trigger);
    signal.addEventListener("abort", () => editor.remove());
    row.append(editor);
    field.focus();
    field.select();
  }

  private controls(
    row: HTMLElement, label: string, details: string,
    populate: (add: AddAction, trigger: HTMLElement, panel: HTMLElement) => void,
  ) {
    const grip = iconButton("grip", `Переместить «${label}»`);
    grip.setAttribute("aria-description", "Стрелки вверх и вниз меняют порядок");
    grip.onpointerdown = (event) => {
      if (event.button !== 0 || !event.isPrimary) return;
      event.preventDefault();
      event.stopPropagation();
      const signal = this.begin(grip, grip);
      startDrag(event, grip, row, signal, (change) => {
        this.close();
        if (change) this.apply(row, change);
      });
    };
    grip.onkeydown = (event) => {
      if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
      event.preventDefault();
      const change = stepMove(row, event.key === "ArrowDown");
      if (change) this.apply(row, change);
    };
    const more = iconButton("more", `Действия · ${label}`);
    more.setAttribute("aria-expanded", "false");
    const open = (event: MouseEvent) => {
      event.preventDefault();
      event.stopPropagation();
      if (more.getAttribute("aria-expanded") === "true") {
        this.close();
        return;
      }
      const panel = document.createElement("div");
      panel.className = "sm-native-actions";
      panel.popover = "manual";
      panel.setAttribute("role", "group");
      panel.setAttribute("aria-label", label);
      const add: AddAction = (text, run) => {
        const button = document.createElement("button");
        button.type = "button";
        button.textContent = text;
        button.onclick = () => {
          this.close();
          more.focus({ preventScroll: true });
          run();
        };
        panel.append(button);
      };
      populate(add, more, panel);
      if (details) {
        const info = document.createElement("div");
        info.className = "sm-native-details";
        info.textContent = details;
        panel.append(info);
      }
      const signal = this.begin(panel, more);
      signal.addEventListener("abort", () => {
        panel.remove();
        more.setAttribute("aria-expanded", "false");
      });
      more.setAttribute("aria-expanded", "true");
      row.append(panel);
      panel.showPopover();
      const rect = more.getBoundingClientRect();
      const mouse = event.type === "contextmenu" && event.clientX !== 0;
      const x = mouse ? event.clientX : rect.right - panel.offsetWidth;
      const y = mouse ? event.clientY : rect.bottom;
      const above = (mouse ? y : rect.top) - panel.offsetHeight;
      panel.style.left = `${Math.max(6, Math.min(x, innerWidth - panel.offsetWidth - 6))}px`;
      panel.style.top = `${Math.max(6, y + panel.offsetHeight <= innerHeight - 6 ? y : above)}px`;
      panel.querySelector("button")?.focus({ preventScroll: true });
      row.closest("[data-sm-enhanced-listbox]")?.addEventListener("scroll", () => this.close(), { signal });
      window.addEventListener("resize", () => this.close(), { signal });
    };
    more.onclick = open;
    row.oncontextmenu = (event) => {
      if (!(event.target as Element).closest(".sm-native-editor, .sm-native-actions, .sm-native-grip")) open(event);
    };
    row.prepend(grip);
    row.append(more);
  }

  group(row: HTMLElement, group: StarredGroup, title: HTMLElement, size: HTMLElement, searching: boolean) {
    const { id, name, collapsed } = group;
    const toggle = iconButton("toggle", name);
    toggle.setAttribute("aria-expanded", String(!collapsed || searching));
    toggle.disabled = searching;
    toggle.append(title, size);
    toggle.onclick = () => this.apply(row, { type: "groupToggle", id });
    row.append(toggle);
    this.controls(row, name, "При удалении группы модели останутся в избранном.", (add, more) => {
      add("Переименовать группу", () => this.rename(row, more, "Название группы", name,
        (name) => ({ type: "groupRename", id, name })));
      add("Удалить группу", () => this.apply(row, { type: "groupDelete", id }));
    });
  }

  model(
    row: HTMLElement, key: string, entry: StarredEntry, groups: readonly StarredGroup[],
    details: string, currentLevel?: string,
  ) {
    const label = entry.alias || entry.displayName;
    this.controls(row, label, details, (add, more, panel) => {
      add("Переименовать", () => this.rename(row, more, entry.displayName, label,
        (alias) => ({ type: "alias", key, alias: alias === entry.displayName ? "" : alias }), true));
      if (entry.alias) add("Сбросить имя", () => this.apply(row, { type: "alias", key, alias: "" }));
      if (currentLevel && currentLevel !== entry.reasoningLevel) {
        add(`Запомнить reasoning · ${currentLevel}`, () =>
          this.apply(row, { type: "reasoning", key, reasoningLevel: currentLevel }));
      }
      if (entry.reasoningLevel) {
        add("Сбросить reasoning", () => this.apply(row, { type: "reasoning", key, reasoningLevel: "" }));
      }
      if (groups.length) {
        const field = document.createElement("label");
        field.textContent = "Группа";
        const select = document.createElement("select");
        select.add(new Option("Без группы", ""));
        for (const group of groups) select.add(new Option(group.name, group.id));
        select.value = row.parentElement!.dataset.smGroup ?? "";
        select.onchange = () => {
          this.close();
          this.apply(row, { type: "move", key, groupId: select.value || null, before: null });
        };
        field.append(select);
        panel.append(field);
      }
    });
  }
}
