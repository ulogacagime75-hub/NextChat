/** @jest-environment node */
import { jest } from "@jest/globals";
import { SyncError, SyncPaused, SyncThrottled } from "../app/account/cloud";
import {
  scheduleCloud,
  type Outcome,
  type Progress,
} from "../app/account/scheduler";

const success = { conflicts: 0, skipped: 0, manual: false, changed: false };
function fixture() {
  const run = jest.fn<() => Promise<Outcome>>().mockResolvedValue(success);
  const report = jest.fn<(p: Progress) => void>();
  const online = jest.fn(() => true),
    check = jest.fn();
  const r = scheduleCloud(run, report, online, check);
  return { r, run, report, online, check };
}
beforeEach(() => {
  jest.useFakeTimers();
});
afterEach(() => {
  jest.useRealTimers();
});
test("coalesce local changes, retry offline edits, and pause without queued network calls", async () => {
  const { r, run, online, report } = fixture();
  online.mockReturnValue(false);
  r.edit();
  r.edit();
  await jest.advanceTimersByTimeAsync(2500);
  expect(run).not.toHaveBeenCalled();
  expect(report.mock.lastCall?.[0].pending).toBe(true);
  online.mockReturnValue(true);
  r.wake();
  await jest.advanceTimersByTimeAsync(201);
  expect(run).toHaveBeenCalledTimes(1);
  expect(report.mock.lastCall?.[0].pending).toBe(false);
  r.stop();
  r.edit();
  r.wake();
  await jest.advanceTimersByTimeAsync(180000);
  expect(run).toHaveBeenCalledTimes(1);
});
test("no overlaps and one follow-up when user edits during a pending call", async () => {
  const { r, run } = fixture();
  let done!: (o: Outcome) => void;
  run.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        done = resolve;
      }),
  );
  const pending = r.start();
  r.edit();
  r.edit();
  await r.start();
  expect(run).toHaveBeenCalledTimes(1);
  done(success);
  await pending;
  await jest.advanceTimersByTimeAsync(2500);
  expect(run).toHaveBeenCalledTimes(2);
  r.stop();
});
test("429 respects cooldown even on reconnect, authorization triggers recheck", async () => {
  const { r, run, check } = fixture();
  run
    .mockRejectedValueOnce(new SyncError(429))
    .mockRejectedValueOnce(new SyncError(401));
  await r.start();
  r.wake();
  r.edit();
  await jest.advanceTimersByTimeAsync(59999);
  expect(run).toHaveBeenCalledTimes(1);
  await jest.advanceTimersByTimeAsync(1);
  expect(check).toHaveBeenCalledTimes(1);
  await jest.advanceTimersByTimeAsync(6000);
  expect(run).toHaveBeenCalledTimes(3);
  r.stop();
});
test("HTTP 500 keeps changes pending and retries after 3s then 6s without signing out", async () => {
  const { r, run, report, check } = fixture();
  run
    .mockRejectedValueOnce(new SyncError(500))
    .mockRejectedValueOnce(new SyncError(500));
  await r.start();
  for (const [calls, delay] of [
    [1, 3000],
    [2, 6000],
  ]) {
    expect(report.mock.lastCall?.[0]).toMatchObject({
      pending: true,
      busy: false,
    });
    await jest.advanceTimersByTimeAsync(delay - 1);
    expect(run).toHaveBeenCalledTimes(calls);
    await jest.advanceTimersByTimeAsync(1);
  }
  expect(run).toHaveBeenCalledTimes(3);
  expect(report.mock.lastCall?.[0].pending).toBe(false);
  expect(check).not.toHaveBeenCalled();
  r.stop();
});
test("aborted worker never reports a successful backup after locking", async () => {
  const { r, report } = fixture();
  const p = r.start("manual");
  r.stop();
  await p;
  expect(report).toHaveBeenCalledTimes(1);
  expect(jest.getTimerCount()).toBe(0);
});

test("foreground wake after auth checks never bypasses denied sync backoff", async () => {
  const { r, run, check } = fixture();
  run
    .mockRejectedValueOnce(new SyncError(401))
    .mockRejectedValueOnce(new SyncError(403));
  await r.start();
  for (const [calls, delay] of [
    [1, 3000],
    [2, 6000],
  ]) {
    r.wake();
    await jest.advanceTimersByTimeAsync(delay - 1);
    expect(run).toHaveBeenCalledTimes(calls);
    await jest.advanceTimersByTimeAsync(1);
  }
  expect(run).toHaveBeenCalledTimes(3);
  expect(check).toHaveBeenCalledTimes(2);
  r.stop();
});

