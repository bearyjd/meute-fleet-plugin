// fleet.permissions.fix: the one place the plugin changes the host's file modes, and only to REMOVE
// group/other write bits (mode & ~0o022, every other bit kept) from an entry that the code-tree check
// (server/tree.ts, server/config.ts) refuses for exactly that reason. Settings are client input, so:
//  - what is changed is always found by a scan made inside the call, never taken from the client;
//  - only regular files and directories owned by the daemon user, only inside MEUTE_ROOT (MEUTE_ROOT
//    itself included). Symlinks and special files are never opened; entries of another user or of root,
//    directories above MEUTE_ROOT and PATH directories are only reported;
//  - every change is made through a descriptor opened one component at a time from the root with
//    O_NOFOLLOW (as server/safefs.ts reads), whose device and inode must equal what the scan saw and
//    which must still be owned by the daemon user, so a swap after the scan changes nothing;
//  - same skip lists and entry cap as checkCodeTree; past the cap nothing is changed;
//  - a regular file with another hard link is never changed (its inode is shared with a path that may be
//    outside the tree): it is reported as multiple_links, on the scan and again on the descriptor;
//  - a file the owner cannot open (no owner read bit) and a directory without owner read+search are not
//    "fixable": they are reported (not_openable), and the refusal does not carry fixable for them;
//  - never as root (then "owned by the daemon user" would mean root: no fix is offered), and never without
//    /proc (the descriptor path check needs it): both say so plainly instead of failing entry by entry;
//  - calls are serialized, at most one runs and one waits (a third is refused as busy), and one call has a
//    time budget: past it during the scan nothing was changed, past it during the apply no further entry is
//    touched (those are reported as time_budget, and `applied` is then false: it is true only for an apply
//    that reached every entry);
//  - an apply ends with a fresh checkExecutable whose answer is returned.
import { constants, type BigIntStats } from "node:fs";
import { lstat, open, readdir, readlink, realpath, type FileHandle } from "node:fs/promises";
import { dirname, join } from "node:path";
import {
  MAX_LISTED_PATHS, type ApiError, type FixPermissionsData,
} from "../shared/contracts";
import { isSafeAbsolutePath, sanitizeText } from "../shared/validate";
import { checkAncestors, checkExecutable, checkRunnerPath, type SafetyCheck } from "./config";
import type { Result } from "./parsers";
import type { RunnerConfig } from "./runner";
import { fixableByOwner, MAX_TREE_ENTRIES, SKIP_AT_TOP, SKIP_IN_GIT } from "./tree";

type Remaining = FixPermissionsData["remaining"][number];
type Change = FixPermissionsData["changes"][number];

const GROUP_OTHER_WRITE = 0o022;
const MODE_BITS = 0o7777;
const DIR_FLAGS = constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW;
const FILE_FLAGS = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;
const PROC_FD = "/proc/self/fd";
export const MAX_CALLS_IN_FLIGHT = 2; // one running, one waiting
export const TIME_BUDGET_MS = 60_000;
const viaFd = (proc: string, handle: FileHandle, name: string) => `${proc}/${handle.fd}/${name}`;
const octal = (mode: number) => (mode & MODE_BITS).toString(8).padStart(4, "0");
const shown = (rel: string) => (rel === "" ? "." : sanitizeText(rel, 200).replace(/\s+/g, " "));

const fail = (code: ApiError["code"], message: string): Result<never> => ({ ok: false, error: { code, message } });

interface Candidate {
  readonly segments: readonly string[];
  readonly kind: "file" | "directory";
  readonly dev: bigint;
  readonly ino: bigint;
  readonly mode: number;
}

interface Scan {
  readonly candidates: Candidate[];
  readonly remaining: Remaining[];
}

