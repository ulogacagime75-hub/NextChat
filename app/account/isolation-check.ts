import { randomUUID } from "node:crypto";
import { xchacha20poly1305 } from "@noble/ciphers/chacha";
import { hexToBytes, bytesToHex, concatBytes } from "@noble/ciphers/utils";
import { NextResponse } from "next/server";
import { derive, type Config } from "./server";

// Only the test host calls this function. Never accept a user, record ID, URL,
// query, table, payload or token from the form. The receipt is not a login.
type Run = {
  id: string;
  first: string;
  second?: string;
  stage: number;
  until: number;
};
const ttl = 86400;
const topic = "nc-acceptance-v1";
const cookie = "nc-acceptance";
const noStore = { "Cache-Control": "private, no-store" };

function seal(key: Uint8Array, state: Run) {
  const nonce = crypto.getRandomValues(new Uint8Array(24));
  const body = new TextEncoder().encode(JSON.stringify(state));
  return bytesToHex(
    concatBytes(nonce, xchacha20poly1305(key, nonce).encrypt(body)),
  );
}
function open(key: Uint8Array, value: string): Run {
  const bytes = hexToBytes(value);
  const body = xchacha20poly1305(key, bytes.subarray(0, 24)).decrypt(
    bytes.subarray(24),
  );
  const state = JSON.parse(new TextDecoder().decode(body));
  if (state.until <= Date.now()) throw Error("Expired");
  return state;
}

export async function checkIsolation(
  cfg: Config,
  uid: string,
  token: string,
  receipt: string | undefined,
  step: unknown,
) {
  const key = hexToBytes(derive(cfg, "acceptance:v1"));
  const reject = (status: number) =>
    NextResponse.json({ ok: false }, { status, headers: noStore });
  let run: Run;
  try {
    run = receipt
      ? open(key, receipt)
      : {
          id: "nc-check-" + randomUUID(),
          first: uid,
          stage: 0,
          until: Date.now() + ttl * 1000,
        };
  } catch {
    return reject(409);
  }
  const { id, stage, first, second } = run;
  const ready =
    (stage === 0 && first === uid) ||
    (stage === 1 && first !== uid) ||
    (stage === 2 && first === uid) ||
    (stage === 3 && second === uid);
  // Set the random ID before any write. Lost responses can be retried with it.
  if (step === "status") {
    const response = NextResponse.json({ stage, ready }, { headers: noStore });
    if (!receipt)
      response.cookies.set(cookie, seal(key, run), {
        secure: true,
        httpOnly: true,
        sameSite: "strict",
        path: "/api/account",
        maxAge: ttl,
      });
    return response;
  }
  if (!receipt || !ready || step !== stage) return reject(409);

  // Always use the current member's JWT. Read back only synthetic markers.
  const target = "nc_sessions?id=eq." + id + "&topic=eq." + topic;
  const own = target + "&user_id=eq." + uid;
  const marker = [
    { id: "check", role: "user", content: "synthetic", date: "test" },
  ];
  const request = async (
    path: string,
    method: string,
    body?: object,
    denied = false,
    guest = false,
  ) => {
    const res = await fetch(cfg.origin + "/rest/v1/" + path, {
      method,
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.timeout(6000),
      headers: {
        apikey: cfg.key,
        ...(guest ? {} : { Authorization: "Bearer " + token }),
        "Content-Type": "application/json",
        Prefer: "return=representation",
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = await res.json();
    if (denied) {
      if (![401, 403].includes(res.status) || data?.code !== "42501")
        throw Error("Permission failure");
      return [];
    }
    if (!res.ok || !Array.isArray(data)) throw Error("Check unavailable");
    return data;
  };
  const expectRows = async (
    path: string,
    method: string,
    count: number,
    body?: object,
  ) => {
    const rows = await request(
      path + (method === "POST" ? "" : "&select=id,user_id"),
      method,
      body,
    );
    if (
      rows.length !== count ||
      rows.some((r) => r.id !== id || r.user_id !== uid)
    )
      throw Error("Scope");
  };
  try {
    if (stage < 2) {
      if (stage === 1) run.second = uid;
      await request("nc_members?slot=eq.0", "PATCH", { slot: 1 }, true);
      const rows = await request(own + "&select=id,user_id", "GET");
      // Retry a lost response only for an authenticated receipt.
      if (!rows.length) {
        await expectRows("nc_sessions?select=id,user_id", "POST", 1, {
          id,
          topic,
          messages: [],
        });
      } else if (rows.length !== 1 || rows[0].user_id !== uid)
        throw Error("Collision");
      await expectRows(own, "PATCH", 1, { messages: marker });
      await request(target + "&select=id", "GET", undefined, true, true);
    }
    await expectRows(target, "GET", 1);
    if (stage === 1 || stage === 2) {
      const peer = stage === 1 ? first : second;
      if (!peer || peer === uid) throw Error("Missing peer");
      const other = target + "&user_id=eq." + peer;
      await expectRows(other, "GET", 0);
      await expectRows(other, "PATCH", 0, { messages: [] });
      await expectRows(other, "DELETE", 0);
      await request(
        "nc_sessions",
        "POST",
        { id: id + "-negative", topic, user_id: peer, messages: [] },
        true,
      );
      await request(own, "PATCH", { user_id: peer }, true);
    }
    // The owner re-checks its marker after the other user's negative tests.
    if (stage >= 2) {
      const rows = await request(own + "&select=messages", "GET");
      if (
        rows.length !== 1 ||
        rows[0].messages?.length !== 1 ||
        rows[0].messages[0].content !== "synthetic"
      )
        throw Error("Marker");
      await expectRows(own, "DELETE", 1);
      await expectRows(own, "GET", 0);
    }
    run.stage++;
    const done = run.stage === 4;
    const res = NextResponse.json(
      { ok: true, stage: run.stage },
      { headers: noStore },
    );
    res.cookies.set(cookie, done ? "" : seal(key, run), {
      secure: true,
      httpOnly: true,
      sameSite: "strict",
      path: "/api/account",
      maxAge: done ? 0 : Math.ceil((run.until - Date.now()) / 1000),
    });
    return res;
  } catch {
    return reject(502);
  }
}