test("a suspended synchronization never reports an auth error or restarts on edits alone", async () => {
  const { r, run, report, check } = fixture();
  run.mockRejectedValueOnce(new SyncPaused());
  await r.start();
  expect(check).not.toHaveBeenCalled();
  expect(report.mock.lastCall?.[0]).toMatchObject({
    pending: true,
    busy: false,
  });
  r.pause();
  r.edit();
  await r.start("manual");
  await expect(r.read(async () => [])).rejects.toBeInstanceOf(SyncPaused);
  await jest.advanceTimersByTimeAsync(90000);
  expect(run).toHaveBeenCalledTimes(1);
  r.wake();
  await jest.advanceTimersByTimeAsync(200);
  expect(run).toHaveBeenCalledTimes(2);
  r.stop();
});

test("an older suspended job cannot overwrite a newer result after resume", async () => {
  const { r, run, report, check } = fixture();
  let reject!: (reason: Error) => void;
  run.mockImplementationOnce(
    () =>
      new Promise((_, fail) => {
        reject = fail;
      }),
  );
  const old = r.start();
  r.pause();
  r.wake();
  await jest.advanceTimersByTimeAsync(200);
  expect(run).toHaveBeenCalledTimes(2);
  expect(report.mock.lastCall?.[0].pending).toBe(false);
  reject(new SyncError(403));
  await old;
  expect(check).not.toHaveBeenCalled();
  expect(report.mock.lastCall?.[0].pending).toBe(false);
  r.stop();
});

test("history cooldown covers edits and manual actions across a pause", async () => {
  const { r, run, check } = fixture();
  await expect(
    r.read(async () => {
      throw new SyncThrottled(97000);
    }),
  ).rejects.toMatchObject({ status: 429 });
  r.pause();
  r.wake();
  r.edit();
  await r.start("manual");
  const read = jest.fn(async () => []);
  await expect(r.read(read)).rejects.toMatchObject({ status: 429 });
  expect(read).not.toHaveBeenCalled();
  await jest.advanceTimersByTimeAsync(96999);
  expect(run).not.toHaveBeenCalled();
  await jest.advanceTimersByTimeAsync(1);
  expect(run).toHaveBeenCalledTimes(1);
  expect(check).not.toHaveBeenCalled();
  r.stop();
});

test("an early guard cancellation with no matching pause cannot strand the scheduler", async () => {
  const { r, run, check } = fixture();
  run.mockRejectedValueOnce(new SyncPaused());
  await r.start("manual");
  await jest.advanceTimersByTimeAsync(3000);
  expect(run).toHaveBeenCalledTimes(2);
  expect(run).toHaveBeenLastCalledWith(undefined);
  expect(check).not.toHaveBeenCalled();
  r.stop();
});

test("redundant wakes during work do not queue an extra scan", async () => {
  const { r, run } = fixture();
  const pending = r.start();
  r.wake();
  r.wake();
  await pending;
  await jest.advanceTimersByTimeAsync(5000);
  expect(run).toHaveBeenCalledTimes(1);
  r.stop();
});

test("automatic reconnects preserve transport backoff through repeated edits", async () => {
  const { r, run } = fixture();
  run
    .mockRejectedValueOnce(new SyncError(503))
    .mockRejectedValueOnce(new SyncError(500));
  await r.start();
  await jest.advanceTimersByTimeAsync(3000);
  r.pause();
  r.wake();
  r.edit();
  r.edit();
  await jest.advanceTimersByTimeAsync(5999);
  expect(run).toHaveBeenCalledTimes(2);
  await jest.advanceTimersByTimeAsync(1);
  expect(run).toHaveBeenCalledTimes(3);
  r.stop();
});

test("simultaneous site challenges trigger one check and keep the longest cooldown", async () => {
  const { r, run, check } = fixture();
  r.pause();
  r.siteBlocked(0);
  r.siteBlocked(75000);
  r.siteBlocked(60000);
  expect(check).toHaveBeenCalledTimes(1);
  expect(check).toHaveBeenCalledWith(true);
  r.wake();
  await jest.advanceTimersByTimeAsync(74999);
  expect(run).not.toHaveBeenCalled();
  await jest.advanceTimersByTimeAsync(1);
  expect(run).toHaveBeenCalledTimes(1);
  r.stop();
});

test("a clean background check distinguishes verification from unsent changes", async () => {
  const { r, run, report } = fixture();
  await r.start();
  let done!: (o: Outcome) => void;
  run.mockImplementationOnce(() => new Promise((resolve) => (done = resolve)));
  await jest.advanceTimersByTimeAsync(90000);
  expect(run).toHaveBeenCalledTimes(2);
  expect(report.mock.lastCall?.[0]).toMatchObject({
    busy: true,
    pending: false,
  });
  r.edit();
  expect(report.mock.lastCall?.[0]).toMatchObject({
    busy: true,
    pending: true,
  });
  done(success);
  await jest.advanceTimersByTimeAsync(2499);
  expect(report.mock.lastCall?.[0]).toMatchObject({
    busy: false,
    pending: true,
  });
  await jest.advanceTimersByTimeAsync(1);
  expect(run).toHaveBeenCalledTimes(3);
  expect(report.mock.lastCall?.[0]).toMatchObject({
    busy: false,
    pending: false,
  });
  r.stop();
});
