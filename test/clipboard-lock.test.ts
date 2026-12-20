import { jest } from "@jest/globals";
import { activatePrivateUI, discardPrivateUI } from "../app/account/private-ui";
import { autoGrowTextArea, copyToClipboard } from "../app/utils";
import { act } from "@testing-library/react";

const copy = jest.fn(() => true);
const write = jest.fn<(text: string) => Promise<void>>();
beforeEach(() => {
  Object.defineProperty(navigator, "clipboard", {
    value: { writeText: write },
    configurable: true,
  });
  Object.defineProperty(document, "execCommand", {
    value: copy,
    configurable: true,
  });
  activatePrivateUI();
});
afterEach(() => {
  act(() => discardPrivateUI());
  jest.clearAllMocks();
});
test("a delayed clipboard rejection cannot expose a previous account", async () => {
  let reject!: () => void;
  write.mockImplementationOnce(
    () =>
      new Promise((_ok, no) => {
        reject = no;
      }),
  );
  const operation = copyToClipboard("fixture-private");
  discardPrivateUI();
  activatePrivateUI();
  reject();
  await operation;
  expect(copy).not.toHaveBeenCalled();
  expect(document.querySelector("textarea")).toBeNull();
});
test("copy fallback releases temporary plaintext even on errors", async () => {
  write.mockRejectedValueOnce(new Error("denied"));
  let el: HTMLTextAreaElement | null = null;
  let seen = "";
  copy.mockImplementationOnce(() => {
    el = document.querySelector("textarea")!;
    seen = el.value;
    throw Error();
  });
  await act(async () => {
    await copyToClipboard("fixture-private");
  });
  expect(seen).toBe("fixture-private");
  expect(el).toHaveProperty("value", "");
  expect(document.querySelector("textarea")).toBeNull();
});

test("draft measurement never retains text or recreates mirrors after a lock", () => {
  const input = document.createElement("textarea");
  document.body.appendChild(input);
  try {
    input.value = "fixture-private";
    autoGrowTextArea(input);
    expect(document.querySelector("#__measure")?.textContent).toBe("");
    discardPrivateUI();
    autoGrowTextArea(input);
    expect(document.querySelector("#__measure")).toBeNull();
  } finally {
    input.remove();
  }
});
