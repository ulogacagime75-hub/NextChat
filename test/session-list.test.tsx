import { jest } from "@jest/globals";
import { render, screen, fireEvent } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router-dom";

jest.unstable_mockModule("@/app/icons/drag.svg", () => ({
  default: () => null,
}));
jest.unstable_mockModule("@/app/icons/delete.svg", () => ({
  default: () => null,
}));
let mobile = true;
const selectSession = jest.fn();
const store = {
  sessions: ["short", "draft", "conflict", "long"].map((topic, i) => ({
    id: "row" + i,
    topic,
    messages: [],
    lastUpdate: 1,
    mask: {},
  })),
  currentSessionIndex: -1,
  moveSession: jest.fn(),
  selectSession,
};
jest.unstable_mockModule("@/app/store", () => ({
  useChatStore: (selector?: (s: typeof store) => unknown) =>
    selector ? selector(store) : store,
}));
jest.unstable_mockModule("@/app/locales", () => ({
  default: { ChatItem: { ChatItemCount: () => "count" } },
}));
jest.unstable_mockModule("@/app/components/mask", () => ({
  MaskAvatar: () => null,
}));
jest.unstable_mockModule("@/app/components/ui-lib", () => ({
  showConfirm: jest.fn(),
}));
jest.unstable_mockModule("@/app/utils", () => ({
  useMobileScreen: () => mobile,
}));
function Location() {
  return <output>{useLocation().pathname}</output>;
}
test.each([true, false])(
  "session opening and sorting targets, mobile=%s",
  async (value) => {
    mobile = value;
    selectSession.mockClear();
    const { ChatList } = await import("../app/components/chat-list");
    render(
      <MemoryRouter>
        <ChatList />
        <Location />
      </MemoryRouter>,
    );
    for (const [index, s] of store.sessions.entries()) {
      const title = screen.getByText(s.topic);
      const target = title.closest("[data-rfd-drag-handle-draggable-id]");
      if (mobile) {
        expect(title.closest("button")).not.toBeNull();
        expect(target).toBeNull();
        const grip = screen.getAllByLabelText("拖动调整会话顺序")[index];
        expect(grip).toHaveAttribute("data-rfd-drag-handle-draggable-id", s.id);
        fireEvent.click(grip);
        expect(selectSession).toHaveBeenCalledTimes(index);
      } else
        expect(target).toHaveAttribute(
          "data-rfd-drag-handle-draggable-id",
          s.id,
        );
      document.body.inert = true;
      try {
        fireEvent.click(title);
        expect(selectSession).toHaveBeenCalledTimes(index);
      } finally {
        document.body.inert = false;
      }
      fireEvent.click(title);
      expect(selectSession).toHaveBeenNthCalledWith(index + 1, index);
      expect(screen.getByRole("status")).toHaveTextContent("/chat");
    }
  },
);
