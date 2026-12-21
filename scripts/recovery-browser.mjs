// Run like phase-one-browser.mjs, against a credential-free local production
// build. Simulates event ordering, not Android process eviction or a live SSO.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { xchacha20poly1305 } from "@noble/ciphers/chacha";

const { chromium } = createRequire(import.meta.url)("playwright-core");
const origin = "http://127.0.0.1:35792";
const me = {
  id: crypto.randomUUID(),
  cloud: true,
  email: "fixture@example.invalid",
  vault: "cc".repeat(32),
  keyTag: "a".repeat(64),
  sessionTag: "b".repeat(64),
};
const draft = "synthetic-draft";

// Use the app's own empty template in this disposable context. Two nonempty
// sessions exercise actual encryption, sync and selection; the rest allow scroll.
async function seed(page) {
  const prefix = "nc:v1:" + me.id + ":";
  const key = "store:chat-next-web-store";
  const db = (data) =>
    page.evaluate(
      async ({ name, key, data }) => {
        const read = (req) =>
          new Promise((resolve, reject) => {
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => reject(req.error);
          });
        const db = await read(indexedDB.open(name));
        try {
          const store = db
            .transaction("private", data ? "readwrite" : "readonly")
            .objectStore("private");
          if (data) return await read(store.put(new Uint8Array(data), key));
          return Array.from(await read(store.get(key)));
        } finally {
          db.close();
        }
      },
      { name: prefix + "data", key, data },
    );
  const box = (nonce) =>
    xchacha20poly1305(
      Buffer.from(me.vault, "hex"),
      nonce,
      Buffer.from(prefix + "db:" + key),
    );
  const bytes = Buffer.from(await db());
  const store = JSON.parse(
    Buffer.from(
      box(bytes.subarray(0, 24)).decrypt(bytes.subarray(24)),
    ).toString(),
  );
  store.state.sessions = Array.from({ length: 32 }, (_, i) => ({
    ...store.state.sessions[0],
    id: "row" + i,
    topic: "Fixture " + i,
    messages:
      i < 2
        ? [
            {
              id: "sample" + i,
              role: "assistant",
              date: "now",
              content: i
                ? "## Example\n\n$$x^2$$\n\n".repeat(900)
                : "synthetic-short",
            },
          ]
        : [],
  }));
  const nonce = crypto.getRandomValues(new Uint8Array(24));
  await db(
    Array.from(
      Buffer.concat([
        nonce,
        box(nonce).encrypt(Buffer.from(JSON.stringify(store))),
      ]),
    ),
  );
  await page.reload();
}

