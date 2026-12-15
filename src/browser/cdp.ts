/**
 * Chrome DevTools Protocol helpers.
 *
 * Kaggle's interactive Draft/Edit sessions (the ones created from the notebook editor)
 * are not exposed by `api.kaggle.com`: no `GetKernelSessionStatus`, no logs stream, no
 * cancel-by-slug. The only place their live state and output exist is the browser tab,
 * behind the Jupyter proxy iframe.
 *
 * These helpers talk to a real Chrome started with `--remote-debugging-port=<port>`:
 *   - read the Kaggle cookies + XSRF token of the signed-in account (web RPC auth)
 *   - read the live notebook output text of a running interactive session
 *   - evaluate small read-only probes against the tab
 */
import { KaggleError } from "../errors.js";
import { readAll, request } from "../api/transport.js";

export interface CdpTarget {
  id: string;
  type: string;
  title: string;
  url: string;
  webSocketDebuggerUrl?: string;
}

export async function listCdpTargets(port: number, timeoutMs = 5000): Promise<CdpTarget[]> {
  const url = `http://127.0.0.1:${port}/json`;
  let res;
  try {
    res = await request({ method: "GET", url, connectTimeoutMs: timeoutMs, timeoutMs }, 1);
  } catch (e) {
    throw new KaggleError({
      status: "NETWORK",
      rpc: "cdp/list",
      message: `Chrome DevTools port ${port} is not reachable: ${(e as Error).message}`,
      hint: `Start the browser with: chrome --remote-debugging-port=${port} — then sign in to https://www.kaggle.com`,
    });
  }
  if (res.statusCode >= 400) {
    throw new KaggleError({ status: res.statusCode, rpc: "cdp/list", message: `DevTools returned HTTP ${res.statusCode} on ${url}.` });
  }
  const text = (await readAll(res)).toString("utf8");
  const parsed = JSON.parse(text) as CdpTarget[];
  return Array.isArray(parsed) ? parsed : [];
}

function wsCtor(): any {
  const WS = (globalThis as any).WebSocket;
  if (typeof WS !== "function") {
    throw new KaggleError({
      status: 500,
      rpc: "cdp",
      message: "This Node runtime has no global WebSocket (Node >= 22 required for CDP features).",
    });
  }
  return WS;
}

/** Opens one CDP session, runs `fn`, always closes the socket. */
export async function withCdpTarget<T>(wsUrl: string, fn: (send: (method: string, params?: Record<string, unknown>) => Promise<any>) => Promise<T>): Promise<T> {
  const WS = wsCtor();
  const ws = new WS(wsUrl);
  try {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new KaggleError({ status: "NETWORK", rpc: "cdp", message: "CDP WebSocket connect timeout." })), 8000);
      ws.addEventListener("open", () => {
        clearTimeout(timer);
        resolve();
      });
      ws.addEventListener("error", () => {
        clearTimeout(timer);
        reject(new KaggleError({ status: "NETWORK", rpc: "cdp", message: "CDP WebSocket connection failed." }));
      });
    });

    let nextId = 1;
    const send = (method: string, params: Record<string, unknown> = {}): Promise<any> =>
      new Promise((resolve, reject) => {
        const cid = nextId++;
        const timer = setTimeout(() => {
          ws.removeEventListener("message", onMessage);
          reject(new KaggleError({ status: "TIMEOUT", rpc: "cdp", message: `CDP ${method} timed out.` }));
        }, 15000);
        const onMessage = (ev: { data: string }) => {
          try {
            const m = JSON.parse(ev.data);
            if (m.id !== cid) return;
            clearTimeout(timer);
            ws.removeEventListener("message", onMessage);
            m.error ? reject(new KaggleError({ status: 500, rpc: "cdp", message: JSON.stringify(m.error) })) : resolve(m.result);
          } catch {
            /* ignore unrelated frames */
          }
        };
        ws.addEventListener("message", onMessage);
        ws.send(JSON.stringify({ id: cid, method, params }));
      });

    return await fn(send);
  } finally {
    try {
      ws.close();
    } catch {
      /* ignore */
    }
  }
}

export async function cdpEvaluate<T = any>(wsUrl: string, expression: string): Promise<T> {
  return withCdpTarget(wsUrl, async (send) => {
    const res = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
    if (res?.exceptionDetails) {
      throw new KaggleError({ status: 500, rpc: "cdp/evaluate", message: String(res.exceptionDetails.text ?? "evaluation failed") });
    }
    return res?.result?.value as T;
  });
}

