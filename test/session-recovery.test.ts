import { jest } from "@jest/globals";
import { recoverSession, TemporaryFailure } from "../app/account/resume";

let hidden = false,
  online = true;
let cancel: () => void;
const probe = jest.fn<() => Promise<boolean>>();
const current = jest.fn<() => boolean>();
const reopen = jest.fn<() => void>();
const failed = jest.fn<() => void>();
const report = jest.fn<(text: string) => void>();
const start = () => {
  cancel = recoverSession(probe, current, reopen, report, failed);
};
const tick = (ms: number) => jest.advanceTimersByTimeAsync(ms);
beforeEach(() => {
  jest.useFakeTimers();
  hidden = false;
  online = true;
  jest.spyOn(document, "hidden", "get").mockImplementation(() => hidden);
  jest.spyOn(navigator, "onLine", "get").mockImplementation(() => online);
  probe.mockReset().mockResolvedValue(true);
  current.mockReset().mockReturnValue(true);
  reopen.mockClear();
  report.mockClear();
  failed.mockClear();
});
afterEach(() => {
  cancel?.();
  jest.restoreAllMocks();
  jest.useRealTimers();
});
test("waits offline and in background, coalesces events and reopens only once", async () => {
  hidden = true;
  online = false;
  start();
  await tick(5000);
  hidden = false;
  document.dispatchEvent(new Event("visibilitychange"));
  await tick(5000);
  expect(probe).not.toHaveBeenCalled();
  online = true;
  window.dispatchEvent(new Event("online"));
  window.dispatchEvent(new Event("online"));
  await tick(999);
  expect(probe).not.toHaveBeenCalled();
  await tick(1);
  expect(reopen).toHaveBeenCalledTimes(1);
  window.dispatchEvent(new Event("online"));
  await tick(5000);
  expect(probe).toHaveBeenCalledTimes(1);
});
test("short outage permits one more check after three seconds", async () => {
  probe.mockRejectedValueOnce(new TemporaryFailure());
  start();
  await tick(3999);
  expect(reopen).not.toHaveBeenCalled();
  await tick(1);
  expect(reopen).toHaveBeenCalledTimes(1);
});
test.each(["denied", "permanent", "outage", "changed", "cancelled", "during"])(
  "fails closed for %s",
  async (cause) => {
    if (cause === "denied") probe.mockResolvedValue(false);
    if (cause === "permanent") probe.mockRejectedValue(new Error());
    if (cause === "outage") probe.mockRejectedValue(new TemporaryFailure());
    if (cause === "changed") current.mockReturnValue(false);
    if (cause === "during")
      probe.mockImplementation(async () => {
        current.mockReturnValue(false);
        return true;
      });
    if (cause === "cancelled")
      probe.mockImplementation(async () => {
        cancel();
        return true;
      });
    start();
    await tick(60000);
    window.dispatchEvent(new Event("online"));
    await tick(60000);
    expect(reopen).not.toHaveBeenCalled();
    expect(probe).toHaveBeenCalledTimes(
      cause === "changed" ? 0 : cause === "outage" ? 2 : 1,
    );
    expect(jest.getTimerCount()).toBe(0);
  },
);
test("discard success from a previous foreground interval", async () => {
  probe.mockImplementationOnce(async () => {
    hidden = true;
    document.dispatchEvent(new Event("visibilitychange"));
    hidden = false;
    document.dispatchEvent(new Event("visibilitychange"));
    return true;
  });
  start();
  await tick(1000);
  expect(reopen).not.toHaveBeenCalled();
  await tick(3000);
  expect(probe).toHaveBeenCalledTimes(2);
  expect(reopen).toHaveBeenCalledTimes(1);
});

test("long disconnection closes the suspended workspace with no requests", async () => {
  online = false;
  start();
  await tick(180001);
  online = true;
  window.dispatchEvent(new Event("online"));
  await tick(5000);
  expect(failed).toHaveBeenCalledTimes(1);
  expect(probe).not.toHaveBeenCalled();
  expect(reopen).not.toHaveBeenCalled();
});
