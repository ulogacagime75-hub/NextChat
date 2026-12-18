import { jest } from "@jest/globals";
import { fireEvent, render, screen } from "@testing-library/react";
import { AccountGate } from "../app/account/gate";
import { CHANGE_KEY } from "../app/account/vault";

const previous = global.fetch;
const remote = jest.fn<typeof fetch>();
const locks = Object.getOwnPropertyDescriptor(navigator, "locks");
const timeout = Object.getOwnPropertyDescriptor(AbortSignal, "timeout");

beforeEach(() => {
  localStorage.setItem(CHANGE_KEY, "locked:fixture");
  Object.defineProperty(navigator, "locks", {
    configurable: true,
    value: { request: (_: string, run: () => Promise<void>) => run() },
  });
  Object.defineProperty(window, "isSecureContext", {
    configurable: true,
    value: true,
  });
  Object.defineProperty(AbortSignal, "timeout", {
    configurable: true,
    value: () => new AbortController().signal,
  });
  global.fetch = remote.mockReset();
});

afterEach(() => {
  global.fetch = previous;
  localStorage.removeItem(CHANGE_KEY);
  if (locks) Object.defineProperty(navigator, "locks", locks);
  else Reflect.deleteProperty(navigator, "locks");
  if (timeout) Object.defineProperty(AbortSignal, "timeout", timeout);
  else Reflect.deleteProperty(AbortSignal, "timeout");
  Reflect.deleteProperty(window, "isSecureContext");
});

test("first submit uses the displayed email even after autofill without a change event", async () => {
  remote.mockResolvedValueOnce({
    ok: false,
    status: 401,
    headers: new Headers({ "Content-Type": "application/json" }),
    json: async () => ({}),
  } as Response);
  render(<AccountGate />);
  const email = await screen.findByLabelText<HTMLInputElement>("邮箱");
  fireEvent.change(email, { target: { value: "old@example.invalid" } });
  email.value = "active@example.invalid";
  const password = "  fixture only  ";
  fireEvent.change(screen.getByLabelText("密码"), {
    target: { value: password },
  });
  fireEvent.click(screen.getByRole("button", { name: "登录" }));
  const error = await screen.findByRole("status");
  expect(remote).toHaveBeenCalledTimes(1);
  expect(JSON.parse(String(remote.mock.calls[0][1]?.body))).toEqual({
    action: "login",
    email: "active@example.invalid",
    password,
    otp: "",
  });
  expect(error.textContent).not.toContain(password);
  expect(error.textContent).toContain("空格");
  expect(email.value).toBe("active@example.invalid");
});

test("recovery keeps the submitted address across screens, never the password", async () => {
  remote.mockResolvedValueOnce({
    ok: true,
    status: 200,
    json: async () => ({}),
  } as Response);
  render(<AccountGate allowRecovery />);
  fireEvent.click(await screen.findByRole("button", { name: "忘记密码？" }));
  const email = screen.getByLabelText<HTMLInputElement>("邮箱");
  email.value = "recover@example.invalid";
  fireEvent.click(screen.getByRole("button", { name: "发送验证码" }));
  await screen.findByLabelText("邮件验证码");
  expect(screen.getByLabelText<HTMLInputElement>("邮箱").value).toBe(
    "recover@example.invalid",
  );
  expect(screen.getByLabelText<HTMLInputElement>(/新密码/).value).toBe("");
  expect(remote).toHaveBeenCalledTimes(1);
});

test("a service error does not imply bad credentials or repeat the request", async () => {
  remote.mockResolvedValueOnce({
    ok: false,
    status: 502,
    json: async () => ({}),
  } as Response);
  render(<AccountGate />);
  fireEvent.change(await screen.findByLabelText("邮箱"), {
    target: { value: "fixture@example.invalid" },
  });
  fireEvent.change(screen.getByLabelText("密码"), {
    target: { value: "fixture" },
  });
  fireEvent.click(screen.getByRole("button", { name: "登录" }));
  expect((await screen.findByRole("status")).textContent).toContain("认证服务");
  expect(remote).toHaveBeenCalledTimes(1);
});

test("a non-JSON edge limit gives a cooldown without retrying", async () => {
  remote.mockResolvedValueOnce({ ok: false, status: 429 } as Response);
  render(<AccountGate />);
  fireEvent.change(await screen.findByLabelText("邮箱"), {
    target: { value: "fixture@example.invalid" },
  });
  fireEvent.change(screen.getByLabelText("密码"), {
    target: { value: "fixture" },
  });
  fireEvent.click(screen.getByRole("button", { name: "登录" }));
  expect((await screen.findByRole("status")).textContent).toContain("一分钟");
  expect(remote).toHaveBeenCalledTimes(1);
});

test("recovery is hidden and a non-JSON platform rejection asks for a refresh without retry", async () => {
  const parse = jest.fn();
  remote.mockResolvedValueOnce({
    ok: false,
    status: 401,
    headers: new Headers({ "Content-Type": "text/html" }),
    json: parse,
  } as unknown as Response);
  render(<AccountGate />);
  const email = await screen.findByLabelText("邮箱");
  expect(screen.queryByRole("button", { name: "忘记密码？" })).toBeNull();
  fireEvent.change(email, { target: { value: "probe@example.invalid" } });
  fireEvent.change(screen.getByLabelText("密码"), {
    target: { value: "fixture" },
  });
  fireEvent.click(screen.getByRole("button", { name: "登录" }));
  expect((await screen.findByRole("status")).textContent).toContain("刷新页面");
  expect(remote).toHaveBeenCalledTimes(1);
  expect(parse).not.toHaveBeenCalled();
});
