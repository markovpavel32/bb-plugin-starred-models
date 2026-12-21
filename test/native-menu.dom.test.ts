// Regression suite for the native model picker enhancer.
//
// Runs the real `native-menu.ts` (bundled with Bun) inside an isolated headless
// Chromium against a copy of BB's picker DOM contract, and covers the two things
// that broke each other in practice:
//   1) chat/transcript DOM churn must not re-sync the picker (the hot path), and
//   2) every picker trigger — open, star, pick, search, submenu, close, abort —
//      must still enhance the menu.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { bundleSource, openPage, type Page } from "./harness";
import { PAGE_PRELUDE } from "./fixtures";

// The live module by default; point SM_ENTRY at another build to prove the gates
// still fail on an older/regressed mutation filter.
const ENTRY = process.env.SM_ENTRY ?? join(import.meta.dir, "..", "native-menu.ts");
const SOURCE_URL = "native-menu-under-test.js";

let page: Page;

async function load(): Promise<void> {
  await page.loadBundle(await bundleSource(ENTRY, SOURCE_URL));
}

/** Chat churn helper: `count` appends, one per animation frame, like a stream. */
async function streamChat(count: number): Promise<number> {
  await page.evaluate(`window.__sm.reset()`);
  await page.evaluate(`(async () => {
    for (let i = 0; i < ${count}; i += 1) {
      window.__sm.appendChatChunk(i);
      await window.__sm.frames(1);
    }
    await window.__sm.frames(2);
  })()`);
  return page.evaluate<number>(`window.__sm.scans`);
}

beforeAll(async () => {
  page = await openPage();
  await page.evaluate(PAGE_PRELUDE);
  await load();
}, 60_000);

afterAll(async () => {
  await page.close();
});

describe("mutation filtering: chat DOM churn is not a picker trigger", () => {
  test("appends to the transcript cause no picker resync, menu closed and open", async () => {
    await page.evaluate(`window.__sm.resetDom(); window.__sm.buildShell(); window.__sm.bridge({ starred: [] }); window.__sm.mount();`);
    await page.evaluate(`window.__sm.frames(2)`);

    expect(await streamChat(60)).toBe(0);

    await page.evaluate(`window.__sm.openMenu(); window.__sm.frames(3)`);
    expect(await page.evaluate<number>(`window.__sm.count('[data-sm-row-star]')`)).toBe(3);

    expect(await streamChat(30)).toBe(0);
  }, 30_000);

  test("a 2000-message transcript with 60 batches of 8 appends never scans the transcript subtree", async () => {
    await page.evaluate(`(async () => {
      window.__sm.resetDom();
      window.__sm.buildShell();
      window.__sm.bridge({ starred: [] });
      window.__sm.mount();
      window.__sm.seedChat(2000);
      await window.__sm.frames(2);
      window.__sm.reset();
    })()`);

    expect(await page.evaluate<number>(`document.getElementsByTagName('*').length`)).toBeGreaterThan(10_000);

    await page.evaluate(`(async () => {
      for (let frame = 0; frame < 60; frame += 1) {
        window.__sm.appendChatBatch(8, frame * 8);
        await window.__sm.frames(1);
      }
      await window.__sm.frames(2);
    })()`);

    // Counts only, no wall clock. Nothing may scan the whole document or a wide
    // subtree (the pre-remediation hot path); per-added-node checks are allowed
    // because they only look inside the freshly appended message.
    expect(
      await page.evaluate(`({
        documentScans: window.__sm.scans,
        transcriptSubtreeScans: window.__sm.subtreeQueries,
        wideSubtreeScans: window.__sm.bigQueries,
      })`),
    ).toEqual({ documentScans: 0, transcriptSubtreeScans: 0, wideSubtreeScans: 0 });
    expect(await page.evaluate<number>(`window.__sm.elementQueries`)).toBeLessThanOrEqual(60 * 8);

    // The picker still opens and enhances after that churn.
    await page.evaluate(`(async () => { window.__sm.openMenu(); await window.__sm.frames(3); })()`);
    expect(await page.evaluate<number>(`window.__sm.count('[data-sm-row-star]')`)).toBe(3);
  }, 60_000);

  test("a menu re-opened into an existing popper wrapper resyncs and re-enhances rows", async () => {
    await page.evaluate(`window.__sm.reset(); window.__sm.openMenu({ reuseWrapper: true }); window.__sm.frames(3)`);
    const scans = await page.evaluate<number>(`window.__sm.scans`);
    expect(scans).toBeGreaterThan(0);
    expect(await page.evaluate<number>(`window.__sm.count('[data-sm-row-star]')`)).toBe(3);
  }, 15_000);
});

