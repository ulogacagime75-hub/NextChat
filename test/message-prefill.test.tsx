import { jest } from "@jest/globals";
import { render, fireEvent } from "@testing-library/react";
import { useRef } from "react";

const confirm = jest.fn<() => Promise<boolean>>();
jest.unstable_mockModule("@/app/components/ui-lib", () => ({
  showConfirm: confirm,
}));
const { useMessagePrefill, fillsComposer } = await import(
  "../app/components/use-message-prefill"
);

afterEach(() => {
  confirm.mockReset();
  document.body.inert = false;
});

function setup(draft = "", mobile = true) {
  const update = jest.fn();
  const source = "长段落\n".repeat(100000);
  let task: Promise<void> | undefined;
  function Reader() {
    const input = useRef<HTMLTextAreaElement>(null);
    const prefill = useMessagePrefill(mobile, input, update);
    return (
      <>
        <button>标题</button>
        <div
          onDoubleClickCapture={(event) => {
            task = prefill(event.target, source);
          }}
        >
          <div className="markdown-body">
            <b>正文</b>
            <button>复制</button>
          </div>
          <div data-reader-raw="1">原文</div>
        </div>
        <textarea defaultValue={draft} ref={input} />
      </>
    );
  }
  const ui = render(<Reader />);
  const first = (label: string) =>
    fireEvent.click(ui.getByText(label), { detail: 1 });
  const second = (label: string) => {
    const el = ui.getByText(label);
    fireEvent.click(el, { detail: 2 });
    fireEvent.doubleClick(el, { detail: 2 });
    return task;
  };
  return { ui, update, source, first, second };
}

test("title followed by an immediate message tap never replaces the draft", async () => {
  const v = setup("未发送");
  v.first("正文");
  v.first("标题");
  await v.second("正文");
  v.first("原文");
  await v.second("正文");
  v.first("复制");
  await v.second("正文");
  v.first("正文");
  window.dispatchEvent(new Event("hashchange"));
  await v.second("正文");
  v.first("正文");
  fireEvent.click(v.ui.getByText("复制"), { detail: 2 });
  await v.second("正文");
  v.first("正文");
  window.dispatchEvent(new Event("nc-save-draft"));
  await v.second("正文");
  expect(v.update).not.toHaveBeenCalled();
  expect(confirm).not.toHaveBeenCalled();
});

test.each(["正文", "原文"])(
  "a deliberate pair in %s copies the complete source once",
  async (label) => {
    const v = setup();
    v.first(label);
    await v.second(label);
    await v.second(label);
    expect(v.update).toHaveBeenCalledTimes(1);
    expect(v.update).toHaveBeenCalledWith(v.source);
    expect(confirm).not.toHaveBeenCalled();
  },
);

test.each(["cancel", "changed", "paused", "inert", "unmounted", "accept"])(
  "a replacement must be confirmed in the same view (%s)",
  async (choice) => {
    const v = setup("未发送");
    confirm.mockResolvedValueOnce(choice !== "cancel");
    v.first("正文");
    const task = v.second("正文");
    if (choice === "changed")
      fireEvent.input(v.ui.getByRole("textbox"), {
        target: { value: "修改中" },
      });
    if (choice === "paused") window.dispatchEvent(new Event("pagehide"));
    if (choice === "inert") document.body.inert = true;
    if (choice === "unmounted") v.ui.unmount();
    await task;
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(v.update).toHaveBeenCalledTimes(choice === "accept" ? 1 : 0);
  },
);

test("desktop does not prefill and multiline height respects the existing 20 row clamp", async () => {
  const v = setup("", false);
  v.first("正文");
  await v.second("正文");
  expect(v.update).not.toHaveBeenCalled();
  expect(fillsComposer("\n".repeat(18))).toBe(false);
  expect(fillsComposer("\n".repeat(19))).toBe(true);
  expect(fillsComposer(v.source)).toBe(true);
});
