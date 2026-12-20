import { jest } from "@jest/globals";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { create } from "zustand";
import { TextDecoder, TextEncoder } from "node:util";
import { webcrypto } from "node:crypto";
import "fake-indexeddb/auto";
import type { ChatSession } from "../app/store/chat";

function sample(id: string) {
  return {
    id,
    topic: "测试会话",
    messages: [
      { role: "user", date: "today", id: "m", content: "只在本机解密" },
    ],
  } as ChatSession;
}
const store = create(() => ({
  sessions: [sample("s1")],
  currentSessionIndex: 0,
  hiddenCloudIds: [],
  _hasHydrated: true,
}));
jest.unstable_mockModule("@/app/store/chat", () => ({
  useChatStore: store,
  createEmptySession: () => sample("copy"),
}));

test("opt in, manual snapshot, preview, decline then confirm as copy, pause", async () => {
  const initial = global.fetch;
  const original = global.crypto;
  Object.assign(global, { TextEncoder, TextDecoder });
  Object.defineProperty(global, "crypto", {
    configurable: true,
    value: webcrypto,
  });
  const show = HTMLDialogElement.prototype.showModal;
  HTMLDialogElement.prototype.showModal = function () {
    this.setAttribute("open", "");
  };
  const confirm = jest
    .spyOn(window, "confirm")
    .mockReturnValueOnce(false)
    .mockReturnValueOnce(true);
  const { unlock, lock } = await import("../app/account/vault");
  const { CloudControls, CloudProvider } = await import(
    "../app/account/cloud-controls"
  );
  let row: Record<string, unknown> | undefined;
  let parts: unknown[] = [];
  const mock = jest.fn<typeof fetch>(async (url, init) => {
    expect(url).toBe("/api/account/sync");
    const body = JSON.parse(String(init?.body));
    if (body.op === "stage") parts = body.pieces;
    if (body.op === "parts" || body.op === "find" || body.op === "stage")
      return { ok: true, json: async () => ({ rows: parts }) } as Response;
    if (body.op === "write") row = body;
    const rows = !row
      ? []
      : body.op === "history"
      ? [{ ...row, created_at: "2026-12-19T00:00:00Z" }]
      : [row];
    return { ok: true, json: async () => ({ rows }) } as Response;
  });
  global.fetch = mock;
  unlock({
    id: "00000000-0000-4000-8000-000000000001",
    vault: "04".repeat(32),
    email: "test@example.invalid",
    cloud: true,
  });
  const view = render(
    <CloudProvider>
      <CloudControls narrow={false} />
    </CloudProvider>,
  );
  try {
    fireEvent.click(screen.getByRole("button", { name: /云同步 ·/ }));
    expect(mock).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText("同意并开启本机自动同步"));
    fireEvent.click(screen.getByText("备份此会话"));
    await waitFor(() => expect(row?.kind).toBe("manual"));
    expect(JSON.stringify(row)).not.toContain("只在本机解密");
    await waitFor(() =>
      expect(
        (screen.getByText("查看历史版本") as HTMLButtonElement).disabled,
      ).toBe(false),
    );
    fireEvent.click(screen.getByText("查看历史版本"));
    fireEvent.click(await screen.findByText(/手动 · 第 1 版/));
    expect(await screen.findByText(/只在本机解密/)).toBeTruthy();
    fireEvent.click(screen.getByText("恢复为新会话"));
    expect(store.getState().sessions).toHaveLength(1);
    fireEvent.click(screen.getByText("恢复为新会话"));
    expect(store.getState().sessions.map((s) => s.id)).toEqual(["copy", "s1"]);
    fireEvent.click(screen.getByText("暂停本机同步"));
    expect(screen.getByText("同意并开启本机自动同步")).toBeTruthy();
  } finally {
    view.unmount();
    lock();
    global.fetch = initial;
    confirm.mockRestore();
    Object.defineProperty(global, "crypto", {
      configurable: true,
      value: original,
    });
    HTMLDialogElement.prototype.showModal = show;
  }
});
