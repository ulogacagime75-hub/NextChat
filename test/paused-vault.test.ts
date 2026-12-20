/** @jest-environment node */
import { jest } from "@jest/globals";
import "fake-indexeddb/auto";

const fixture = {
  id: "00000000-0000-4000-8000-000000000057",
  vault: "43".repeat(32),
  email: "fixture@example.invalid",
  cloud: true,
};
async function setup() {
  jest.resetModules();
  const api = await import("../app/account/vault");
  api.unlock(fixture);
  return { api, box: api.cloudVault()!, db: api.privateRecords()! };
}
test("a fresh same-key session resumes pending reads and writes in order", async () => {
  const { api, box, db } = await setup();
  await db.write("state", "old");
  const original = box.encrypt("test", "sample");
  const resume = api.pauseVault();
  expect(api.cloudVault()).toBeUndefined();
  expect(box.active()).toBe(false);
  expect(() => box.decrypt("test", original)).toThrow();
  expect(() => box.encrypt("test", "sample")).toThrow();
  await expect(box.tag("a", "sample")).rejects.toThrow();
  const done = jest.fn();
  const read = db.read("state").then(done);
  const first = db.write("state", "one"),
    last = db.write("state", "two");
  await new Promise((resolve) => setImmediate(resolve));
  expect(done).not.toHaveBeenCalled();
  resume(fixture);
  expect(() => resume(fixture)).toThrow();
  expect(api.cloudVault()).toBe(box);
  expect(box.decrypt("test", original)).toBe("sample");
  await Promise.all([read, first, last]);
  expect(done).toHaveBeenCalledWith("old");
  expect(await db.read("state")).toBe("two");
  api.lock();
});
test.each(["owner", "key", "missing", "mode", "revocation"])(
  "resume rejects %s without replacing saved records",
  async (reason) => {
    const { api, box, db } = await setup();
    await db.write("state", "safe");
    const resume = api.pauseVault();
    const pending = db.write("state", "unexpected");
    const identity = { ...fixture };
    if (reason === "owner") identity.id = identity.id.slice(0, -1) + "8";
    if (reason === "key") identity.vault = "23".repeat(32);
    if (reason === "missing") identity.vault = "";
    if (reason === "mode") identity.cloud = false;
    if (reason === "revocation") api.lock();
    expect(() => resume(identity)).toThrow();
    expect(() => resume(fixture)).toThrow();
    expect(box.active()).toBe(false);
    await pending;
    const next = await setup();
    expect(await next.db.read("state")).toBe("safe");
    next.api.lock();
  },
);