async function exercise(browser) {
  const ctx = await browser.newContext({
    isMobile: true,
    hasTouch: true,
    viewport: { width: 393, height: 852 },
    locale: "zh-CN",
    serviceWorkers: "block",
  });
  const page = await ctx.newPage();
  page.setDefaultTimeout(12000);
  const saved = new Map();
  let unexpected = 0,
    checks = 0,
    heads = 0,
    writes = 0,
    reads = 0,
    documents = 0,
    errors = 0;
  let answer = () => ({ json: me });
  let denyNextHeads = false;
  const denied = {
    status: 401,
    contentType: "text/html",
    body: "Access required",
  };
  page.on("pageerror", () => errors++);
  page.on("console", (event) => {
    if (event.text().includes("Content Security Policy")) errors++;
  });
  await ctx.route("**/*", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin === origin) {
      if (url.pathname === "/api/account") {
        checks++;
        return route.fulfill(await answer());
      }
      if (url.pathname === "/api/account/sync") {
        const { op, id, rev, kind, payload } = request.postDataJSON();
        const rows = (rows = []) => route.fulfill({ json: { rows } });
        if (op === "heads") {
          heads++;
          if (denyNextHeads) {
            denyNextHeads = false;
            return route.fulfill(denied);
          }
          return rows([...saved.values()].map(({ id, rev }) => ({ id, rev })));
        }
        if (op === "find" || op === "stage") return rows();
        if (op === "write") {
          if (rev !== 1 || kind !== "auto" || saved.has(id)) unexpected++;
          saved.set(id, { id, rev, kind, payload });
          // Commit, then lose the first receipt. Recovery must reconcile
          // the accepted manifest without producing a second revision.
          if (++writes === 1) return route.abort("failed");
          return rows([{ id, rev }]);
        }
        if (op === "read" && saved.has(id)) {
          reads++;
          return rows([saved.get(id)]);
        }
      }
      if (url.pathname === "/api/config") return route.fulfill({ json: {} });
      if (request.method() === "GET" && !url.pathname.startsWith("/api/")) {
        if (request.isNavigationRequest()) documents++;
        return route.continue();
      }
    }
    unexpected++;
    return route.abort();
  });
  // Model a suspended phone whose wall time advances while monotonic
  // ticks barely move. Keep browser timers and animation frames real.
  const ageLease = (ms) =>
    page.evaluate((offset) => {
      const now = Date.now;
      Date.now = () => now() + offset;
    }, ms);
  await page.goto(origin);
  const editor = page.locator("#chat-input");
  const cloud = page.locator('button[aria-label^="云同步 · "]');
  const synced = () =>
    page
      .locator('button[aria-label="云同步 · 文本已同步"]')
      .waitFor({ state: "attached" });
  const open = async (i) => {
    await page
      .locator('[data-rfd-draggable-id="row' + i + '"] button')
      .first()
      .tap();
    await page.waitForURL("**/#/chat");
    await page.locator('[data-reading-id="sample' + i + '"]').waitFor();
  };
  const back = async () => {
    await page.locator(".window-header .window-actions button").first().tap();
    await page.waitForURL("**/#/");
  };
  const hide = () =>
    page
      .evaluate(() => {
        Object.defineProperty(document, "hidden", {
          configurable: true,
          value: true,
        });
        Object.defineProperty(document, "visibilityState", {
          configurable: true,
          value: "hidden",
        });
        document.dispatchEvent(new Event("visibilitychange"));
        return document.body.inert;
      })
      .then(assert.ok);
  const show = (signal = false) =>
    page.evaluate((signal) => {
      delete document.hidden;
      delete document.visibilityState;
      if (signal) document.dispatchEvent(new Event("visibilitychange"));
    }, signal);
  const wake = () =>
    page.evaluate(() => {
      window.dispatchEvent(new PageTransitionEvent("pageshow"));
      document.dispatchEvent(new Event("resume"));
      window.dispatchEvent(new Event("focus"));
    });
  const interactive = () =>
    page.waitForFunction(
      () =>
        !document.hidden &&
        !document.body.inert &&
        !document.documentElement.dataset.ncStatus &&
        getComputedStyle(document.body).opacity === "1" &&
        getComputedStyle(document.documentElement).visibility === "visible",
    );
  const verify = () =>
    page.evaluate(() => window.dispatchEvent(new Event("nc-check-account")));
  const freshSync = async (before) => {
    await interactive();
    await synced();
    assert.equal(
      heads,
      before + 1,
      "each wake must complete one new heads request",
    );
    assert.equal(writes, 2);
  };
  const blocked = page.locator('main p[role="alert"]');
  const manualRecovery = async () => {
    const before = documents;
    assert.equal(await editor.count(), 0);
    answer = () => ({ json: me });
    await page.getByRole("button", { name: "重新检查" }).tap();
    await editor.waitFor();
    await synced();
    assert.equal(documents, before + 1);
    assert.equal(await editor.inputValue(), draft + "-offline");
  };
  await cloud.waitFor();
  await seed(page);
  await cloud.tap();
  const panel = page.locator("dialog[open]");
  await panel.getByText("同意并开启本机自动同步").tap();
  await panel.getByText("关闭", { exact: true }).tap();
  await synced();
  assert.equal(saved.size, 2);
  assert.equal(reads, 1);
  assert.equal(writes, 2);
  console.log("PASS dropped acknowledgement, two synthetic versions");
  await open(0);
  await editor.fill(draft);
  await back();

  // A blocked click leaves the list selected. No gesture may be replayed
  // when all wake notifications arrive early and the browser becomes visible.
  const list = page.locator('[class*="sidebar-body"]').first();
  assert.ok(
    await list.evaluate((el) => {
      el.scrollTop = 92;
      return el.scrollTop > 0;
    }),
  );
  await list.evaluate((el) => {
    el.scrollTop = 0;
  });
  await page.evaluate(() =>
    document.addEventListener("click", (e) => e.stopImmediatePropagation(), {
      once: true,
      capture: true,
    }),
  );
  await page.locator('[data-rfd-draggable-id="row1"] button').first().tap();
  assert.equal(new URL(page.url()).hash, "#/");
  let before = heads;
  await hide();
  await wake();
  await ageLease(120000);
  assert.equal(heads, before);
  assert.ok(await page.evaluate(() => document.body.inert));
  await show();
  await freshSync(before);
  assert.equal(new URL(page.url()).hash, "#/");
  await open(1);
  await page.locator("[data-reader-page]").waitFor();
  assert.equal(await editor.inputValue(), "");
  await back();
  await open(0);
  assert.equal(await editor.inputValue(), draft);
  console.log(
    "PASS early signals, no replay, next touch, long and short sessions",
  );

  // Network first. Delay the foreground events until after the account
  // check succeeds. A missed wake here used to leave the scheduler paused.
  before = heads;
  await hide();
  await ctx.setOffline(true);
  await ageLease(30 * 60000);
  await show();
  const granted = page.waitForResponse(origin + "/api/account");
  await ctx.setOffline(false);
  assert.ok((await granted).ok());
  await page.waitForFunction(() => !document.documentElement.dataset.ncPaused);
  await wake();
  await freshSync(before);
  assert.equal(await editor.inputValue(), draft);

  // UI first, still offline. Hold the online grant while events repeat.
  before = heads;
  await hide();
  await ctx.setOffline(true);
  await show(true);
  await interactive();
  await editor.fill(draft + "-offline");
  const check = Promise.withResolvers();
  answer = () => check.promise;
  const started = page.waitForRequest(origin + "/api/account");
  await ctx.setOffline(false);
  await started;
  await wake();
  await wake();
  assert.equal(heads, before);
  check.resolve({ json: me });
  answer = () => ({ json: me });
  await freshSync(before);
  assert.equal(await editor.inputValue(), draft + "-offline");
  console.log("PASS online first, UI first, delayed grant, repeated signals");

  // Open a long conversation during the stale network interval. Hide it
  // immediately after tapping the row, then hold the new account response.
  await back();
  before = heads;
  const initialDocs = documents;
  await ctx.setOffline(true);
  await page.locator('[data-rfd-draggable-id="row1"] button').first().tap();
  await hide();
  await ageLease(20 * 60000);
  await show(true);
  await interactive();
  await page.locator("[data-reader-page]").waitFor();
  assert.equal(await editor.inputValue(), "");
  const heldGrant = Promise.withResolvers();
  answer = () => heldGrant.promise;
  const newAccount = page.waitForRequest(origin + "/api/account");
  await ctx.setOffline(false);
  await newAccount;
  await wake();
  await back();
  await open(0);
  assert.equal(await editor.inputValue(), draft + "-offline");
  assert.equal(heads, before);
  heldGrant.resolve({ json: me });
  answer = () => ({ json: me });
  await freshSync(before);
  assert.equal(documents, initialDocs);
  console.log(
    "PASS long entry, offline suspension, switch during renewal, one scan",
  );

  const trace = await page.evaluate(() =>
    JSON.parse(sessionStorage.getItem("nc:ui-trace:v1")),
  );
  assert.ok(trace.length > 0 && trace.length <= 60);
  for (const row of trace) {
    assert.equal(row.length, 3);
    assert.match(row[0], /^[a-z-]+$/);
    assert.ok(row.slice(1).every(Number.isInteger));
  }
  assert.ok(trace.some(([name]) => name === "select"));
  for (const text of [
    me.email,
    me.id,
    draft,
    "sample0",
    "Fixture",
    "synthetic-short",
  ])
    assert.ok(!JSON.stringify(trace).includes(text));
  console.log("PASS content-free trace, no identity or draft");

  // Lose visibility after the route has settled, without resize/navigation.
  await page.waitForFunction(() =>
    JSON.parse(sessionStorage.getItem("nc:ui-trace:v1") || "[]").some(
      ([name]) => name === "reader",
    ),
  );
  const reader = page.locator("[data-nc-reader]");
  await reader.evaluate((node) => {
    node.parentElement.style.opacity = "0";
  });
  const fallback = page.getByRole("link", { name: "返回会话列表" });
  await fallback.waitFor({ timeout: 7000 });
  await reader.evaluate((node) => {
    node.parentElement.style.removeProperty("opacity");
  });
  await fallback.waitFor({ state: "detached", timeout: 4000 });
  assert.equal(await editor.inputValue(), draft + "-offline");
  console.log(
    "PASS late ancestor cover without resize, recovers without navigation",
  );

  // Independently simulate a mounted but transparent reading surface.
  // No reload or replay of a message is needed to reach the list again.
  await page.locator("[data-nc-reader]").evaluate((view) => {
    view.style.opacity = "0";
    window.dispatchEvent(new Event("resize"));
  });
  await page.getByRole("link", { name: "返回会话列表" }).tap();
  await page.waitForURL("**/#/");
  await page.locator("[data-nc-reader]").evaluateAll((views) => {
    for (const view of views) view.style.removeProperty("opacity");
  });
  await open(0);
  assert.equal(await editor.inputValue(), draft + "-offline");
  console.log("PASS reading surface fallback, list and draft without reload");

  const initial = documents;
  assert.equal(initial, 2, "unexpected reload before manual recovery");
  before = heads;
  let count = checks;
  const retry = Promise.withResolvers();
  answer = () => (checks === count + 1 ? denied : retry.promise);
  let attempts = 0;
  const recheck = page.waitForRequest(
    (req) => req.url() === origin + "/api/account" && ++attempts === 2,
  );
  await verify();
  await recheck;
  await wake();
  assert.ok(await page.evaluate(() => document.body.inert));
  assert.equal(heads, before);
  retry.resolve({ json: me });
  await freshSync(before);
  assert.equal(checks, count + 2);
  assert.equal(documents, initial);
  assert.equal(await editor.inputValue(), draft + "-offline");
  console.log("PASS temporary outer challenge concealed until a valid grant");

  // A host challenge received on the synchronization endpoint must
  // also pause private work, then retry from heads after a fresh grant.
  before = heads;
  denyNextHeads = true;
  answer = () => ({ json: me });
  const renewed = page.waitForResponse(origin + "/api/account");
  await hide();
  await show(true);
  assert.ok((await renewed).ok());
  await freshSync(before + 1);
  assert.equal(heads, before + 2);
  assert.equal(documents, initial);
  console.log("PASS sync challenge, revalidation, one new scan and no upload");

  count = checks;
  answer = () => denied;
  await verify();
  await blocked.waitFor();
  assert.equal(checks, count + 2);
  assert.match(await blocked.textContent(), /站点/);
  await page.getByText("本页故障诊断", { exact: true }).tap();
  const report = page.locator("details[open] pre");
  await report.filter({ hasText: /site-denied/ }).waitFor();
  assert.ok(!(await report.textContent()).includes(draft));
  await manualRecovery();

  // The browser paints but still reports hidden. Only a safe modal should
  // accept a tap. It cannot authorize access in place of the account server.
  await hide();
  const prompt = page.getByRole("dialog", { name: "恢复私人空间" });
  await prompt.waitFor();
  assert.ok(await page.evaluate(() => document.body.inert));
  await prompt.getByRole("button", { name: "重新检查" }).tap();
  await blocked.waitFor();
  await show(true);
  await manualRecovery();
  console.log("PASS operable recovery while private UI stays inert");
  count = checks;
  answer = () => ({ status: 403, json: {} });
  await verify();
  await blocked.waitFor();
  await wake();
  assert.equal(checks, count + 1);
  assert.equal(await editor.count(), 0);
  assert.deepEqual(
    { unexpected, errors, writes },
    { unexpected: 0, errors: 0, writes: 2 },
  );
  console.log("PASS bounded site retry, manual recovery and hard denial");
}
const browser = await chromium.launch({
  headless: true,
  executablePath: process.env.NC_TEST_CHROME,
  args: [
    "--disable-background-networking",
    "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1",
  ],
});
try {
  await exercise(browser);
  // A failed JS boot cannot rely on another JS timeout to explain a delay.
  const cold = await browser.newContext({
    javaScriptEnabled: false,
    serviceWorkers: "block",
  });
  const page = await cold.newPage();
  let calls = 0;
  await page.route("**/*", (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (
      url.origin === origin &&
      request.method() === "GET" &&
      !url.pathname.startsWith("/api/")
    ) {
      return route.continue();
    }
    calls++;
    return route.abort();
  });
  await page.goto(origin);
  await page.getByRole("heading", { name: "正在验证身份" }).waitFor();
  const hint = page.getByText(/若一直没有进展/);
  const opacity = () => hint.evaluate((el) => getComputedStyle(el).opacity);
  assert.equal(await opacity(), "0");
  // Poll from the test process. The page's JS and rAF callbacks are off.
  const deadline = Date.now() + 18000;
  while ((await opacity()) !== "1" && Date.now() < deadline)
    await new Promise((resolve) => setTimeout(resolve, 250));
  assert.equal(await opacity(), "1");
  assert.equal(await page.locator("textarea,.markdown-body").count(), 0);
  assert.equal(calls, 0);
  console.log("PASS delayed help with scripts disabled and no API access");
  await cold.close();
} finally {
  await browser.close();
}