/** Target of the Kaggle notebook editor tab, optionally narrowed by `owner/slug`. */
export function findEditorTarget(targets: CdpTarget[], slug?: string): CdpTarget | undefined {
  const pages = targets.filter((t) => t.type === "page" && typeof t.url === "string" && t.url.includes("kaggle.com/code/"));
  if (!slug) return pages[0];
  const needle = slug.toLowerCase();
  return pages.find((t) => t.url.toLowerCase().includes(needle)) ?? pages[0];
}

export interface BrowserLogs {
  found: boolean;
  tabUrl?: string;
  iframes: string[];
  lines: string[];
  totalLines: number;
  source: "notebook_dom" | "none";
  note?: string;
  /** Jupyter session JWT embedded in the proxy iframe URL (used to derive the session id). */
  jupyterSessionToken?: string;
}

/**
 * Reads the live output text of the notebook open in the editor tab.
 * Works while a Draft/interactive session is running, which the public API cannot see.
 */
export async function readNotebookOutputLines(port: number, slug?: string, targetId?: string): Promise<BrowserLogs> {
  const targets = await listCdpTargets(port);
  const editor = targetId
    ? targets.find((t) => t.id === targetId)
    : findEditorTarget(targets, slug);
  if (!editor?.webSocketDebuggerUrl) {
    return {
      found: false,
      iframes: [],
      lines: [],
      totalLines: 0,
      source: "none",
      note: `No Kaggle notebook editor tab found on DevTools port ${port}. Open the notebook (kaggle.com/code/<owner>/<slug>) in the debugging browser.`,
    };
  }

  const iframes = targets
    .filter((t) => t.type === "iframe" && typeof t.url === "string")
    .map((t) => t.url);

  const jupyterTarget = targets.find((t) => t.type === "iframe" && t.url.includes("jupyter-proxy"));

  let jupyterSessionToken: string | undefined;
  if (jupyterTarget) {
    const m = jupyterTarget.url.match(/[?&]session=([^&]+)/);
    if (m) jupyterSessionToken = decodeURIComponent(m[1]);
  }

  const collectExpr = `(() => {
    const out = [];
    const push = (s) => { if (s && s.trim()) out.push(s); };
    // JupyterLab / Notebook output areas, plus generic <pre> blocks used by stream output.
    const selectors = [
      '.jp-OutputArea-output', '.jp-RenderedText pre', '.output_area pre',
      '.jp-Cell-outputWrapper pre', 'pre'
    ];
    for (const sel of selectors) {
      for (const el of document.querySelectorAll(sel)) {
        const t = (el.innerText || el.textContent || '').trim();
        if (t) out.push(t);
      }
    }
    return JSON.stringify({ count: out.length, blocks: out });
  })()`;

  const results: string[] = [];
  // 1) the notebook iframe itself
  if (jupyterTarget?.webSocketDebuggerUrl) {
    try {
      const raw = await cdpEvaluate<string>(jupyterTarget.webSocketDebuggerUrl, collectExpr);
      const parsed = JSON.parse(raw ?? "{}") as { blocks?: string[] };
      if (Array.isArray(parsed.blocks)) results.push(...parsed.blocks);
    } catch {
      /* the iframe may be cross-origin locked; fall through to the parent tab */
    }
  }
  // 2) the editor tab (some layouts render outputs in the parent document)
  if (!results.length && editor.webSocketDebuggerUrl) {
    try {
      const raw = await cdpEvaluate<string>(editor.webSocketDebuggerUrl, collectExpr);
      const parsed = JSON.parse(raw ?? "{}") as { blocks?: string[] };
      if (Array.isArray(parsed.blocks)) results.push(...parsed.blocks);
    } catch {
      /* ignore */
    }
  }

  const lines = results
    .flatMap((block) => block.replace(/\r\n/g, "\n").split("\n"))
    .map((l) => l.trimEnd())
    .filter((l) => l.length > 0);

  return {
    found: lines.length > 0,
    tabUrl: editor.url,
    iframes,
    lines,
    totalLines: lines.length,
    source: lines.length ? "notebook_dom" : "none",
    jupyterSessionToken,
    note: lines.length
      ? undefined
      : "The editor tab was found but no output text was read. Make sure the notebook has run at least one cell and is visible (not backgrounded).",
  };
}
