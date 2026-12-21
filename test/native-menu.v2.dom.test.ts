// DOM regression suite for starred-models v2 additions. Keeps the classic
// native-menu coverage in native-menu.dom.test.ts untouched and covers the new
// bridge contract: groups, aliases, reasoning, edit actions, selection and
// backwards compatibility with the old bridge without v2 fields.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { bundleSource, openPage, type Page } from "./harness";
import { PAGE_PRELUDE } from "./fixtures";

const ENTRY = process.env.SM_ENTRY ?? join(import.meta.dir, "..", "native-menu.ts");
const SOURCE_URL = "native-menu-under-test.js";

let page: Page;

const read = <T = unknown>(expression: string) => page.evaluate<T>(expression);
const run = (body: string) => page.evaluate(`(async () => { ${body} })()`);

async function render(bridgeArgs: string): Promise<void> {
  await page.evaluate(`(async () => {
    window.__sm.resetDom();
    window.__sm.buildShell();
    window.__sm.reset();
    window.__sm.bridge(${bridgeArgs});
    window.__sm.mount();
    window.__sm.openMenu();
    await window.__sm.frames(4);
  })()`);
}

async function search(value: string): Promise<void> {
  await run(`
    const field = document.querySelector('input[aria-label="Search models"]');
    field.value = ${JSON.stringify(value)};
    field.dispatchEvent(new Event("input", { bubbles: true }));
    await window.__sm.frames(2);
  `);
}

beforeAll(async () => {
  page = await openPage();
  await page.evaluate(PAGE_PRELUDE);
  await page.loadBundle(await bundleSource(ENTRY, SOURCE_URL));
}, 60_000);

afterAll(async () => {
  await page.close();
});

