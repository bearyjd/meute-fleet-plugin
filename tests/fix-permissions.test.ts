// fleet.permissions.fix against real files: it removes group/other write bits from what the code-tree check
// refuses for that reason, and from nothing else. Entries "of another user" are made by passing a different uid
// to the code under test (a test cannot chown to one).
import { execFileSync } from "node:child_process";
import { chmodSync, lstatSync, mkdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import contribute from "../index.server";
import { checkExecutable, resolveConfig } from "../server/config";
import { fixPermissions } from "../server/fixperms";
import { MAX_TREE_ENTRIES } from "../server/tree";
import { readFileSync } from "node:fs";
import { fixPermissionsRpc } from "../shared/contracts";
import { fleetSettings } from "../shared/settings";
import { hashTree, makeSandbox, type Sandbox } from "./helpers";

let box: Sandbox | undefined;
afterEach(() => {
  box?.cleanup();
  box = undefined;
});
const uid = process.getuid?.() ?? 0;
const mode = (path: string) => lstatSync(path).mode & 0o7777;

function meuteLike(): Sandbox {
  const b = makeSandbox('source "$MEUTE_ROOT/lib/health.sh"');
  mkdirSync(join(b.root, "lib", "deep", "er"), { recursive: true });
  writeFileSync(join(b.root, "lib", "health.sh"), "cmd_health() { :; }\n");
  writeFileSync(join(b.root, "lib", "deep", "er", "x.py"), "pass\n");
  writeFileSync(join(b.root, "repos.yaml"), "repos: []\n");
  for (const rel of ["lib", "lib/deep", "lib/deep/er"]) chmodSync(join(b.root, rel), 0o755);
  for (const rel of ["lib/health.sh", "lib/deep/er/x.py", "repos.yaml"]) chmodSync(join(b.root, rel), 0o644);
  chmodSync(b.root, 0o755);
  return b;
}
const ok = async (b: Sandbox, m: "preview" | "apply", extra: [number?] = []) => {
  const result = await fixPermissions(b.config, m, ...extra);
  if (!result.ok) throw new Error(`refused: ${result.error.code}`);
  return result.data;
};
const settingsFor = (b: Sandbox) => ({
  meutePath: b.config.meutePath, meuteRoot: b.config.meuteRoot, readinessRecordPath: "", readinessPolicyPath: "",
  runnerPath: "", xdgRuntimeDir: "", allowDecisions: false, allowManagedRuns: false,
});

describe("the refusal says whether the fix can help", () => {
  it.each([
    ["the binary", (b: Sandbox) => chmodSync(b.meute, 0o775), /binary is writable/],
    ["MEUTE_ROOT", (b: Sandbox) => chmodSync(b.root, 0o777), /MEUTE_ROOT itself is writable/],
    ["a nested entry", (b: Sandbox) => chmodSync(join(b.root, "lib/health.sh"), 0o666), /writable by group or others: lib\/health\.sh$/],
  ])("%s writable by others: fixable", async (_label, spoil, message) => {
    box = meuteLike();
    spoil(box);
    const resolved = await resolveConfig(settingsFor(box));
    expect(resolved).toMatchObject({ ok: false, error: { code: "invalid_config", fixable: true, message: expect.stringMatching(message) } });
  });

  it("a symlink in the tree, an entry of another user, a bad ancestor: not fixable", async () => {
    box = meuteLike();
    symlinkSync("health.sh", join(box.root, "lib", "link"));
    expect(await resolveConfig(settingsFor(box))).toMatchObject({ ok: false, error: { code: "invalid_config" } });
    expect(JSON.stringify(await resolveConfig(settingsFor(box)))).not.toContain("fixable");
    rmSync(join(box.root, "lib", "link"));
    chmodSync(box.meute, 0o775);
    const other = await checkExecutable(box.config, uid + 1);
    expect(other).toMatchObject({ ok: false, message: expect.stringMatching(/binary is writable/) });
    expect(other.ok ? undefined : other.fixable).toBeUndefined();
    chmodSync(box.meute, 0o755);
    chmodSync(box.dir, 0o775);
    const above = await resolveConfig(settingsFor(box));
    expect(above).toMatchObject({ ok: false });
    expect(JSON.stringify(above)).not.toContain("fixable");
  });
});

describe("preview", () => {
  it("lists what would change and changes nothing", async () => {
    box = meuteLike();
    chmodSync(box.meute, 0o775);
    chmodSync(box.root, 0o757);
    chmodSync(join(box.root, "lib/deep/er"), 0o777);
    const before = hashTree(box.dir);
    const data = await ok(box, "preview");
    expect(hashTree(box.dir)).toBe(before);
    expect(data).toMatchObject({ mode: "preview", applied: false, changeCount: 3, safe: false });
    expect(data.changes).toEqual(expect.arrayContaining([
      { path: "bin/meute", kind: "file", from: "0775", to: "0755" },
      { path: ".", kind: "directory", from: "0757", to: "0755" },
      { path: "lib/deep/er", kind: "directory", from: "0777", to: "0755" },
    ]));
    expect(data.message).toMatch(/^Unsafe configuration: /);
    expect(JSON.stringify(data)).not.toContain(box.dir);
  });
});

describe("apply", () => {
  it("a group-writable binary: fixed, re-checked, and the refusal is gone", async () => {
    box = meuteLike();
    chmodSync(box.meute, 0o775);
    const data = await ok(box, "apply");
    expect(data).toMatchObject({ applied: true, changeCount: 1, remainingCount: 0, safe: true, message: "" });
    expect(mode(box.meute)).toBe(0o755);
    expect(await resolveConfig(settingsFor(box))).toMatchObject({ ok: true });
  });

  it("an other-writable MEUTE_ROOT; the directories above it are not touched", async () => {
    box = meuteLike();
    chmodSync(box.root, 0o777);
    const parent = mode(box.dir);
    const data = await ok(box, "apply");
    expect(data).toMatchObject({ changeCount: 1, safe: true });
    expect(mode(box.root)).toBe(0o755);
    expect(mode(box.dir)).toBe(parent);
  });

  it("keeps every other bit (setuid, sticky, execute) and removes only group/other write", async () => {
    box = meuteLike();
    chmodSync(join(box.root, "lib/health.sh"), 0o4777);
    chmodSync(join(box.root, "lib/deep"), 0o1777);
    chmodSync(join(box.root, "repos.yaml"), 0o662);
    await ok(box, "apply");
    expect(mode(join(box.root, "lib/health.sh"))).toBe(0o4755);
    expect(mode(join(box.root, "lib/deep"))).toBe(0o1755);
    expect(mode(join(box.root, "repos.yaml"))).toBe(0o640);
  });

  it("a nested entry, without touching entries that were fine or skipped by the tree check", async () => {
    box = meuteLike();
    mkdirSync(join(box.root, ".git", "objects"), { recursive: true });
    mkdirSync(join(box.root, ".git", "hooks"), { recursive: true });
    chmodSync(join(box.root, ".git"), 0o755);
    chmodSync(join(box.root, ".git", "hooks"), 0o777);
    chmodSync(join(box.root, ".git", "objects"), 0o777);
    chmodSync(join(box.root, "state"), 0o777);
    chmodSync(join(box.root, "reports"), 0o777);
    chmodSync(join(box.root, "lib/deep/er/x.py"), 0o666);
    const data = await ok(box, "apply");
    expect(data.changes.map((c) => c.path).sort()).toEqual([".git/hooks", "lib/deep/er/x.py"]);
    expect(mode(join(box.root, ".git", "objects"))).toBe(0o777);
    expect(mode(join(box.root, "state"))).toBe(0o777);
    expect(mode(join(box.root, "reports"))).toBe(0o777);
    expect(mode(join(box.root, "lib/health.sh"))).toBe(0o644);
    expect(data.safe).toBe(true);
  });

  it("does not follow a symlink: its target and the link itself are left alone", async () => {
    box = meuteLike();
    const outside = join(box.dir, "outside.txt");
    const outsideDir = join(box.dir, "outside-dir");
    writeFileSync(outside, "x");
    chmodSync(outside, 0o666);
    mkdirSync(outsideDir);
    chmodSync(outsideDir, 0o777);
    symlinkSync(outside, join(box.root, "lib", "to-file"));
    symlinkSync(outsideDir, join(box.root, "lib", "to-dir"));
    symlinkSync("health.sh", join(box.root, "lib", "inside"));
    chmodSync(join(box.root, "lib/health.sh"), 0o666);
    const data = await ok(box, "apply");
    expect(mode(outside)).toBe(0o666);
    expect(mode(outsideDir)).toBe(0o777);
    expect(lstatSync(join(box.root, "lib", "to-file")).isSymbolicLink()).toBe(true);
    expect(data.changes.map((c) => c.path)).toEqual(["lib/health.sh"]);
    expect(data.remaining.filter((r) => r.reason === "symbolic_link").map((r) => r.path).sort())
      .toEqual(["lib/inside", "lib/to-dir", "lib/to-file"]);
    expect(data.safe).toBe(false);
    expect(data.message).toMatch(/symbolic link/);
  });

  it("a FIFO is reported, never opened or changed", async () => {
    box = meuteLike();
    execFileSync("mkfifo", ["-m", "0666", join(box.root, "lib", "pipe")]);
    const data = await ok(box, "apply");
    expect(data.changeCount).toBe(0);
    expect(mode(join(box.root, "lib", "pipe"))).toBe(0o666);
    expect(data.remaining).toContainEqual({ path: "lib/pipe", reason: "special_file" });
    expect(data.safe).toBe(false);
  });

  it("entries of another user are reported and untouched", async () => {
    box = meuteLike();
    chmodSync(box.meute, 0o775);
    chmodSync(join(box.root, "lib/health.sh"), 0o666);
    const before = hashTree(box.dir);
    const data = await ok(box, "apply", [uid + 1]);
    expect(hashTree(box.dir)).toBe(before);
    expect(data.changeCount).toBe(0);
    expect(data.remaining.map((r) => r.reason)).toContain("owned_by_other_user");
    expect(data.remaining).toContainEqual({ path: "lib/health.sh", reason: "owned_by_other_user" });
    expect(data.safe).toBe(false);
  });

  it("a directory above MEUTE_ROOT and a PATH directory are reported, never changed", async () => {
    box = meuteLike();
    const tools = join(box.dir, "tools");
    mkdirSync(tools);
    chmodSync(tools, 0o775);
    chmodSync(box.dir, 0o775);
    chmodSync(box.meute, 0o775);
    const config = { ...box.config, runnerPath: `${tools}:/usr/bin` };
    const result = await fixPermissions(config, "apply");
    expect(result.ok && result.data).toMatchObject({ changeCount: 1, safe: false });
    expect(result.ok && result.data.remaining).toEqual(expect.arrayContaining([
      { path: "(above MEUTE_ROOT)", reason: "above_root" }, { path: "(a PATH directory)", reason: "path_directory" },
    ]));
    expect(mode(tools)).toBe(0o775);
    expect(mode(box.dir)).toBe(0o775);
    expect(mode(box.meute)).toBe(0o755);
  });

  it("paths shown to the client are sanitized (control characters, newlines)", async () => {
    box = meuteLike();
    writeFileSync(join(box.root, "lib", "bad\u0007name\nnext"), "");
    chmodSync(join(box.root, "lib", "bad\u0007name\nnext"), 0o666);
    const data = await ok(box, "preview");
    expect(data.changes.map((c) => c.path)).toEqual(["lib/badname next"]);
  });

  it("is idempotent", async () => {
    box = meuteLike();
    chmodSync(box.meute, 0o777);
    chmodSync(join(box.root, "lib"), 0o775);
    expect((await ok(box, "apply")).changeCount).toBe(2);
    const settled = hashTree(box.dir);
    const again = await ok(box, "apply");
    expect(again).toMatchObject({ changeCount: 0, remainingCount: 0, safe: true });
    expect(hashTree(box.dir)).toBe(settled);
  });

  it("concurrent calls are serialized: the second finds nothing left", async () => {
    box = meuteLike();
    chmodSync(box.meute, 0o777);
    chmodSync(join(box.root, "lib/health.sh"), 0o666);
    const [a, b] = await Promise.all([fixPermissions(box.config, "apply"), fixPermissions(box.config, "apply")]);
    expect([a, b].map((r) => (r.ok ? r.data.changeCount : -1)).sort()).toEqual([0, 2]);
  });

  it("past the entry cap it fails closed and changes nothing", async () => {
    box = meuteLike();
    chmodSync(box.meute, 0o777);
    const before = hashTree(box.dir);
    const result = await fixPermissions(box.config, "apply", uid, 3);
    expect(result).toMatchObject({ ok: false, error: { code: "too_large" } });
    expect(hashTree(box.dir)).toBe(before);
    expect(MAX_TREE_ENTRIES).toBe(20_000);
  });
});

describe("a swap between the scan and the change", () => {
  it("a file replaced by a symlink to an outside file: the outside file is not changed", async () => {
    const b = box = meuteLike();
    const target = join(b.root, "lib/health.sh");
    chmodSync(target, 0o666);
    const outside = join(box.dir, "outside.txt");
    writeFileSync(outside, "x");
    chmodSync(outside, 0o666);
    const result = await fixPermissions(box.config, "apply", uid, MAX_TREE_ENTRIES, async () => {
      rmSync(target);
      symlinkSync(outside, target);
    });
    expect(mode(outside)).toBe(0o666);
    expect(result.ok && result.data.remaining).toContainEqual({ path: "lib/health.sh", reason: "changed_during_fix" });
    expect(result.ok && result.data.changeCount).toBe(0);
  });

  it("a file replaced by another file: the new one is not changed", async () => {
    const b = box = meuteLike();
    const target = join(b.root, "lib/health.sh");
    chmodSync(target, 0o666);
    const result = await fixPermissions(box.config, "apply", uid, MAX_TREE_ENTRIES, async () => {
      const other = join(b.root, "lib", "replacement");
      writeFileSync(other, "y");
      chmodSync(other, 0o666);
      renameSync(other, target);
    });
    expect(mode(target)).toBe(0o666);
    expect(result.ok && result.data.remaining).toContainEqual({ path: "lib/health.sh", reason: "changed_during_fix" });
  });

  it("a directory on the path replaced by a symlink to another tree: nothing there is changed", async () => {
    const b = box = meuteLike();
    chmodSync(join(box.root, "lib/deep/er/x.py"), 0o666);
    const elsewhere = join(box.dir, "elsewhere");
    mkdirSync(join(elsewhere, "er"), { recursive: true });
    writeFileSync(join(elsewhere, "er", "x.py"), "z");
    chmodSync(join(elsewhere, "er", "x.py"), 0o666);
    const result = await fixPermissions(box.config, "apply", uid, MAX_TREE_ENTRIES, async () => {
      renameSync(join(b.root, "lib/deep"), join(b.dir, "moved-deep"));
      symlinkSync(elsewhere, join(b.root, "lib/deep"));
    });
    expect(mode(join(elsewhere, "er", "x.py"))).toBe(0o666);
    expect(result.ok && result.data.changeCount).toBe(0);
    expect(result.ok && result.data.remaining.map((r) => r.reason)).toContain("changed_during_fix");
  });
});

describe("input is never trusted", () => {
  it("refuses a binary that is not <root>/bin/meute and a symlinked root", async () => {
    box = meuteLike();
    expect(await fixPermissions({ ...box.config, meutePath: join(box.root, "lib", "health.sh") }, "apply"))
      .toMatchObject({ ok: false, error: { code: "invalid_config" } });
    const link = join(box.dir, "link");
    symlinkSync(box.root, link);
    expect(await fixPermissions({ meuteRoot: link, meutePath: join(link, "bin", "meute") }, "apply"))
      .toMatchObject({ ok: false, error: { code: "unsafe_path" } });
    expect(await fixPermissions({ meuteRoot: "relative", meutePath: "relative/bin/meute" }, "apply"))
      .toMatchObject({ ok: false, error: { code: "invalid_config" } });
  });
});

describe("the RPC", () => {
  async function handlers(b: Sandbox) {
    const map = new Map<string, (input: unknown) => Promise<unknown>>();
    contribute({
      registerSettings: () => ({ read: async () => ({ status: "ready", revision: "1", values: settingsFor(b) }), subscribe: () => () => {} }),
      handle: (contract: { name: string }, handler: (input: unknown) => Promise<unknown>) => map.set(contract.name, handler),
    } as never);
    return map;
  }

  it("works while every other RPC refuses, and the other RPCs recover after the fix", async () => {
    box = meuteLike();
    chmodSync(box.meute, 0o775);
    const map = await handlers(box);
    expect(await map.get("fleet.health.get")!({})).toMatchObject({ ok: false, error: { code: "invalid_config", fixable: true } });
    const preview = await map.get(fixPermissionsRpc.name)!({ mode: "preview" });
    expect(preview).toMatchObject({ ok: true, data: { changeCount: 1, safe: false } });
    expect(mode(box.meute)).toBe(0o775);
    expect(await map.get(fixPermissionsRpc.name)!({ mode: "apply" })).toMatchObject({ ok: true, data: { changeCount: 1, safe: true } });
    expect(await map.get("fleet.health.get")!({})).not.toMatchObject({ error: { code: "invalid_config" } });
  });

  it("the contract takes only a mode: a list of paths from a client is rejected", () => {
    expect(fixPermissionsRpc.input.safeParse({ mode: "apply" }).success).toBe(true);
    expect(fixPermissionsRpc.input.safeParse({ mode: "apply", paths: ["/etc"] }).success).toBe(false);
    expect(fixPermissionsRpc.input.safeParse({ mode: "other" }).success).toBe(false);
  });

  it("still refuses a configuration that is not set or has bad paths", async () => {
    box = meuteLike();
    const map = new Map<string, (input: unknown) => Promise<unknown>>();
    contribute({
      registerSettings: () => ({ read: async () => ({ status: "ready", revision: "1", values: { ...settingsFor(box!), meutePath: "/etc/passwd" } }), subscribe: () => () => {} }),
      handle: (contract: { name: string }, handler: (input: unknown) => Promise<unknown>) => map.set(contract.name, handler),
    } as never);
    expect(await map.get(fixPermissionsRpc.name)!({ mode: "apply" })).toMatchObject({ ok: false, error: { code: "invalid_config" } });
  });
});

describe("the documents say what the code does (no setting gates it)", () => {
  const flat = (name: string) => readFileSync(join(__dirname, "..", name), "utf8").replace(/\s+/g, " ");
  it("README and OVERVIEW state that the button is not behind a setting, and the schema has no such setting", () => {
    expect(flat("README.md")).toMatch(/\*\*The "Fix permissions" button is not behind a setting\.\*\*/);
    expect(flat("README.md")).toMatch(/\| `fleet\.permissions\.fix` \| [^|]+ \| none \|/);
    expect(flat("README.md")).toMatch(/Any client with `daemon\.manage` can call it, as it can already install plugins/);
    expect(flat("OVERVIEW.md")).toMatch(/It is not behind a setting; any client with daemon\.manage can call it, as it can already install plugins/);
    expect(Object.keys(fleetSettings.schema.shape).sort()).toEqual([
      "allowDecisions", "allowManagedRuns", "meutePath", "meuteRoot", "readinessPolicyPath", "readinessRecordPath", "runnerPath", "xdgRuntimeDir",
    ]);
  });
});
