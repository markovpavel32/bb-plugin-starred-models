// Minimal CDP harness for the native-menu DOM tests: bundles one entry file with
// Bun, boots an isolated headless Chromium (own temp profile, removed on exit)
// and evaluates scripts in a blank page. No BB process, session or tab involved.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

export const HEADLESS_SHELL =
  process.env.BB_HEADLESS ??
  `${process.env.HOME}/Library/Caches/ms-playwright/chromium_headless_shell-1248/chrome-headless-shell-mac-arm64/chrome-headless-shell`;

type CdpResult = { result?: any; error?: { message: string } };

export interface CdpClient {
  send(method: string, params?: unknown, sessionId?: string): Promise<CdpResult>;
  close(): void;
}

export async function bundleSource(entry: string, sourceUrl: string): Promise<string> {
  // Bun's IIFE output does not honour `globalName`, so the module is wrapped in a
  // throwaway entry that publishes its exports on `window.SMNativeMenu`.
  const resolvedEntry = resolve(entry);
  const wrapper = `/tmp/sm-bundle-entry-${process.pid}-${Math.random().toString(36).slice(2, 8)}.ts`;
  writeFileSync(
    wrapper,
    `import * as mod from ${JSON.stringify(resolvedEntry)};\n(globalThis as any).SMNativeMenu = mod;\n`,
  );
  try {
    const build = await Bun.build({
      entrypoints: [wrapper],
      target: "browser",
      format: "iife",
      minify: false,
    });
    if (!build.success) {
      throw new Error(`bun build failed for ${entry}: ${build.logs.join("\n")}`);
    }
    const code = await build.outputs[0]!.text();
    return `${code}\n//# sourceURL=${sourceUrl}`;
  } finally {
    rmSync(wrapper, { force: true });
  }
}

function connect(url: string): Promise<CdpClient> {
  return new Promise((resolve) => {
    const ws = new WebSocket(url);
    let id = 0;
    const pending = new Map<number, (value: CdpResult) => void>();
    ws.onopen = () =>
      resolve({
        send(method, params = {}, sessionId) {
          const current = ++id;
          return new Promise<CdpResult>((done) => {
            pending.set(current, done);
            ws.send(
              JSON.stringify({
                id: current,
                method,
                params,
                ...(sessionId ? { sessionId } : {}),
              }),
            );
          });
        },
        close: () => ws.close(),
      });
    ws.onmessage = (event: MessageEvent) => {
      const message = JSON.parse(String(event.data));
      if (message.id && pending.has(message.id)) {
        pending.get(message.id)!(message);
        pending.delete(message.id);
      }
    };
  });
}

export interface Page {
  input(method: "dispatchMouseEvent" | "dispatchKeyEvent", params: object): Promise<void>;
  evaluate<T = unknown>(expression: string): Promise<T>;
  loadBundle(source: string): Promise<void>;
  close(): Promise<void>;
}

export async function openPage(): Promise<Page> {
  const profile = `/tmp/bb-plugin-starred-models-test-${process.pid}-${Math.random().toString(36).slice(2, 8)}`;
  rmSync(profile, { recursive: true, force: true });
  mkdirSync(profile, { recursive: true });

  const browser = Bun.spawn(
    [
      HEADLESS_SHELL,
      "--headless=new",
      "--remote-debugging-port=0",
      `--user-data-dir=${profile}`,
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-extensions",
      "--window-size=1280,900",
      "about:blank",
    ],
    { stdout: "ignore", stderr: "ignore" },
  );

  let port = "";
  for (let attempt = 0; attempt < 100 && !port; attempt += 1) {
    await Bun.sleep(100);
    try {
      port = readFileSync(`${profile}/DevToolsActivePort`, "utf8").trim().split("\n")[0]!;
    } catch {
      // browser still starting
    }
  }
  if (!port) throw new Error("headless Chromium did not expose DevToolsActivePort");

  const version = (await (await fetch(`http://127.0.0.1:${port}/json/version`)).json()) as {
    webSocketDebuggerUrl: string;
  };
  const client = await connect(version.webSocketDebuggerUrl);
  const created = await client.send("Target.createTarget", { url: "about:blank" });
  const attached = await client.send("Target.attachToTarget", {
    targetId: created.result?.targetId,
    flatten: true,
  });
  const sessionId = attached.result?.sessionId as string | undefined;
  const call = (method: string, params: unknown = {}) => client.send(method, params, sessionId);
  await call("Page.enable");
  await call("Runtime.enable");

  const evaluate = async <T>(expression: string): Promise<T> => {
    const response = await call("Runtime.evaluate", {
      expression,
      returnByValue: true,
      awaitPromise: true,
    });
    if (response.error) throw new Error(response.error.message);
    const details = response.result?.exceptionDetails;
    if (details) {
      throw new Error(`${details.text}: ${details.exception?.description ?? ""}`);
    }
    return response.result?.result?.value as T;
  };

  return {
    evaluate,
    async input(method, params) {
      const { error } = await call(`Input.${method}`, params);
      if (error) throw new Error(error.message);
    },
    async loadBundle(source) {
      await evaluate(source);
    },
    async close() {
      client.close();
      browser.kill();
      await Bun.sleep(150);
      rmSync(profile, { recursive: true, force: true });
    },
  };
}
