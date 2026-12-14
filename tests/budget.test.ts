import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { createServer, type RequestListener, type Server } from "node:http";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { readBudget, setBudget } from "../server/managed";
import { budgetSetRpc } from "../shared/contracts";
import { makeSandbox } from "./helpers";

const TOKEN = "A".repeat(43);
const cost = (value: string) => ({ kind: "cost", value });
const view = {
  manifest: cost("5.00"), effective: cost("5.00"), override: [], week: "2026-50",
  spent: "1.25", spent_usd: 1.25, remaining: "3.75", remaining_usd: 3.75,
};

describe("weekly budget over the managed API", () => {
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
    writeFileSync(join(box.root, "state", "paseo-managed.json"), JSON.stringify({ token: TOKEN }), { mode: 0o600 });
    return { cfg: { meuteRoot: box.root, allowManagedRuns: true } };
  }

  const body = (req: Parameters<RequestListener>[0]) => new Promise<unknown>((resolve) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => resolve(JSON.parse(Buffer.concat(chunks).toString("utf8"))));
  });

  it("reads the cap with the read scope and says whether the token may change it", async () => {
    for (const [scopes, canSet] of [[["read"], false], [["read", "budget"], true]] as const) {
      const box = await fixture((req, res) => {
        if (req.url?.endsWith("/session")) return res.end(JSON.stringify({ scopes }));
        res.end(JSON.stringify(view));
      });
      expect(await readBudget(box.cfg)).toMatchObject({
        ok: true, data: { manifest: cost("5.00"), spent: "1.25", remaining: "3.75", canSet },
      });
    }
  });

  it("does not tell a reader to use a positive amount when Meute cannot read its cap", async () => {
    const box = await fixture((req, res) => {
      if (req.url?.endsWith("/session")) return res.end(JSON.stringify({ scopes: ["read"] }));
      res.statusCode = 400;
      res.end(JSON.stringify({ ok: false, error: "budget-refused", message: "repos file is not valid" }));
    });
    const result = await readBudget(box.cfg);
    expect(result).toMatchObject({ ok: false, error: { code: "budget_refused" } });
    const message = JSON.stringify(result);
    expect(message).toContain("could not read its weekly cap");
    expect(message).not.toContain("positive amount");
  });

  it("sends exactly the typed fields, with the bearer token and no operator name", async () => {
    let seen: unknown;
    const box = await fixture(async (req, res) => {
      expect(req.method).toBe("POST");
      expect(req.url).toBe("/api/v1/managed/budget");
      expect(req.headers.authorization).toBe(`Bearer ${TOKEN}`);
      seen = await body(req);
      res.end(JSON.stringify({ ok: true, changed: true, old: cost("5.00"), new: cost("20.00") }));
    });
    const result = await setBudget(box.cfg, { kind: "cost", amount: "20", expect: "cost:5.00" });
    expect(seen).toEqual({ kind: "cost", amount: "20", expect: "cost:5.00" });
    expect(result).toMatchObject({ ok: true, data: { changed: true, new: cost("20.00") } });
    expect(JSON.stringify(result)).not.toContain(TOKEN);
  });

  it("maps Meute's refusals to their own plain messages, never the raw body", async () => {
    const cases: Array<[number, string, string]> = [
      [409, "budget-changed", "budget_changed"],
      [409, "budget-unwritable", "budget_unwritable"],
      [400, "budget-refused", "budget_refused"],
      [403, "permission-denied", "credential_refused"],
    ];
    for (const [status, error, code] of cases) {
      const box = await fixture((_req, res) => {
        res.statusCode = status;
        res.end(JSON.stringify({ ok: false, error, message: "/home/secret/path leaked" }));
      });
      const result = await setBudget(box.cfg, { kind: "runs", amount: "9", expect: "none" });
      expect(result).toMatchObject({ ok: false, error: { code } });
      expect(JSON.stringify(result)).not.toContain("secret");
    }
  });

  async function readWith(patch: object) {
    const box = await fixture((req, res) => {
      if (req.url?.endsWith("/session")) return res.end(JSON.stringify({ scopes: ["read"] }));
      res.end(JSON.stringify({ ...view, ...patch }));
    });
    return readBudget(box.cfg);
  }

  it("reads a very large effective ceiling while an override is in force", async () => {
    const big = { manifest: cost("5.00"), effective: cost("250000.00"), override: ["weekly_cost_usd"], remaining: "249998.75" };
    expect(await readWith(big)).toMatchObject({
      ok: true, data: { effective: cost("250000.00"), override: ["weekly_cost_usd"], remaining: "249998.75" } });
    const huge = { effective: cost("5000000000.00"), remaining: "4999999998.75", spent: "1234567890.25" };
    expect(await readWith(huge)).toMatchObject({ ok: true, data: { effective: cost("5000000000.00") } });
    expect(await readWith({ effective: { kind: "runs", value: "1234567890" } }))
      .toMatchObject({ ok: true, data: { effective: { kind: "runs", value: "1234567890" } } });
    expect(await readWith({ manifest: cost("123456.00") })).toMatchObject({ ok: true });
    const seven = { manifest: cost("5.00"), effective: cost("3141592.00"), override: ["weekly_cost_usd"], remaining: "3141590.75" };
    expect(await readWith(seven)).toMatchObject({
      ok: true, data: { effective: cost("3141592.00"), override: ["weekly_cost_usd"], remaining: "3141590.75" } });
    // Meute only refuses a non-finite or non-positive value, so a "no limit" cap can print many more digits.
    const wide = "1".padEnd(17, "0") + ".00";
    expect(await readWith({ effective: cost(wide), remaining: wide, spent: wide, override: ["weekly_cost_usd"] }))
      .toMatchObject({ ok: true, data: { effective: cost(wide) } });
    const widest = "9".repeat(309) + ".00";
    expect(await readWith({ effective: cost(widest), remaining: widest })).toMatchObject({ ok: true });
    expect(await readWith({ effective: { kind: "runs", value: "1234567890123456" } }))
      .toMatchObject({ ok: true });
  });

  it("still refuses a ceiling that is not digits and two decimals, or is wider than a float prints", async () => {
    const cases = [
      { effective: cost("3141592.0") }, { effective: cost("1e6") }, { effective: cost("-5.00") },
      { effective: cost("3141592") }, { effective: cost("1,000.00") },
      { effective: cost("9".repeat(310) + ".00") },
      { effective: { kind: "runs", value: "9".repeat(310) } },
      { effective: { kind: "runs", value: "12.5" } },
      { manifest: cost("9".repeat(310) + ".00") },
      { remaining: "9".repeat(310) + ".00" },
    ];
    for (const patch of cases) {
      expect(await readWith(patch), JSON.stringify(patch)).toMatchObject({ ok: false, error: { code: "malformed" } });
    }
  });

  it("accepts a saved ceiling only as wide as Meute lets a person save, in a SET receipt", async () => {
    const receipt = (value: unknown) => fixture((req, res) => {
      if (req.url?.endsWith("/session")) return res.end(JSON.stringify({ scopes: ["read", "budget"] }));
      res.end(JSON.stringify({ ok: true, changed: true, old: cost("5.00"), new: value }));
    });
    for (const value of [cost("3141592.00"), cost("99999.00"), cost("10000.01"), { kind: "runs", value: "1001" }]) {
      const wide = await receipt(value);
      expect(await setBudget(wide.cfg, { kind: "cost", amount: "1", expect: "cost:5.00" }), JSON.stringify(value))
        .toMatchObject({ ok: false });
    }
    const narrow = await receipt(cost("20.00"));
    expect(await setBudget(narrow.cfg, { kind: "cost", amount: "20", expect: "cost:5.00" }))
      .toMatchObject({ ok: true });
  });

  it("never relays free-form text from a successful answer", async () => {
    const box = await fixture((req, res) => {
      if (req.url?.endsWith("/session")) return res.end(JSON.stringify({ scopes: ["read"] }));
      res.end(JSON.stringify({ ...view, week: "/home/private", manifest: { kind: "cost", value: null } }));
    });
    expect(await readBudget(box.cfg)).toMatchObject({ ok: false, error: { code: "malformed" } });
    const second = await fixture((_req, res) => res.end(JSON.stringify({
      ok: true, changed: true, old: cost("5.00"), new: { kind: "cost", value: "/home/private/x" } })));
    expect(await setBudget(second.cfg, { kind: "cost", amount: "1", expect: "none" }))
      .toMatchObject({ ok: false, error: { code: "malformed" } });
  });

  it("never tells the operator to repeat a lost write", async () => {
    const box = await fixture((_req, res) => { res.statusCode = 503; res.end("{}"); });
    const result = await setBudget(box.cfg, { kind: "cost", amount: "1", expect: "none" });
    expect(result).toMatchObject({ ok: false, error: { code: "unavailable" } });
    expect(JSON.stringify(result)).not.toMatch(/safe|same request key/i);
  });

  it("is off, touching nothing, unless managed controls are switched on", async () => {
    const box = await fixture((_req, res) => res.end("{}"));
    const off = { ...box.cfg, allowManagedRuns: false };
    expect(await readBudget(off)).toMatchObject({ ok: false, error: { code: "disabled" } });
    expect(await setBudget(off, { kind: "cost", amount: "1", expect: "none" }))
      .toMatchObject({ ok: false, error: { code: "disabled" } });
  });

  it("refuses malformed input before it can reach the socket", () => {
    const parse = (input: unknown) => budgetSetRpc.input.safeParse(input).success;
    expect(parse({ kind: "cost", amount: "20", expect: "cost:5.00" })).toBe(true);
    // The cap it replaces may be wider than a person can save (a hand-edited manifest).
    expect(parse({ kind: "cost", amount: "20", expect: "cost:250000.00" })).toBe(true);
    expect(parse({ kind: "runs", amount: "20", expect: "runs:1234567890" })).toBe(true);
    expect(parse({ kind: "cost", amount: "20", expect: "cost:" + "9".repeat(309) + ".00" })).toBe(true);
    expect(parse({ kind: "cost", amount: "20", expect: "cost:" + "9".repeat(310) + ".00" })).toBe(false);
    expect(parse({ kind: "runs", amount: "20", expect: "runs:" + "9".repeat(310) })).toBe(false);
    expect(parse({ kind: "cost", amount: "123456", expect: "none" })).toBe(false);
    for (const bad of [
      { kind: "cost", amount: "-1", expect: "none" }, { kind: "cost", amount: "1.234", expect: "none" },
      { kind: "gold", amount: "1", expect: "none" }, { kind: "cost", amount: "1", expect: "" },
      { kind: "cost", amount: "1", expect: "cost:5" }, { kind: "cost", amount: "1", expect: "none", operator: "root" },
      { kind: "cost", amount: "0", expect: "none" }, { kind: "runs", amount: "1.5", expect: "none" },
      { kind: "runs", amount: "0", expect: "none" }, { kind: "cost", amount: "1", expect: "cost:" + "9".repeat(310) + ".00" },
    ]) expect(parse(bad)).toBe(false);
  });
});
