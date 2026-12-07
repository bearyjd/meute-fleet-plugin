import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { createServer, type RequestListener, type Server } from "node:http";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { listManaged, writeManaged } from "../server/managed";
import { makeSandbox } from "./helpers";

const TOKEN = "A".repeat(43);
const RUN = "b".repeat(32);
const active = {
  id: RUN, origin: "scheduled", slot: "daily", phase: "running",
  can_stop: true, exit_code: null, reason: null, scratch_cleanup_pending: false, proof: null,
};

describe("daemon-local managed API", () => {
  const cleanups: Array<() => void | Promise<void>> = [];
  afterEach(async () => {
    for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  });

  async function fixture(handler: RequestListener) {
    const box = makeSandbox("true");
    cleanups.push(box.cleanup);
    const server: Server = createServer(handler);
    const directory = join(box.root, "state", "managed-api");
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    const socket = join(directory, "meute.sock");
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(socket, resolve);
    });
    chmodSync(socket, 0o600);
    cleanups.push(() => new Promise<void>((resolve, reject) =>
      server.close((error) => error ? reject(error) : resolve())));
    const connection = join(box.root, "state", "paseo-managed.json");
    return {
      root: box.root, connection, socket,
      configure() { writeFileSync(connection, JSON.stringify({ token: TOKEN }), { mode: 0o600 }); },
    };
  }

  it("requires a private connection file before sending the operator credential", async () => {
    let hits = 0;
    const box = await fixture((_req, res) => { hits++; res.end(); });
    expect(await listManaged(box.root)).toMatchObject({ ok: false, error: { code: "disabled" } });
    box.configure();
    chmodSync(box.connection, 0o644);
    expect(await writeManaged(box.root, "stop", RUN)).toMatchObject({ ok: false, error: { code: "unsafe_path" } });
    chmodSync(box.connection, 0o600);
    chmodSync(box.socket, 0o666);
    expect(await writeManaged(box.root, "stop", RUN)).toMatchObject({ ok: false, error: { code: "unsafe_path" } });
    chmodSync(box.socket, 0o600);
    writeFileSync(box.connection, JSON.stringify({ port: 8642, token: TOKEN }));
    expect(await writeManaged(box.root, "stop", RUN)).toMatchObject({ ok: false, error: { code: "invalid_config" } });
    expect(hits).toBe(0);
  });

  it("uses only a typed target and a stable stop key and never returns the credential", async () => {
    const posts: Array<{ run_id: string; request_key: string }> = [];
    const box = await fixture((req, res) => {
      expect(req.headers.authorization).toBe(`Bearer ${TOKEN}`);
      if (req.url?.endsWith("/session")) return res.end(JSON.stringify({ scopes: ["read", "stop"] }));
      if (req.url?.endsWith("/runs")) return res.end(JSON.stringify({ runs: [active] }));
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => chunks.push(chunk));
      req.on("end", () => {
        posts.push(JSON.parse(Buffer.concat(chunks).toString("utf8")));
        res.statusCode = 202;
        res.end(JSON.stringify({ ...active, phase: "stopping", can_stop: false }));
      });
    });
    box.configure();
    const listing = await listManaged(box.root);
    expect(listing).toMatchObject({ ok: true, data: { canStart: false, canStop: true } });
    expect(JSON.stringify(listing)).not.toContain(TOKEN);
    for (let i = 0; i < 2; i++) {
      expect(await writeManaged(box.root, "stop", RUN)).toMatchObject({ ok: true, data: { phase: "stopping" } });
    }
    expect(posts).toEqual([posts[0], posts[0]]);
    expect(posts[0]).toEqual({ run_id: RUN, request_key: expect.stringMatching(/^paseo-[a-f0-9]{64}$/) });
  });

  it("refuses a stopped response without proof and a stop for a different identity", async () => {
    let result = { ...active, phase: "stopped" };
    const box = await fixture((_req, res) => { res.end(JSON.stringify(result)); });
    box.configure();
    expect(await writeManaged(box.root, "stop", RUN)).toMatchObject({ ok: false, error: { code: "malformed" } });
    result = { ...active, id: "c".repeat(32) };
    expect(await writeManaged(box.root, "stop", RUN)).toMatchObject({ ok: false, error: { code: "malformed" } });
  });

  it("shares the reconcile scope and requires an explicit reconciliation receipt", async () => {
    const pending = { ...active, phase: "unconfirmed", can_stop: false, fleet_hold: true };
    let reply: typeof pending & {
      reconciliation?: { operator: string; evidence: string; observed_at: number };
    } = pending;
    const posts: unknown[] = [];
    const box = await fixture((req, res) => {
      if (req.url?.endsWith("/session")) return res.end(JSON.stringify({ scopes: ["read", "reconcile"] }));
      if (req.url?.endsWith("/runs")) return res.end(JSON.stringify({ runs: [pending] }));
      expect(req.url).toBe("/api/v1/managed/reconcile");
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => chunks.push(chunk));
      req.on("end", () => {
        posts.push(JSON.parse(Buffer.concat(chunks).toString("utf8")));
        res.end(JSON.stringify(reply));
      });
    });
    box.configure();
    expect(await listManaged(box.root)).toMatchObject({
      ok: true, data: { canReconcile: true, canStop: false, runs: [{ fleet_hold: true }] },
    });
    expect(await writeManaged(box.root, "reconcile", RUN)).toMatchObject({ ok: false, error: { code: "malformed" } });
    reply = { ...pending, fleet_hold: false,
      reconciliation: { operator: "operator", evidence: "cgroup-drained", observed_at: 10 },
    };
    expect(await writeManaged(box.root, "reconcile", RUN)).toMatchObject({
      ok: true, data: { phase: "unconfirmed", proof: null, fleet_hold: false },
    });
    expect(posts[0]).toEqual(posts[1]);
  });

});
