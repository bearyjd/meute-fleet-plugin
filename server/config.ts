import { lstat, realpath } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { FleetSettingsValues } from "../shared/settings";
import { isSafeAbsolutePath, isSafePathList } from "../shared/validate";
import type { Result } from "./parsers";
import type { RunnerConfig } from "./runner";
import { checkCodeTree, fixableByOwner } from "./tree";

export interface FleetConfig extends RunnerConfig {
  readonly readinessRecordPath?: string;
  readonly readinessPolicyPath?: string;
  /** The operator turned dismiss and resolve on. */
  readonly allowDecisions?: boolean;
  readonly allowManagedRuns?: boolean;
  /** The operator turned "promote a finding to a ticket" on. */
  readonly allowPromote?: boolean;
  /** The operator turned roadmap controls on. */
  readonly allowRoadmap?: boolean;
}

const refuse = (code: "not_configured" | "invalid_config", message: string, fixable = false): Result<FleetConfig> => ({
  ok: false,
  error: fixable ? { code, message, fixable: true } : { code, message },
});

/** `fixable`: removing group/other write bits from entries the daemon user owns (fleet.permissions.fix) may clear it. */
export type SafetyCheck = { ok: true } | { ok: false; message: string; fixable?: true };

const unsafe = (reason: string): SafetyCheck => ({ ok: false, message: `Unsafe configuration: ${reason}` });
const WRITABLE_BY_OTHERS = 0o022;
const STICKY = 0o1000;
const daemonUid = (): number => process.getuid?.() ?? 0;

/**
 * Every directory from `start` up to "/" must be a real directory owned by the daemon user or
 * root (the owner of a directory can always move or replace its entries, sticky bit or not), and not
 * group/other writable unless the sticky bit is set (like /tmp, where others cannot move or
 * delete entries they do not own).
 */
export async function checkAncestors(start: string, uid: number): Promise<SafetyCheck> {
  for (let dir = start; ; dir = dirname(dir)) {
    const info = await lstat(dir);
    if (!info.isDirectory()) return unsafe("a parent of the Meute binary is not a directory");
    const sticky = (info.mode & STICKY) !== 0;
    if (!sticky && (info.mode & WRITABLE_BY_OTHERS) !== 0) {
      return unsafe("a directory above the Meute binary is writable by group or others");
    }
    if (info.uid !== uid && info.uid !== 0) {
      return unsafe("a directory above the Meute binary is owned by another user");
    }
    if (dir === "/") return { ok: true };
  }
}

/** Each configured PATH directory: a real directory, owned by the daemon user or root, not group/other writable, safe chain above. */
export async function checkRunnerPath(runnerPath: string | undefined, uid: number): Promise<SafetyCheck> {
  for (const dir of runnerPath ? runnerPath.split(":") : []) {
    if ((await realpath(dir)) !== dir) return unsafe("a PATH directory goes through a symbolic link");
    const info = await lstat(dir);
    if (!info.isDirectory()) return unsafe("a PATH entry is not a directory");
    if ((info.mode & WRITABLE_BY_OTHERS) !== 0) return unsafe("a PATH directory is writable by group or others");
    if (info.uid !== uid && info.uid !== 0) return unsafe("a PATH directory is owned by another user");
    const parents = dir === "/" ? ({ ok: true } as const) : await checkAncestors(dirname(dir), uid);
    if (!parents.ok) return unsafe("a directory above a PATH directory can be changed by others");
  }
  return { ok: true };
}

/**
 * The gh config directory holds a GitHub login, and its files say where gh sends it: the directory and gh's two
 * files must be real, owned by the daemon user (or root) and not writable by group or others, under a safe chain.
 */
export async function checkGhConfigDir(dir: string, uid: number = daemonUid()): Promise<SafetyCheck> {
  const bad = unsafe(
    "the gh config directory must be a real directory owned by the daemon user, and it, its config.yml and hosts.yml " +
    "and the directories above it must not be writable by group or others (remove those write bits)",
  );
  if (!isSafeAbsolutePath(dir)) return bad;
  const owned = (info: { uid: number; mode: number }) => (info.uid === uid || info.uid === 0) && (info.mode & WRITABLE_BY_OTHERS) === 0;
  try {
    if ((await realpath(dir)) !== dir) return bad;
    const info = await lstat(dir);
    if (!info.isDirectory() || !owned(info) || !(await checkAncestors(dirname(dir), uid)).ok) return bad;
    for (const name of ["config.yml", "hosts.yml"]) {
      const file = await lstat(join(dir, name)).catch((error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return null;
        throw error;
      });
      if (file !== null && (!file.isFile() || !owned(file))) return bad;
    }
  } catch {
    return bad;
  }
  return { ok: true };
}

/**
 * The allowlist pins argv; this pins the executable. Run before EVERY spawn (settings are written
 * by any client with daemon.manage, so they are input, not trusted configuration):
 *  - meutePath is exactly <meuteRoot>/bin/meute and no component of it is a symlink;
 *  - it is a regular executable file owned by the daemon user or root, not writable by group/other;
 *  - its directory chain cannot be changed by anyone else (see checkAncestors);
 *  - every entry of the Meute code tree passes checkCodeTree (meute sources lib/ and runs python);
 *  - each configured PATH directory is a real directory (no symlink), owned by the daemon user or
 *    root, and not writable by group/other (sticky does not help: others could add a new file).
 */
