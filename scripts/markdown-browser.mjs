// Imported by phase-one-browser.mjs --wide in a fresh, loopback-only context.
import assert from "node:assert/strict";

const values = Array.from({ length: 16 }, (_, i) => "R_{" + i + "}");
const row = values.join("&");
const sum = values.join("+");
const code =
  "def demo():\n    return " +
  values.map((_, i) => "value_" + i).join(" + ") +
  "\n";
const example = [
  "| " +
    values.map((_, i) => "参数" + i).join(" | ") +
    " |\n" +
    "|---".repeat(values.length) +
    "|\n" +
    "| 120.78".repeat(values.length) +
    "|",
  "$$\nA=\\begin{bmatrix}" + row + "\\\\" + row + "\\end{bmatrix}\n$$",
  "$$\n\\begin{aligned}F(s)&=" +
    sum +
    "\\\\G(s)&=" +
    sum +
    "\\end{aligned}\n$$",
  "行内 $" + sum + "$ 完成。",
  "~~~python\n" + code + "~~~",
  "正文 " + "abcdefghij".repeat(25),
].join("\n\n");

export function addWideMessages(session) {
  const first = session.messages[0];
  first.content = example + "\n\n" + "合成段落。\n\n".repeat(3500);
  session.messages.push({
    ...first,
    role: "user",
    id: "ordinary",
    content: example,
  });
}

async function swipe(page, target, horizontal) {
  await target.evaluate((el) => el.scrollIntoView({ block: "center" }));
  // Lazy blocks just above the target can change height on the next frame.
  await target.scrollIntoViewIfNeeded();
  const before = await target.evaluate((el) => {
    const r = el.getBoundingClientRect();
    if (
      !el.contains(
        document.elementFromPoint(r.x + r.width * 0.8, r.y + r.height / 2),
      )
    )
      throw new Error("Touch target is obscured");
    return el.closest("[data-nc-reader]").scrollTop;
  });
  const box = await target.boundingBox();
  const cdp = await page.context().newCDPSession(page);
  try {
    for (let i = 0; i <= 6; i++) {
      await cdp.send("Input.dispatchTouchEvent", {
        type: i ? "touchMove" : "touchStart",
        touchPoints: [
          {
            x: box.x + box.width * (horizontal ? 0.8 - i * 0.08 : 0.5),
            y: box.y + box.height / 2 - (horizontal ? 0 : i * 14),
          },
        ],
      });
    }
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchEnd",
      touchPoints: [],
    });
  } finally {
    await cdp.detach();
  }
  return before;
}

async function checkWide(page, message) {
  const root = page.locator('[data-reading-id="' + message + '"]');
  await root.evaluate((el) => el.scrollIntoView({ block: "start" }));
  const table = root.locator(".markdown-table-scroll");
  const copy = root.locator("pre .copy-code-button");
  await table.waitFor();
  await copy.waitFor();
  await page.evaluate(() => document.fonts.ready);
  assert.equal(await root.locator("table th").count(), values.length);
  assert.equal(await root.locator(".katex-error").count(), 0);
  assert.equal(await root.locator(".katex").count(), 3);
  assert.ok(await root.locator("code.hljs .hljs-keyword").count());
  // Verify overflowing structures can reach both ends. No clipping in the
  // reader, markdown parent, or ordinary prose, and no nested vertical trap.
  const checks = await root.evaluate((el) => {
    const reader = el.closest("[data-nc-reader]");
    const structures = [
      ...el.querySelectorAll(
        ".markdown-table-scroll, .math-display, .math-inline, pre > code",
      ),
    ];
    const local = structures.map((node) => {
      node.scrollLeft = 0;
      const left = node.getBoundingClientRect().left;
      const math = node.querySelector(".katex-html");
      const start = !math || math.getBoundingClientRect().left >= left - 1;
      node.scrollLeft = node.scrollWidth;
      const end =
        !math ||
        math.getBoundingClientRect().right <= left + node.clientWidth + 1;
      const ok =
        node.scrollLeft > 10 &&
        node.scrollHeight <= node.clientHeight + 1 &&
        node.scrollLeft >= node.scrollWidth - node.clientWidth - 1 &&
        start &&
        end;
      node.scrollLeft = 0;
      return ok;
    });
    return {
      local,
      wraps: [
        reader,
        el,
        ...el.querySelectorAll(".markdown-body, p, pre"),
      ].every((node) => node.scrollWidth <= node.clientWidth + 1),
    };
  });
  assert.deepEqual(checks, { local: Array(5).fill(true), wraps: true });
  await swipe(page, table, true);
  await page.waitForFunction(
    (id) =>
      document.querySelector(
        '[data-reading-id="' + id + '"] .markdown-table-scroll',
      ).scrollLeft > 20,
    message,
  );
  assert.equal(
    await root
      .locator(".math-display")
      .first()
      .evaluate((el) => el.scrollLeft),
    0,
  );
  const top = await swipe(page, table, false);
  await page.waitForFunction(
    (before) =>
      document.querySelector("[data-nc-reader]").scrollTop > before + 20,
    top,
  );
  // Confirm native touch movement, including when a gesture starts on a
  // nested KaTeX glyph or highlighted token rather than the scroller itself.
  for (const selector of [".math-display", "pre > code"]) {
    const block = root.locator(selector).first();
    await swipe(page, block, true);
    await page.waitForFunction(
      (el) => el.scrollLeft > 20,
      await block.elementHandle(),
    );
  }
  await copy.tap();
  assert.equal(await page.evaluate(() => window.testCopy), code);
  await copy.dispatchEvent("dblclick");
  assert.equal(await page.locator("#chat-input").inputValue(), "");
  await page.evaluate(() => delete window.testCopy);
}

