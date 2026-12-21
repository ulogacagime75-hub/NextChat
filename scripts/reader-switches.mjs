// Optional --switches fixture for phase-one-browser.mjs. Synthetic data only.
import assert from "node:assert/strict";

const prefillOnly = process.argv.includes("--prefill");
const slow = process.argv.includes("--slow-cpu");
let source;

export function addHistory(session, text) {
  const message = session.messages[0];
  message.content = text.repeat(9);
  if (prefillOnly) {
    source = message.content;
    return;
  }
  session.messages.unshift(
    ...Array.from({ length: 60 }, (_, index) => ({
      ...message,
      id: "line" + index,
      content:
        index % 3 === 0
          ? "X".repeat(16384)
          : "### 频谱分析\n\n" + "这是普通历史消息。".repeat(24),
    })),
  );
}

export async function exerciseSwitches(page) {
  const row = (id) =>
    page.locator('[data-rfd-draggable-id="' + id + '"] button').first();
  const back = page.locator('button[title="查看消息列表"]');
  const body = page.locator("[data-nc-reader]");
  const editor = page.locator("#chat-input");
  const reader = page.locator("[data-reader-page]");
  const open = async (id, twice) => {
    const box = await row(id).boundingBox();
    const tap = () =>
      page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
    await tap();
    if (twice) await tap();
    await page.waitForURL("**/#/chat");
    await page.locator('[data-reading-id="msg' + id + '"]').waitFor();
    await back.waitFor();
    assert.equal(await page.evaluate(() => document.body.inert), false);
  };
  const list = async () => {
    await back.tap();
    await page.waitForURL("**/#/");
    await row("one").waitFor();
  };
  // Check the first style recalculation, not just the settled page. A
  // visibility transition on a descendant can outlive its hidden sidebar.
  await page.evaluate(() => {
    const panel = document.querySelector("[data-nc-sidebar]");
    const stats = (window.sidebarStats = {
      switches: 0,
      visible: 0,
      hittable: 0,
    });
    new MutationObserver(() => {
      if (getComputedStyle(panel).visibility !== "hidden") return;
      stats.switches++;
      for (const button of panel.querySelectorAll("button.clickable")) {
        if (getComputedStyle(button).visibility === "visible") stats.visible++;
        const box = button.getBoundingClientRect();
        if (
          button.contains(
            document.elementFromPoint(
              box.x + box.width / 2,
              box.y + box.height / 2,
            ),
          )
        )
          stats.hittable++;
      }
    }).observe(panel, { attributes: true, attributeFilter: ["class"] });
  });
  await open("one");
  await editor.fill("sample-draft");
  await reader.getByText("下页", { exact: true }).tap();
  await list();
  if (prefillOnly) {
    const cdp = await page.context().newCDPSession(page);
    if (slow) await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 });
    await page.evaluate(() => {
      window.cross = [];
      window.busy = [];
      for (const name of ["click", "dblclick"])
        document.addEventListener(
          name,
          (event) => {
            const target = event.target.closest("[data-rfd-draggable-id]")
              ? "list"
              : event.target.closest("[data-reader-page]")
              ? "message"
              : "other";
            window.cross.push([name, event.detail, target]);
          },
          true,
        );
      new PerformanceObserver((entries) => {
        for (const entry of entries.getEntries())
          window.busy.push(entry.duration);
      }).observe({ entryTypes: ["longtask"] });
    });
    const initial = await cdp.send("Memory.getDOMCounters");
    await page.waitForTimeout(180);
    await open("one", true);
    await page.waitForTimeout(600);
    const observed = await page.evaluate(() => ({
      inputLength: document.querySelector("#chat-input").value.length,
      events: window.cross,
      longestTask: Math.max(0, ...window.busy),
    }));
    console.log(
      "Isolated paginated double tap, CPU rate",
      slow ? 4 : 1,
      observed,
    );
    console.log(
      "DOM before and after the gesture",
      initial,
      await cdp.send("Memory.getDOMCounters"),
    );
    assert.deepEqual(observed.events, [
      ["click", 1, "list"],
      ["click", 2, "message"],
      ["dblclick", 2, "message"],
    ]);
    assert.ok(
      (await editor.inputValue()) === "sample-draft",
      "the title tap replaced a draft",
    );
    assert.equal(await page.locator(".modal-mask").count(), 0);
    assert.equal(await reader.getAttribute("data-reader-page"), "1");
    await cdp.detach();
    // The same intentional gesture in one message is still available.
    const target = reader.locator(".markdown-body");
    for (const action of ["取消", "确认"]) {
      await target.evaluate((node) => {
        for (const [type, detail] of [
          ["click", 1],
          ["click", 2],
          ["dblclick", 2],
        ])
          node.dispatchEvent(new MouseEvent(type, { bubbles: true, detail }));
      });
      await page
        .locator(".modal-mask")
        .getByText(action, { exact: true })
        .last()
        .click();
      await page.locator(".modal-mask").waitFor({ state: "detached" });
      if (action === "取消")
        assert.ok((await editor.inputValue()) === "sample-draft");
    }
    assert.ok(
      (await editor.inputValue()) === source,
      "confirmation should insert the complete source",
    );
    await list();
    return;
  }
  await open("two");
  await list();
  await page.evaluate(() => {
    window.durations = [];
    window.starts = [];
    window.longTasks = [];
    document.addEventListener(
      "touchstart",
      (event) => {
        if (event.target.closest('[data-rfd-draggable-id="one"]'))
          window.starts.push(performance.now());
      },
      { capture: true, passive: true },
    );
    const tasks = new PerformanceObserver((list) => {
      for (const entry of list.getEntries())
        window.longTasks.push(entry.duration);
    });
    tasks.observe({ entryTypes: ["longtask"] });
  });
  // Compare the same settled short view, with unreachable detached nodes
  // collected, outside the touch timing windows. Report, don't use a device-
  // dependent counter or frame budget as an acceptance threshold.
  const cdp = await page.context().newCDPSession(page);
  if (slow) {
    page.setDefaultTimeout(45000);
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 });
    console.log("4x CPU slowdown for repeated switches");
  }
  async function sample() {
    await cdp.send("HeapProfiler.collectGarbage");
    return cdp.send("Memory.getDOMCounters");
  }
  const counts = [await sample()];
  for (let i = 0; i < 8; i++) {
    await open("one", i % 2 === 1);
    await page.evaluate(
      () =>
        new Promise((done) =>
          requestAnimationFrame(() =>
            requestAnimationFrame(() => {
              window.durations.push(
                Math.round(performance.now() - window.starts[0]),
              );
              window.starts = [];
              done();
            }),
          ),
        ),
    );
    assert.ok(
      (await editor.inputValue()) === "sample-draft",
      "a title tap changed the draft",
    );
    assert.equal(await page.locator(".modal-mask").count(), 0);
    assert.equal(await reader.getAttribute("data-reader-page"), "1");
    await body.evaluate((node) => {
      node.dispatchEvent(new PointerEvent("pointerdown"));
      node.scrollTop = node.scrollHeight - node.clientHeight - 250;
    });
    await page.waitForFunction(() => {
      const node = document.querySelector("[data-nc-reader]");
      return (
        node.scrollTop > 0 &&
        node.scrollTop + node.clientHeight < node.scrollHeight
      );
    });
    await list();
    await open("two");
    assert.equal(await editor.inputValue(), "");
    await list();
    if (i === 3 || i === 7) counts.push(await sample());
  }
  console.log("Same view at 0/4/8 cycles after garbage collection", counts);
  await cdp.detach();
  await page.evaluate(() => {
    location.hash = "#/Chat";
  });
  await back.waitFor();
  assert.equal(await page.locator("[data-nc-sidebar]").count(), 1);
  await list();
  // Deliberately dispatch a second activation before the route has committed.
  const count = await row("one").evaluate((button) => {
    const before = history.length;
    button.click();
    button.click();
    return history.length - before;
  });
  await back.waitFor();
  const returnCount = await back.evaluate((button) => {
    const before = history.length;
    button.click();
    button.click();
    return history.length - before;
  });
  await row("one").waitFor();
  console.log(
    "Reader switch samples (ms), longest task (ms), pushes",
    await page.evaluate(() => [
      window.durations,
      Math.max(0, ...window.longTasks),
    ]),
    { open: count, back: returnCount },
  );
  const stats = await page.evaluate(() => window.sidebarStats);
  console.log("Immediate sidebar state across transitions", stats);
  assert.ok(stats.switches >= 20);
  assert.deepEqual(
    [count, returnCount, stats.visible, stats.hittable],
    [1, 1, 0, 0],
  );
}
