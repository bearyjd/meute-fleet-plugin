// The roadmap: read without a setting, acted on only with one, each action one exact argv, and the answer
// never guessed. With MEUTE_ROADMAP_DIR set to a Meute checkout, the same calls run against the real CLI.
import { execFileSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { resolveConfig, type FleetConfig } from "../server/config";
import { actOnRoadmap, readRoadmap } from "../server/roadmap";
import { runAllowlisted } from "../server/runner";
import { roadmapActRpc } from "../shared/contracts";
import { fleetSettings } from "../shared/settings";
import { NO_STEP, type RoadmapAction } from "../shared/roadmap";
import { makeSandbox, RECORD_ARGS, type Sandbox } from "./helpers";

const REV = "0123456789abcdef";
let box: Sandbox | undefined;
afterEach(() => { box?.cleanup(); box = undefined; });
const calls = (): string[][] => existsSync(box!.argsFile)
  ? readFileSync(box!.argsFile, "utf8").split("\0\n").filter(Boolean).map((line) => line.split("\0")) : [];
const on = (): FleetConfig => ({ ...box!.config, allowRoadmap: true });

const ITEM = {
  id: "R-1", repo: "app", title: "First", spec: "Do it", after: [], waits_for: [], state: "merge", reason: null, branch: "meute/x",
  pr_url: "https://github.com/o/n/pull/7", checks: "pass", needs_pull: false, rev: REV, actions: ["skip"], updated: "2026-12-22T00:00:00+00:00",
};
const DOC = {
  schema: 1, desired: "running", installed: true, driver_running: false, finished: false, working_on: null, wait: null, plan: null,
  proposed_rev: REV, items: [ITEM], setup: [], repos: ["app", "--evil"],
};
const answering = (doc: unknown, code = 0) => `${RECORD_ARGS}\nprintf '%s' '${JSON.stringify(doc)}'\nexit ${code}`;

describe("reading", () => {
  it("passes on whether Meute pulls merged work and when a plan ended, and does without either", async () => {
    const plan = { kind: "plan", repo: "app", state: "failed", message: "no list" };
    box = makeSandbox(answering({ ...DOC, sync: true, plan: { ...plan, at: "2026-12-24T08:00:00+00:00" } }));
    expect(await readRoadmap(box.config)).toMatchObject({ ok: true, data: { sync: true, plan: { at: "2026-12-24T08:00:00+00:00" } } });
    box.cleanup();
    box = makeSandbox(answering({ ...DOC, plan }));
    expect(await readRoadmap(box.config)).toMatchObject({ ok: true, data: { sync: false, plan: { at: null } } });
  });

  it("needs no setting, says whether actions are on, and offers only usable repo names", async () => {
    box = makeSandbox(answering(DOC));
    const answer = await readRoadmap(box.config);
    expect(answer).toMatchObject({ ok: true, data: { allowed: false, repos: ["app"], items: [{ id: "R-1", pr_url: ITEM.pr_url }] } });
    expect(await readRoadmap(on())).toMatchObject({ ok: true, data: { allowed: true } });
    expect(calls()[0]).toEqual(["roadmap", "status", "--json"]);
  });
  it("drops a pull request link that is not one, and host paths", async () => {
    box = makeSandbox(answering({ ...DOC, items: [{ ...ITEM, pr_url: "https://evil.example/pull/7", reason: "see /home/someone/secret/log" }] }));
    const answer = await readRoadmap(box.config);
    expect(answer).toMatchObject({ ok: true, data: { items: [{ pr_url: null }] } });
    expect(JSON.stringify(answer)).not.toContain("someone");
  });
  it("cleans text that starts like a GitHub link", async () => {
    const text = "https://github.com/o/n/pull/7 see /home/someone/secret/log\u202e";
    box = makeSandbox(answering({ ...DOC, wait: text, items: [{ ...ITEM, reason: text }] }));
    const answer = await readRoadmap(box.config);
    expect(answer).toMatchObject({ ok: true, data: { items: [{ pr_url: ITEM.pr_url }] } });
    expect(JSON.stringify(answer)).not.toMatch(/someone|\u202e/);
  });
  it.each([
    ["https://github.com/o/n/issues/5", "https://github.com/o/n/issues/5"],
    ["fix https://github.com/o/n.", "fix https://github.com/o/n."],
    ["https://github.com/some_corp/n.js/pull/7", "https://github.com/some_corp/n.js/pull/7"],
    ["see `https://github.com/o/n/issues/5` and **https://github.com/o/n**", "see `https://github.com/o/n/issues/5` and **https://github.com/o/n**"],
    ["https://github.com/o/n/pull/7/files, https://github.com/o/n/pull/7#discussion_r1", "https://github.com/o/n/pull/7/files, https://github.com/o/n/pull/7#discussion_r1"],
    ["https://github.com/o/n/ or https://github.com/o/n/pull/7...", "https://github.com/o/n/ or https://github.com/o/n/pull/7..."],
    ["`https://github.com/o/n`/home/someone/x", "`https://github.com/o/n`<path>"],
    ["**https://github.com/o/n**/home/someone/x", "**https://github.com/o/n**<path>"],
    ["https://github.com/o/n//home/someone/x", "https:<path>"],
    ["https://github.com/o/n/pull/7… and more", "https://github.com/o/n/pull/7… and more"],
    ["**https://github.com/o/n**./home/someone/x", "**https:<path>"],
    ["https://github.com/o/n/pull/7/files/home/someone/x", "https:<path>"],
    ["https://github.com/o/n/pull/7#a/home/someone/x", "https:<path>"],
    ["(https://github.com/o/n/pull/7), then /home/someone/x", "(https://github.com/o/n/pull/7), then <path>"],
    ["https://github.com/o/n:/home/someone/x", "https://github.com/o/n:<path>"],
    ["https://github.com/o/n/home/someone/x", "https:<path>"],
    ["https://github.com.evil/home/someone", "https:<path>"],
  ])("keeps a whole GitHub link and nothing else that looks like a path: %s", async (title, shown) => {
    box = makeSandbox(answering({ ...DOC, items: [{ ...ITEM, title }] }));
    expect(await readRoadmap(box.config)).toMatchObject({ ok: true, data: { items: [{ title: shown }] } });
  });
  it.each([
    ["an older Meute", "echo 'meute: unknown command' >&2; exit 1", "exit_nonzero"],
    ["text", "echo hello", "malformed"],
    ["another format", answering({ ...DOC, schema: 2 }), "unsupported_version"],
    ["a state it does not know", answering({ ...DOC, items: [{ ...ITEM, state: "merged-by-meute" }] }), "malformed"],
  ])("refuses %s", async (_name, body, code) => {
    box = makeSandbox(body);
    expect(await readRoadmap(box.config)).toMatchObject({ ok: false, error: { code } });
  });
});

describe("acting", () => {
  it("is off by default, and off means nothing is spawned", async () => {
    expect(fleetSettings.schema.parse({}).allowRoadmap).toBe(false);
    box = makeSandbox(RECORD_ARGS);
    expect(await actOnRoadmap({ ...box.config, allowDecisions: true, allowPromote: true, allowManagedRuns: true }, { action: "start" }))
      .toMatchObject({ ok: false, error: { code: "disabled" } });
    expect(calls()).toEqual([]);
  });
  const ACTIONS: Array<[RoadmapAction, string[]]> = [
    [{ action: "start" }, ["start"]], [{ action: "pause" }, ["pause"]], [{ action: "stop" }, ["stop"]],
    [{ action: "approve", id: "R-1", rev: REV }, ["approve", "R-1", "--expect", REV]],
    [{ action: "approve_all", rev: REV }, ["approve", "--all", "--expect", REV]],
    [{ action: "retry", id: "R-1" }, ["retry", "R-1"]], [{ action: "skip", id: "R-1" }, ["skip", "R-1"]],
    [{ action: "restore", id: "R-1" }, ["restore", "R-1"]], [{ action: "plan", repo: "app" }, ["plan", "app"]],
    [{ action: "deliver", id: "R-1", pr: "7" }, ["deliver", "R-1", "--pr", "7"]],
    [{ action: "deliver", id: "R-1", pr: "#7" }, ["deliver", "R-1", "--pr", "#7"]],
    [{ action: "deliver", id: "R-1", pr: "https://github.com/o/n/pull/7" }, ["deliver", "R-1", "--pr", "https://github.com/o/n/pull/7"]],
    [{ action: "discover", repo: "app" }, ["discover", "app"]],
  ];
  it.each(ACTIONS)("%j is one command", async (action, argv) => {
    box = makeSandbox(answering({ ok: true, message: "Fine" }));
    expect(await actOnRoadmap(on(), action)).toMatchObject({ ok: true, data: { outcome: "done", message: "Fine" } });
    expect(calls()).toEqual([["roadmap", ...argv, "--json"]]);
  });
  describe("the gh login", () => {
    const SHOW = answering({ ok: true, message: "Fine" }).replace(/^/, 'printf "%s\\n" "${GH_CONFIG_DIR-none}" >> "$0.gh"\n');
    const seen = () => readFileSync(`${box!.config.meutePath}.gh`, "utf8").trim().split("\n");
    const ghDir = () => {
      const dir = join(box!.dir, "gh-login"); // outside MEUTE_ROOT, whose own check would refuse it first
      mkdirSync(dir, { mode: 0o700 });
      writeFileSync(join(dir, "hosts.yml"), "github.com: {}\n", { mode: 0o600 });
      return dir;
    };
    const deliver = { action: "deliver", id: "R-1", pr: "7" } as const;

    it("goes to delivery and to no other command, and only when it is set", async () => {
      box = makeSandbox(SHOW);
      const dir = ghDir();
      await actOnRoadmap(on(), deliver);
      await actOnRoadmap({ ...on(), ghConfigDir: dir }, deliver);
      await actOnRoadmap({ ...on(), ghConfigDir: dir }, { action: "start" });
      await runAllowlisted({ ...on(), ghConfigDir: dir }, "health");
      expect(seen()).toEqual(["none", dir, "none", "none"]);
    });
    it.each([
      ["a directory others can write to", (dir: string) => chmodSync(dir, 0o770)],
      ["a login file others can write to", (dir: string) => chmodSync(join(dir, "hosts.yml"), 0o620)],
      ["a settings file that is a link", (dir: string) => symlinkSync(join(dir, "hosts.yml"), join(dir, "config.yml"))],
      ["a directory that is not there", (dir: string) => rmSync(dir, { recursive: true })],
    ])("refuses %s without running Meute", async (_name, spoil) => {
      box = makeSandbox(SHOW);
      const dir = ghDir();
      spoil(dir);
      const answer = await actOnRoadmap({ ...on(), ghConfigDir: dir }, deliver);
      expect(answer).toMatchObject({ ok: false, error: { code: "invalid_config", message: expect.stringContaining("gh config directory") } });
      expect(JSON.stringify(answer)).not.toContain(box.dir);
      expect(() => seen()).toThrow();
    });
    it("comes from the saved settings", async () => {
      box = makeSandbox("exit 0");
      const values = {
        meutePath: box.config.meutePath, meuteRoot: box.config.meuteRoot, readinessRecordPath: "", readinessPolicyPath: "",
        runnerPath: "", xdgRuntimeDir: "", ghConfigDir: "/a/gh", allowDecisions: false, allowManagedRuns: false,
        allowPromote: false, allowRoadmap: true,
      };
      expect(await resolveConfig(values)).toMatchObject({ ok: true, data: { ghConfigDir: "/a/gh" } });
      expect(await resolveConfig({ ...values, ghConfigDir: "../gh" })).toMatchObject({ ok: false, error: { code: "invalid_config" } });
    });
  });
  it("shows the whole of a long delivery answer", async () => {
    const message = `R-1 is delivered by o/n#7 (${"t".repeat(120)}). ${"x".repeat(300)}`;
    box = makeSandbox(answering({ ok: true, message }));
    expect(await actOnRoadmap(on(), { action: "deliver", id: "R-1", pr: "7" })).toMatchObject({ ok: true, data: { message } });
  });
  it.each(["--help", "7 --all", "http://github.com/o/n/pull/7"])("the runner itself refuses the pull request %j", async (pr) => {
    box = makeSandbox(RECORD_ARGS);
    expect(await runAllowlisted(on(), "roadmap_deliver", { id: "R-1", pr })).toMatchObject({ ok: false, code: "invalid_input" });
    expect(calls()).toEqual([]);
  });
  it("passes a spec of several lines as one argument", async () => {
    box = makeSandbox(answering({ ok: true, message: "R-2 added" }));
    await actOnRoadmap(on(), { action: "add", repo: "app", title: "A; rm -rf $(x)", spec: "One\nDone when: two", after: "R-1" });
    expect(calls()).toEqual([["roadmap", "add", "app", "--title", "A; rm -rf $(x)", "--spec", "One\nDone when: two", "--json", "--after", "R-1"]]);
  });
  it.each([
    [{ ok: false, error: "stale", message: "changed" }, 3, "stale"],
    [{ ok: false, error: "state", message: "no" }, 4, "refused"],
    [{ ok: true, message: "yes" }, 4, "unknown"], // the two disagree
    [{ hello: 1 }, 0, "unknown"],
  ])("reads %j with exit %i as %s", async (doc, code, outcome) => {
    box = makeSandbox(answering(doc, code));
    expect(await actOnRoadmap(on(), { action: "start" })).toMatchObject({ ok: true, data: { outcome } });
  });
  it("does not claim anything after a crash", async () => {
    box = makeSandbox("exit 70");
    expect(await actOnRoadmap(on(), { action: "start" })).toMatchObject({ ok: true, data: { outcome: "unknown" } });
  });
  it.each([
    { action: "run" }, { action: "install" }, { action: "approve", id: "R-1" }, { action: "approve", id: "R-1", rev: "latest" },
    { action: "skip", id: "--all" }, { action: "plan", repo: "--help" }, { action: "plan", repo: "../x" }, { action: "start", sync: "on" },
    { action: "add", repo: "app", title: "-x", spec: "y" }, { action: "add", repo: "app", title: "x\ny", spec: "y" },
    { action: "add", repo: "app", title: "x", spec: "y\u0000" }, { action: "add", repo: "app", title: "x", spec: "y", after: "R-1,--approve" },
    { action: "deliver", id: "R-1" }, { action: "deliver", id: "--all", pr: "7" }, { action: "deliver", id: "R-1", pr: "" },
    { action: "deliver", id: "R-1", pr: "0" }, { action: "deliver", id: "R-1", pr: "-7" }, { action: "deliver", id: "R-1", pr: "--help" },
    { action: "deliver", id: "R-1", pr: " 7" }, { action: "deliver", id: "R-1", pr: "7\n" }, { action: "deliver", id: "R-1", pr: "12345678901" },
    { action: "deliver", id: "R-1", pr: "http://github.com/o/n/pull/7" }, { action: "deliver", id: "R-1", pr: "https://evil.example/o/n/pull/7" },
    { action: "deliver", id: "R-1", pr: "https://github.com/o/n/pull/7/files" }, { action: "deliver", id: "R-1", pr: "7", force: true },
  ])("the contract rejects %j", (input) => {
    expect(roadmapActRpc.input.safeParse(input).success).toBe(false);
  });
});

const REAL = process.env["MEUTE_ROADMAP_DIR"];
describe.skipIf(!REAL)("against the real meute roadmap", () => {
  it("adds, approves, starts, pauses and reads back, from the plugin's bare environment", async () => {
    box = makeSandbox("exit 0");
    const root = box.config.meuteRoot;
    for (const dir of ["bin", "lib", "tasks"]) cpSync(join(REAL!, dir), join(root, dir), { recursive: true });
    mkdirSync(join(root, "state"), { recursive: true });
    const repo = join(root, "work");
    execFileSync("git", ["init", "-q", "-b", "main", repo]);
    const text = readFileSync(join(REAL!, "repos.yaml"), "utf8").replace(/^repos:.*$/m,
      `repos:\n  - {name: app, path: ${repo}, spec: x, default_branch: main, review: true, tasks: [roadmap-build, roadmap-plan, roadmap-features]}`);
    writeFileSync(join(root, "repos.yaml"), text);
    execFileSync("chmod", ["-R", "go-w", root]); // the runner refuses a tree others can write to
    const act = async (action: RoadmapAction) => {
      const answer = await actOnRoadmap(on(), action);
      expect(answer.ok, JSON.stringify(answer)).toBe(true);
      return answer.ok ? answer.data : undefined;
    };
    const read = async () => {
      const answer = await readRoadmap(on());
      if (!answer.ok) throw new Error(JSON.stringify(answer));
      return answer.data;
    };
    expect(await read()).toMatchObject({ desired: "stopped", items: [], repos: ["app"] });
    expect(await act({ action: "add", repo: "app", title: "First", spec: "One\nDone when: two" })).toMatchObject({ outcome: "done" });
    const [item] = (await read()).items;
    expect(item).toMatchObject({ id: "R-1", state: "proposed", spec: "One\nDone when: two", actions: ["approve", "skip"] });
    expect(await act({ action: "approve", id: "R-1", rev: REV })).toMatchObject({ outcome: "stale" });
    expect(await act({ action: "approve", id: "R-1", rev: item!.rev })).toMatchObject({ outcome: "done" });
    expect(await act({ action: "retry", id: "R-1" })).toMatchObject({ outcome: "refused" });
    expect(await act({ action: "start" })).toMatchObject({ outcome: "done", message: expect.stringMatching(/No driver is installed/) });
    expect(await read()).toMatchObject({ desired: "running", setup: [], items: [{ state: "ready" }] });
    expect(await act({ action: "discover", repo: "app" })).toMatchObject({ outcome: "done", message: expect.stringMatching(/research new features/) });
    expect(await read()).toMatchObject({ plan: { kind: "discover", state: "requested" }, setup: [] });
    expect(await act({ action: "stop" })).toEqual({ outcome: "done", message: NO_STEP }); // the app tells a cancelled request by it
    expect(await read()).toMatchObject({ desired: "stopped", plan: null });
  }, 60_000);
  // The gh here is a stand-in: the plugin's child has no GitHub login, and tests do not ask GitHub.
  it("marks a skipped item delivered only by a pull request GitHub calls merged", async () => {
    box = makeSandbox("exit 0");
    const root = box.config.meuteRoot;
    for (const dir of ["bin", "lib", "tasks"]) cpSync(join(REAL!, dir), join(root, dir), { recursive: true });
    mkdirSync(join(root, "state"), { recursive: true });
    const repo = join(root, "work");
    execFileSync("git", ["init", "-q", "-b", "main", repo]);
    execFileSync("git", ["-C", repo, "remote", "add", "origin", "https://github.com/o/n.git"]);
    const text = readFileSync(join(REAL!, "repos.yaml"), "utf8").replace(/^repos:.*$/m,
      `repos:\n  - {name: app, path: ${repo}, spec: x, default_branch: main, review: true, tasks: [roadmap-build]}`);
    writeFileSync(join(root, "repos.yaml"), text);
    const tools = join(root, "tools");
    mkdirSync(tools);
    const gh = (state: string) => writeFileSync(join(tools, "gh"), `#!/bin/sh\nprintf '%s' '${JSON.stringify(
      { state, mergeCommit: { oid: "a".repeat(40) }, baseRefName: "main", title: "The work" })}'\n`, { mode: 0o755 });
    gh("OPEN");
    execFileSync("chmod", ["-R", "go-w", root]);
    const config = { ...on(), runnerPath: `${tools}:/usr/bin` };
    const act = async (action: RoadmapAction) => {
      const answer = await actOnRoadmap(config, action);
      expect(answer.ok, JSON.stringify(answer)).toBe(true);
      return answer.ok ? answer.data : undefined;
    };
    await act({ action: "add", repo: "app", title: "First", spec: "One" });
    await act({ action: "skip", id: "R-1" });
    expect(await readRoadmap(config)).toMatchObject({ ok: true, data: { items: [{ actions: ["restore", "deliver"] }] } });
    expect(await act({ action: "deliver", id: "R-1", pr: "https://github.com/x/y/pull/7" })).toMatchObject({ outcome: "refused" });
    expect(await act({ action: "deliver", id: "R-1", pr: "7" })).toEqual({ outcome: "refused", message: "o/n#7 is not merged" });
    gh("MERGED");
    expect(await act({ action: "deliver", id: "R-1", pr: "#7" }))
      .toMatchObject({ outcome: "done", message: expect.stringMatching(/^R-1 is delivered by o\/n#7 \(The work\)/) });
    expect(await readRoadmap(config)).toMatchObject({ ok: true, data: { items: [{ state: "delivered", actions: [] }] } });
  }, 60_000);
});
