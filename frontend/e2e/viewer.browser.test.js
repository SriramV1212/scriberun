// @vitest-environment node
/**
 * The export viewer in a real browser: the built file, opened from `file://` with the network
 * blocked. jsdom cannot show what matters most here (that the page boots from one inlined script,
 * that its security policy holds, and that it never reaches for the network), so this builds the
 * viewer, makes export files from fixture runs (one with hostile content), and drives headless
 * Chrome over the DevTools protocol, with no extra dependency.
 *
 * It needs Chrome or Chromium: set CHROME_PATH, or have Google Chrome, Chromium or a Playwright
 * browser installed. Without one the tests are skipped, unless SCRIBERUN_REQUIRE_BROWSER=1 is set
 * (for CI), which makes a missing browser a failure.
 */
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { build } from "vite";
import { embedBundle } from "../src/embed.ts";
import { contentSecurityPolicy, escapeInlineScript } from "../src/inlineScript.ts";
import { applyExportOptions } from "../src/exporting.ts";
import { BUNDLE_RUN_ID, bundleOf, HOSTILE_PATH, hostileBundle } from "../src/test-bundles.ts";

const NOW = "2026-12-01T09:30:00Z";

function findChrome() {
  const candidates = [process.env.CHROME_PATH, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/usr/bin/google-chrome", "/usr/bin/google-chrome-stable", "/usr/bin/chromium", "/usr/bin/chromium-browser"];
  for (const root of [join(homedir(), "Library/Caches/ms-playwright"), join(homedir(), ".cache/ms-playwright")]) {
    if (!existsSync(root)) continue;
    for (const dir of readdirSync(root).sort().reverse()) {
      if (!dir.startsWith("chromium_headless_shell")) continue;
      for (const arch of readdirSync(join(root, dir))) candidates.push(join(root, dir, arch, "chrome-headless-shell"));
    }
  }
  return candidates.find((path) => path && existsSync(path)) ?? null;
}

const chrome = findChrome();
const required = process.env.SCRIBERUN_REQUIRE_BROWSER === "1";
const suite = chrome || required ? describe : describe.skip;

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

/** A minimal DevTools protocol client for one page. */
class Page {
  constructor(socket) {
    this.socket = socket;
    this.next = 0;
    this.pending = new Map();
    this.handlers = [];
    socket.addEventListener("message", (event) => {
      const message = JSON.parse(event.data);
      if (message.id && this.pending.has(message.id)) {
        const { resolve: ok, reject } = this.pending.get(message.id);
        this.pending.delete(message.id);
        message.error ? reject(new Error(message.error.message)) : ok(message.result);
      } else if (message.method) {
        for (const handler of this.handlers) handler(message);
      }
    });
  }
  send(method, params = {}) {
    return new Promise((ok, reject) => {
      const id = ++this.next;
      this.pending.set(id, { resolve: ok, reject });
      this.socket.send(JSON.stringify({ id, method, params }));
    });
  }
  on(handler) {
    this.handlers.push(handler);
  }
  async evaluate(expression) {
    const result = await this.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) throw new Error(`Page error: ${result.exceptionDetails.exception?.description ?? result.exceptionDetails.text}`);
    return result.result.value;
  }
  async waitFor(expression, what, timeout = 10000) {
    const until = Date.now() + timeout;
    while (Date.now() < until) {
      if (await this.evaluate(expression)) return;
      await sleep(50);
    }
    throw new Error(`Timed out waiting for ${what}`);
  }
}

let work;
let browser;
let port;
const files = {};
let template = "";

