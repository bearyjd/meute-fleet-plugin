// fleet.report.get: the whole report behind a finding, page by page, read from the file and never through `meute show`.
import { createHash } from "node:crypto";
import { symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import contribute from "../index.server";
import { ALL_RPCS, getReportRpc } from "../shared/contracts";
import { reportPages } from "../server/parsers";
import { makeFixtureRoot, type FixtureRoot } from "./helpers";

const PAGE = 16_000;
const HEAD = "### [LOW] f"; // a report is only read for a finding it has
type Page = { text: string; page: number; pages: number; digest: string };
type Answer = { ok: true; data: Page } | { ok: false; error: { code: string; message: string } };

let box: FixtureRoot;
let handlers: Map<string, (input: unknown) => Promise<unknown>>;
beforeEach(() => {
  box = makeFixtureRoot();
  handlers = new Map();
  const values = {
    meutePath: box.meute, meuteRoot: box.root, readinessRecordPath: "", readinessPolicyPath: "", runnerPath: "",
    xdgRuntimeDir: "", ghConfigDir: "", allowDecisions: false, allowManagedRuns: false, allowPromote: false, allowRoadmap: false,
  };
  contribute({
    registerSettings: () => ({ read: async () => ({ status: "ready", revision: "1", values }), subscribe: () => () => {} }),
    handle: (contract: { name: string }, handler: (input: unknown) => Promise<unknown>) => handlers.set(contract.name, handler),
  } as never);
});
afterEach(() => box.cleanup());

const get = async (id: string, page: number): Promise<Answer> => {
  const handler = handlers.get("fleet.report.get");
  expect(handler, "fleet.report.get is registered").toBeDefined();
  return (await handler!({ id, page })) as Answer;
};
const read = async (id: string, page: number): Promise<Page> => {
  const answer = await get(id, page);
  if (!answer.ok) throw new Error(`page ${page}: ${answer.error.code}`);
  return answer.data;
};
const write = (raw: string) => writeFileSync(join(box.root, "reports/sample/long.md"), raw);
/** Every page of the report, checked against the first one's count and digest. */
const readAll = async (raw: string): Promise<string[]> => {
  write(raw);
  const digest = createHash("sha256").update(raw).digest("hex");
  const first = await read("sample/long#1", 1);
  const texts = [first.text];
  for (let page = 2; page <= first.pages; page++) texts.push((await read("sample/long#1", page)).text);
  for (let page = 1; page <= first.pages; page++) {
    expect(await read("sample/long#1", page)).toMatchObject({ page, pages: first.pages, digest });
  }
  for (const text of texts) expect(text.length).toBeLessThanOrEqual(PAGE);
  return texts;
};

describe("fleet.report.get", () => {
  it("joins to the whole body, breaking after newlines, for a report longer than three pages", async () => {
    const body = `${HEAD}\n` + Array.from({ length: 1500 }, (_, i) => `line ${i} ${"x".repeat(i % 90)}\n`).join("") + "the end";
    const pages = await readAll(`---\nrepo: sample\n---\n${body}`);
    expect(pages.length).toBeGreaterThan(3);
    expect(pages.join("")).toBe(body);
    for (const page of pages.slice(0, -1)) expect(page.endsWith("\n")).toBe(true);
  });

  it("joins to the whole body when there is no newline at all", async () => {
    const body = HEAD.padEnd(55_000, "0123456789");
    const pages = await readAll(body);
    expect(pages.map((page) => page.length)).toEqual([PAGE, PAGE, PAGE, 7_000]);
    expect(pages.join("")).toBe(body);
  });

  it("never cuts a surrogate pair", async () => {
    const body = `${HEAD}${"😀".repeat(30_000)}`;
    const pages = await readAll(body);
    expect(pages.length).toBeGreaterThan(3);
    for (const page of pages) expect(/^[\udc00-\udfff]|[\ud800-\udbff]$/.test(page)).toBe(false);
    expect(pages.join("")).toBe(body);
  });

  it("drops the front matter, normalises line endings and cleans the text", async () => {
    const pages = await readAll("---\r\nrepo: sample\r\n---\r\n### [LOW] f\r\n\u001b[31mred\u001b[0m\u202e <script>x</script>\rlast\n");
    expect(pages).toEqual(["### [LOW] f\nred <script>x</script>\nlast\n"]);
  });

  it("shows a finding that stands inside a title sequence without an end on its line", async () => {
    const pages = await readAll(`${HEAD}\nx\u001b]0;\n### [CRITICAL] hidden\nbad thing\n\u0007y\n`);
    expect(pages).toEqual([`${HEAD}\nx0;\n### [CRITICAL] hidden\nbad thing\ny\n`]);
  });

  it("shows the sections an excerpt leaves out, and starts no meute", async () => {
    expect((await read("sample/audit-2026-11-20#1", 1)).text).toMatch(/^# Audit\n[\s\S]*## Summary\n\nTwo findings\./);
    expect(box.calls()).toEqual([]);
  });

  it.each([["", "an empty file"], ["---\nrepo: sample\n---\n", "front matter only"]])("makes one empty page of %j (%s)", (raw) => {
    expect(reportPages(raw)).toEqual([""]);
  });

  it("changes the digest with the file, front matter included", async () => {
    write(`---\na: 1\n---\n${HEAD}`);
    const before = await read("sample/long#1", 1);
    write(`---\na: 2\n---\n${HEAD}`);
    const after = await read("sample/long#1", 1);
    expect(after.text).toBe(before.text);
    expect(after.digest).not.toBe(before.digest);
  });

  it("refuses a page past the end, a missing report, a bad id and a bad page", async () => {
    expect(await get("sample/audit-2026-11-20#1", 2)).toMatchObject({ ok: false, error: { code: "not_found" } });
    expect(await get("sample/missing#1", 1)).toMatchObject({ ok: false, error: { code: "not_found" } });
    for (const id of ["../../etc/passwd#1", "sample/../x#1", "sample/audit-2026-11-20", "", "--flag"]) {
      expect(await get(id, 1), id).toMatchObject({ ok: false, error: { code: "invalid_input" } });
    }
    for (const page of [0, -1, 1.5, Number.NaN]) {
      expect(await get("sample/audit-2026-11-20#1", page), String(page)).toMatchObject({ ok: false, error: { code: "invalid_input" } });
    }
  });

  it("reads only a report that has the finding: a made-up number opens nothing", async () => {
    write("# Notes\n\nNo findings here.\n");
    for (const id of ["sample/long#1", "sample/long#9999", "sample/audit-2026-11-20#3"]) {
      const answer = await get(id, 1);
      expect(answer, id).toMatchObject({ ok: false, error: { code: "not_found" } });
      expect(JSON.stringify(answer)).not.toMatch(/Notes|Audit/);
    }
    expect(await get("sample/audit-2026-11-20#2", 1)).toMatchObject({ ok: true });
  });

  it("refuses a symlinked report and names no host path", async () => {
    writeFileSync(join(box.dir, "secret.md"), "stolen\n");
    symlinkSync(join(box.dir, "secret.md"), join(box.root, "reports/sample/linked.md"));
    const answer = await get("sample/linked#1", 1);
    expect(answer).toMatchObject({ ok: false, error: { code: "unsafe_path" } });
    expect(JSON.stringify(answer)).not.toContain(box.dir);
  });

  it("takes only an id and a page from 1", () => {
    expect(ALL_RPCS).toContain(getReportRpc);
    const accepts = (input: unknown) => getReportRpc.input.safeParse(input).success;
    expect(accepts({ id: "a/b#1", page: 1 })).toBe(true);
    for (const bad of [
      { id: "a/b#1" }, { id: "a/b#1", page: 0 }, { id: "a/b#1", page: 1.5 }, { id: "a".repeat(301), page: 1 },
      { id: "a/b#1", page: 1, path: "/etc/passwd" },
    ]) expect(accepts(bad), JSON.stringify(bad)).toBe(false);
  });
});