describe("picker lifecycle is preserved", () => {
  test("open enhances every row and renders the starred section", async () => {
    await page.evaluate(`
      window.__sm.resetDom(); window.__sm.buildShell();
      window.__sm.bridge({
        starred: [
          window.__sm.starred("openai-codex", "gpt-5-6-luna", "GPT-5.6 Luna"),
          window.__sm.starred("anthropic", "claude-sonnet-5-5", "Claude Sonnet 5.5"),
        ],
        labels: { "openai-codex": "OpenAI Codex", anthropic: "Anthropic" },
      });
      window.__sm.mount();
      window.__sm.openMenu();
      window.__sm.frames(3);
    `);

    expect(await page.evaluate<number>(`window.__sm.count('[data-sm-row-star]')`)).toBe(3);
    expect(await page.evaluate<number>(`window.__sm.count('[data-sm-starred-section="true"]')`)).toBe(1);
    expect(await page.evaluate<number>(`window.__sm.count('[data-sm-starred-section] .sm-native-item')`)).toBe(2);
    expect(await page.evaluate<boolean>(`document.querySelector('[data-sm-enhanced-listbox="true"]') !== null`)).toBe(true);
  }, 15_000);

  test("row star click toggles the exact entry without touching the menu", async () => {
    await page.evaluate(`window.__sm.reset()`);
    await page.evaluate(`document.querySelector('[data-sm-row-star]').click()`);
    expect(await page.evaluate(`window.__sm.toggleCalls`)).toEqual([
      { providerId: "openai-codex", model: "gpt-5-6-luna", displayName: "GPT-5.6 Luna" },
    ]);
    expect(await page.evaluate<boolean>(`document.querySelector('[role="dialog"]') !== null`)).toBe(true);
  }, 15_000);

  test("starred pick selects in-provider through the native action", async () => {
    await page.evaluate(`window.__sm.reset()`);
    await page.evaluate(`document.querySelectorAll('.sm-native-item .sm-native-pick')[0].click()`);
    expect(await page.evaluate(`window.__sm.picked`)).toEqual(["gpt-5-6-luna"]);
    expect(await page.evaluate(`window.__sm.setSelectionCalls`)).toEqual([]);
  }, 15_000);

  test("starred pick from another provider switches selection and closes the menu", async () => {
    await page.evaluate(`window.__sm.reset()`);
    await page.evaluate(`document.querySelectorAll('.sm-native-item .sm-native-pick')[1].click()`);
    expect(await page.evaluate(`window.__sm.setSelectionCalls`)).toEqual([
      { providerId: "anthropic", model: "claude-sonnet-5-5" },
    ]);
    await page.evaluate(`window.__sm.frames(2)`);
    expect(await page.evaluate<boolean>(`document.querySelector('[role="dialog"]') === null`)).toBe(true);
  }, 15_000);

  test("search input filters the starred section", async () => {
    await page.evaluate(`
      window.__sm.resetDom(); window.__sm.buildShell();
      window.__sm.bridge({
        starred: [
          window.__sm.starred("openai-codex", "gpt-5-6-luna", "GPT-5.6 Luna"),
          window.__sm.starred("anthropic", "claude-sonnet-5-5", "Claude Sonnet 5.5"),
        ],
        labels: { "openai-codex": "OpenAI Codex", anthropic: "Anthropic" },
      });
      window.__sm.mount();
      const menu = window.__sm.openMenu();
      window.__sm.frames(3);
      menu.search.value = "sonnet";
      menu.search.dispatchEvent(new Event("input", { bubbles: true }));
      window.__sm.frames(2);
    `);
    expect(await page.evaluate<number>(`window.__sm.count('.sm-native-item')`)).toBe(1);
    expect(await page.evaluate(`document.querySelector('.sm-native-item .sm-native-name').textContent`)).toContain(
      "Claude Sonnet 5.5",
    );

    await page.evaluate(`
      window.__sm.controller.abort();
      window.__sm.resetDom(); window.__sm.buildShell(); window.__sm.bridge({ starred: [] }); window.__sm.mount();
    `);
  }, 20_000);

  test("a menu opened with no stars keeps row stars and skips the section", async () => {
    await page.evaluate(`window.__sm.reset(); window.__sm.openMenu(); window.__sm.frames(3)`);
    expect(await page.evaluate<number>(`window.__sm.count('[data-sm-row-star]')`)).toBe(3);
    expect(await page.evaluate<number>(`window.__sm.count('[data-sm-starred-section]')`)).toBe(0);
  }, 15_000);

  test("submenu popper inserted whole and then reused still gets stars", async () => {
    await page.evaluate(`
      window.__sm.reset();
      window.__sm.openSubmenu([{ id: "kimi-k3", name: "Kimi K3" }]);
      window.__sm.frames(3);
    `);
    expect(await page.evaluate<number>(`window.__sm.count('[data-sm-test-submenu] [data-sm-row-star]')`)).toBe(1);

    // Reused wrapper: radix swaps the popper's children instead of re-mounting it.
    await page.evaluate(`
      window.__sm.reset();
      const popper = document.querySelector('[data-sm-test-submenu]');
      popper.replaceChildren(
        window.__sm.rowButton("glm-5-3", "GLM-5.3"),
        window.__sm.rowButton("qwen-4-max", "Qwen 4 Max"),
      );
      window.__sm.frames(3);
    `);
    expect(await page.evaluate<number>(`window.__sm.count('[data-sm-test-submenu] [data-sm-row-star]')`)).toBe(2);
    expect(await page.evaluate<number>(`window.__sm.count('[data-sm-test-submenu]')`)).toBe(1);
  }, 20_000);

  test("closing the picker leaves no plugin nodes behind", async () => {
    await page.evaluate(
      `for (const wrapper of document.querySelectorAll('[data-radix-popper-content-wrapper]')) wrapper.remove(); window.__sm.frames(3)`,
    );
    expect(await page.evaluate<number>(`window.__sm.count('[data-sm-row-star], [data-sm-starred-section]')`)).toBe(0);
    expect(await page.evaluate<number>(`window.__sm.count('[data-sm-enhanced-listbox]')`)).toBe(0);
  }, 15_000);

  test("abort removes injected nodes and stops all further work", async () => {
    await page.evaluate(`
      window.__sm.resetDom(); window.__sm.buildShell();
      window.__sm.bridge({ starred: [window.__sm.starred("openai-codex", "gpt-6-sol", "GPT-6 Sol")], labels: {} });
      window.__sm.mount();
      window.__sm.openMenu();
      window.__sm.frames(3);
    `);
    expect(await page.evaluate<number>(`window.__sm.count('[data-sm-row-star]')`)).toBe(3);
    expect(await page.evaluate<number>(`window.__sm.count('[data-sm-starred-section]')`)).toBe(1);

    await page.evaluate(`window.__sm.reset(); window.__sm.controller.abort(); window.__sm.frames(2)`);
    expect(await page.evaluate<number>(`window.__sm.count('[data-sm-row-star], [data-sm-starred-section]')`)).toBe(0);
    expect(await page.evaluate<number>(`window.__sm.count('[data-sm-enhanced-listbox]')`)).toBe(0);

    // Observer is gone: neither chat churn nor a fresh menu triggers anything.
    await page.evaluate(`window.__sm.reset()`);
    await page.evaluate(`(async () => { for (let i = 0; i < 10; i += 1) { window.__sm.appendChatChunk(i); await window.__sm.frames(1); } })()`);
    await page.evaluate(`window.__sm.openMenu({ reuseWrapper: true }); window.__sm.frames(3)`);
    expect(await page.evaluate<number>(`window.__sm.scans`)).toBe(0);
    expect(await page.evaluate<number>(`window.__sm.count('[data-sm-row-star]')`)).toBe(0);
  }, 25_000);
});