beforeAll(async () => {
  if (!chrome) throw new Error("SCRIBERUN_REQUIRE_BROWSER=1 but no Chrome or Chromium was found (set CHROME_PATH).");
  work = mkdtempSync(join(tmpdir(), "scriberun-viewer-"));
  // The real viewer build, into a scratch folder.
  const out = join(work, "dist");
  await build({
    configFile: resolve("vite.viewer.config.ts"),
    logLevel: "silent",
    build: { outDir: out, emptyOutDir: true },
  });
  template = readFileSync(join(out, "viewer.html"), "utf8");
  const make = (name, bundle, options) => {
    const path = join(work, `${name}.html`);
    writeFileSync(path, embedBundle(template, applyExportOptions(bundle, options, NOW)));
    files[name] = pathToFileURL(path).href;
  };
  make("hostile", hostileBundle(), { analysis: true, activity: true });
  make("default", bundleOf(), { analysis: true, activity: false });
  make("blind", bundleOf(), { analysis: false, activity: false });

  const profile = join(work, "profile");
  const args = ["--remote-debugging-port=0", `--user-data-dir=${profile}`, "--no-first-run", "--no-default-browser-check", "--disable-gpu", "--window-size=1400,900"];
  if (!chrome.includes("headless_shell")) args.push("--headless=new");
  browser = spawn(chrome, [...args, "about:blank"], { stdio: "ignore" });
  const portFile = join(profile, "DevToolsActivePort");
  for (let i = 0; i < 100 && !existsSync(portFile); i++) await sleep(100);
  port = Number(readFileSync(portFile, "utf8").split("\n")[0]);
}, 120000);

afterAll(async () => {
  if (browser) {
    const closed = new Promise((done) => browser.once("exit", done));
    browser.kill();
    await closed;
  }
  // Chrome may still be writing its profile for a moment after it exits.
  if (work) rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

/** Open a file in a new tab, recording every request and problem the page makes. */
async function open(name, hash = "", ready = `document.querySelector("h1") !== null`) {
  const target = await (await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: "PUT" })).json();
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((ok) => socket.addEventListener("open", ok));
  const page = new Page(socket);
  page.requests = [];
  page.problems = [];
  page.violations = [];
  page.close = () => socket.close();
  page.on((message) => {
    if (message.method === "Network.requestWillBeSent") page.requests.push(message.params.request.url);
    if (message.method === "Runtime.exceptionThrown") page.problems.push(message.params.exceptionDetails.exception?.description ?? message.params.exceptionDetails.text);
    if (message.method === "Runtime.consoleAPICalled" && message.params.type === "error") page.problems.push(message.params.args.map((a) => a.value ?? a.description).join(" "));
    if (message.method === "Log.entryAdded" && message.params.entry.level === "error") page.violations.push(message.params.entry.text);
    // Any request that is not a local file is refused, so the page could not reach out even if it tried.
    if (message.method === "Fetch.requestPaused") page.send("Fetch.failRequest", { requestId: message.params.requestId, errorReason: "BlockedByClient" });
  });
  await page.send("Network.enable");
  await page.send("Runtime.enable");
  await page.send("Log.enable");
  await page.send("Page.enable");
  await page.send("Fetch.enable", { patterns: [{ urlPattern: "http*" }, { urlPattern: "ws*" }] });
  await page.send("Page.navigate", { url: files[name] + hash });
  await page.waitFor(ready, "the page to render");
  return page;
}

const text = (selector) => `(document.querySelector(${JSON.stringify(selector)})?.textContent ?? "")`;
const click = (label, within = "document") => `(() => { const b = [...${within}.querySelectorAll("button, a")].find((e) => e.textContent.trim().startsWith(${JSON.stringify(label)})); b?.click(); return Boolean(b); })()`;

