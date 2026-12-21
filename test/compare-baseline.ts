// Before/after measurement for the native-menu mutation filter.
//
// Loads two builds of `native-menu.ts` (a baseline copy and the current file)
// into the same isolated-Chromium fixture and reports how often each one scans
// the whole document during (a) synthetic chat stream appends and (b) the real
// picker lifecycle (open -> enhance rows -> star -> search -> close).
//
// These are synthetic chat mutations paced one per animation frame — they model
// the shape of streaming DOM churn, they are NOT a benchmark of live streaming
// performance.
//
// Usage: bun run test/compare-baseline.ts <baseline-entry.ts> [current-entry.ts]
import { join } from "node:path";
import { bundleSource, openPage, type Page } from "./harness";
import { PAGE_PRELUDE } from "./fixtures";

const baselineEntry = process.argv[2];
if (!baselineEntry) {
  console.error("usage: bun run test/compare-baseline.ts <baseline-entry.ts> [current-entry.ts]");
  process.exit(1);
}
const currentEntry = process.argv[3] ?? join(import.meta.dir, "..", "native-menu.ts");

interface Row {
  phase: string;
  scans: number;
  scanMs: number;
  detail: string;
}

async function measure(entry: string, label: string): Promise<Row[]> {
  const page: Page = await openPage();
  try {
    await page.evaluate(PAGE_PRELUDE);
    await page.loadBundle(await bundleSource(entry, `native-menu-${label}.js`));

    const rows: Row[] = [];
    const read = () =>
      page.evaluate<{ scans: number; scanMs: number }>(`({ scans: window.__sm.scans, scanMs: window.__sm.scanMs })`);

    // Phase 1: chat churn with the picker closed.
    await page.evaluate(`(async () => {
      window.__sm.buildShell();
      window.__sm.bridge({ starred: [] });
      window.__sm.mount();
      await window.__sm.frames(3);
      window.__sm.reset();
    })()`);
    await page.evaluate(`(async () => {
      for (let i = 0; i < 120; i += 1) { window.__sm.appendChatChunk(i); await window.__sm.frames(1); }
      await window.__sm.frames(2);
    })()`);
    let counters = await read();
    rows.push({
      phase: "120 synthetic chat appends, picker closed",
      scans: counters.scans,
      scanMs: counters.scanMs,
      detail: `${await page.evaluate<number>(`document.getElementsByTagName("*").length`)} DOM nodes`,
    });

    // Phase 2: chat churn with the picker open (worst case for the old filter).
    await page.evaluate(`(async () => {
      window.__sm.bridge({
        starred: [
          window.__sm.starred("openai-codex", "gpt-5-6-luna", "GPT-5.6 Luna"),
          window.__sm.starred("anthropic", "claude-sonnet-5-5", "Claude Sonnet 5.5"),
        ],
        labels: { "openai-codex": "OpenAI Codex", anthropic: "Anthropic" },
      });
      window.__sm.openMenu({ models: Array.from({ length: 40 }, (_, i) => ({ id: "model-" + i, name: "Model " + i })) });
      await window.__sm.frames(4);
      window.__sm.reset();
    })()`);
    await page.evaluate(`(async () => {
      for (let i = 0; i < 60; i += 1) { window.__sm.appendChatChunk(1000 + i); await window.__sm.frames(1); }
      await window.__sm.frames(2);
    })()`);
    counters = await read();
    rows.push({
      phase: "60 synthetic chat appends, picker open (40 rows)",
      scans: counters.scans,
      scanMs: counters.scanMs,
      detail: `${await page.evaluate<number>(`window.__sm.count('[data-sm-row-star]')`)} row stars injected`,
    });

    // Phase 3: long thread (2000 messages), 60 frames x 8 batched appends —
    // the shape that exposed the "scan the mutation target's subtree" cost.
    await page.evaluate(`(async () => {
      window.__sm.controller?.abort();
      window.__sm.resetDom();
      window.__sm.buildShell();
      window.__sm.bridge({ starred: [] });
      window.__sm.mount();
      window.__sm.seedChat(2000);
      await window.__sm.frames(2);
      window.__sm.reset();
    })()`);
    await page.evaluate(`(async () => {
      for (let frame = 0; frame < 60; frame += 1) {
        window.__sm.appendChatBatch(8, frame * 8);
        await window.__sm.frames(1);
      }
      await window.__sm.frames(2);
    })()`);
    const longThread = await page.evaluate<{
      scans: number;
      scanMs: number;
      subtreeQueries: number;
      bigQueries: number;
      elementQueries: number;
    }>(`({
      scans: window.__sm.scans,
      scanMs: window.__sm.scanMs,
      subtreeQueries: window.__sm.subtreeQueries,
      bigQueries: window.__sm.bigQueries,
      elementQueries: window.__sm.elementQueries,
    })`);
    rows.push({
      phase: "2000-message thread, 60 frames x 8 batched appends",
      scans: longThread.scans,
      scanMs: longThread.scanMs,
      detail: `transcript-subtree scans: ${longThread.subtreeQueries}, wide (>200 nodes) subtree scans: ${longThread.bigQueries}, tiny added-node scans: ${longThread.elementQueries}, DOM nodes: ${await page.evaluate<number>(`document.getElementsByTagName("*").length`)}`,
    });

    // Phase 3: real picker lifecycle on a realistic row count.
    await page.evaluate(`(async () => {
      window.__sm.controller?.abort();
      window.__sm.resetDom();
      window.__sm.buildShell();
      window.__sm.bridge({
        starred: [
          window.__sm.starred("openai-codex", "gpt-5-6-luna", "GPT-5.6 Luna"),
          window.__sm.starred("anthropic", "claude-sonnet-5-5", "Claude Sonnet 5.5"),
        ],
        labels: { "openai-codex": "OpenAI Codex", anthropic: "Anthropic" },
      });
      window.__sm.mount();
      await window.__sm.frames(2);
      window.__sm.reset();
    })()`);
    await page.evaluate(`(async () => {
      const menu = window.__sm.openMenu({
        models: Array.from({ length: 200 }, (_, i) => ({ id: "model-" + i, name: "Model " + i })),
      });
      await window.__sm.frames(5);
      menu.search.value = "luna";
      menu.search.dispatchEvent(new Event("input", { bubbles: true }));
      await window.__sm.frames(3);
      document.querySelector('[data-sm-row-star]').click();
      await window.__sm.frames(3);
    })()`);
    counters = await read();
    rows.push({
      phase: "picker open -> 200 rows enhanced -> search -> star -> close",
      scans: counters.scans,
      scanMs: counters.scanMs,
      detail: `${await page.evaluate<number>(`window.__sm.count('[data-sm-starred-section] .sm-native-item')`)} starred rows, ${await page.evaluate<number>(`window.__sm.toggleCalls.length`)} star toggles`,
    });

    return rows;
  } finally {
    await page.close();
  }
}

const before = await measure(baselineEntry, "baseline");
const after = await measure(currentEntry, "current");

console.log("\nphase".padEnd(60), "before".padStart(16), "after".padStart(16));
for (let index = 0; index < before.length; index += 1) {
  const b = before[index]!;
  const a = after[index]!;
  const fmt = (row: Row) => `${row.scans} scans / ${row.scanMs.toFixed(2)}ms`;
  console.log(b.phase.padEnd(60), fmt(b).padStart(16), fmt(a).padStart(16));
}
console.log("\ndetails (before / after):");
for (let index = 0; index < before.length; index += 1) {
  console.log(`- ${before[index]!.phase}\n  before: ${before[index]!.detail}\n  after:  ${after[index]!.detail}`);
}