describe("starred v2 groups, aliases and search", () => {
  test("renders groups in order, collapses hidden groups and shows alias + reasoning + quota slot", async () => {
    await render(`{
      starred: [
        window.__sm.starredV2("openai-codex", "gpt-6-sol", "GPT-6 Sol", {
          alias: "Работа", groupId: "g1", reasoningLevel: "high",
        }),
        window.__sm.starredV2("anthropic", "claude-sonnet-5-5", "Claude Sonnet 5.5", { groupId: "g2" }),
        window.__sm.starredV2("openai-codex", "gpt-5-6-luna", "GPT-5.6 Luna"),
      ],
      labels: { "openai-codex": "OpenAI Codex", anthropic: "Anthropic" },
      groups: [
        window.__sm.group("g1", "Работа"),
        window.__sm.group("g2", "Скрытая", true),
        window.__sm.group("g3", "Пустая"),
      ],
      edit: true,
    }`);

    expect(
      await read(
        `Array.from(document.querySelectorAll('[data-sm-starred-section] [data-sm-group]')).map((block) => block.dataset.smGroup)`,
      ),
    ).toEqual(["g1", "g2", "g3", ""]);
    expect(
      await read(
        `Array.from(document.querySelectorAll('[data-sm-starred-section] [data-sm-group] > .sm-native-group .sm-native-label')).map((el) => el.textContent)`,
      ),
    ).toEqual(["Работа", "Скрытая", "Пустая", "Без группы"]);

    // The collapsed g2 row is hidden; g1 and ungrouped rows are visible.
    expect(await read<number>(`window.__sm.count('[data-sm-starred-section] .sm-native-item')`)).toBe(2);
    expect(
      await read(`document.querySelector('[data-sm-key="openai-codex::gpt-6-sol"] .sm-native-label').textContent`),
    ).toBe("Работа");
    expect(
      await read(`document.querySelector('[data-sm-key="openai-codex::gpt-6-sol"] .sm-native-level').textContent`),
    ).toBe("high");
    expect(
      await read(`document.querySelector('[data-sm-key="openai-codex::gpt-6-sol"] .sm-native-badge').textContent`),
    ).toBe("OpenAI Codex");
    const title = await read<string>(
      `document.querySelector('[data-sm-key="openai-codex::gpt-6-sol"] .sm-native-pick').title`,
    );
    expect(title).toContain("GPT-6 Sol");
    expect(title).toContain("OpenAI Codex");
    expect(title).toContain("Reasoning · high");
  }, 20_000);

  test("renders fresh and stale quota badges with detail tooltips", async () => {
    await render(`{
      starred: [
        window.__sm.starredV2("codex", "gpt-6-sol", "GPT-6 Sol"),
        window.__sm.starredV2("acp-grok", "grok-4", "Grok 4"),
      ],
      labels: { codex: "Codex", "acp-grok": "Grok" },
      quotas: {
        codex: { remaining: 73.5, detail: "Окно 5h, сброс через 2 часа", stale: false },
        "acp-grok": { remaining: 40, detail: "Старый снимок", stale: true },
      },
    }`);

    expect(await read<number>(`window.__sm.count('[data-sm-starred-section] .sm-native-quota')`)).toBe(2);
    expect(
      await read(`document.querySelector('[data-sm-key="codex::gpt-6-sol"] .sm-native-quota').textContent`),
    ).toBe("74%");
    expect(
      await read(`document.querySelector('[data-sm-key="codex::gpt-6-sol"] .sm-native-quota').dataset.stale`),
    ).toBe("false");
    const freshTitle = await read<string>(
      `document.querySelector('[data-sm-key="codex::gpt-6-sol"] .sm-native-quota').title`,
    );
    expect(freshTitle).toContain("Осталось 74%\nОкно 5h, сброс через 2 часа");

    expect(
      await read(`document.querySelector('[data-sm-key="acp-grok::grok-4"] .sm-native-quota').textContent`),
    ).toBe("≈40%");
    expect(
      await read(`document.querySelector('[data-sm-key="acp-grok::grok-4"] .sm-native-quota').dataset.stale`),
    ).toBe("true");
    expect(
      await read(`document.querySelector('[data-sm-key="acp-grok::grok-4"] .sm-native-quota').title`),
    ).toBe("Осталось ≈40% (данные устарели)\nСтарый снимок");
  }, 20_000);

  test("search matches alias and original display name, and reveals matches in collapsed groups", async () => {
    await render(`{
      starred: [
        window.__sm.starredV2("openai-codex", "gpt-6-sol", "GPT-6 Sol", { alias: "Работа", groupId: "g1" }),
        window.__sm.starredV2("anthropic", "claude-sonnet-5-5", "Claude Sonnet 5.5", { groupId: "g2" }),
        window.__sm.starredV2("openai-codex", "gpt-5-6-luna", "GPT-5.6 Luna"),
      ],
      labels: { "openai-codex": "OpenAI Codex", anthropic: "Anthropic" },
      groups: [window.__sm.group("g1", "Работа"), window.__sm.group("g2", "Скрытая", true)],
    }`);

    await search("sonnet");
    expect(
      await read(
        `Array.from(document.querySelectorAll('[data-sm-starred-section] .sm-native-item .sm-native-label')).map((el) => el.textContent)`,
      ),
    ).toEqual(["Claude Sonnet 5.5"]);

    await search("работ");
    expect(
      await read(
        `Array.from(document.querySelectorAll('[data-sm-starred-section] .sm-native-item .sm-native-label')).map((el) => el.textContent)`,
      ),
    ).toEqual(["Работа"]);

    await search("luna");
    expect(
      await read(
        `Array.from(document.querySelectorAll('[data-sm-starred-section] .sm-native-item .sm-native-label')).map((el) => el.textContent)`,
      ),
    ).toEqual(["GPT-5.6 Luna"]);
  }, 20_000);
});