/** One walk of MEUTE_ROOT with lstat only (nothing is opened or changed), by the rules of checkCodeTree. */
async function scan(root: string, uid: number, cap: number, late: () => boolean): Promise<Result<Scan>> {
  const owner = BigInt(uid);
  const candidates: Candidate[] = [];
  const remaining: Remaining[] = [];
  let seen = 0;
  let overCap = false;

  const consider = (segments: readonly string[], info: BigIntStats): boolean => {
    const rel = segments.join("/");
    if (info.isSymbolicLink()) {
      remaining.push({ path: shown(rel), reason: "symbolic_link" });
      return false;
    }
    if (!info.isFile() && !info.isDirectory()) {
      remaining.push({ path: shown(rel), reason: "special_file" });
      return false;
    }
    const writable = (info.mode & BigInt(GROUP_OTHER_WRITE)) !== 0n;
    if (info.uid !== owner) {
      if (info.uid !== 0n) remaining.push({ path: shown(rel), reason: "owned_by_other_user" });
      else if (writable) remaining.push({ path: shown(rel), reason: "owned_by_root" });
    } else if (writable) {
      if (fixableByOwner(info, uid)) {
        candidates.push({
          segments, kind: info.isDirectory() ? "directory" : "file", dev: info.dev, ino: info.ino, mode: Number(info.mode) & MODE_BITS,
        });
      } else {
        remaining.push({ path: shown(rel), reason: info.isFile() && info.nlink > 1n ? "multiple_links" : "not_openable" });
      }
    }
    if (!info.isDirectory()) return false;
    // A directory the owner cannot read and search cannot be listed: it is reported, never entered.
    if (info.uid === owner && (info.mode & 0o500n) !== 0o500n) {
      if (!writable) remaining.push({ path: shown(rel), reason: "not_openable" });
      return false;
    }
    return true;
  };

  const top = await lstat(root, { bigint: true });
  if (!top.isDirectory()) return fail("invalid_config", "MEUTE_ROOT must be a directory");
  consider([], top);
  const pending: Array<readonly string[]> = [[]]; // an unreadable root never gets here: procWorks cannot open it
  for (let next = pending.pop(); next && !overCap; next = pending.pop()) {
    if (late()) return fail("timeout", "Scanning the Meute tree took too long; nothing was changed");
    const dir = join(root, ...next);
    const rel = next.join("/");
    const names = (await readdir(dir)).filter((name) =>
      !(rel === "" && SKIP_AT_TOP.has(name)) && !(rel === ".git" && SKIP_IN_GIT.has(name)));
    seen += names.length;
    if (seen > cap) {
      overCap = true;
      break;
    }
    for (const name of names) {
      if (late()) return fail("timeout", "Scanning the Meute tree took too long; nothing was changed");
      const segments = [...next, name];
      const info = await lstat(join(dir, name), { bigint: true });
      if (consider(segments, info) && !info.isSymbolicLink()) pending.push(segments);
    }
  }
  if (overCap) return fail("too_large", `The Meute code tree has more than ${cap} entries; nothing was changed`);
  return { ok: true, data: { candidates, remaining } };
}

/** The entry's own descriptor, reached by O_NOFOLLOW opens of every component below an open root handle. */
async function openEntry(proc: string, rootReal: string, segments: readonly string[], directory: boolean): Promise<FileHandle | null> {
  let dir = await open(rootReal, DIR_FLAGS);
  try {
    if ((await readlink(`${proc}/${dir.fd}`)) !== rootReal) return null; // no /proc, or the root moved
    if (segments.length === 0) {
      const same = dir;
      dir = undefined as never; // ownership passes to the caller
      return same;
    }
    for (const name of segments.slice(0, -1)) {
      const next = await open(viaFd(proc, dir, name), DIR_FLAGS);
      await dir.close().catch(() => undefined);
      dir = next;
    }
    const last = segments[segments.length - 1] as string;
    const handle = await open(viaFd(proc, dir, last), directory ? DIR_FLAGS : FILE_FLAGS);
    let named = false;
    try {
      named = (await readlink(`${proc}/${handle.fd}`)) === join(rootReal, ...segments);
    } catch (error) {
      await handle.close().catch(() => undefined); // the caller never gets the handle: do not leak it
      throw error;
    }
    if (!named) {
      await handle.close().catch(() => undefined);
      return null;
    }
    return handle;
  } finally {
    if (dir !== undefined) await dir.close().catch(() => undefined);
  }
}