suite("the built export viewer, opened from a file with the network blocked", { timeout: 40000 }, () => {
  it("boots from its single inline script and shows the Overview of a saved copy", async () => {
    const page = await open("default");
    expect(await page.evaluate(text("h1"))).toBe("Reject empty names");
    expect(await page.evaluate(text(".export-banner"))).toContain("Saved copy");
    expect(await page.evaluate(`document.querySelector(".export-banner__left")?.textContent`)).toContain("the activity log, shell commands and local paths");
    await page.waitFor(`document.body.textContent.includes("Behavioral changes")`, "the overview sections");
    expect(await page.evaluate(`document.body.textContent.includes("Greeting a user")`)).toBe(true);
    // No run list, no Export; Details stays.
    expect(await page.evaluate(`[...document.querySelectorAll("a, button")].some((e) => e.textContent.trim() === "Runs" || e.getAttribute("aria-label") === "Export")`)).toBe(false);
    expect(await page.evaluate(`Boolean(document.querySelector('button[aria-label="Details"]'))`)).toBe(true);
    expect(await page.evaluate(`document.scripts.length`)).toBe(2);
    expect(page.problems).toEqual([]);
    page.close();
  });

  it("carries its own code without any sequence an HTML parser reacts to", () => {
    const open = template.lastIndexOf('<script type="module"');
    const code = template.slice(template.indexOf(">", open) + 1, template.lastIndexOf("</script>"));
    expect(code.length).toBeGreaterThan(100000);
    // Booleans, so a failure does not print the whole script.
    expect({ closingTag: /<\/script/i.test(code), comment: code.includes("<!--"), openingTag: /<script/i.test(code) }).toEqual({
      closingTag: false,
      comment: false,
      openingTag: false,
    });
    // The page is the template's two scripts and nothing more.
    expect(template.match(/<script/gi)).toHaveLength(2);
    expect(template.match(/<\/script/gi)).toHaveLength(2);
  });

  it("needs the escaping: the same code unescaped breaks an inline script, escaped it runs", async () => {
    const code = 'window.__probe = ["</script>", "<!--", "<script>", /<!--/.test("a <!-- b")].join("|");';
    const sealed = async (inline) => `<!doctype html><html><head><meta charset="UTF-8"><meta http-equiv="Content-Security-Policy" content="${await contentSecurityPolicy(inline)}"><title>probe</title><script type="module">${inline}</script></head><body><h1>probe</h1></body></html>`;
    for (const [name, inline] of [["escaped", escapeInlineScript(code)], ["raw", code]]) {
      writeFileSync(join(work, `${name}.html`), await sealed(inline));
      files[name] = pathToFileURL(join(work, `${name}.html`)).href;
    }
    const run = async (name) => {
      const page = await open(name, "", `document.readyState === "complete"`);
      await sleep(300);
      const value = await page.evaluate(`window.__probe ?? null`);
      page.close();
      return value;
    };
    // The same value, as long as the sequences are escapes.
    expect(await run("escaped")).toBe("</script>|<!--|<script>|true");
    // Unescaped, the first </script> ends the script early: the hazard is real.
    expect(await run("raw")).toBeNull();
  });

  it("makes no network request and is fully self-contained", async () => {
    const page = await open("default", `#/runs/${BUNDLE_RUN_ID}/files?file=greeter.py`);
    await page.waitFor(`document.querySelector('[aria-label="Diff of greeter.py"]') !== null`, "the diff");
    await page.evaluate(click("Details"));
    await sleep(500);
    // Only the file itself was ever requested: nothing local, nothing remote.
    expect(page.requests.filter((url) => url !== files.default && !url.startsWith("data:"))).toEqual([]);
    const resources = await page.evaluate(`performance.getEntriesByType("resource").map((e) => e.name)`);
    expect(resources).toEqual([]);
    expect(page.problems).toEqual([]);
    page.close();
  });

  it("explores the run: explorer, groupings, explanation, diff, Show in diff and related files", async () => {
    const page = await open("default", `#/runs/${BUNDLE_RUN_ID}/files?file=greeter.py`);
    await page.waitFor(`document.querySelector('[aria-label="Diff of greeter.py"]') !== null`, "the diff");
    expect(await page.evaluate(`document.querySelector('[aria-label="Diff of greeter.py"]').textContent.includes("raise ValueError")`)).toBe(true);
    expect(await page.evaluate(text('[aria-label="Agent\'s explanation of this file"]'))).toContain("Builds the greeting text.");
    // Syntax colouring is on.
    expect(await page.evaluate(`document.querySelectorAll('[aria-label="Diff of greeter.py"] .tok--kw').length > 0`)).toBe(true);
    // Both groupings list every changed file.
    const changed = `[...document.querySelectorAll('[aria-label="Changed files"] .tree__file:not(.tree__file--context)')].map((b) => b.title).sort().join(",")`;
    const inFolders = await page.evaluate(changed);
    expect(await page.evaluate(click("By function", `document.querySelector('[aria-label="Changed files"]')`))).toBe(true);
    await page.waitFor(`document.querySelector('[aria-label="Greeting"]') !== null`, "the function groups");
    expect(await page.evaluate(changed)).toBe(inFolders);
    // Show in diff marks the matching line.
    expect(await page.evaluate(click("Show in diff"))).toBe(true);
    await page.waitFor(`document.querySelectorAll(".line--focus").length === 1`, "the matched line");
    // A related file opens within the copy.
    expect(await page.evaluate(click("test_greeter.py", `document.querySelector('[aria-label="Agent\\'s explanation of this file"]')`))).toBe(true);
    await page.waitFor(`document.querySelector("h2")?.textContent === "test_greeter.py" || document.body.textContent.includes("def test_empty")`, "the related file");
    // Inline and side-by-side diffs.
    await page.evaluate(click("Inline"));
    await page.waitFor(`document.querySelector('[aria-label="Diff of tests/test_greeter.py"]') !== null`, "the diff after switching layout");
    expect(await page.evaluate(`document.querySelector('[aria-label="Diff of tests/test_greeter.py"]').textContent.includes("def test_empty")`)).toBe(true);
    expect(page.problems).toEqual([]);
    page.close();
  });

  it("has both themes", async () => {
    const page = await open("default");
    const background = () => page.evaluate(`getComputedStyle(document.body).backgroundColor`);
    await page.evaluate(click("Light"));
    const light = await background();
    await page.evaluate(click("Dark"));
    const dark = await background();
    expect(light).not.toBe(dark);
    expect(await page.evaluate(`document.documentElement.dataset.theme`)).toBe("dark");
    page.close();
  });

  it("shows hostile text as text and runs none of it", async () => {
    const page = await open("hostile", `#/runs/${BUNDLE_RUN_ID}/files?file=${encodeURIComponent(HOSTILE_PATH)}`);
    await page.waitFor(`document.querySelector('[aria-label="Diff of ${HOSTILE_PATH}"]') !== null`, "the hostile file's diff");
    expect(await page.evaluate(text('[aria-label="Diff of ' + HOSTILE_PATH + '"]'))).toContain('<script>window.__pwned = "file"</script>');
    expect(await page.evaluate(`typeof window.__pwned`)).toBe("undefined");
    // Only the page's own two scripts exist, and no element came from the data.
    expect(await page.evaluate(`document.scripts.length`)).toBe(2);
    expect(await page.evaluate(`document.querySelectorAll("img, iframe, b").length`)).toBe(0);
    expect(page.problems).toEqual([]);
    page.close();
  });

  it("shows hostile text in the heading, the Overview and the prompt without breaking the page", async () => {
    const page = await open("hostile");
    await page.waitFor(`document.body.textContent.includes("Behavioral changes")`, "the overview");
    expect(await page.evaluate(text("h1"))).toContain("</script>");
    await page.evaluate(click("Details"));
    await page.waitFor(`document.querySelector('[aria-label="Prompt text"]') !== null`, "the prompt");
    expect(await page.evaluate(text('[aria-label="Prompt text"]'))).toContain("</script><script>window.__pwned");
    expect(await page.evaluate(`typeof window.__pwned`)).toBe("undefined");
    expect(page.problems).toEqual([]);
    page.close();
  });

  it("says what a blind copy left out, and still shows the observed diffs", async () => {
    const page = await open("blind", `#/runs/${BUNDLE_RUN_ID}/files?file=greeter.py`);
    await page.waitFor(`document.querySelector('[aria-label="Diff of greeter.py"]') !== null`, "the diff");
    expect(await page.evaluate(text(".export-banner"))).toContain("the agent's analysis");
    expect(await page.evaluate(`document.querySelector('[aria-label="Agent\\'s explanation of this file"]')`)).toBeNull();
    expect(await page.evaluate(text('[aria-label="Run status"]'))).toContain("Analysis not included");
    page.close();
  });

  it("is sealed by its security policy: no injected script runs and no request can be made", async () => {
    const page = await open("default");
    const policy = await page.evaluate(`document.querySelector('meta[http-equiv="Content-Security-Policy"]').content`);
    expect(policy).toMatch(/^default-src 'none'; script-src 'sha256-[A-Za-z0-9+/=]+'/);
    // An inline script that is not the page's own is refused.
    await page.evaluate(`(() => { const s = document.createElement("script"); s.textContent = "window.__injected = 1"; document.head.append(s); })()`);
    expect(await page.evaluate(`typeof window.__injected`)).toBe("undefined");
    // So is every kind of request, before it reaches the network.
    const outcome = await page.evaluate(`fetch("http://127.0.0.1:9/probe").then(() => "reached", () => "blocked")`);
    expect(outcome).toBe("blocked");
    expect(page.requests.filter((url) => url.startsWith("http"))).toEqual([]);
    page.close();
  });
});