describe("starred v2 edit controls", () => {
  test("row actions emit alias, reasoning and move edits", async () => {
    await render(`{
      starred: [
        window.__sm.starredV2("openai-codex", "gpt-6-sol", "GPT-6 Sol", {
          alias: "Работа", groupId: "g1", reasoningLevel: "low",
        }),
      ],
      labels: { "openai-codex": "OpenAI Codex" },
      groups: [window.__sm.group("g1", "Работа"), window.__sm.group("g2", "Архив")],
      selection: { providerId: "openai-codex", model: "gpt-6-sol", reasoningLevel: "high" },
      edit: true,
    }`);

    await run(`
      document.querySelector('[data-sm-key="openai-codex::gpt-6-sol"] .sm-native-more').click();
      await window.__sm.frames(1);
    `);
    expect(
      await read(`Array.from(document.querySelectorAll('.sm-native-actions > button')).map((button) => button.textContent)`),
    ).toEqual([
      "Переименовать",
      "Сбросить имя",
      "Запомнить reasoning · high",
      "Сбросить reasoning",
    ]);
    expect(await read<number>(`window.__sm.count('.sm-native-actions select')`)).toBe(1);

    await run(`
      [...document.querySelectorAll('.sm-native-actions button')]
        .find((button) => button.textContent === "Сбросить имя").click();
      await window.__sm.frames(1);
    `);
    expect(await read(`window.__sm.editCalls`) as unknown[]).toEqual([
      { type: "alias", key: "openai-codex::gpt-6-sol", alias: "" },
    ]);

    await run(`
      document.querySelector('[data-sm-key="openai-codex::gpt-6-sol"] .sm-native-more').click();
      await window.__sm.frames(1);
      [...document.querySelectorAll('.sm-native-actions button')]
        .find((button) => button.textContent === "Сбросить reasoning").click();
      await window.__sm.frames(1);
    `);
    expect((await read(`window.__sm.editCalls`) as unknown[]).at(-1)).toEqual({
      type: "reasoning",
      key: "openai-codex::gpt-6-sol",
      reasoningLevel: "",
    });

    await run(`
      document.querySelector('[data-sm-key="openai-codex::gpt-6-sol"] .sm-native-more').click();
      await window.__sm.frames(1);
      [...document.querySelectorAll('.sm-native-actions button')]
        .find((button) => button.textContent === "Запомнить reasoning · high").click();
      await window.__sm.frames(1);
    `);
    expect((await read(`window.__sm.editCalls`) as unknown[]).at(-1)).toEqual({
      type: "reasoning",
      key: "openai-codex::gpt-6-sol",
      reasoningLevel: "high",
    });

    await run(`
      document.querySelector('[data-sm-key="openai-codex::gpt-6-sol"] .sm-native-more').click();
      await window.__sm.frames(1);
      const select = document.querySelector('.sm-native-actions select');
      select.value = "g2";
      select.dispatchEvent(new Event("change", { bubbles: true }));
      await window.__sm.frames(1);
    `);
    expect((await read(`window.__sm.editCalls`) as unknown[]).at(-1)).toEqual({
      type: "move",
      key: "openai-codex::gpt-6-sol",
      groupId: "g2",
      before: null,
    });

    await run(`
      document.querySelector('[data-sm-key="openai-codex::gpt-6-sol"] .sm-native-more').click();
      await window.__sm.frames(1);
      [...document.querySelectorAll('.sm-native-actions button')]
        .find((button) => button.textContent === "Переименовать").click();
      await window.__sm.frames(1);
      const field = document.querySelector('.sm-native-editor input[aria-label="Псевдоним модели"]');
      field.value = "Новое имя";
      field.dispatchEvent(new Event("input", { bubbles: true }));
      document.querySelector('.sm-native-editor button[aria-label="Сохранить"]').click();
      await window.__sm.frames(1);
    `);
    expect((await read(`window.__sm.editCalls`) as unknown[]).at(-1)).toEqual({
      type: "alias",
      key: "openai-codex::gpt-6-sol",
      alias: "Новое имя",
    });
    expect(await read<number>(`window.__sm.count('.sm-native-editor')`)).toBe(0);
  }, 25_000);

  test("group controls emit create, rename, toggle, delete and keyboard reorders", async () => {
    await render(`{
      starred: [
        window.__sm.starredV2("openai-codex", "gpt-6-sol", "GPT-6 Sol", { groupId: "g1" }),
        window.__sm.starredV2("openai-codex", "gpt-5-6-luna", "GPT-5.6 Luna", { groupId: "g1" }),
        window.__sm.starredV2("anthropic", "claude-sonnet-5-5", "Claude Sonnet 5.5"),
      ],
      labels: { "openai-codex": "OpenAI Codex", anthropic: "Anthropic" },
      groups: [window.__sm.group("g1", "Работа"), window.__sm.group("g2", "Архив")],
      edit: true,
    }`);

    await run(`
      document.querySelector('[data-sm-group="g1"] > .sm-native-group .sm-native-toggle').click();
      await window.__sm.frames(1);
    `);
    expect(await read(`window.__sm.editCalls`) as unknown[]).toEqual([
      { type: "groupToggle", id: "g1" },
    ]);

    await run(`
      document.querySelector('[data-sm-group="g1"] > .sm-native-group .sm-native-more').click();
      await window.__sm.frames(1);
      [...document.querySelectorAll('.sm-native-actions button')]
        .find((button) => button.textContent === "Переименовать группу").click();
      await window.__sm.frames(1);
      const field = document.querySelector('[data-sm-group="g1"] .sm-native-editor input[aria-label="Название группы"]');
      field.value = "Личное";
      field.dispatchEvent(new Event("input", { bubbles: true }));
      document.querySelector('[data-sm-group="g1"] .sm-native-editor button[aria-label="Сохранить"]').click();
      await window.__sm.frames(1);
    `);
    expect((await read(`window.__sm.editCalls`) as unknown[]).at(-1)).toEqual({
      type: "groupRename",
      id: "g1",
      name: "Личное",
    });

    await run(`
      document.querySelector('[data-sm-group="g2"] > .sm-native-group .sm-native-more').click();
      await window.__sm.frames(1);
      [...document.querySelectorAll('.sm-native-actions button')]
        .find((button) => button.textContent === "Удалить группу").click();
      await window.__sm.frames(1);
    `);
    expect((await read(`window.__sm.editCalls`) as unknown[]).at(-1)).toEqual({
      type: "groupDelete",
      id: "g2",
    });

    expect(await read<boolean>(`document.querySelector('.sm-native-add') !== null`)).toBe(true);
    await run(`document.querySelector('.sm-native-add').click(); await window.__sm.frames(1);`);
    expect(
      await read<boolean>(
        `document.querySelector('.sm-native-header .sm-native-editor button[aria-label="Сохранить"]').disabled`,
      ),
    ).toBe(true);
    await run(`
      const field = document.querySelector('.sm-native-header .sm-native-editor input[aria-label="Название группы"]');
      field.value = "Проекты";
      field.dispatchEvent(new Event("input", { bubbles: true }));
      document.querySelector('.sm-native-header .sm-native-editor button[aria-label="Сохранить"]').click();
      await window.__sm.frames(1);
    `);
    expect((await read(`window.__sm.editCalls`) as unknown[]).at(-1)).toEqual({
      type: "groupCreate",
      name: "Проекты",
    });

    await run(`
      document.querySelector('[data-sm-group="g2"] > .sm-native-group .sm-native-grip')
        .dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true }));
      await window.__sm.frames(1);
    `);
    expect((await read(`window.__sm.editCalls`) as unknown[]).at(-1)).toEqual({
      type: "groupMove",
      id: "g2",
      before: "g1",
    });

    await run(`
      document.querySelector('[data-sm-key="openai-codex::gpt-5-6-luna"] .sm-native-grip')
        .dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true }));
      await window.__sm.frames(1);
    `);
    expect((await read(`window.__sm.editCalls`) as unknown[]).at(-1)).toEqual({
      type: "move",
      key: "openai-codex::gpt-5-6-luna",
      groupId: "g1",
      before: "openai-codex::gpt-6-sol",
    });
  }, 25_000);
});