export async function checkExecutable(config: RunnerConfig, uid: number = daemonUid()): Promise<SafetyCheck> {
  if (!isSafeAbsolutePath(config.meuteRoot) || config.meutePath !== join(config.meuteRoot, "bin", "meute")) {
    return unsafe("the Meute binary must be <MEUTE_ROOT>/bin/meute");
  }
  try {
    if ((await realpath(config.meutePath)) !== config.meutePath) {
      return unsafe("the Meute binary path goes through a symbolic link");
    }
    const binary = await lstat(config.meutePath);
    if (!binary.isFile() || (binary.mode & 0o111) === 0) return unsafe("the Meute binary is not an executable file");
    if ((binary.mode & WRITABLE_BY_OTHERS) !== 0) {
      return fixableByOwner(binary, uid)
        ? { ok: false, message: "Unsafe configuration: the Meute binary is writable by group or others", fixable: true }
        : unsafe("the Meute binary is writable by group or others");
    }
    if (binary.uid !== uid && binary.uid !== 0) return unsafe("the Meute binary is owned by another user");
    // The tree first: it holds bin/ and MEUTE_ROOT to the strict entry rule and names what failed;
    // the ancestor rule (sticky allowed) then covers only the directories above MEUTE_ROOT.
    const tree = await checkCodeTree(config.meuteRoot, uid);
    if (!tree.ok) return tree;
    const chain = await checkAncestors(dirname(config.meutePath), uid);
    if (!chain.ok) return chain;
    const paths = await checkRunnerPath(config.runnerPath, uid);
    if (!paths.ok) return paths;
  } catch {
    return unsafe("the Meute binary or a PATH directory cannot be inspected");
  }
  return { ok: true };
}

/**
 * Turns saved settings into a runner config. Nothing is discovered: an empty value means
 * "not configured". meute derives MEUTE_ROOT from its own location, so meutePath must be
 * exactly <root>/bin/meute, a plain executable file, or the CLI and the direct file reads
 * could look at different trees.
 */
export async function resolveConfig(values: FleetSettingsValues): Promise<Result<FleetConfig>> {
  const resolved = await resolveUnchecked(values);
  if (!resolved.ok) return resolved;
  const safety = await checkExecutable(resolved.data);
  if (!safety.ok) return refuse("invalid_config", safety.message, safety.fixable === true);
  return resolved;
}

/**
 * Every precondition of resolveConfig except the safety check (checkExecutable): clean absolute paths,
 * meutePath exactly <root>/bin/meute, a plain executable file, an existing MEUTE_ROOT directory. The result is
 * NOT safe to run: only fleet.permissions.fix may use it, and it inspects the tree itself.
 */
export async function resolveUnchecked(values: FleetSettingsValues): Promise<Result<FleetConfig>> {
  if (values.meutePath === "" || values.meuteRoot === "") {
    return refuse("not_configured", "Set the Meute binary path and MEUTE_ROOT in the plugin settings");
  }
  if (!isSafeAbsolutePath(values.meutePath) || !isSafeAbsolutePath(values.meuteRoot)) {
    return refuse("invalid_config", "Meute paths must be clean absolute paths");
  }
  if (values.meutePath !== join(values.meuteRoot, "bin", "meute")) {
    return refuse("invalid_config", "The Meute binary must be <MEUTE_ROOT>/bin/meute");
  }
  for (const optional of [values.xdgRuntimeDir, values.ghConfigDir, values.readinessRecordPath, values.readinessPolicyPath]) {
    if (optional !== "" && !isSafeAbsolutePath(optional)) return refuse("invalid_config", "A configured path is not valid");
  }
  if (values.runnerPath !== "" && !isSafePathList(values.runnerPath)) {
    return refuse("invalid_config", "The runner PATH must list absolute directories");
  }
  try {
    const binary = await lstat(values.meutePath);
    if (!binary.isFile() || binary.isSymbolicLink() || (binary.mode & 0o111) === 0) {
      return refuse("invalid_config", "The Meute binary must be a plain executable file");
    }
    const root = await lstat(await realpath(values.meuteRoot));
    if (!root.isDirectory()) return refuse("invalid_config", "MEUTE_ROOT must be a directory");
  } catch {
    return refuse("invalid_config", "The Meute binary or MEUTE_ROOT does not exist");
  }
  return {
    ok: true,
    data: {
      meutePath: values.meutePath,
      meuteRoot: values.meuteRoot,
      ...(values.runnerPath !== "" ? { runnerPath: values.runnerPath } : {}),
      ...(values.xdgRuntimeDir !== "" ? { xdgRuntimeDir: values.xdgRuntimeDir } : {}),
      ...(values.ghConfigDir !== "" ? { ghConfigDir: values.ghConfigDir } : {}),
      ...(values.readinessRecordPath !== "" ? { readinessRecordPath: values.readinessRecordPath } : {}),
      ...(values.readinessPolicyPath !== "" ? { readinessPolicyPath: values.readinessPolicyPath } : {}),
      ...(values.allowDecisions === true ? { allowDecisions: true } : {}),
      ...(values.allowManagedRuns === true ? { allowManagedRuns: true } : {}),
      ...(values.allowPromote === true ? { allowPromote: true } : {}),
      ...(values.allowRoadmap === true ? { allowRoadmap: true } : {}),
    },
  };
}
