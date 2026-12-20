// Optional offline regression. Run against a disposable, credential-free
// standalone build on loopback only. See docs/phase-one.md. No stored profile.
import { createRequire } from "node:module";
import assert from "node:assert/strict";
import { xchacha20poly1305 } from "@noble/ciphers/chacha";

const { chromium } = createRequire(import.meta.url)("playwright-core");
const origin = "http://127.0.0.1:35792";
const raw = process.argv.includes("--raw");
const browser = await chromium.launch({
  headless: true,
  executablePath: process.env.NC_TEST_CHROME,
  args: [
    "--disable-background-networking",
    "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1",
  ],
});

async function exercise() {
  const ctx = await browser.newContext({
    isMobile: true,
    hasTouch: true,
    viewport: { width: 393, height: 852 },
    locale: "zh-CN",
    serviceWorkers: "block",
  });
  const me = {
    id: "00000000-0000-4000-8000-000000000008",
    vault: "d0".repeat(32),
    sessionTag: "1".repeat(64),
    keyTag: "2".repeat(64),
    email: "fixture@example.invalid",
  };
  const page = await ctx.newPage();
  let status = 200,
    checks = 0,
    unexpected = 0,
    errors = 0,
    violations = 0;
  page.on("pageerror", () => errors++);
  page.on("console", (event) => {
    if (event.text().includes("Content Security Policy")) violations++;
  });
  await ctx.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (url.origin === origin) {
      if (url.pathname === "/api/account") {
        checks++;
        return route.fulfill({ status, json: status === 200 ? me : {} });
      }
      if (url.pathname === "/api/config") return route.fulfill({ json: {} });
      if (
        !url.pathname.startsWith("/api/") &&
        route.request().method() === "GET"
      )
        return route.continue();
    }
    unexpected++;
    return route.abort();
  });
  page.setDefaultTimeout(12000);
  const editor = page.locator("#chat-input");
  const reader = page.locator("[data-reader-page]");
  const body = page.locator("[data-nc-reader]");
  await page.goto(origin);
  await editor.waitFor();
  if (process.argv.includes("--privacy")) {
    await page.locator('button[aria-label="本机隐私设置"]').tap();
    const policy = page.locator("dialog[open] select");
    assert.equal(await policy.inputValue(), "off");
    await policy.selectOption("0");
    await page.getByRole("button", { name: "保存设置" }).tap();
    await policy.waitFor({ state: "detached" });
    await page.evaluate(() =>
      window.dispatchEvent(
        new PageTransitionEvent("pagehide", { persisted: true }),
      ),
    );
    const login = page.locator("input[name=email]");
    await login.waitFor();
    assert.equal(await body.count(), 0);
    const before = checks;
    await page.reload();
    await login.waitFor();
    assert.equal(before, checks);
    assert.equal(await body.count(), 0);
  } else {
    // Use the app's fresh template and storage format, in this new context.
    const prefix = "nc:v1:" + me.id + ":";
    const record = "store:chat-next-web-store";
    const db = async (payload) =>
      page.evaluate(
        async ({ name, record, payload }) => {
          const read = (req) =>
            new Promise((resolve, reject) => {
              req.onsuccess = () => resolve(req.result);
              req.onerror = () => reject(req.error);
            });
          const database = await read(indexedDB.open(name));
          try {
            const store = database
              .transaction("private", payload ? "readwrite" : "readonly")
              .objectStore("private");
            if (payload)
              return await read(
                store.put(
                  Uint8Array.from(atob(payload), (c) => c.charCodeAt(0)),
                  record,
                ),
              );
            return Array.from(await read(store.get(record)));
          } finally {
            database.close();
          }
        },
        { name: prefix + "data", record, payload },
      );
    const crypt = (nonce) =>
      xchacha20poly1305(
        Buffer.from(me.vault, "hex"),
        nonce,
        Buffer.from(prefix + "db:" + record),
      );
    const bytes = Buffer.from(await db());
    const store = JSON.parse(
      Buffer.from(
        crypt(bytes.subarray(0, 24)).decrypt(bytes.subarray(24)),
      ).toString(),
    );
    const text = (
      "## 频谱  \n\n$$\nF(s)=\\int_0^\\infty f(t)e^{-st}dt\n$$\n\n~~~matlab\ny=fft(x);\n~~~\n\n| A | B |\n|---|---|\n|1|2|\n\n这是课程设计与复数矩阵的合成测试。" +
      "F".repeat(55) +
      "\n\n"
    ).repeat(240);
    const template = store.state.sessions[0];
    store.state.sessions = ["one", "two"].map((id, i) => ({
      ...template,
      id,
      topic: "Demo " + id,
      messages: [
        {
          id: "msg" + id,
          role: "assistant",
          date: "now",
          content: i ? "short" : text,
        },
      ],
    }));
    const nonce = crypto.getRandomValues(new Uint8Array(24));
    await db(
      Buffer.concat([
        nonce,
        crypt(nonce).encrypt(Buffer.from(JSON.stringify(store))),
      ]).toString("base64"),
    );
    await page.reload();
    await reader.waitFor();

    const touch = async (id) => {
      const btn = page
        .locator('[data-rfd-draggable-id="' + id + '"] button')
        .first();
      await btn.scrollIntoViewIfNeeded();
      const b = await btn.boundingBox();
      const cdp = await ctx.newCDPSession(page);
      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchStart",
        touchPoints: [{ x: b.x + b.width / 2, y: b.y + b.height / 2 }],
      });
      await page.waitForTimeout(185);
      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchEnd",
        touchPoints: [],
      });
      await cdp.detach();
      await page.waitForURL("**/#/chat");
      await page.locator('[data-reading-id="msg' + id + '"]').waitFor();
    };
    const list = async () => {
      await page.evaluate(() => {
        location.hash = "#/";
      });
      await page.waitForTimeout(450); // Sidebar transition.
    };
    const anchor = () =>
      body.evaluate((node) => {
        const top = node.getBoundingClientRect().top;
        const first = [...node.querySelectorAll("[data-block-offset]")].find(
          (el) => el.getBoundingClientRect().bottom > top,
        );
        return [
          first.dataset.blockOffset,
          Math.round(first.getBoundingClientRect().top - top),
          node.scrollTop,
        ];
      });
    await touch("one");
    await editor.fill("draft-demo");
    const nav = page.locator('nav[aria-label="长消息翻页"]');
    if (raw) await nav.getByText("原文", { exact: true }).click();
    await nav.getByText("下页", { exact: true }).click();
    for (let i = 0; i < 2; i++) {
      await body.evaluate((el) => {
        el.scrollTop = 720;
      });
      await page.waitForTimeout(750);
    }
    const mark = await anchor();
    assert.equal(mark[2], 720);
    async function restored() {
      await reader.waitFor();
      await page.waitForTimeout(2400);
      assert.equal(await reader.getAttribute("data-reader-page"), "1");
      assert.equal(await editor.inputValue(), "draft-demo");
      const current = await anchor();
      assert.equal(current[0], mark[0]);
      assert.ok(Math.abs(current[1] - mark[1]) <= 2);
      if (raw) assert.equal(current[2], 720);
      else {
        assert.ok(await reader.locator(".katex").count());
        assert.ok(await reader.locator("code.hljs").count());
      }
      console.log("PASS page 2, anchor and scroll", current);
    }
    await list();
    await touch("two");
    assert.equal(await editor.inputValue(), "");
    await list();
    await touch("one");
    await restored();
    await page.reload();
    await restored();
    await page.evaluate(() =>
      window.dispatchEvent(
        new PageTransitionEvent("pagehide", { persisted: true }),
      ),
    );
    assert.ok(await page.evaluate(() => document.body.inert));
    await page.evaluate(() =>
      window.dispatchEvent(
        new PageTransitionEvent("pageshow", { persisted: true }),
      ),
    );
    await page.waitForFunction(
      () => !document.body.inert && !document.documentElement.dataset.ncPaused,
    );
    status = 503;
    await page.evaluate(() =>
      window.dispatchEvent(new Event("nc-check-account")),
    );
    await page.waitForSelector("html[data-nc-paused]");
    await editor.fill("draft-weak");
    await page.setViewportSize({ width: 844, height: 390 });
    await page.waitForTimeout(700);
    // A cancelled sidebar resize must not capture subsequent movements.
    assert.ok(
      await page.evaluate(async () => {
        const width = () =>
          document.documentElement.style.getPropertyValue("--sidebar-width");
        const before = width();
        const pointer = (type, x) =>
          new PointerEvent(type, { bubbles: true, clientX: x, pointerId: 5 });
        document
          .querySelector('[class*="sidebar-drag"]')
          .dispatchEvent(pointer("pointerdown", 25));
        window.dispatchEvent(pointer("pointercancel", 25));
        window.dispatchEvent(pointer("pointermove", 230));
        window.dispatchEvent(pointer("pointerup", 230));
        await new Promise((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(resolve)),
        );
        return !!before && width() === before;
      }),
    );
    await touch("two");
    assert.equal(await editor.inputValue(), "");
    await touch("one");
    assert.equal(await editor.inputValue(), "draft-weak");
    status = 200;
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    await page.waitForFunction(
      () => !document.documentElement.dataset.ncPaused,
    );
    await page
      .locator('[data-reading-id="msgone"] [class*="chat-message-edit"] button')
      .first()
      .evaluate((button) => button.click());
    const popup = page.locator(".modal-mask textarea");
    await popup.waitFor();
    assert.equal((await popup.inputValue()).length, text.length);
    status = 403;
    await page.evaluate(() =>
      window.dispatchEvent(new Event("nc-check-account")),
    );
    await page.locator('main p[role="alert"]').waitFor();
    assert.equal(
      await page
        .locator(".modal-mask,#__measure,#chat-input,[data-reading-id]")
        .count(),
      0,
    );
    assert.equal(
      await page.evaluate(() =>
        document.body.textContent.includes("draft-weak"),
      ),
      false,
    );
  }
  assert.deepEqual(
    { unexpected, errors, violations },
    { unexpected: 0, errors: 0, violations: 0 },
  );
  console.log("PASS isolated Chromium regression", checks);
}
try {
  await exercise();
} finally {
  await browser.close();
}