describe("starred v2 pointer drag", () => {
  const model = (id: string) => `[data-sm-key="p::${id}"]`;
  const group = (id: string) => `[data-sm-group="${id}"] > .sm-native-group`;
  const point = (selector: string, fraction = 0.5) => read<{ x: number; y: number }>(`(() => {
    const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height * ${fraction} };
  })()`);

  const cases = [
    ["same group", model("b"), model("a"), "before",
      { type: "move", key: "p::b", groupId: "one", before: "p::a" }],
    ["cross group", model("a"), model("c"), "after",
      { type: "move", key: "p::a", groupId: "two", before: "p::d" }],
    ["empty group", model("a"), group("empty"), "after",
      { type: "move", key: "p::a", groupId: "empty", before: null }],
    ["group order", group("two"), group("one"), "before",
      { type: "groupMove", id: "two", before: "one" }],
    ["Escape cancels", model("b"), model("a"), "before", null],
  ] as const;

  for (const [name, source, target, edge, change] of cases) {
    test(name, async () => {
      await render(`{
        edit: true,
        groups: ["one", "two", "empty"].map(id => window.__sm.group(id, id)),
        starred: ["a", "b", "c", "d"].map((id, i) =>
          window.__sm.starredV2("p", id, id, { groupId: i < 2 ? "one" : "two" })),
      }`);
      const css = await Bun.file(join(import.meta.dir, "..", "app.css")).text();
      await run(`document.body.appendChild(document.createElement("style")).textContent = ${JSON.stringify(css)};`);
      const start = await point(`${source} .sm-native-grip`);
      const end = await point(target, edge === "before" ? 0.25 : 0.75);
      const mouse = (type: string, pos: typeof start, buttons: number) =>
        page.input("dispatchMouseEvent", { type, ...pos, button: "left", buttons, clickCount: 1 });
      await mouse("mousePressed", start, 1);
      try {
        await mouse("mouseMoved", end, 1);
        await run("await window.__sm.frames(2)");
        expect(await read(`document.querySelector("[data-sm-drop]")?.dataset.smDrop`)).toBe(edge);
        expect(await read("window.__sm.editCalls")).toEqual([]);
        if (!change) {
          for (const type of ["keyDown", "keyUp"]) await page.input("dispatchKeyEvent", { type, key: "Escape" });
        }
      } finally {
        await mouse("mouseReleased", end, 0);
      }
      expect(await read("window.__sm.editCalls")).toEqual(change ? [change] : []);
      expect(await read(`window.__sm.count("[data-sm-drop], [data-sm-dragging]")`)).toBe(0);
      expect(await read(`window.__sm.count('[role="dialog"]')`)).toBe(1);
    }, 20_000);
  }
});

