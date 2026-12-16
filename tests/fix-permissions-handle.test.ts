// The checks made on the descriptor itself, after the open, that no swap done between the scan and
// the open can reach: the entry's type, its owner, and the path the kernel reports for it. Both only fail when the
// descriptor is for the SAME inode (dev, ino and owner equal what the scan saw), so a test cannot cause them
// with a plain swap: a new file always has a new inode. The node:fs/promises `open` is wrapped instead, to
// make exactly the situations that remain: a reused inode of another type or owner, and a parent directory moved
// while the path is being walked (the descriptor then still belongs to the same inode).
import { chmodSync, lstatSync, mkdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fixPermissions } from "../server/fixperms";
import { MAX_TREE_ENTRIES } from "../server/tree";
import { makeSandbox, type Sandbox } from "./helpers";

type Open = typeof import("node:fs/promises").open;
const hooks = vi.hoisted(() => ({
  beforeOpen: undefined as undefined | ((path: string) => void),
  wrap: undefined as undefined | ((path: string, handle: unknown) => unknown),
  beforeReadlink: undefined as undefined | ((path: string) => void),
}));

vi.mock("node:fs/promises", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:fs/promises")>();
  const open = (async (...args: Parameters<Open>) => {
    const path = String(args[0]);
    hooks.beforeOpen?.(path);
    const handle = await real.open(...args);
    return hooks.wrap ? hooks.wrap(path, handle) : handle;
  }) as Open;
  const readlink = (async (...args: Parameters<typeof real.readlink>) => {
    hooks.beforeReadlink?.(String(args[0]));
    return real.readlink(...args);
  }) as typeof real.readlink;
  return { ...real, open, readlink };
});

let box: Sandbox | undefined;
const uid = process.getuid?.() ?? 0;
const mode = (path: string) => lstatSync(path).mode & 0o7777;

beforeEach(() => {
  hooks.beforeOpen = undefined;
  hooks.wrap = undefined;
  hooks.beforeReadlink = undefined;
});
afterEach(() => {
  hooks.beforeOpen = undefined;
  hooks.wrap = undefined;
  hooks.beforeReadlink = undefined;
  box?.cleanup();
  box = undefined;
});

function sandbox(): Sandbox {
  const b = makeSandbox('source "$MEUTE_ROOT/lib/health.sh"');
  mkdirSync(join(b.root, "lib"), { recursive: true });
  writeFileSync(join(b.root, "lib", "health.sh"), "cmd_health() { :; }\n");
  chmodSync(join(b.root, "lib"), 0o755);
  chmodSync(join(b.root, "lib", "health.sh"), 0o666);
  chmodSync(b.root, 0o755);
  return b;
}

describe("checks on the opened descriptor", () => {
  it.each([
    ["a file whose inode now belongs to a directory", "lib/health.sh", "isFile", "isDirectory"],
    ["a directory whose inode now belongs to a file", "lib", "isDirectory", "isFile"],
  ])("%s: nothing is changed", async (_label, rel, was, now) => {
    const b = box = sandbox();
    if (rel === "lib") chmodSync(join(b.root, "lib"), 0o777);
    const target = join(b.root, rel);
    const before = mode(target);
    // Same dev, ino and owner as at the scan (as when a freed inode number is reused), another type.
    hooks.wrap = (path, handle) => {
      if (!path.endsWith(`/${rel.split("/").pop()}`) || !path.startsWith("/proc/self/fd/")) return handle;
      const real = handle as { stat: (...a: unknown[]) => Promise<object> };
      return new Proxy(real, {
        get(target2, prop) {
          if (prop !== "stat") return Reflect.get(target2, prop, target2) as unknown;
          return async (...a: unknown[]) => new Proxy(await target2.stat(...a), {
            get(stats, key) {
              if (key === was) return () => false;
              if (key === now) return () => true;
              return Reflect.get(stats, key, stats) as unknown;
            },
          });
        },
      });
    };
    const result = await fixPermissions(b.config, "apply", uid, MAX_TREE_ENTRIES);
    expect(mode(target)).toBe(before);
    expect(result.ok && result.data.remaining).toContainEqual({ path: rel, reason: "changed_during_fix" });
    expect(result.ok && result.data.changes.map((c) => c.path)).not.toContain(rel);
  });

  it("a descriptor whose owner is no longer the daemon user (same dev and ino): nothing is changed", async () => {
    const b = box = sandbox();
    const target = join(b.root, "lib/health.sh");
    hooks.wrap = (path, handle) => {
      if (!path.startsWith("/proc/self/fd/") || !path.endsWith("/health.sh")) return handle;
      const real = handle as { stat: (...a: unknown[]) => Promise<object> };
      return new Proxy(real, {
        get(target2, prop) {
          if (prop !== "stat") return Reflect.get(target2, prop, target2) as unknown;
          return async (...a: unknown[]) => new Proxy(await target2.stat(...a), {
            get(stats, key) {
              return key === "uid" ? BigInt(uid) + 1n : (Reflect.get(stats, key, stats) as unknown);
            },
          });
        },
      });
    };
    const result = await fixPermissions(b.config, "apply", uid, MAX_TREE_ENTRIES);
    expect(mode(target)).toBe(0o666);
    expect(result.ok && result.data.remaining).toContainEqual({ path: "lib/health.sh", reason: "changed_during_fix" });
  });

  it("a parent directory moved while the path is walked: the entry is not changed", async () => {
    const b = box = sandbox();
    const moved = join(b.root, "lib-moved");
    // The descriptor for lib/health.sh is opened below an already open lib handle, so it is still the
    // same inode with the same owner; only the path the kernel reports for it has changed.
    hooks.beforeOpen = (path) => {
      if (path.startsWith("/proc/self/fd/") && path.endsWith("/health.sh")) {
        renameSync(join(b.root, "lib"), moved);
        hooks.beforeOpen = undefined;
      }
    };
    const result = await fixPermissions(b.config, "apply", uid, MAX_TREE_ENTRIES);
    expect(mode(join(moved, "health.sh"))).toBe(0o666);
    expect(result.ok && result.data.remaining).toContainEqual({ path: "lib/health.sh", reason: "changed_during_fix" });
    expect(result.ok && result.data.changes.map((c) => c.path)).not.toContain("lib/health.sh");
  });

  it("a failure while naming the opened entry closes its descriptor", async () => {
    const b = box = sandbox();
    let opened: { fd: number } | undefined;
    hooks.wrap = (path, handle) => {
      if (path.startsWith("/proc/self/fd/") && path.endsWith("/health.sh")) opened = handle as { fd: number };
      return handle;
    };
    hooks.beforeReadlink = (path) => {
      if (opened !== undefined && path === `/proc/self/fd/${opened.fd}`) throw Object.assign(new Error("boom"), { code: "EIO" });
    };
    const result = await fixPermissions(b.config, "apply", uid, MAX_TREE_ENTRIES);
    expect(opened).toBeDefined();
    expect(opened!.fd).toBe(-1); // closed, not leaked
    expect(mode(join(b.root, "lib/health.sh"))).toBe(0o666);
    expect(result.ok && result.data.remaining).toContainEqual({ path: "lib/health.sh", reason: "changed_during_fix" });
  });
});
