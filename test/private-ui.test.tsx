import { jest } from "@jest/globals";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { activatePrivateUI, discardPrivateUI } from "../app/account/private-ui";
const lock = jest.fn();
jest.unstable_mockModule("@/app/account/vault", () => ({
  lock,
  unlock: jest.fn(),
  pauseVault: jest.fn(),
  CHANGE_KEY: "test-epoch",
  LOCK_EVENT: "test-fault",
}));
jest.unstable_mockModule("@/app/components/home", () => ({
  Home: () => <div>private-chat</div>,
}));
jest.unstable_mockModule("@/app/components/button", () => ({
  IconButton: ({ text, onClick }: { text: string; onClick: () => void }) => (
    <button onClick={onClick}>{text}</button>
  ),
}));
jest.unstable_mockModule("@/app/components/emoji", () => ({
  Avatar: () => null,
}));
jest.unstable_mockModule("@/app/locales", () => ({
  default: { UI: { Cancel: "cancel", Confirm: "confirm" } },
}));
for (const name of [
  "three-dots",
  "close",
  "eye",
  "eye-off",
  "down",
  "confirm",
  "cancel",
  "max",
  "min",
])
  jest.unstable_mockModule("@/app/icons/" + name + ".svg", () => ({
    default: () => null,
  }));
const patch = (obj: object, k: string, value: unknown) =>
  Object.defineProperty(obj, k, { configurable: true, value });
beforeEach(() => {
  localStorage.clear();
  lock.mockClear();
  patch(window, "isSecureContext", true);
  patch(navigator, "locks", {
    request: async (_: string, fn: () => void) => fn(),
  });
  patch(navigator, "onLine", true);
  patch(document, "hidden", false);
  if (!AbortSignal.timeout)
    patch(AbortSignal, "timeout", () => new AbortController().signal);
});
afterEach(() => {
  act(() => discardPrivateUI());
  document.body.inert = false;
  document.body.style.opacity = "";
  document.documentElement.style.visibility = "";
});
test.each(["denial", "storage"])(
  "discard every independent root before revealing a locked page (%s)",
  async (scenario) => {
    const { AccountGate } = await import("../app/account/gate");
    const { showPrompt, showConfirm, showToast, showModal } = await import(
      "../app/components/ui-lib"
    );
    let denied = false;
    global.fetch = jest.fn<typeof fetch>(
      async () =>
        ({
          ok: !denied,
          status: denied ? 403 : 200,
          headers: new Headers({ "content-type": "application/json" }),
          json: async () =>
            denied
              ? {}
              : {
                  id: "demo",
                  email: "test@example.invalid",
                  sessionTag: "a".repeat(64),
                  keyTag: "b".repeat(64),
                },
        }) as Response,
    );
    render(<AccountGate />);
    await screen.findByText("private-chat");
    const action = jest.fn();
    let edit!: Promise<string | undefined>, confirm!: Promise<boolean>;
    act(() => {
      edit = showPrompt("demo", "fixture-body", 4);
      confirm = showConfirm("fixture-confirm");
      showToast("fixture-toast", { onClick: action, text: "fixture-action" });
      showModal({ title: "fixture-preview", onClose: action });
    });
    const input = screen.getByDisplayValue(
      "fixture-body",
    ) as HTMLTextAreaElement;
    const btn = screen.getByText("fixture-action");
    const mirror = document.createElement("div");
    mirror.id = "__measure";
    mirror.textContent = "fixture-draft";
    document.body.appendChild(mirror);
    denied = true;
    fireEvent(
      window,
      new Event(scenario === "denial" ? "nc-check-account" : "test-fault"),
    );
    await screen.findByText("私人空间已锁定");
    expect(lock).toHaveBeenCalled();
    expect(document.body.inert).toBe(false);
    expect(screen.queryByText("private-chat")).toBeNull();
    expect(document.querySelector(".modal-mask")).toBeNull();
    expect(input.isConnected).toBe(false);
    expect(input.value).toBe("");
    expect(mirror.isConnected).toBe(false);
    expect(document.body.textContent).not.toContain("fixture-");
    await expect(edit).resolves.toBeUndefined();
    await expect(confirm).resolves.toBe(false);
    fireEvent.click(btn);
    expect(action).not.toHaveBeenCalled();
    await expect(
      showPrompt("late", "must-not-appear"),
    ).resolves.toBeUndefined();
    expect(document.querySelector(".modal-mask")).toBeNull();
  },
);
test("normal editing accepts an empty string, cancellation never writes it", async () => {
  const { showPrompt } = await import("../app/components/ui-lib");
  activatePrivateUI();
  let first!: Promise<string | undefined>;
  act(() => {
    first = showPrompt("Edit", "demo");
  });
  fireEvent.input(screen.getByRole("textbox"), { target: { value: "" } });
  fireEvent.click(screen.getByText("confirm"));
  await expect(first).resolves.toBe("");
  act(() => {
    first = showPrompt("Edit", "demo");
  });
  fireEvent.keyDown(window, { key: "Escape" });
  await expect(first).resolves.toBeUndefined();
});