describe("starred v2 selection bridge and old-bridge compatibility", () => {
  test("same-provider saved reasoning and cross-provider picks go through select and close", async () => {
    await render(`{
      starred: [
        window.__sm.starredV2("openai-codex", "gpt-6-sol", "GPT-6 Sol", { reasoningLevel: "high" }),
        window.__sm.starredV2("anthropic", "claude-sonnet-5-5", "Claude Sonnet 5.5"),
        window.__sm.starredV2("openai-codex", "gpt-6-terra", "GPT-6 Terra"),
      ],
      labels: { "openai-codex": "OpenAI Codex", anthropic: "Anthropic" },
      select: true,
    }`);

    await run(`
      document.querySelector('[data-sm-key="openai-codex::gpt-6-terra"] .sm-native-pick').click();
      await window.__sm.frames(1);
    `);
    expect(await read(`window.__sm.picked`)).toEqual(["gpt-6-terra"]);
    expect(await read(`window.__sm.selectCalls`)).toEqual([]);
    expect(await read<boolean>(`document.querySelector('[role="dialog"]') !== null`)).toBe(true);

    await run(`
      document.querySelector('[data-sm-key="openai-codex::gpt-6-sol"] .sm-native-pick').click();
      await window.__sm.frames(3);
    `);
    expect(await read(`window.__sm.picked`)).toEqual(["gpt-6-terra"]);
    expect(await read(`window.__sm.selectCalls`)).toEqual([
      {
        composerKey: "composer-1",
        entry: {
          providerId: "openai-codex",
          model: "gpt-6-sol",
          displayName: "GPT-6 Sol",
          reasoningLevel: "high",
        },
      },
    ]);
    expect(await read<boolean>(`document.querySelector('[role="dialog"]') === null`)).toBe(true);

    await run(`
      window.__sm.openMenu();
      await window.__sm.frames(4);
      document.querySelector('[data-sm-key="anthropic::claude-sonnet-5-5"] .sm-native-pick').click();
      await window.__sm.frames(3);
    `);
    expect((await read(`window.__sm.selectCalls`) as unknown[]).at(-1)).toEqual({
      composerKey: "composer-1",
      entry: {
        providerId: "anthropic",
        model: "claude-sonnet-5-5",
        displayName: "Claude Sonnet 5.5",
      },
    });
    expect(await read<boolean>(`document.querySelector('[role="dialog"]') === null`)).toBe(true);
  }, 25_000);

  test("old bridge without groups/edit/quotas/select keeps working", async () => {
    await render(`{
      starred: [
        window.__sm.starredV2("openai-codex", "gpt-6-sol", "GPT-6 Sol", {
          alias: "Работа", reasoningLevel: "high",
        }),
      ],
      labels: { "openai-codex": "OpenAI Codex" },
    }`);

    expect(await read<number>(`window.__sm.count('[data-sm-starred-section] .sm-native-item')`)).toBe(1);
    expect(await read(`document.querySelector('[data-sm-key="openai-codex::gpt-6-sol"] .sm-native-label').textContent`)).toBe(
      "Работа",
    );
    expect(await read<number>(`window.__sm.count('.sm-native-group')`)).toBe(0);
    expect(await read<number>(`window.__sm.count('.sm-native-more')`)).toBe(0);

    await run(`
      document.querySelector('[data-sm-key="openai-codex::gpt-6-sol"] .sm-native-pick').click();
      await window.__sm.frames(1);
    `);
    expect(await read(`window.__sm.picked`)).toEqual(["gpt-6-sol"]);
    expect(await read(`window.__sm.selectCalls`)).toEqual([]);
    expect(await read(`window.__sm.editCalls`)).toEqual([]);
  }, 20_000);
});