/** Removes the group/other write bits of one candidate. Returns the change, or why it was not made. */
async function change(proc: string, rootReal: string, entry: Candidate, uid: number): Promise<Change | Remaining["reason"]> {
  let handle: FileHandle | null;
  try {
    handle = await openEntry(proc, rootReal, entry.segments, entry.kind === "directory");
  } catch (error) {
    // ELOOP/ENOTDIR: swapped for a link or another type after the scan. EACCES: the owner cannot read it.
    const code = (error as NodeJS.ErrnoException).code;
    return code === "EACCES" ? "not_openable" : "changed_during_fix";
  }
  if (handle === null) return "changed_during_fix";
  try {
    const before = await handle.stat({ bigint: true });
    const typeOk = entry.kind === "directory" ? before.isDirectory() : before.isFile();
    if (!typeOk || before.dev !== entry.dev || before.ino !== entry.ino || before.uid !== BigInt(uid)) return "changed_during_fix";
    if (before.isFile() && before.nlink > 1n) return "multiple_links"; // the inode is shared with another path
    const mode = Number(before.mode) & MODE_BITS;
    if ((mode & GROUP_OTHER_WRITE) === 0) return "changed_during_fix";
    const to = mode & ~GROUP_OTHER_WRITE;
    await handle.chmod(to);
    const after = await handle.stat({ bigint: true });
    if (after.dev !== before.dev || after.ino !== before.ino || (Number(after.mode) & GROUP_OTHER_WRITE) !== 0) return "changed_during_fix";
    return { path: shown(entry.segments.join("/")), kind: entry.kind, from: octal(mode), to: octal(to) };
  } catch {
    return "changed_during_fix";
  } finally {
    await handle.close().catch(() => undefined);
  }
}

const safetyFields = (safety: SafetyCheck): Pick<FixPermissionsData, "safe" | "message"> =>
  safety.ok ? { safe: true, message: "" } : { safe: false, message: safety.message };

async function outside(config: RunnerConfig, uid: number): Promise<Remaining[]> {
  const found: Remaining[] = [];
  try {
    if (!(await checkAncestors(dirname(config.meuteRoot), uid)).ok) found.push({ path: "(above MEUTE_ROOT)", reason: "above_root" });
    if (!(await checkRunnerPath(config.runnerPath, uid)).ok) found.push({ path: "(a PATH directory)", reason: "path_directory" });
  } catch {
    found.push({ path: "(above MEUTE_ROOT)", reason: "above_root" });
  }
  return found;
}

interface Limits {
  /** A test seam: the milliseconds one call may take (default TIME_BUDGET_MS). */
  readonly budgetMs?: number;
  /** A test seam: the clock the budget is measured on. */
  readonly now?: () => number;
  /** A test seam: where the descriptors' paths are (default /proc/self/fd). */
  readonly proc?: string;
  /** A test seam: how many calls may be in flight (default MAX_CALLS_IN_FLIGHT). */
  readonly inFlight?: number;
}

/** True when this host resolves /proc/self/fd/N to the open file's path (Linux), which every change relies on. */
async function procWorks(proc: string, root: string): Promise<boolean> {
  try {
    const handle = await open(root, DIR_FLAGS);
    try {
      return (await readlink(`${proc}/${handle.fd}`)) === root;
    } finally {
      await handle.close().catch(() => undefined);
    }
  } catch {
    return false;
  }
}