export async function exerciseWide(page) {
  // Intercept only this synthetic tab's write. Never inspect the OS clipboard.
  await page.evaluate(() =>
    Object.defineProperty(navigator, "clipboard", {
      value: {
        writeText: async (text) => {
          window.testCopy = text;
        },
      },
    }),
  );
  await checkWide(page, "ordinary");
  await checkWide(page, "msgone");
  const editor = page.locator("#chat-input");
  const send = page.locator('button[class*="chat-input-send"]');
  const back = page.locator('button[title="查看消息列表"]');
  const draft = "多行中文输入\n".repeat(32);
  await editor.fill(draft);
  const layout = page.locator('[data-nc-layout="single"]');
  for (const [width, height] of [
    [844, 390],
    [320, 640],
    [393, 852],
  ]) {
    await page.setViewportSize({ width, height });
    await page.waitForFunction(
      (h) => document.querySelector("[data-nc-layout]").clientHeight === h,
      height,
    );
    for (const visible of width === 844 ? [160, 110, 70] : [215, 340]) {
      const top = 36;
      await page.evaluate(
        ({ top, visible }) => {
          Object.defineProperties(visualViewport, {
            height: { configurable: true, value: visible },
            offsetTop: { configurable: true, value: top },
          });
          visualViewport.dispatchEvent(new Event("resize"));
          visualViewport.dispatchEvent(new Event("scroll"));
        },
        { top, visible },
      );
      await page.waitForFunction(
        (h) => document.querySelector("[data-nc-layout]").clientHeight === h,
        visible,
      );
      assert.ok(
        (await page.locator("[data-nc-reader]").boundingBox()).height > 0,
      );
      for (const control of [back, editor, send]) {
        const b = await control.boundingBox();
        assert.ok(b && b.y >= top && b.y + b.height <= top + visible + 1);
        assert.ok(b.x >= 0 && b.x + b.width <= width + 1 && b.height >= 34);
        assert.ok(
          await control.evaluate((el) => {
            const r = el.getBoundingClientRect();
            return el.contains(
              document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2),
            );
          }),
        );
      }
      assert.equal(await editor.inputValue(), draft);
      assert.ok(await editor.evaluate((el) => el === document.activeElement));
      assert.equal(
        await layout.locator(".window-header-title").isVisible(),
        visible > 135,
      );
      if (visible === 70) {
        await back.tap();
        await page.waitForURL("**/#/");
      }
    }
    await page.evaluate(() => {
      delete visualViewport.height;
      delete visualViewport.offsetTop;
      visualViewport.dispatchEvent(new Event("resize"));
    });
    await page.waitForFunction(
      (h) => document.querySelector("[data-nc-layout]").clientHeight === h,
      height,
    );
    if (width === 844) {
      await page.locator('[data-rfd-draggable-id="one"] button').first().tap();
      await page.waitForURL("**/#/chat");
      assert.equal(await editor.inputValue(), draft);
      await editor.focus();
    }
    assert.ok(await layout.locator(".window-header").isVisible());
    assert.ok(
      await layout
        .locator('[class*="chat-input-panel"] [class*="chat-input-actions"]')
        .first()
        .isVisible(),
    );
  }
  console.log(
    "PASS ordinary and paginated Markdown, touch scrolling, code copy, keyboard pan and rotation",
  );
}