async function run(
  config: RunnerConfig, mode: "preview" | "apply", uid: number, cap: number, afterScan: (() => Promise<void>) | undefined, limits: Limits,
): Promise<Result<FixPermissionsData>> {
  const { meuteRoot, meutePath } = config;
  const now = limits.now ?? Date.now;
  const deadline = now() + (limits.budgetMs ?? TIME_BUDGET_MS);
  const late = () => now() > deadline;
  const proc = limits.proc ?? PROC_FD;
  if (!isSafeAbsolutePath(meuteRoot) || meutePath !== join(meuteRoot, "bin", "meute")) {
    return fail("invalid_config", "The Meute binary must be <MEUTE_ROOT>/bin/meute");
  }
  try {
    // No symlink in any component of MEUTE_ROOT or of the binary, as checkExecutable requires.
    if ((await realpath(meuteRoot)) !== meuteRoot || (await realpath(meutePath)) !== meutePath) {
      return fail("unsafe_path", "Refusing a path that goes through a symbolic link");
    }
    // As root, "owned by the daemon user" would mean owned by root and every refusal is unfixable by design.
    if (uid === 0) return fail("invalid_config", "Fixing permissions is not offered when the daemon runs as root; change the modes on the host");
    if (!(await procWorks(proc, meuteRoot))) {
      return fail("unavailable", "Fixing permissions is not supported on this host (it needs Linux /proc); change the modes on the host");
    }
    const found = await scan(meuteRoot, uid, cap, late);
    if (!found.ok) return found;
    const remaining: Remaining[] = [...found.data.remaining];
    const changes: Change[] = [];
    let changeCount = found.data.candidates.length;
    let walked = true; // an apply that reached every candidate
    if (mode === "apply") {
      await afterScan?.();
      changeCount = 0;
      for (const entry of found.data.candidates) {
        const result = late() ? "time_budget" : await change(proc, meuteRoot, entry, uid);
        if (result === "time_budget") walked = false;
        if (typeof result === "string") remaining.push({ path: shown(entry.segments.join("/")), reason: result });
        else {
          changeCount += 1;
          changes.push(result);
        }
      }
    } else {
      for (const entry of found.data.candidates) {
        changes.push({
          path: shown(entry.segments.join("/")), kind: entry.kind, from: octal(entry.mode), to: octal(entry.mode & ~GROUP_OTHER_WRITE),
        });
      }
    }
    remaining.push(...await outside(config, uid));
    const safety = await checkExecutable(config, uid);
    return {
      ok: true,
      data: {
        mode,
        applied: mode === "apply" && walked,
        changes: changes.slice(0, MAX_LISTED_PATHS),
        changeCount,
        remaining: remaining.slice(0, MAX_LISTED_PATHS),
        remainingCount: remaining.length,
        ...safetyFields(safety),
      },
    };
  } catch (error) {
    // Only the error's name is kept (never its message, which holds a host path).
    console.error("meute-fleet permissions scan failed:", error instanceof Error ? error.name : "unknown");
    return fail("unavailable", "The Meute tree could not be inspected");
  }
}

let queue: Promise<unknown> = Promise.resolve();
let inFlight = 0;

/**
 * preview: lists what apply would change and what it cannot fix; changes nothing.
 * apply: changes it, then re-runs checkExecutable. Calls run one at a time.
 */
export function fixPermissions(
  config: RunnerConfig,
  mode: "preview" | "apply",
  uid: number = process.getuid?.() ?? 0,
  cap: number = MAX_TREE_ENTRIES,
  /** A test seam: runs between the scan and the changes, where a swap would have to happen. */
  afterScan?: () => Promise<void>,
  limits: Limits = {},
): Promise<Result<FixPermissionsData>> {
  // A walk of 20 000 entries per call: past one running and one waiting, more calls are refused, not queued.
  if (inFlight >= (limits.inFlight ?? MAX_CALLS_IN_FLIGHT)) {
    return Promise.resolve(fail("unavailable", "Another permissions check is already running; try again in a moment"));
  }
  inFlight += 1;
  const turn = queue.then(() => run(config, mode, uid, cap, afterScan, limits)).finally(() => { inFlight -= 1; });
  queue = turn.catch(() => undefined);
  return turn;
}
