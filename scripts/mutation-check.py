#!/usr/bin/env python3
"""Mutation check of the safety-critical code, in a throwaway copy (the repo is never modified).

Each mutant must produce a failed test in a completed run of the FULL suite (the one exception is
HOME_REFUSAL_MUTANT, which tests/global-setup.ts stops before any test). The unmutated copy must
pass first, or no verdict would mean anything and nothing is run (exit 2). Set MEUTE_SOURCE_DIR to
include the real-meute tests. Usage: python3 scripts/mutation-check.py [--list] [--only <substring>] [--shard i/n]
(--shard i/n runs every n-th selected mutant, starting at the i-th, 1 <= i <= n; the shards together cover all.)
Per-mutant dirs live under $FLEET_TEST_TMPDIR (default <repo>/.test-tmp), never under the real HOME.
"""
import json, os, shutil, subprocess, sys, tempfile

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

# Without its HOME override the suite cannot start: tests/global-setup.ts refuses the script's throwaway
# HOME. For this mutant only, that refusal as the sole unhandled error counts as a kill.
HOME_REFUSAL_MUTANT = "H1 vitest.config does not set HOME"

BASELINE = "baseline (unmutated)"

# (name, file, old, new)
MUTANTS = [
    # --- runner: allowlist, argv, env
    ("drop allowlist check", "server/runner.ts", 'if (typeof id !== "string" || !Object.hasOwn(ALLOWLIST, id)) {', "if (false) {"),
    ("allowlist via `in` (prototype keys pass)", "server/runner.ts", '!Object.hasOwn(ALLOWLIST, id)', '!(id in ALLOWLIST)'),
    ("allow shell", "server/runner.ts", "shell: false,", "shell: true,"),
    ("inherit daemon env", "server/runner.ts", "        env,\n", "        env: { ...process.env, ...env },\n"),
    ("leak SSH_AUTH_SOCK via process['env']", "server/runner.ts", "        env,\n",
     '        env: { ...env, SSH_AUTH_SOCK: String(process["env"]["SSH_AUTH_SOCK"]) },\n'),
    ("path params unvalidated", "server/runner.ts", 'typeof value !== "string" || !spec.slots[name]?.(value)', 'typeof value !== "string"'),
    ("accept any exit code", "server/runner.ts", "!spec.okExitCodes.includes(exitCode)", "false"),
    ("run in the daemon cwd", "server/runner.ts", "cwd: config.meuteRoot,", ""),
    ("skip meutePath == <root>/bin/meute", "server/config.ts", '!isSafeAbsolutePath(config.meuteRoot) || config.meutePath !== join(config.meuteRoot, "bin", "meute")', "false"),
    ("allow extra params", "server/runner.ts", "if (!keys.every((key) => Object.hasOwn(spec.slots, key))) {", "if (false) {"),
    ("negative timeout not clamped", "server/runner.ts", "if (!Number.isSafeInteger(requested) || requested < 1)", "if (!Number.isSafeInteger(requested))"),
    ("default output cap x100", "server/runner.ts", "DEFAULT_MAX_OUTPUT_BYTES = 2 * 1024 * 1024;", "DEFAULT_MAX_OUTPUT_BYTES = 200 * 1024 * 1024;"),
    # --- decisions (the one write)
    ("decide: config always allows", "server/config.ts", "...(values.allowDecisions === true ? {", "...(true ? {"),
    ("decide: config never allows", "server/config.ts", "...(values.allowDecisions === true ? {", "...(false ? {"),
    ("decide: list always offers", "server/fleet.ts", "decisions: config.allowDecisions === true", "decisions: true"),
    ("decide: live revision sent", "client/decide.tsx", "expectedRevision: draft.revision", 'expectedRevision: finding?.revision ?? ""'),
    ("decide: offered on old data", "client/decide.tsx", "if (!current || ", "if ("),
    ("decide: refusal shown as recorded", "client/decide.tsx", 'answer.ok ? answer.data : { outcome: "retry"', 'answer.ok ? answer.data : { outcome: "recorded"'),
    ("decide: lost answer after exit not flagged", "server/fleet.ts", "outcome.ran || ", ""),
    ("decide: Reload leaves the panel stale", "client/finding-detail.tsx", " reloadToken={reloads}", ""),
    ("decide: form survives the switch going off", "client/decide.tsx", "if (state.data && (!state.data.decisions || !finding)) return null;", ""),
    ("decide: read-only screen mentions actions", "client/decide.tsx", "if (state.error && state.data?.decisions) return", "if (state.error) return"),
    ("decide: setting not checked", "server/fleet.ts", "if (config.allowDecisions !== true) {", "if (false) {"),
    ("decide: request not validated", "server/fleet.ts", "if (problem !== null || !ref)", "if (!ref)"),
    ("decide: note may hold controls", "shared/decisions.ts", "&& !FORBIDDEN_RE.test(value);\nexport const isPrUrl", ";\nexport const isPrUrl"),
    ("decide: any PR scheme", "shared/decisions.ts", "const PR_RE = /^https?:", "const PR_RE = /^[a-z]+:"),
    ("decide: receipt key not compared", "server/parsers.ts", 'receipt["request_key"] !== request.requestKey || ', ""),
    ("decide: receipt finding not compared", "server/parsers.ts", ' || receipt["finding_key"] !== request.id', ""),
    ("decide: incomplete receipt accepted", "server/parsers.ts", 'receipt["phase"] !== "complete" || ', ""),
    ("decide: crash reported as nothing written", "server/fleet.ts", '["timeout", "truncated", "exit_nonzero"].includes(outcome.code)', "false"),
    ("decide: panel ignores the setting", "client/decide.tsx", "!current || !state.data?.decisions || !finding", "!current || !finding"),
    ("decide: panel offers decided findings", "client/decide.tsx", 'if (group !== "new" && group !== "open") return', "if (false) return"),
    ("decide: double press sends twice", "client/decide.tsx", "if (busy.current) return;", ""),
    ("no SIGTERM at the deadline", "server/runner.ts", "    later(timeoutMs, () => {", "    later(1e9, () => {"),
    ("drop size cap", "server/runner.ts", "if (chunk.length > room) {", "if (false) {"),
    ("kill only the leader, not the group", "server/runner.ts", "process.kill(-pid, signal);", "process.kill(pid, signal);"),
    ("NEW settle-on-timer removed", "server/runner.ts", "later(timeoutMs + graceMs + SETTLE_MARGIN_MS, () => finish(timeout()));", ""),
    ("NEW exit drain removed", "server/runner.ts", "      later(DRAIN_MS, () =>", "      if (false) later(DRAIN_MS, () =>"),
    ("NEW in-flight entry never cleared", "server/runner.ts", "})().finally(() => inflight.delete(key));", "})().finally(() => undefined);"),
    ("NEW bare-pid kill after exit (pid reuse)", "server/runner.ts", "    if (leaderExited) return;\n", ""),
    ("NEW env not in the dedup key", "server/runner.ts", 'argv, config.runnerPath ?? "", config.xdgRuntimeDir ?? "", effectiveTimeoutMs(config), ', "argv, "),
    ("grace not in the dedup key", "server/runner.ts", "effectiveTimeoutMs(config), effectiveGraceMs(config), ", "effectiveTimeoutMs(config), "),
    ("output cap not in the dedup key", "server/runner.ts", "effectiveGraceMs(config), effectiveMaxOutputBytes(config),\n", "effectiveGraceMs(config),\n"),
    ("NEW no concurrency bound", "server/runner.ts", "if (running >= MAX_CONCURRENT) {", "if (false) {"),
    # --- config: per-call executable validation
    ("NEW no per-call validation before spawn", "server/runner.ts", '    if (!safety.ok) return fail("invalid_config", safety.message);\n', ""),
    ("NEW symlinked component allowed", "server/config.ts", "if ((await realpath(config.meutePath)) !== config.meutePath) {", "if (false) {"),
    ("NEW group/other-writable binary allowed", "server/config.ts", "if ((binary.mode & WRITABLE_BY_OTHERS) !== 0) {\n      return fixableByOwner(binary, uid)", "if (false) {\n      return fixableByOwner(binary, uid)"),
    ("NEW binary owner not checked", "server/config.ts", "if (binary.uid !== uid && binary.uid !== 0) return", "if (false) return"),
    ("NEW writable ancestor allowed", "server/config.ts", "if (!sticky && (info.mode & WRITABLE_BY_OTHERS) !== 0) {", "if (false) {"),
    ("NEW sticky exemption for every ancestor bit", "server/config.ts", "const sticky = (info.mode & STICKY) !== 0;", "const sticky = true;"),
    ("NEW writable PATH dir allowed", "server/config.ts", 'if ((info.mode & WRITABLE_BY_OTHERS) !== 0) return unsafe("a PATH directory is writable', 'if (false) return unsafe("a PATH directory is writable'),
    ("R2 sticky exempts the ancestor owner check (N1)", "server/config.ts", "    if (info.uid !== uid && info.uid !== 0) {", "    if (!sticky && info.uid !== uid && info.uid !== 0) {"),
    ("R2 ancestor owner not checked (RR04)", "server/config.ts", "    if (info.uid !== uid && info.uid !== 0) {", "    if (false) {"),
    ("R2 PATH dir owner not checked (RR05)", "server/config.ts", 'if (info.uid !== uid && info.uid !== 0) return unsafe("a PATH directory is owned', 'if (false) return unsafe("a PATH directory is owned'),
    ("R2 PATH dir parents not checked (RR06)", "server/config.ts", "if (!parents.ok) return unsafe(", "if (false) return unsafe("),
    ("R2 no code-tree walk (N2)", "server/config.ts", "    if (!tree.ok) return tree;\n", ""),
    ("R2 tree walk skips lib/", "server/tree.ts", 'new Set(["state", "reports", ".worktrees"])', 'new Set(["state", "reports", ".worktrees", "lib"])'),
    ("R2 tree walk skips tasks/", "server/tree.ts", 'new Set(["state", "reports", ".worktrees"])', 'new Set(["state", "reports", ".worktrees", "tasks"])'),
    ("R2 tree walk skips repos.yaml", "server/tree.ts", 'new Set(["state", "reports", ".worktrees"])', 'new Set(["state", "reports", ".worktrees", "repos.yaml"])'),
    ("R2 tree walk skips bin/ siblings", "server/tree.ts", 'new Set(["state", "reports", ".worktrees"])', 'new Set(["state", "reports", ".worktrees", "bin"])'),
    ("R2 tree walk skips __pycache__", "server/tree.ts", '!(next.rel === "" && SKIP_AT_TOP.has(name))', '!(next.rel === "" && SKIP_AT_TOP.has(name)) && name !== "__pycache__"'),
    ("R2 tree walk skips all of .git", "server/tree.ts", '!(next.rel === ".git" && SKIP_IN_GIT.has(name))', 'name !== ".git"'),
    ("R2 tree skip applies at every depth", "server/tree.ts", '!(next.rel === "" && SKIP_AT_TOP.has(name))', "!SKIP_AT_TOP.has(name)"),
    ("R2 tree allows symlinks", "server/tree.ts", 'if (info.isSymbolicLink()) return named(', "if (false) return named("),
    ("R2 tree allows special files", "server/tree.ts", 'if (!info.isFile() && !info.isDirectory()) return named(', "if (false) return named("),
    ("R2 tree owner not checked", "server/tree.ts", "if (info.uid !== owner && info.uid !== 0n) return", "if (false) return"),
    ("R2 tree mode not checked", "server/tree.ts", "if ((info.mode & WRITABLE_BY_OTHERS) !== 0n) return", "if (false) return"),
    ("R2 tree trusts cached directories (no re-walk)", "server/tree.ts", "if (cached && cached.stamp === stamp) return cached.names;", "if (cached && cached.stamp === stamp) return [];"),
    ("R2 tree cache ignores the directory stamp", "server/tree.ts", "if (cached && cached.stamp === stamp) return cached.names;", "if (cached) return cached.names;"),
    ("R2 tree entry cap off", "server/tree.ts", "if (seen > cap) return unsafe(", "if (false) return unsafe("),
    ("M2 MEUTE_ROOT mode not checked", "server/tree.ts", '  if ((top.mode & WRITABLE_BY_OTHERS) !== 0n) return unsafe("MEUTE_ROOT itself', '  if (false) return unsafe("MEUTE_ROOT itself'),
    ("M2 MEUTE_ROOT keeps the sticky exemption", "server/tree.ts", "  if ((top.mode & WRITABLE_BY_OTHERS) !== 0n) return", "  if ((top.mode & WRITABLE_BY_OTHERS) !== 0n && (top.mode & 0o1000n) === 0n) return"),
    ("M2 MEUTE_ROOT owner not checked", "server/tree.ts", '  if (top.uid !== owner && top.uid !== 0n) return unsafe(', '  if (false) return unsafe('),
    ("L3 refusal does not name the entry", "server/tree.ts", "unsafe(`${reason}: ${sanitizeText(rel, 200).replace(/\\s+/g, \" \")}`, fixable)", "unsafe(reason, fixable)"),
    ("L3 entry name not sanitized", "server/tree.ts", "${sanitizeText(rel, 200).replace(", "${(rel).replace("),
    ("L2 root-owned binary refused", "server/config.ts", "if (binary.uid !== uid && binary.uid !== 0) return", "if (binary.uid !== uid) return"),
    ("T1 .git skip applies at every depth", "server/tree.ts", '!(next.rel === ".git" && SKIP_IN_GIT.has(name))', "!SKIP_IN_GIT.has(name)"),
    ("T2 .git/hooks skipped", "server/tree.ts", 'new Set(["objects", "refs", "logs"])', 'new Set(["objects", "refs", "logs", "hooks"])'),
    ("T3 listing stamp without mtime/ctime", "server/tree.ts", "`${info.ino}:${info.mtimeNs}:${info.ctimeNs}:${info.size}`", "`${info.ino}:${info.size}`"),
    ("R2 HOME from the daemon environment (N4)", "server/runner.ts", "    HOME: home,\n", '    HOME: process.env["HOME"] ?? home,\n'),
    ("R2 private HOME not re-verified", "server/session.ts", "if (previous !== null && (await isPrivateEmptyDir(previous, uid))) return previous;", "if (previous !== null) return previous;"),
    ("R2 private HOME may be non-empty", "server/session.ts", "    if ((await readdir(dir)).length !== 0) return false;\n", ""),
    ("R2 private HOME mode not checked", "server/session.ts", "|| (info.mode & 0o7777) !== 0o700) return false;", ") return false;"),
    ("M1 refused HOME not removed", "server/session.ts", "    await rmdir(created).catch(() => undefined); // M1", "    // M1"),
    ("M1 replaced HOME not removed", "server/session.ts", "    else await discard(previous, uid);\n", ""),
    ("HOME removed while a child uses it", "server/session.ts", "if (users.has(previous)) retired.add(previous);\n    else await", "await"),
    ("HOME uses not counted, only marked", "server/session.ts", "  if (left > 0) {", "  if (false) {"),
    ("replaced HOME not removed after its last use", "server/session.ts", "if (retired.delete(dir)) await discard(dir, daemonUid());", ""),
    ("replaced HOME in use not removed at exit", "server/session.ts", "[made, ...retired];", "[made];"),
    ("HOME use never ends", "server/runner.ts", "void childGone.then(() => releaseHome(home));", ""),
    ("HOME released at settle, not when the child is gone", "server/runner.ts", "void childGone.then(() => releaseHome(home));", "void releaseHome(home);"),
    ("HOME not released after a spawn failure", "server/runner.ts", '      child.once("error", () => gone());\n', ""),
    ("M1 replaced HOME removed recursively even when not private", "server/session.ts", "if ((info.mode & 0o7777) === 0o700) await rm(", "if (true) await rm("),
    ("M1 no exit cleanup", "server/session.ts", 'process.on("exit", removePrivateHomes);', "undefined;"),
    ("S1 private HOME ancestors unchecked", "server/session.ts", "    return (await checkAncestors(dirname(dir), uid)).ok;\n", "    return true;\n"),
    ("S2 private HOME owner unchecked", "server/session.ts", "if (!info.isDirectory() || info.uid !== uid || (info.mode & 0o7777) !== 0o700) return false;", "if (!info.isDirectory() || (info.mode & 0o7777) !== 0o700) return false;"),
    ("R2 no PYTHONNOUSERSITE", "server/runner.ts", '    PYTHONNOUSERSITE: "1",\n', ""),
    ("R2 no GIT_CONFIG_GLOBAL", "server/runner.ts", '    GIT_CONFIG_GLOBAL: "/dev/null",\n', ""),
    ("R2 no GIT_CONFIG_NOSYSTEM", "server/runner.ts", '    GIT_CONFIG_NOSYSTEM: "1",\n', ""),
    ("R2 XDG_CONFIG_HOME not in the private HOME", "server/runner.ts", '    XDG_CONFIG_HOME: join(home, ".config"),\n', ""),
    ("NEW symlinked PATH dir allowed", "server/config.ts", 'if ((await realpath(dir)) !== dir) return unsafe', 'if (false) return unsafe'),
    # --- health positive signal
    ("NEW health ignores the bus check", "server/fleet.ts", 'result.data.state === "healthy" && !outcome.runtime.ok', 'result.data.state === "healthy" && false'),
    ("M3 probe-only health (its own bus probe, not the runner's report)", "server/fleet.ts",
     '  if (result.ok && result.data.state === "healthy" && !outcome.runtime.ok) {\n    return success({ state: "unknown", problems: [outcome.runtime.message] });',
     '  const bus = await (await import("./session")).checkRuntimeDir(config.xdgRuntimeDir);\n  if (result.ok && result.data.state === "healthy" && !bus.ok) {\n    return success({ state: "unknown", problems: [bus.message] });'),
    ("M3 runner reports the probe, not what it passed", "server/runner.ts", "  const passed = env[\"XDG_RUNTIME_DIR\"] !== undefined;\n", "  const passed = probe.ok;\n"),
    # "bus need not be a socket" is equivalent since round 2: connect() to a non-socket always fails.
    ("NEW runtime dir need not be private", "server/session.ts", "|| (runtime.mode & 0o077) !== 0) {", ") {"),
    ("R2 dead-socket probe off (N3)", "server/session.ts", 'if (!(await connects(join(dir, "bus")))) return reason(', "if (false) return reason("),
    ("R2 XDG_RUNTIME_DIR passed unchecked", "server/runner.ts", "const env = buildEnv(config, home, probe.ok ? config.xdgRuntimeDir : undefined);", "const env = buildEnv(config, home, config.xdgRuntimeDir);"),
    ("health: whitespace output still healthy", "server/parsers.ts", 'if (stdout !== "" || stderr !== "") {', 'if (stderr.trim() !== "") {'),
    # --- safefs
    ("NEW no O_NOFOLLOW on directories", "server/safefs.ts", "constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW;", "constants.O_RDONLY | constants.O_DIRECTORY;"),
    ("no O_NOFOLLOW on the file", "server/safefs.ts", "constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;", "constants.O_RDONLY | constants.O_NONBLOCK;"),
    ("NEW skip the /proc/self/fd path verification", "server/safefs.ts", "if (actual !== join(rootReal, ...segments)) {", "if (false) {"),
    ("NEW walk from the joined path (no openat)", "server/safefs.ts", "const handle = await open(viaFd(dir, segments[segments.length - 1]), FILE_FLAGS);",
     "const handle = await open(join(rootReal, ...segments), constants.O_RDONLY | constants.O_NONBLOCK);"),
    ("skip S_ISREG (regular-file check)", "server/safefs.ts", "if (!info.isFile() || info.nlink !== 1) {", "if (info.nlink !== 1) {"),
    ("skip hard-link check", "server/safefs.ts", "if (!info.isFile() || info.nlink !== 1) {", "if (!info.isFile()) {"),
    ("accept '..' in names", "shared/validate.ts", 'NAME_RE.test(value) && !value.includes("..")', "NAME_RE.test(value)"),
    ("log tail reads whole file", "server/safefs.ts", "const length = tailBytes === undefined ? info.size : Math.min(info.size, tailBytes);", "const length = info.size;"),
    ("report size cap off", "server/safefs.ts", "if (tailBytes === undefined && info.size > maxBytes)", "if (false)"),
    ("tail cap x100", "server/safefs.ts", "MAX_TAIL_BYTES = 256 * 1024;", "MAX_TAIL_BYTES = 25600 * 1024;"),
    ("tail keeps the half-cut first line", "server/safefs.ts", "  if (partial) {\n    const cut", "  if (false) {\n    const cut"),
    ("NEW tail window without the extra byte", "server/safefs.ts", 'readRegular(root, ["state", "log"], Infinity, tailBytes + 1)', 'readRegular(root, ["state", "log"], Infinity, tailBytes)'),
    ("NEW invalid UTF-8 replaced, not refused", "server/safefs.ts", 'new TextDecoder("utf-8", { fatal: true, ignoreBOM: true })', 'new TextDecoder("utf-8", { fatal: false, ignoreBOM: true })'),
    ("NEW BOM stripped (numbering diverges)", "server/safefs.ts", 'new TextDecoder("utf-8", { fatal: true, ignoreBOM: true })', 'new TextDecoder("utf-8", { fatal: true })'),
    # --- numbering (differential)
    ("NEW JS ^ semantics (m flag)", "server/parsers.ts", 'const LINE_START = "(?<![^\\\\n])";', 'const LINE_START = "(?<![^\\\\n\\\\u2028\\\\u2029])";'),
    ("NEW whitespace class without NBSP", "server/parsers.ts", "\\\\x85\\\\xa0\\\\u1680", "\\\\x85\\\\u1680"),
    ("NEW title uses JS trim", "server/parsers.ts", 'title: sanitizeText(pyStrip(head[2] ?? ""), 300),', 'title: sanitizeText((head[2] ?? "").trim(), 300),'),
    # --- parsers, redaction
    ("readiness: ignore exit/status disagreement", "server/parsers.ts", "raw.status !== verdict", "false"),
    ("readiness: ready with failed check", "server/parsers.ts", 'verdict === "ready" && !raw.checks.every', 'false && !raw.checks.every'),
    ("NEW readiness parser: ready with zero checks", "server/parsers.ts", 'if (verdict === "ready" && raw.checks.length === 0) {', "if (false) {"),
    ("findings cap removed", "server/parsers.ts", ".max(MAX_FINDINGS)", ""),
    ("readiness checks cap removed", "server/parsers.ts", "{ check: z.string(), status: z.string(), reason: z.string() }).loose()).max(200)", "{ check: z.string(), status: z.string(), reason: z.string() }).loose())"),
    ("no path redaction", "shared/validate.ts", '/g, "<path>");\n}', '/g, "$&");\n}'),
    ("known path not redacted as sanitizing leaves it", "shared/validate.ts", "[path, sanitizeText(path, Number.MAX_SAFE_INTEGER)]", "[path]"),
    ("known path redacted only as sanitizing leaves it", "shared/validate.ts", "[path, sanitizeText(path, Number.MAX_SAFE_INTEGER)]", "[sanitizeText(path, Number.MAX_SAFE_INTEGER)]"),
    ("lock startedAt not redacted", "server/parsers.ts", "startedAt: redactPaths(clean(started, 64)),", "startedAt: clean(started, 64),"),
    ("lock key not redacted", "server/parsers.ts", "key: redactPaths(clean(key, 200)),", "key: clean(key, 200),"),
    ("log fields not redacted", "server/parsers.ts", "fields[key] = redactPaths(clean(oneLine(part.slice(at + 1)), 200));", "fields[key] = clean(oneLine(part.slice(at + 1)), 200);"),
    ("configured paths not passed for redaction", "server/fleet.ts", "parseReadiness(outcome.exitCode, outcome.stdout, knownPaths(config))", "parseReadiness(outcome.exitCode, outcome.stdout, config.meuteRoot)"),
    ("lock read error shown as no lock", "server/fleet.ts", '    : lockFile.code === "not_found"', '    : true'),
    ("log read error shown as empty log", "server/fleet.ts", '    : logTail.code === "not_found"', '    : true'),
    ("NAME_RE allows + and ~", "shared/validate.ts", "/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/", "/^[A-Za-z0-9][A-Za-z0-9._+~-]{0,127}$/"),
    ("sanitize keeps bidi isolates", "shared/validate.ts", "\\u202a-\\u202e\\u2066-\\u2069\\ufeff]/g", "\\u202a-\\u202e\\ufeff]/g"),
    # --- client view model, hook, settings
    ("NEW repo picker ignores the selection", "client/viewmodel.ts", "!filters.repos.includes(finding.repo)", "false"),
    ("NEW stored repo names not validated", "client/viewmodel.ts", "isSafeName(entry));\n  return [...new Set(names)]", "true);\n  return [...new Set(names)]"),
    ("NEW picker offers unsafe repo names", "client/viewmodel.ts", ".filter((repo) => isSafeName(repo));\n}", ".filter((repo) => repo !== \"\");\n}"),
    ("NEW no stale-by-age", "client/viewmodel.ts", "const aged = baseMs !== null &&", "const aged = false && baseMs !== null &&"),
    ("NEW resume not marked stale", "client/viewmodel.ts", "if (aged || state.resumed === true) {", "if (aged) {"),
    ("NEW stale READY keeps the success colour", "client/viewmodel.ts", 'if (fresh.stale && view.tone === "success") {', "if (false) {"),
    ("NEW readiness view: ready with zero checks", "client/viewmodel.ts", 'if (data.verdict === "ready" && rows.length === 0) {', "if (false) {"),
    ("readiness view ignores exit code", "client/viewmodel.ts", 'data.exitCode === 0 && outstanding.length === 0', 'outstanding.length === 0'),
    ("stale drop 5 -> 50 min", "client/viewmodel.ts", "STALE_DROP_MS = 5 * 60 * 1000;", "STALE_DROP_MS = 50 * 60 * 1000;"),
    ("NEW refresh in flight starts a second loop", "client/use-polled.ts", "      if (inFlight) {\n        rerun = true;\n        return;\n      }\n", ""),
    ("NEW no stale tick while a call hangs", "client/use-polled.ts", "Math.max(0, due)", "1e9"),
    ("NEW dead loop runs on background refresh", "client/use-polled.ts", "      refreshRef.current = noop; // a refresh", "      // a refresh"),
    ("NEW loading stuck after cancel", "client/use-polled.ts", "      setLoading(false);\n    };\n  }, [foreground", "    };\n  }, [foreground"),
    ("NEW no resume marking in the hook", "client/use-polled.ts", "setState((previous) => markResumed(previous));", ""),
    ("NEW settings save with the live revision", "client/settings-screen.tsx", "await save(sending, baseRevision)", "await save(sending, revision)"),
    ("R2 no-op save stays armed and adopts any revision (N8)", "client/settings-screen.tsx",
     "  if (saved.current !== null && (revision !== baseRevision || sameValues(values, saved.current))) {\n    if (sameValues(values, saved.current)) {",
     "  if (saved.current !== null && revision !== baseRevision) {\n    if (true) {"),
    ("R2 inbox row hides state from screen readers (N12)", "client/inbox.tsx", ": ${finding.title}, ${finding.state}", ": ${finding.title}"),
    ("C1 banner without a live region", "client/common.tsx", ' accessibilityLiveRegion="polite"', ""),
    ("U6 stale rows not dimmed", "client/inbox.tsx", "opacity: stale ? 0.5 : 1", "opacity: 1"),
    ("P2 Save enabled during a settings conflict", "client/settings-screen.tsx", "disabled={saving || invalid || conflict}", "disabled={saving || invalid}"),
    ("P2 Reset discards on the first press", "client/settings-screen.tsx", "onPress={() => setConfirmingRevision(settings.revision)}", "onPress={() => void settings.reset()}"),
    ("P2 Cancel still discards", "client/settings-screen.tsx", 'actionLabel="Cancel" onPress={() => setConfirmingRevision(null)}', 'actionLabel="Cancel" onPress={() => void settings.reset()}'),
    ("P2 iOS inactive keeps polling", "client/use-polled.ts", 'state !== "background" && !(state === "inactive" && Platform.OS === "ios")', 'state !== "background"'),
    ("P2 inactive pauses on every platform", "client/use-polled.ts", 'state === "inactive" && Platform.OS === "ios"', 'state === "inactive"'),
    ("P2 every thrown error reads as no answer", "client/use-polled.ts", "error: describeThrown(error)", 'error: { code: "unavailable", message: "The Paseo daemon did not answer" }'),
    ("P2 decide thrown error reads as no answer", "client/decide.tsx", "${describeThrown(error).message}.", "The Paseo daemon did not answer."),
    ("P2 Reload keeps the Reset confirmation", "client/settings-screen.tsx", "setConfirmingRevision(null);\n    setFormKey", "setFormKey"),
    ("P2 confirmation survives leaving invalid", "client/settings-screen.tsx", 'settings.status !== "invalid" || settings.revision !== confirmingRevision', 'false'),
    ("P2 confirmation returns with the same revision", "client/settings-screen.tsx", 'settings.status !== "invalid" || settings.revision !== confirmingRevision', 'settings.status !== "invalid"'),
    ("P2 Protocol error reads as no answer", "client/viewmodel.ts", 'name === "DaemonProtocolError" ||', "false ||"),
    ("P2 disconnected host is not a transport failure", "client/viewmodel.ts", "Paseo host is disconnected: |", ""),
    ("P2 closed daemon client is not a transport failure", "client/viewmodel.ts", "|Daemon client closed$", ""),
    ("P2 daemon reply text reads as transport", "client/viewmodel.ts", 'name === "Error" && /^(Paseo', '/^(Paseo'),
    ("P2 plugin stopping is not a host refusal", "client/viewmodel.ts", "plugin is stopping|", ""),
    ("P2 authorisation refusal is not a host refusal", "client/viewmodel.ts", "|not authorized|access_denied", ""),
    ("P2 transport error reads as host refusal", "client/viewmodel.ts", 'if (name === "DaemonConnectionError" || plainTransport) return', 'if (name === "DaemonConnectionError" || plainTransport) return { code: "internal", message: "x" }; if (false) return'),
    ("P2 plugin process exit is not a host refusal", "client/viewmodel.ts", "plugin process exited|", ""),
    ("P2 plugin-not-available is not a host refusal", "client/viewmodel.ts", "plugin is not available|", ""),
    ("P2 plugin-service-unavailable is not a host refusal", "client/viewmodel.ts", "plugin service is unavailable|", ""),
    ("P2 plugin-stopped is not a host refusal", "client/viewmodel.ts", "plugin stopped: |", ""),
    ("P2 plugin-has-stopped is not a host refusal", "client/viewmodel.ts", "plugin has stopped|", ""),
    ("P2 host RPC deadline is not a timeout", "client/viewmodel.ts", "if (/plugin rpc timed out/i.test(text)) return", "if (false) return"),
    ("P2 unlisted daemon reply reads as no answer", "client/viewmodel.ts", 'if (name === "DaemonRpcError") return { code: "internal", message: "The Paseo daemon answered with an error" };', 'if (name === "DaemonRpcError") return { code: "unavailable", message: "The Paseo daemon did not answer" };'),
    ("P2 unknown error shape reads as no answer", "client/viewmodel.ts", 'return { code: "internal", message: "The request failed for a reason this client does not recognise" };', 'return { code: "unavailable", message: "The Paseo daemon did not answer" };'),
    ("NEW no Reset for invalid settings", "client/settings-screen.tsx", 'settings.status === "invalid" ? (', "false ? ("),
    ("NEW stale run lock keeps its colour", "client/run.tsx", 'const tone = (value: Tone): Tone => (stale ? "muted" : value);', "const tone = (value: Tone): Tone => value;"),
    # --- the read-only proof itself (test helpers)
    ("NEW proof hash without ctime", "tests/helpers.ts", "${info.ctimeNs}\\0", ""),
    ("NEW proof hashes the root only", "tests/readonly-proof.test.ts", 'const snapshot = (b: FixtureRoot) => `${hashTree(b.dir, ["/ctl"])}\\n${outside()}`;', "const snapshot = (b: FixtureRoot) => hashTree(b.root);"),
    ("R2 proof ignores temp dirs and HOME (R1)", "tests/readonly-proof.test.ts", 'const snapshot = (b: FixtureRoot) => `${hashTree(b.dir, ["/ctl"])}\\n${outside()}`;', 'const snapshot = (b: FixtureRoot) => hashTree(b.dir, ["/ctl"]);'),
    ("NEW proof does not wait for late writers", "tests/readonly-proof.test.ts", "  await waitForNoProcessWith(`MEUTE_ROOT=${b.root}`, 10_000);\n}", "}"),
    # --- test HOME safety (re-review 08 H1-H4): the harness guards themselves
    ("H1 fs guard not installed", "tests/fs-guard.ts", "\ninstallFsGuard();\n", "\n"),
    ("H1 fs guard ignores promises", "tests/fs-guard.ts", "    wrap(promises, name, name, true);\n", ""),
    ("H1 fs guard lexical (no realpath)", "tests/fs-guard.ts", "const real = resolveReal(text, FOLLOWS.has(name));", "const real = text;"),
    ("H2 proof deletes every rr-proof-escape.* in /tmp", "tests/readonly-proof.test.ts", "    rmSync(escaped, { force: true });\n", '    for (const name of readdirSync("/tmp")) if (name.startsWith("rr-proof-escape.")) rmSync(join("/tmp", name), { force: true });\n'),
    ("H1 vitest.config does not set HOME", "vitest.config.ts", '  HOME: join(root, "home"),\n', ""),
    ("H1 HOME check lexical startsWith", "tests/helpers.ts", "  const real = resolveReal(home);\n", "  const real = home;\n"),
    ("H1 HOME check accepts the real home", "tests/helpers.ts", "if (real === realHome || !isUnder(real, root) || real === root) {", "if (!isUnder(real, root) || real === root) {"),
    ("H1 child HOME check off", "tests/helpers.ts", "  if (parentOf(real) !== resolveReal(tmpdir()) || !basename(real).startsWith(\"meute-fleet-home-\")) {", "  if (false) {"),
    # --- managed run controls (opt-in, off by default)
    ("managed: list ignores the setting", "server/managed.ts", "if (config.allowManagedRuns !== true) return disabled();\n  const connected", "const connected"),
    ("managed: write ignores the setting", "server/managed.ts", "if (config.allowManagedRuns !== true) return disabled();\n  if (!ManagedIdSchema", "if (!ManagedIdSchema"),
    ("managed: config always allows", "server/config.ts", "...(values.allowManagedRuns === true ? {", "...(true ? {"),
    ("managed: config never allows", "server/config.ts", "...(values.allowManagedRuns === true ? {", "...(false ? {"),
    ("managed: settings switch not saved", "client/settings-screen.tsx", "allowManagedRuns: values.allowManagedRuns === true,\n});", "allowManagedRuns: false,\n});"),
    ("managed: settings switch ignored by the dirty check", "client/settings-screen.tsx", "\n  && a.allowManagedRuns === b.allowManagedRuns;", ";"),
    ("managed: list limit not sent", "server/managed.ts", "`runs?limit=${LIST_LIMIT}`", '"runs"'),
    ("managed: truncated flag ignored", "server/managed.ts", "truncated: result.data.truncated === true ||", "truncated: false ||"),
    ("managed: truncation note not shown", "client/managed.tsx", "{data?.truncated ?", "{false ?"),
    ("managed: unknown phase makes the row unreadable", "server/managed.ts", "if (!loose.success || (MANAGED_PHASES", "if (true || (MANAGED_PHASES"),
    ("managed: unknown phase keeps its stop action", "server/managed.ts", "can_stop: false, exit_code: loose.data.exit_code", "can_stop: loose.data.can_stop, exit_code: loose.data.exit_code"),
    ("managed: one bad row hides the list", "server/managed.ts", "const readable = rows.filter((row): row is ManagedRun => row !== null);", "const readable = rows.includes(null) ? [] : rows.filter((row): row is ManagedRun => row !== null);"),
    ("managed: unreadable rows not counted", "server/managed.ts", "unreadable: rows.length - readable.length,", "unreadable: 0,"),
    ("managed: newer api_version accepted", "server/managed.ts", "if (version !== null && version > API_VERSION) {", "if (false) {"),
    ("managed: api_version required (old Meute breaks)", "server/managed.ts", "api_version: z.number().int().positive().optional(),", "api_version: z.number().int().positive(),"),
    ("managed: unknown scope breaks the session", "server/managed.ts", "scopes: z.array(z.string().max(32))", 'scopes: z.array(z.enum(["read", "start", "stop", "reconcile"]))'),
    ("managed: reconcile offered for any phase", "client/managed.tsx", 'data.canReconcile && run.phase === "unconfirmed"', "data.canReconcile"),
    ("managed: raw server text shown", "server/managed.ts", "return failed(known[0], known[1]);", "return failed(known[0], body);"),
    ("managed: writes-disabled shown as credential", "server/managed.ts", 'status === 403 ? code === "writes-disabled"\n    :', 'status === 403 ? false\n    :'),
    ("managed: any 403 code trusted", "server/managed.ts", 'status === 403 ? code === "writes-disabled"\n    :', 'status === 403 ? true\n    :'),
    ("managed: every 409 is one error", "server/managed.ts", "status === 404 || status === 409 ||", "status === 404 ||"),
    ("managed: error body uncapped", "server/managed.ts", "const cap = ok ? MAX_RESPONSE : MAX_ERROR_BODY;", "const cap = MAX_RESPONSE;"),
    ("managed: error hints dropped", "client/managed.tsx", "setMessage(hint ? ", "setMessage(false ? "),
    ("managed: key differs per attempt", "server/managed.ts", 'update(operation + "\\0" + target)', 'update(operation + "\\0" + target + Math.random())'),
    ("managed: key ignores the operation", "server/managed.ts", 'update(operation + "\\0" + target)', "update(target)"),
    ("managed: reconcile receipt not required", "server/managed.ts", "!result.data.reconciliation ||", ""),
    ("managed: stop of another run accepted", "server/managed.ts", "result.data.id !== target", "false"),
    ("budget: large ceiling refused (cost)", "shared/contracts.ts", "const COST = new RegExp(`^[0-9]{1,${DIGITS}}", "const COST = new RegExp(`^[0-9]{1,5}"),
    ("budget: large ceiling refused (runs)", "shared/contracts.ts", "const RUNS = new RegExp(`^[0-9]{1,${DIGITS}}", "const RUNS = new RegExp(`^[0-9]{1,4}"),
    ("budget: ceiling width unbounded (cost)", "shared/contracts.ts", "const COST = new RegExp(`^[0-9]{1,${DIGITS}}", "const COST = new RegExp(`^[0-9]+"),
    ("budget: ceiling width unbounded (runs)", "shared/contracts.ts", "const RUNS = new RegExp(`^[0-9]{1,${DIGITS}}", "const RUNS = new RegExp(`^[0-9]+"),
    ("budget: ceiling decimals not exactly two", "shared/contracts.ts", "[0-9]{2}$`);\nconst RUNS", "[0-9]*$`);\nconst RUNS"),
    ("budget: read bound one digit short", "shared/contracts.ts", "const DIGITS = 15;", "const DIGITS = 14;"),
    ("budget: read bound one digit long", "shared/contracts.ts", "const DIGITS = 15;", "const DIGITS = 16;"),
    ("budget: receipt new as wide as a read", "shared/contracts.ts", "new: SavedCeilingSchema,", "new: BudgetCeilingSchema,"),
    ("budget: expect narrower than a read (cost)", "shared/contracts.ts", "cost:[0-9]{1,${DIGITS}}", "cost:[0-9]{1,5}"),
    ("budget: expect narrower than a read (runs)", "shared/contracts.ts", "runs:[0-9]{1,${DIGITS}})", "runs:[0-9]{1,4})"),
    ("budget: receipt range unchecked", "shared/contracts.ts", '(c.kind === "cost" ? 10000 : 1000)', "1e9"),
    ("budget: receipt with no ceiling accepted", "shared/contracts.ts", "c.value !== null && Number(c.value) > 0 &&", "(c.value === null || Number(c.value) > 0) &&"),
    ("budget: remaining narrower than a read", "shared/contracts.ts", "remaining: z.string().regex(COST)", "remaining: z.string().regex(/^[0-9]{1,9}\\.[0-9]{2}$/)"),
    ("budget: receipt for another amount accepted", "server/managed.ts", "result.data.new.value !== savedForm(input)", "false"),
    ("budget: receipt that says refused accepted", "server/managed.ts", "BudgetSetSchema.extend({ ok: z.literal(true) })", "BudgetSetSchema.extend({ ok: z.unknown() })"),
    ("managed: admission-closed proof refused", "shared/contracts.ts", 'evidence: z.literal("admission-closed"),', 'evidence: z.literal("never"),'),
    ("managed: any stopped proof accepted", "shared/contracts.ts", 'z.object({ result: z.literal("done"), cgroup_empty: z.literal(true) }),', "z.object({ result: z.string() }),"),
    ("managed: live runs dropped by the cap", "server/managed.ts", "const runs = [...live, ...history.slice(0, MAX_ROWS)];", "const runs = [...live, ...history].slice(0, MAX_ROWS);"),
    ("managed: held runs not live", "server/managed.ts", "run.phase === \"stopping\" || run.fleet_hold ||", "run.phase === \"stopping\" ||"),
    ("managed: can_stop trusted in any phase", "server/managed.ts", "return known.data.can_stop && !stoppable", "return false && !stoppable"),
    ("managed: client Stop in any phase", "client/managed.tsx", 'run.can_stop && (run.phase === "launching" || run.phase === "running")', "run.can_stop"),
    ("managed: stale confirmation kept", "client/managed.tsx", "if (intent !== null && !stillOffered) setIntent(null);", ""),
    ("managed: retire note dropped", "client/managed.tsx", 'run.phase === "stopped" && run.retire_pending ?', "false ?"),
    ("edges: managed thrown error hides its cause", "client/managed.tsx", "${describeThrown(error).message}. It may", "Paseo did not receive a reply. It may"),
    ("edges: managed thrown error drops the retry advice", "client/managed.tsx", " Confirm again to retry the same request.`);", "`);"),
    ("edges: budget thrown error hides its cause", "client/budget.tsx", "${describeThrown(error).message}. The cap", "Paseo did not receive a reply. The cap"),
    ("edges: budget thrown error drops the check advice", "client/budget.tsx", " Check the cap before trying again.`);", "`);"),
    ("edges: stale health keeps its headline", "client/viewmodel.ts", "if (!stale) return view;", "return stale ? { ...view, tone: \"muted\" } : view;"),
    ("edges: stale unhealthy advised like the rest", "client/viewmodel.ts", 'view.tone === "danger" ? "" : ', ""),
    ("edges: health card ignores staleness", "client/run.tsx", "healthDisplay(state.data, stale)", "healthDisplay(state.data, false)"),
    ("edges: open finding never ages", "client/finding-detail.tsx", " maxAgeMs={DETAIL_STALE_MS}", ""),
    ("edges: open finding has no stale tick", "client/finding-detail.tsx", "usePolled(call, { id }, null, DETAIL_STALE_MS)", "usePolled(call, { id }, null)"),
    ("edges: open finding is polled", "client/finding-detail.tsx", "usePolled(call, { id }, null, DETAIL_STALE_MS)", "usePolled(call, { id }, DETAIL_STALE_MS)"),
    ("edges: banner drops the age limit", "client/common.tsx", "freshness(state, now, baseMs, maxAgeMs)", "freshness(state, now, baseMs)"),
    ("edges: iOS gets the unresolved font", "client/mono-font.ts", '"Menlo"', '"monospace"'),
    ("edges: every platform gets Menlo", "client/mono-font.ts", 'Platform.OS === "ios" ?', "true ?"),
    ("edges: log lines bypass the font helper", "client/run.tsx", "fontFamily: monoFont()", 'fontFamily: "monospace"'),
    ("edges: excerpt bypasses the font helper", "client/finding-detail.tsx", "fontFamily: monoFont()", 'fontFamily: "monospace"'),
    ("edges: resumed frame drawn as current", "client/use-polled.ts", "      setState(markResumed);\n", ""),
    ("cover: sidebar row stacks another Fleet screen", "index.client.tsx", "if (!onTop) openScreen(", "openScreen("),
    ("cover: sidebar row opens without an id", "index.client.tsx", 'openScreen({ screenId: "fleet", params: newOpenParams() })', 'openScreen({ screenId: "fleet" })'),
    ("cover: item does not say which screen is on top", "index.client.tsx", "onTop ? openId : undefined", "undefined"),
    ("cover: covered Fleet screens keep polling", "client/screen-cover.ts", "report.open === undefined || report.open === open", "true"),
    ("cover: unknown screen on top pauses all", "client/screen-cover.ts", "report.open === undefined || report.open === open", "report.open === open"),
    ("cover: mounting screen stays paused", "client/fleet-screen.tsx", "if (hostId !== null) correctFleetOnTop(hostId);", ""),
    ("cover: remounted covered screen polls", "client/screen-cover.ts", "if (current.get(hostId)?.onTop === false) publish", "publish"),
    ("cover: screen does not know its own id", "client/fleet-screen.tsx", "<FleetOpenContext.Provider value={openId}>", '<FleetOpenContext.Provider value="">'),
    ("managed: unsettled run said to be past reconciling", "server/managed.ts", "awaiting reconciliation: it may still be running or stopping, or already be settled.", "awaiting reconciliation any more."),
    ("managed: card survives the switch going off", "client/managed.tsx", "if (disabled) return null;", ""),
    ("managed: README says on by default", "README.md", "## Managed run controls (off by default)", "## Managed run controls"),
    ("managed: README drops the pinned-commit statement", "README.md", "`ec8a523`, includes it", "`ec8a523`, lacks it"),
    ("managed: README drops the shared-daemon warning", "README.md", "wider exposure than dismiss and\n  resolve", "similar exposure to dismiss and\n  resolve"),
    ("managed: README RPC table loses reconcile", "README.md", "`fleet.managed.stop`, `fleet.managed.reconcile` |", "`fleet.managed.stop` |"),
    ("managed: manifest drops the opt-in", "paseo-plugin.json", "opt-in managed run controls (off by default;", "managed run controls ("),
    # --- fleet.permissions.fix (server/fixperms.ts, the one writer of modes)
    ("fix: group/other write bits not the only ones removed", "server/fixperms.ts", "const to = mode & ~GROUP_OTHER_WRITE;", "const to = mode & ~0o077;"),
    ("fix: only group write removed", "server/fixperms.ts", "const GROUP_OTHER_WRITE = 0o022;", "const GROUP_OTHER_WRITE = 0o020;"),
    ("fix: special bits dropped", "server/fixperms.ts", "const to = mode & ~GROUP_OTHER_WRITE;", "const to = (mode & 0o777) & ~GROUP_OTHER_WRITE;"),
    ("fix: symlinks opened and changed", "server/fixperms.ts", "constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK", "constants.O_RDONLY | constants.O_NONBLOCK"),
    ("fix: directories followed through symlinks", "server/fixperms.ts", "constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW", "constants.O_RDONLY | constants.O_DIRECTORY"),
    ("fix: symlink reported as fixable", "server/fixperms.ts", "if (info.isSymbolicLink()) {\n      remaining.push", "if (false) {\n      remaining.push"),
    ("fix: special files fixable", "server/fixperms.ts", "if (!info.isFile() && !info.isDirectory()) {\n      remaining.push", "if (false) {\n      remaining.push"),
    ("fix: other users' entries changed (scan)", "server/fixperms.ts", "if (info.uid !== owner) {\n      if (info.uid !== 0n)", "if (false) {\n      if (info.uid !== 0n)"),
    ("fix: ownership not re-checked on the handle", "server/fixperms.ts", "|| before.uid !== BigInt(uid)) return", "|| false) return"),
    ("fix: swapped inode not detected", "server/fixperms.ts", "before.dev !== entry.dev || before.ino !== entry.ino ||", "false ||"),
    ("fix: swapped type not detected", "server/fixperms.ts", "if (!typeOk ||", "if (false ||"),
    ("fix: path of the handle not verified", "server/fixperms.ts", "=== join(rootReal, ...segments);", "=== join(rootReal, ...segments) || true;"),
    ("fix: entry cap off", "server/fixperms.ts", "    if (seen > cap) {\n      overCap = true;", "    if (false) {\n      overCap = true;"),
    ("fix: skip list ignored at the top", "server/fixperms.ts", '!(rel === "" && SKIP_AT_TOP.has(name))', "true"),
    ("fix: skip list ignored in .git", "server/fixperms.ts", '!(rel === ".git" && SKIP_IN_GIT.has(name))', "true"),
    ("fix: preview applies the change", "server/fixperms.ts", 'if (mode === "apply") {\n      await afterScan?.();', 'if (true) {\n      await afterScan?.();'),
    ("fix: binary path precondition dropped", "server/fixperms.ts", 'if (!isSafeAbsolutePath(meuteRoot) || meutePath !== join(meuteRoot, "bin", "meute")) {', "if (false) {"),
    ("fix: symlinked root allowed", "server/fixperms.ts", "if ((await realpath(meuteRoot)) !== meuteRoot || (await realpath(meutePath)) !== meutePath) {", "if (false) {"),
    ("fix: calls not serialized", "server/fixperms.ts", "const turn = queue.then(() => run(", "const turn = Promise.resolve().then(() => run("),
    ("fix: re-check not run after apply", "server/fixperms.ts", "const safety = await checkExecutable(config, uid);", "const safety = { ok: true } as const;"),
    ("fix: ancestors not reported", "server/fixperms.ts", "if (!(await checkAncestors(dirname(config.meuteRoot), uid)).ok)", "if (false)"),
    ("fix: PATH directories not reported", "server/fixperms.ts", "if (!(await checkRunnerPath(config.runnerPath, uid)).ok)", "if (false)"),
    ("fix: paths not sanitized", "server/fixperms.ts", 'sanitizeText(rel, 200).replace(/\\s+/g, " ")', "rel"),
    ("fix: binary refusal never fixable", "server/config.ts", 'message: "Unsafe configuration: the Meute binary is writable by group or others", fixable: true', 'message: "Unsafe configuration: the Meute binary is writable by group or others"'),
    ("fix: other-owned binary called fixable", "server/config.ts", "return fixableByOwner(binary, uid)\n", "return true\n"),
    ("fix: tree entry refusal never fixable", "server/tree.ts", 'rel, fixableByOwner(info, uid));', "rel);"),
    ("fix: MEUTE_ROOT refusal never fixable", "server/tree.ts", 'or others", fixableByOwner(top, uid));', 'or others");'),
    ("fix: fixable flag dropped from the error", "server/config.ts", "error: fixable ? { code, message, fixable: true } : { code, message },", "error: { code, message },"),
    ("fix: RPC resolves with the safety check", "index.server.ts", "undefined, resolveUnchecked)", "undefined, resolveConfig)"),
    ("fix: RPC input accepts paths", "shared/contracts.ts", 'input: z.object({ mode: z.enum(["preview", "apply"]) }).strict(),', 'input: z.object({ mode: z.enum(["preview", "apply"]), paths: z.array(z.string()).optional() }),'),
    ("fix: client offers the button for any error", "client/common.tsx", "state.error?.fixable === true && onFixed", "state.error && onFixed"),
    ("fix: client applies without a preview", "client/fix-permissions.tsx", 'onPress={() => void send("preview")}', 'onPress={() => void send("apply")}'),
    ("fix: client says fixed although still refused", "client/fix-permissions.tsx", "{result.safe && result.applied ? (", "{true ? ("),
    ("fix: client double press sends twice", "client/fix-permissions.tsx", "if (busy.current) return;\n    busy.current = true;", "busy.current = true;"),
    ('fix: linked file counted as fixable (scan)', 'server/tree.ts', 'BigInt(info.nlink) === 1n &&', 'true &&'),
    ('fix: link count not re-checked on the descriptor', 'server/fixperms.ts', 'if (before.isFile() && before.nlink > 1n) return', 'if (false) return'),
    ('fix: linked file reported as not_openable', 'server/fixperms.ts', 'info.isFile() && info.nlink > 1n ? "multiple_links" : "not_openable"', '"not_openable"'),
    ('fix: fixable for root', 'server/tree.ts', '|| uid === 0) return false;', '|| false) return false;'),
    ('fix: owner read bit not required', 'server/tree.ts', '(mode & 0o400n) !== 0n;', 'true;'),
    ('fix: directory owner bits not required', 'server/tree.ts', '(mode & 0o500n) === 0o500n;', 'true;'),
    ('fix: owner not required for fixable', 'server/tree.ts', 'if (BigInt(info.uid) !== BigInt(uid) ||', 'if (false ||'),
    ('fix: runs as root', 'server/fixperms.ts', 'if (uid === 0) return fail(', 'if (false) return fail('),
    ('fix: /proc not probed', 'server/fixperms.ts', 'if (!(await procWorks(proc, meuteRoot))) {', 'if (false) {'),
    ('fix: /proc probe accepts any link', 'server/fixperms.ts', 'return (await readlink(`${proc}/${handle.fd}`)) === root;', 'return true;'),
    ('fix: queue unbounded', 'server/fixperms.ts', 'if (inFlight >= (limits.inFlight ?? MAX_CALLS_IN_FLIGHT)) {', 'if (false) {'),
    ('fix: queue slot never given back', 'server/fixperms.ts', '.finally(() => { inFlight -= 1; });', '.finally(() => undefined);'),
    ('fix: no time budget', 'server/fixperms.ts', 'const late = () => now() > deadline;', 'const late = () => false;'),
    ('fix: apply ignores the budget', 'server/fixperms.ts', 'const result = late() ? "time_budget" :', 'const result = false ? "time_budget" :'),
    ('fix: budget error is not fail-closed', 'server/fixperms.ts', 'fail("timeout", "Scanning the Meute tree took too long; nothing was changed");\n    const dir', '({ ok: true, data: { candidates: [], remaining: [] } });\n    const dir'),
    ('fix: client keeps no lasting confirmation', 'client/fix-permissions.tsx', 'if (answer.data.safe && answer.data.applied) {', 'if (false) {'),
    ('fix: lasting confirmation not rendered on the screens', 'client/common.tsx', 'onFixed && !state.error ? <FixNotice', 'false ? <FixNotice'),
    ('fix: preview text hides that apply re-scans', 'client/fix-permissions.tsx', 'The host scans again when you press Apply, so the count may differ from this preview.', ''),
    ('fix: README claims no new privilege', 'README.md', 'It does add a capability, a chmod, that a settings writer did not have before:', 'For a non-root daemon it is no new privilege:'),
    ('fix: README drops the only-bounds statement', 'README.md', 'are the only bounds on where a settings writer can aim it.', 'bound where a settings writer can aim it.'),
    ('fix: OVERVIEW drops the only-bounds statement', 'OVERVIEW.md', 'are the only bounds on where a settings writer can aim it;', 'bound where a settings writer can aim it;'),
    ('fix: README drops the setgid caveat', 'README.md', 'Linux itself may drop setgid on a chmod made by an owner who is not in the file\'s group', 'Nothing else is touched'),
    ('fix: unreadable directory entered by the scan', 'server/fixperms.ts', 'if (info.uid === owner && (info.mode & 0o500n) !== 0o500n) {', 'if (false) {'),
    ('fix: unreadable unwritable directory not reported', 'server/fixperms.ts', 'if (!writable) remaining.push({ path: shown(rel), reason: "not_openable" });', ''),
    ('fix: applied true although the walk was cut short', 'server/fixperms.ts', 'applied: mode === "apply" && walked,', 'applied: mode === "apply",'),
    ('fix: handle leaked when naming it fails', 'server/fixperms.ts', 'await handle.close().catch(() => undefined); // the caller never gets the handle: do not leak it', ''),
    ('fix: fixable without /proc', 'server/tree.ts', 'if (!procUsable()) return false;', 'if (false) return false;'),
    ('fix: /proc answer not a real probe', 'server/tree.ts', 'return readlinkSync(`${proc}/${fd}`) === "/";', 'return true;'),
    ('fix: client keeps the notice when the walk was cut short', 'client/fix-permissions.tsx', 'if (answer.data.safe && answer.data.applied) {', 'if (answer.data.safe) {'),
    ('fix: client says fixed for a cut-short apply', 'client/fix-permissions.tsx', '{result.safe && result.applied ? (', '{result.safe ? ('),
    ('fix: notice shown by every banner', 'client/fix-permissions.tsx', 'current.owner === scope.owner && current.hostId === scope.hostId;', 'current.hostId === scope.hostId;'),
    ('fix: notice shown on another host', 'client/fix-permissions.tsx', 'current.owner === scope.owner && current.hostId === scope.hostId;', 'current.owner === scope.owner;'),
    ('fix: notice shown on another host', 'client/fix-permissions.tsx', 'current.owner === scope.owner && current.hostId === scope.hostId;', 'current.owner === scope.owner;'),
    ('fix: notice kept for another host', 'client/fix-permissions.tsx', 'if (live.hostId !== scope.hostId) setNotice(null);', 'if (false) setNotice(null);'),
    ('fix: notice kept after the next refresh', 'client/fix-permissions.tsx', 'else if (live.seenAt !== stamp) setNotice(null);', 'else if (false) setNotice(null);'),
    ('fix: notice kept after the banner goes away', 'client/fix-permissions.tsx', 'useEffect(() => () => { if (notice?.owner === scope.owner) setNotice(null); }, [scope.owner]);', ''),
    ('fix: notice not scoped to the banner that fixed', 'client/fix-permissions.tsx', '            ...scope, seenAt: null,', '            owner: "", hostId: scope.hostId, seenAt: null,'),
    ('fix: README drops the hard-link rule', 'README.md', 'regular files with more than one hard link (`multiple_links`', 'regular files (`multiple_links`'),
    ('fix: OVERVIEW drops the hard-link rule', 'OVERVIEW.md', 'never on a file with another hard link, and never when the daemon runs as root', "never on another user's entries"),
    ('fix: README drops the busy refusal', 'README.md', 'a further call is refused as busy', 'a further call is queued'),
    ('fix: fleet.findings.list skips the safety check', 'index.server.ts', 'guarded((config) => listFindings(config))', 'guarded((config) => listFindings(config), undefined, resolveUnchecked)'),
    ('fix: fleet.finding.get skips the safety check', 'index.server.ts', 'guarded(getFinding)', 'guarded(getFinding, undefined, resolveUnchecked)'),
    ('fix: fleet.readiness.get skips the safety check', 'index.server.ts', 'guarded((config) => readiness(config))', 'guarded((config) => readiness(config), undefined, resolveUnchecked)'),
    ('fix: fleet.health.get skips the safety check', 'index.server.ts', 'guarded((config) => health(config))', 'guarded((config) => health(config), undefined, resolveUnchecked)'),
    ('fix: fleet.run.status skips the safety check', 'index.server.ts', 'guarded(runStatus)', 'guarded(runStatus, undefined, resolveUnchecked)'),
    ('fix: fleet.finding.decide skips the safety check', 'index.server.ts', 'guarded(decide)', 'guarded(decide, undefined, resolveUnchecked)'),
    ('fix: fleet.managed.list skips the safety check', 'index.server.ts', 'listManaged(config), "allowManagedRuns")', 'listManaged(config), "allowManagedRuns", resolveUnchecked)'),
    ('fix: fleet.managed.start skips the safety check', 'index.server.ts', '"start", selectionId), "allowManagedRuns")', '"start", selectionId), "allowManagedRuns", resolveUnchecked)'),
    ('fix: fleet.managed.stop skips the safety check', 'index.server.ts', '"stop", runId), "allowManagedRuns")', '"stop", runId), "allowManagedRuns", resolveUnchecked)'),
    ('fix: fleet.managed.reconcile skips the safety check', 'index.server.ts', '"reconcile", runId), "allowManagedRuns")', '"reconcile", runId), "allowManagedRuns", resolveUnchecked)'),
    ('fix: fleet.managed.budget skips the safety check', 'index.server.ts', 'readBudget(config), "allowManagedRuns")', 'readBudget(config), "allowManagedRuns", resolveUnchecked)'),
    ('fix: fleet.managed.budget.set skips the safety check', 'index.server.ts', 'setBudget(config, input), "allowManagedRuns")', 'setBudget(config, input), "allowManagedRuns", resolveUnchecked)'),
    ("fix: README says the button is behind a setting", "README.md", "**The \"Fix permissions\" button is not behind a setting.**", "**The \"Fix permissions\" button is behind a setting.**"),
    ("fix: OVERVIEW drops the not-behind-a-setting statement", "OVERVIEW.md", "It is not behind a setting; any client with daemon.manage", "Any client with daemon.manage"),
    # --- paseo range is backed by a recorded load
    ("range: manifest upper bound widened to <0.24.0", "paseo-plugin.json", '">=0.17.0 <0.23.0"', '">=0.17.0 <0.24.0"'),
    ("range: manifest upper bound widened to <0.99.0", "paseo-plugin.json", '">=0.17.0 <0.23.0"', '">=0.17.0 <0.99.0"'),
    ("range: README 0.22.1 load record renamed", "README.md", "- 0.22.1 (2026-12-20,", "- 0.22.1b (2026-12-20,"),
    ("range: README 0.22.1 record loses Plugin ready", "README.md", "that was the whole failure. With it at `<0.23.0` the plugin loaded (`running`, `Loading plugin`, `Plugin ready`;", "that was the whole failure. With it at `<0.23.0` the plugin loaded (`running`, `Loading plugin`;"),
    ("range: README 0.22.3 load record renamed", "README.md", "- 0.22.3 (2026-12-22,", "- 0.22.3b (2026-12-22,"),
    ("range: README 0.22.3 record loses Plugin ready", "README.md", "the plugin loaded (`running`, `Loading plugin`, `Plugin ready`) with fixture data only.", "the plugin loaded (`running`, `Loading plugin`) with fixture data only."),
    ("range: README span says 0.22.x loaded broadly", "README.md", "of 0.22.x only 0.22.1 and 0.22.3 have been loaded", "of 0.22.x loaded"),
    ("range: README span drops 0.22.x", "README.md", "0.17.x to 0.22.x\n(`requirements.paseo", "0.17.x to 0.21.x\n(`requirements.paseo"),
    ("range: README states a different bound", "README.md", '(`requirements.paseo: ">=0.17.0 <0.23.0"`;', '(`requirements.paseo: ">=0.17.0 <0.24.0"`;'),
    ("range: README loses the 0.17.x load record (L10)", "README.md", "- 0.18.2 and 0.17.6 (2026-12-22,", "- 0.18.2 (2026-12-22,"),
    ("range: OVERVIEW span says 0.22", "OVERVIEW.md", "Requires Paseo 0.17.x to 0.22.x (of 0.22.x only 0.22.1 and 0.22.3 were loaded;", "Requires Paseo 0.17 to 0.22 (loaded on 0.22 (any);"),
    ("range: OVERVIEW says all 0.22.x loaded", "OVERVIEW.md", "of 0.22.x only 0.22.1 and 0.22.3 were loaded;", "of 0.22.x was loaded;"),
    ("range: ROADMAP says all 0.22.x loaded", "docs/ROADMAP.md", "of 0.22.x only 0.22.1 and 0.22.3 were loaded;", "of 0.22.x was loaded;"),
    ("range: ROADMAP states a different bound", "docs/ROADMAP.md", "It supports Paseo `>=0.17.0 <0.23.0` (", "It supports Paseo `>=0.17.0 <0.24.0` ("),
    # --- docs
    ("R2 OVERVIEW drops 'one dedicated unix user'", "OVERVIEW.md", "run as one dedicated unix user", "run as a dedicated daemon"),
    ("R2 README drops the decided marker", "README.md", "(decided 2026-12-04)", "(recommended)"),
    ("R2 README drops 'relay off'", "README.md", "with the Paseo relay off", "with any relay setting"),
    ("R2 OVERVIEW drops the tunnel rule", "OVERVIEW.md", "no tunnel exposures", "any tunnel exposures"),
    ("R2 OVERVIEW allows an everyday daemon", "OVERVIEW.md", "is not a supported place for a real Meute tree", "also works"),
    # --- promote (the third write)
    ("promote: setting not checked", "server/promote.ts", "if (config.allowPromote !== true) {", "if (false) {"),
    ("promote: gated by allowDecisions instead", "server/promote.ts", "if (config.allowPromote !== true) {", "if (config.allowDecisions !== true) {"),
    ("promote: setting always on in config", "server/config.ts", "...(values.allowPromote === true ? {", "...(true ? {"),
    ("promote: setting never on in config", "server/config.ts", "...(values.allowPromote === true ? {", "...(false ? {"),
    ("promote: list always offers", "server/fleet.ts", "promote: config.allowPromote === true", "promote: true"),
    ("promote: revision not compared", "server/promote.ts", " || before.finding.revision !== input.expectedRevision", ""),
    ("promote: state new not required", "server/promote.ts", 'before.finding.state !== "new" || ', ""),
    ("promote: -t allowed in argv", "server/runner.ts", 'argv: Object.freeze(["promote", "{id}", "-f", "{finding}"]),', 'argv: Object.freeze(["promote", "{id}", "-f", "{finding}", "-t", "x"]),'),
    ("promote: allowlist missing -f", "server/runner.ts", 'argv: Object.freeze(["promote", "{id}", "-f", "{finding}"]),', 'argv: Object.freeze(["promote", "{id}", "{finding}"]),'),
    ("promote: exit 1 with a ticket line read as nothing written", "server/promote.ts", "if (written) return result(", "if (false) return result("),
    ("promote: unknown exit 1 read as refused", "server/promote.ts", '    return result("indeterminate", INDETERMINATE);\n  } finally {', '    return result("refused", INDETERMINATE);\n  } finally {'),
    ("promote: lock refusal read as indeterminate", "server/promote.ts", '[/^meute: promote: a run holds the lock; try again shortly$/m, "retry",', '[/^meute: promote: a run holds the lock; try again shortly$/m, "indeterminate",'),
    ("promote: refusal pattern not anchored", "server/promote.ts", "[/^meute: promote: a run holds the lock;", "[/meute: promote: a run holds the lock;"),
    ("promote: ticket line not required on exit 0", "server/promote.ts", "if (!isTicketId(ticketId)) return result(\"indeterminate\", INDETERMINATE);\n      const after", "const after"),
    ("promote: no re-read after success", "server/promote.ts", 'const settled = after.ok && after.finding?.state === "actioned" && after.finding.revision !== input.expectedRevision;', "const settled = true;"),
    ("promote: unchanged revision accepted after success", "server/promote.ts", " && after.finding.revision !== input.expectedRevision;", ";"),
    ("promote: mutex removed", "server/promote.ts", "if (inFlight.has(input.id)) return", "if (false) return"),
    ("promote: mutex never released", "server/promote.ts", "    inFlight.delete(input.id);\n", ""),
    ("promote: stderr echoed", "server/promote.ts", "if (pattern.test(outcome.stderr)) return result(kind, message);", "if (pattern.test(outcome.stderr)) return result(kind, outcome.stderr);"),
    ("promote: crash or timeout reported as nothing written", "server/promote.ts", '(outcome.ran || ["timeout", "truncated", "exit_nonzero"].includes(outcome.code))', "(false)"),
    ("promote: ticket-id regex dropped", "shared/promote.ts", "const TICKET_ID_RE = /^[A-Z0-9]{1,16}-[0-9]{1,6}$/;", "const TICKET_ID_RE = /^[^]*$/;"),
    ("promote: revision shape not validated", "shared/promote.ts", "if (!isRevision(request.expectedRevision)) return", "if (false) return"),
    ("promote: indeterminate offers retry", "client/promote.tsx", 'result.outcome === "retry" ? <ActionButton', 'result.outcome !== "recorded" ? <ActionButton'),
    ("promote: panel ignores the setting", "client/promote.tsx", "!current || !state.data?.promote || !finding", "!current || !finding"),
    ("promote: panel offers decided findings", "client/promote.tsx", 'if (finding.state !== "new" || ', "if ("),
    ("promote: offered on old data", "client/promote.tsx", "if (!current || !state.data?.promote", "if (!state.data?.promote"),
    ("promote: live revision sent instead of the displayed one", "client/promote.tsx", "onPress={() => void submit(request, title)} />\n          <ActionButton theme={theme} label=\"Cancel\"", "onPress={() => void submit({ ...request, expectedRevision: finding?.revision ?? request.expectedRevision }, title)} />\n          <ActionButton theme={theme} label=\"Cancel\""),
    ("promote: double press sends twice", "client/promote.tsx", "if (busy.current) return;", ""),
    ("promote: lost reply offers a retry", "client/promote.tsx", 'outcome: "indeterminate", unpicked: false,\n        message: `${describeThrown', 'outcome: "retry", unpicked: false,\n        message: `${describeThrown'),
    ("promote: settings switch not saved", "client/settings-screen.tsx", "  allowPromote: values.allowPromote === true,\n", ""),
    ("promote: README drops the second-writer limit", "README.md", "- **Known limit: a second writer, narrower since Meute #120.**", "- **A second writer.**"),
    ("promote: README drops the no-retry statement", "README.md", '- **"Indeterminate" has no retry button**', '- **"Indeterminate" may be retried**'),
    ("promote: README says nothing is pushed no more", "README.md", "at the tested commit Meute pushes only for a repo set up for it in its manifest: `push: true`", "at the tested commit it pushes the branch"),
    ("promote: README drops the never-merges statement", "README.md", "as a draft pull request and never merges (`lib/manifest.py`", "as a draft pull request (`lib/manifest.py`"),
    ("promote: README drops the review condition", "README.md", "`push: true` and `review: true` on that `repos:` entry", "`push: true` on that `repos:` entry"),
    ("promote: README drops the publish token condition", "README.md", "and a publish token file: a regular file (not a symlink) at `~/.config/meute/publish-token` (or where `MEUTE_PUBLISH_TOKEN_FILE` points; `XDG_CONFIG_HOME` moves the default), owned by the user, with no group or other permission bits (for example mode 600), holding one line of 20 to 255 characters of letters, digits, `_` or `-`.", "."),
    ("promote: README drops the symlink refusal", "README.md", "a regular file (not a symlink) at", "a regular file at"),
    ("promote: README narrows the token mode to 600", "README.md", "with no group or other permission bits (for example mode 600)", "mode 600"),
    ("promote: README drops the token location", "README.md", "at `~/.config/meute/publish-token` (or where `MEUTE_PUBLISH_TOKEN_FILE` points; `XDG_CONFIG_HOME` moves the default), owned", "owned"),
    ("promote: README drops the owned-by-the-user rule", "README.md", ", owned by the user, with no group", ", with no group"),
    ("promote: README calls the push conditions a full checklist", "README.md", "These are necessary conditions, not a full checklist.", "These are all the conditions."),
    ("promote: README drops the tier-3 build task condition", "README.md", "a tier-3 build task wired for the repo (the `review: true` marker is attached only to a task with `requires_specced_ticket` on a tier that writes code), ", ""),
    ("promote: README drops the other-engine condition", "README.md", "a reviewing engine that works (the review runs on the other engine, claude or codex), ", ""),
    ("promote: README drops the base commit condition", "README.md", "a recorded base commit that exists in the repository, ", ""),
    ("promote: README drops the branch prefix condition", "README.md", "a branch under the `meute/` prefix (`policy.branch_prefix`, `meute` by default), and ", "and "),
    ("promote: README drops the in-flight cap condition", "README.md", "room under the tier-3 in-flight cap (`policy.tier3_max_in_flight`, 3 by default). ", "nothing else. "),
    ("promote: WHY.md miscounts the switches", "WHY.md", "There are three separate switches, each\n  off by default", "There are two separate switches, each\n  off by default"),
    ("promote: WHY.md says the plugin never promotes", "WHY.md", "promotes and starts nothing, and each of those needs its own switch.", "promotes and starts nothing, and it never promotes anything."),
    ("promote: WHY.md drops the switchless Fix permissions", "WHY.md", "The one\n  action with no switch is Fix permissions", "Every\n  action has a switch, including Fix permissions"),
    ("promote: README says the plugin may push", "README.md", "The plugin itself never pushes; Meute can, per repo.", "The plugin pushes."),
    ("promote: README says a repeat promote still duplicates", "README.md", "so a repeat writes nothing.", "so a repeat makes a second ticket."),
    ("promote: README says the second-writer gap is unchanged", "README.md", "a second writer, narrower since Meute #120.", "a second writer."),
    ("promote: confirmation drops the push condition", "client/promote.tsx", "Meute pushes only for a repo set up for it in its manifest (push, review, a publish token), after its own review approves the reviewed commit", "Nothing is pushed"),
    ("promote: confirmation says push is enough", "client/promote.tsx", "(push, review, a publish token), after its own review approves the reviewed commit", "(push)"),
    ("promote: confirmation drops never merges", "client/promote.tsx", "it never merges. Otherwise", "Otherwise"),
    ("promote: success message says nothing is pushed", "server/promote.ts", "Meute pushes only for a repo set up for that in its manifest, after its review approves, and never merges.", "Nothing is pushed."),
    ("promote: settings hint drops the push condition", "client/settings-screen.tsx", "only for a repo set up for it in its manifest (push, review, a publish token), after its review approves", "never"),
    ("promote: settings hint drops never merges", "client/settings-screen.tsx", "as a draft pull request; it never merges. There is no undo.", "as a draft pull request. There is no undo."),
    ("promote: README claims it shows the result", "README.md", "shows nothing about what happens to a ticket later", "shows the result of a ticket later"),
    ("promote: README drops the default_branch condition", "README.md", "a usable `default_branch` (the pull request's base), ", ""),
    ("promote: README drops the tiers.tier3-review condition", "README.md", "a `tiers.tier3-review` section in the manifest (without it the manifest is refused when a repo sets `review: true`), and ", "and "),
    ("promote: README drops the token format", "README.md", "holding one line of 20 to 255 characters of letters, digits, `_` or `-`.", "holding one line."),
    ("promote: README says the plugin does not show the result again", "README.md", "The plugin does not run that\ndraft or start it; the [Results](#results-read-only) view only reads what Meute records about it (populated results verified on fixtures only).", "The plugin does not run that\ndraft, start it, or show its result."),
    ("promote: README drops the Results view's fixtures-only note in the promote section", "README.md", "view only reads what Meute records about it (populated results verified on fixtures only).", "view only reads what Meute records about it."),
    ("promote: README claims the concurrent second writer was exercised", "README.md", "a concurrent second writer was not exercised, only", "a concurrent second writer was exercised, and"),
    ("promote: README's later item contradicts the Results view again", "README.md", "The Promote screen shows nothing about what happens to a ticket later", "The plugin shows nothing about what happens to a ticket later"),
    ("promote: WHY.md says scratch branches and drafts are not shown", "WHY.md", "The plugin does not show the scratch branch's files or the draft's diff.", "Scratch branches and drafts are not shown."),
    ("promote: WHY.md says the plugin does not show a promoted ticket's fate", "WHY.md", "The Promote\n  screen does not show what becomes of the ticket afterwards (a draft branch, a review, a pull request); the Results view shows what Meute records about it,\n  with populated results tested against fixtures only.", "The plugin\n  does not show what becomes of a promoted ticket (a draft branch, a review, a pull request)."),
    ("promote: WHY.md drops the fixtures-only note on Results", "WHY.md", "populated results were tested against fixtures only, and the view needs a Meute from `ec8a523`.", "it needs a Meute from `ec8a523`."),
    ("pin: INSTALL.md checks out another commit", "INSTALL.md", "git checkout ec8a523599871fd53e1c4d4fc26195311bdb7442", "git checkout baf73a6b616a386516c9ad326f1437abc6a22d61"),
    ("pin: OVERVIEW.md says it was tested against another commit", "OVERVIEW.md", "tested against Meute `ec8a523`, and Linux", "tested against Meute `baf73a6`, and Linux"),
    ("pin: ROADMAP.md says it is tested against another commit", "docs/ROADMAP.md", "is tested against Meute `ec8a523` (the pin moved", "is tested against Meute `baf73a6` (the pin moved"),
    ("ci: guardedRealMeute registers no failing test in CI", "tests/helpers.ts", "if (problem !== undefined) register(", "if (false as boolean) register("),
    ("ci: guardedRealMeute ignores a checkout without the feature", "tests/helpers.ts", "(existsSync(join(found.source, feature.file)) && readFileSync(join(found.source, feature.file), \"utf8\").includes(feature.text))", "true"),
    ("ci: promote suite skips silently again", "tests/promote.test.ts", "const real = guardedRealMeute(\"promote\", {", "const real = (await import(\"./helpers\")).realMeuteSource(); void ({"),
    ("ci: decide suite skips silently again", "tests/decide.test.ts", 'const real = guardedRealMeute("decide");', "const real = (await import(\"./helpers\")).realMeuteSource();"),
    ("ci: code-tree suite skips silently again", "tests/code-tree.test.ts", 'const real = guardedRealMeute("code-tree");', "const real = (await import(\"./helpers\")).realMeuteSource();"),
    ("ci: health-signal suite skips silently again", "tests/health-signal.test.ts", 'const real = guardedRealMeute("health-signal");', "const real = (await import(\"./helpers\")).realMeuteSource();"),
    ("ci: readonly-proof suite skips silently again", "tests/readonly-proof.test.ts", 'const real = guardedRealMeute("readonly-proof");', "const real = (await import(\"./helpers\")).realMeuteSource();"),
    ("ci: numbering-diff suite is unguarded again", "tests/numbering-diff.test.ts", 'guardedRealMeute("numbering-diff");', ""),
    ("ci: docs citation check skips silently again", "tests/docs.test.ts", 'const real = guardedRealMeute("docs");', 'const real = { skip: "x" } as { skip: string };'),
    ("pin: ci.yml names another commit than load-test.sh", ".github/workflows/ci.yml", "MEUTE_SHA: ec8a523599871fd53e1c4d4fc26195311bdb7442", "MEUTE_SHA: baf73a6b616a386516c9ad326f1437abc6a22d61"),
    ("pin: mutation.yml names another commit than load-test.sh", ".github/workflows/mutation.yml", "MEUTE_SHA: ec8a523599871fd53e1c4d4fc26195311bdb7442", "MEUTE_SHA: baf73a6b616a386516c9ad326f1437abc6a22d61"),
    ("pin: load-test.sh names another commit than ci.yml", "scripts/load-test.sh", "MEUTE_SHA=ec8a523599871fd53e1c4d4fc26195311bdb7442", "MEUTE_SHA=baf73a6b616a386516c9ad326f1437abc6a22d61"),
    ("pin: README names another tested commit", "README.md", "Tested against Meute commit `ec8a523`", "Tested against Meute commit `baf73a6`"),
    ("ci: guardedRealMeute treats a missing feature file as present", "tests/helpers.ts", "(existsSync(join(found.source, feature.file)) && readFileSync(", "(!existsSync(join(found.source, feature.file)) || readFileSync("),
    ("ci: a skipped real-Meute suite no longer fails in CI", "tests/helpers.ts", 'if (env["CI"] !== "true" || !("skip" in found)) return undefined;', 'if (!("skip" in found)) return undefined;\n  return undefined;'),
    # --- reading and logging limits
    ("parsing: lock pid not required to be digits", "server/parsers.ts", "const PID_RE = /^[0-9]{1,10}$/;", "const PID_RE = /^.*$/;"),
    ("parsing: lock pid 0, 1 or negative probed", "server/parsers.ts", " && pid > 1;", ";"),
    ("parsing: lock-info not anchored", "server/parsers.ts", "const LOCK_LINE = /^pid=", "const LOCK_LINE = /pid="),
    ("parsing: log field keeps a CR", "server/parsers.ts", "clean(oneLine(part.slice(at + 1)), 200)", "clean(part.slice(at + 1), 200)"),
    ("parsing: log time keeps a CR", "server/parsers.ts", 'clean(oneLine(parts[0] ?? ""), 64)', 'clean(parts[0] ?? "", 64)'),
    ("parsing: invisible format characters kept", "shared/validate.ts", '.replace(INVISIBLE_RE, "$1")', ""),
    ("parsing: subdivision flags broken", "shared/validate.ts", '.replace(INVISIBLE_RE, "$1")', '.replace(INVISIBLE_RE, "")'),
    ("parsing: unreadable queue entry not counted", "server/parsers.ts", "if (!isQueueEntry(entry)) unreadable += 1;", "if (!isQueueEntry(entry)) continue;"),
    ("parsing: queue entry task not checked", "server/parsers.ts", ' && (task === undefined || typeof task === "string");', ";"),
    ("parsing: queue names not bounded", "server/parsers.ts", "else if (names.length < MAX_QUEUE_NAMES) {", "else {"),
    ("parsing: unreadable queue entries not shown", "client/viewmodel.ts", "const note = unreadable > 0 ?", "const note = false ?"),
    ("log: message logged", "server/log-error.ts", "      name,\n", "      name,\n      error.message,\n"),
    ("log: frames read from inside the message", "server/log-error.ts", 'return rest.startsWith("\\n    at ") ? rest.slice(1).split("\\n") : [];', 'return rest.split("\\n").slice(1);'),
    ("log: message need not end the header line", "server/log-error.ts", ' || stack.slice(0, at).includes("\\n")', ""),
    ("log: frames taken when the message is not found", "server/log-error.ts", "if (at === -1 || ", 'if (at === -1) return stack.split("\\n");\n  if ('),
    ("log: frame text copied", "server/log-error.ts", 'return KNOWN_FUNCTIONS.has(bare) ? bare : "?";', "return fn;"),
    ("log: renumbered bundle name not matched", "server/log-error.ts", '.replace(/\\d+$/, "")', ""),
    ("log: any code logged", "server/log-error.ts", " && CODE_RE.test(code)", ""),
    ("log: any name logged", "server/log-error.ts", 'NAME_RE.test(error.name) ? error.name : "Error"', "error.name"),
    ("log: hostile getter throws", "server/log-error.ts", 'return "unknown"; // a hostile', 'throw new Error(); // a hostile'),
    ("log: handler logs the name only", "index.server.ts", "describeError(error));", 'error instanceof Error ? error.name : "unknown");'),
    # --- results (read-only: bounded, row by row, never green without a PR, never a link)
    ("results: argv gains a parameter", "server/runner.ts", 'argv: Object.freeze(["results", "--json", "--limit", "200"]),', 'argv: Object.freeze(["results", "--json", "--limit", "200", "--root", "/tmp"]),'),
    ("results: limit raised past Meute's maximum", "server/runner.ts", 'argv: Object.freeze(["results", "--json", "--limit", "200"]),', 'argv: Object.freeze(["results", "--json", "--limit", "2000"]),'),
    ("results: nonzero exit accepted", "server/runner.ts", '    argv: Object.freeze(["results", "--json", "--limit", "200"]),\n    slots: Object.freeze({}),\n    okExitCodes: Object.freeze([0]),', '    argv: Object.freeze(["results", "--json", "--limit", "200"]),\n    slots: Object.freeze({}),\n    okExitCodes: Object.freeze([0, 1]),'),
    ("results: gated by the managed-runs setting", "index.server.ts", "guarded((config) => listResults(config)));", 'guarded((config) => listResults(config), "allowManagedRuns"));'),
    ("results: schema version not checked", "server/parsers.ts", "if (doc.data.schema !== RESULTS_SCHEMA) return", "if (false) return"),
    ("results: row count not bounded", "server/parsers.ts", "results: z.array(z.unknown()).max(MAX_RESULTS),", "results: z.array(z.unknown()),"),
    ("results: contract row count not bounded", "shared/contracts.ts", "results: z.array(ResultSchema).max(MAX_RESULTS),", "results: z.array(ResultSchema),"),
    ("results: Meute's maximum changed", "shared/results.ts", "export const MAX_RESULTS = 200;", "export const MAX_RESULTS = 2000;"),
    ("results: unreadable row not counted", "server/parsers.ts", "|| (row.data.prUrl === null && row.data.checks !== \"none\")) unreadable += 1;", "|| (row.data.prUrl === null && row.data.checks !== \"none\")) undefined;"),
    ("results: unreadable row kept as nothing", "server/parsers.ts", "    else rows.push(row.data);\n", "    else rows.push(row.data);\n    if (row?.success !== true) rows.push(ResultSchema.parse({}));\n"),
    ("results: green without a PR accepted", "server/parsers.ts", "|| (row.data.prUrl === null && row.data.checks !== \"none\")) unreadable += 1;", ") unreadable += 1;"),
    ("results: green without a PR shown", "client/results-model.ts", 'const checks = prUrl === null || row.checks === "none"', 'const checks = row.checks === "none"'),
    ("results: any https PR accepted", "shared/results.ts", "const PULL_RE = /^https:\\/\\/github\\.com", "const PULL_RE = /^https?:\\/\\/[^/]*github\\.com"),
    ("results: PR pattern not anchored at the end", "shared/results.ts", "\\/pull\\/[1-9][0-9]{0,9}$/;", "\\/pull\\/[1-9][0-9]{0,9}/;"),
    ("results: PR pattern allows a query", "shared/results.ts", "\\/pull\\/[1-9][0-9]{0,9}$/;", "\\/pull\\/[1-9][0-9]{0,9}(\\?.*)?$/;"),
    ("results: PR length not bounded", "shared/results.ts", "value.length <= 200 && PULL_RE.test(value)", "PULL_RE.test(value)"),
    ("results: screen renders a PR it did not check", "client/results-model.ts", "const prUrl = isGithubPullUrl(row.prUrl) ? row.prUrl : null;", "const prUrl = row.prUrl;"),
    ("results: PR not selectable text", "client/results.tsx", "<Text selectable style", "<Text style"),
    ("results: head regex accepts upper case", "shared/results.ts", "const HEAD_RE = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;", "const HEAD_RE = /^(?:[0-9a-fA-F]{40}|[0-9a-fA-F]{64})$/;"),
    ("results: head regex not anchored", "shared/results.ts", "const HEAD_RE = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;", "const HEAD_RE = /(?:[0-9a-f]{40}|[0-9a-f]{64})/;"),
    ("results: head shown in full", "shared/results.ts", "head.slice(0, 12)", "head"),
    ("results: text not sanitized", "server/parsers.ts", "typeof value === \"string\" ? redactPaths(clean(value, RESULT_TEXT_MAX - 1), knownPaths) : undefined;", "typeof value === \"string\" ? value.slice(0, RESULT_TEXT_MAX) : undefined;"),
    ("results: host paths not redacted", "server/parsers.ts", "typeof value === \"string\" ? redactPaths(clean(value, RESULT_TEXT_MAX - 1), knownPaths) : undefined;", "typeof value === \"string\" ? clean(value, RESULT_TEXT_MAX - 1) : undefined;"),
    ("results: null reported as empty text", "server/parsers.ts", "value === null ? null : typeof value", "value === null ? \"\" : typeof value"),
    ("results: missing field defaulted", "server/parsers.ts", "|| !RAW_FIELDS.every((field) => Object.hasOwn(item, field)) ? undefined", "? undefined"),
    ("results: unknown verdict passed through", "shared/contracts.ts", "verdict: z.enum(RESULT_VERDICTS).nullable(),", "verdict: z.string().nullable(),"),
    ("results: unknown checks value passed through", "shared/contracts.ts", "checks: z.enum(RESULT_CHECKS),", "checks: z.string(),"),
    ("results: old Meute reads as a plain failure", "server/fleet.ts", 'if (outcome.code === "exit_nonzero") {', "if (false) {"),
    ("results: snapshot note not shown", "client/results.tsx", "      <Text style={muted}>{CHECKS_SNAPSHOT_NOTE}</Text>\n", ""),
    ("results: snapshot label dropped from the value", "client/results-model.ts", "`${row.checks} (snapshot, not live)`", "row.checks"),
    ("results: empty state hides unreadable rows", "client/results.tsx", 'data.unreadable > 0 ? "No ticket could be read." : EMPTY_RESULTS', "EMPTY_RESULTS"),
    ("results: unreadable warning dropped", "client/results.tsx", "{data && data.unreadable > 0 ? (", "{false ? ("),
    ("results: truncation warning dropped", "client/results.tsx", "{data?.truncated ? (", "{false ? ("),
    ("results: freshness banner dropped", "client/results.tsx", "      <FreshnessBanner theme={theme} state={state} now={now} baseMs={RESULTS_POLL_MS} onFixed={refresh} />\n", ""),
    ("results: stale answer keeps its colours", "client/results.tsx", "const view = resultView(row, stale);", "const view = resultView(row, false);"),
    ("results: polls once, never again", "client/results.tsx", "usePolled(call, {}, RESULTS_POLL_MS)", "usePolled(call, {}, null)"),
    ("results: not-yet-reviewed verdict reads as bare not reported", "client/results-model.ts", 'row.stage === "review" || row.stage === "review-2" ?', "false ?"),
    ("results: failed first call reads as empty", "client/results.tsx", 'state.error ? "The results are unavailable." : "No data"', '"No runs have reached review yet."'),
    ("results: README says checks are live", "README.md", "- **The checks value is a snapshot, not live CI.**", "- **The checks value is live.**"),
    ("results: README says an older Meute answers unknown command", "README.md", "with an older Meute the command exits non-zero, and the\nscreen shows the runner's failure message followed by", "an older Meute answers \"unknown command\" and the\nscreen says so, followed by"),
    ("results: README claims populated live results were verified", "README.md", "A populated live result, including its reviewed commit and draft PR, remains unverified.", "A populated live result, including its reviewed commit and draft PR, was verified."),
    ("results: OVERVIEW adds a broad live verification claim", "OVERVIEW.md", "and a live fleet showed the empty state", "and a live fleet showed the empty state. Results were tested against a live fleet."),
    ("results: README says the PR is a link", "README.md", "**not a tappable link**", "**a tappable link**"),
    ("results: README drops the fixture caveat", "README.md", "- **What was tested, and what was not.** Tested against fixtures of Meute `ec8a523`:", "- **What was tested, and what was not.** Tested against Meute `ec8a523`:"),
    ("results: README drops the Meute version", "README.md", "(Meute from `ec8a523`, which includes Meute #125)", "(any Meute)"),
    ("results: changelog claims a live fleet", "CHANGELOG.md", "**Not\n  tested against a live fleet** and not run in a real Paseo.", "**Tested\n  against a live fleet**."),
]


def run(mutant):
    name, rel, old, new = mutant
    work = tempfile.mkdtemp(prefix="fleet-mut-")
    try:
        for entry in os.listdir(REPO):
            if entry in ("node_modules", ".git", ".test-tmp", ".worktrees", "mutation-result.json"):
                continue
            src = os.path.join(REPO, entry)
            (shutil.copytree if os.path.isdir(src) else shutil.copy2)(src, os.path.join(work, entry))
        # The code under test refuses group- or other-writable trees, and copies keep the checkout's
        # modes: clear those bits so a umask 0002 clone does not fail every run.
        for top, dirs, files in os.walk(work):
            for path in [top] + [os.path.join(top, n) for n in dirs + files]:
                if not os.path.islink(path):
                    os.chmod(path, os.stat(path).st_mode & ~0o022)
        os.symlink(os.path.join(REPO, "node_modules"), os.path.join(work, "node_modules"))
        path = os.path.join(work, rel)
        text = open(path, encoding="utf8").read()
        if old not in text:
            return name, "BAD-MUTANT (pattern not found)", 0
        open(path, "w", encoding="utf8").write(text.replace(old, new, 1))
        # A private test TMPDIR per mutant (its chain must be owned by this user, see vitest.config.ts),
        # so a mutant run never shares sandboxes or private HOMEs with another suite run.
        mut_base = os.path.join(os.environ.get("FLEET_TEST_TMPDIR") or os.path.join(REPO, ".test-tmp"), "mut")
        os.makedirs(mut_base, mode=0o700, exist_ok=True)
        test_tmp = tempfile.mkdtemp(prefix="run-", dir=mut_base)
        # A mutant may hand the daemon HOME to the child, and tests then change the child HOME: give
        # the suite a throwaway HOME so that can never touch the real one. It sits OUTSIDE the test
        # root, so a mutant that drops the HOME override from vitest.config.ts is refused by globalSetup.
        fake_home = tempfile.mkdtemp(prefix="home-", dir=mut_base)
        try:
            result = subprocess.run(
                ["node", "node_modules/vitest/vitest.mjs", "run", "--testTimeout=20000",
                 "--reporter=./scripts/mutation-reporter.mjs"],
                cwd=work, capture_output=True, text=True, timeout=900,
                env=dict(os.environ, FLEET_TEST_TMPDIR=test_tmp, HOME=fake_home, NO_COLOR="1"),
            )
        except subprocess.TimeoutExpired:
            return name, "INCONCLUSIVE (suite timed out)", 0
        except OSError as error:
            return name, f"INCONCLUSIVE (could not launch suite: {error})", 0
        finally:
            shutil.rmtree(test_tmp, ignore_errors=True)
            shutil.rmtree(fake_home, ignore_errors=True)
        if result.returncode not in (0, 1):
            return name, f"INCONCLUSIVE (Vitest exited with status {result.returncode})", 0
        try:
            with open(os.path.join(work, "mutation-result.json"), encoding="utf8") as report_file:
                report = json.load(report_file)
        except (OSError, ValueError):
            return name, "INCONCLUSIVE (no valid Vitest report)", 0
        refusal = f"HOME is not a test HOME under the test root: {fake_home}"
        if (name == HOME_REFUSAL_MUTANT and result.returncode == 1 and report["reason"] == "failed"
                and report["moduleCount"] == 0 and report["unhandledErrorMessages"] == [refusal]
                # An error raised after the report was written shows only on stderr.
                and not result.stderr.strip()):
            return name, "KILLED", "globalSetup refused HOME"
        if report["unhandledErrorCount"]:
            return name, "INCONCLUSIVE (unhandled Vitest errors)", 0
        if report["incomplete"] or report["reason"] == "interrupted":
            return name, "INCONCLUSIVE (suite did not complete)", 0
        failed = report["failedTests"]
        if name == BASELINE and failed:  # why, or a failure seen once in CI cannot be explained afterwards
            print("\n".join(report["failureMessages"])[:8000], file=sys.stderr, flush=True)
        if result.returncode == 1 and report["reason"] == "failed" and failed:
            return name, "KILLED", len(failed), failed[:2]
        if result.returncode == 0 and report["reason"] == "passed" and not failed:
            return name, "SURVIVED", 0
        return name, "INCONCLUSIVE (no consistent test verdict)", 0
    finally:
        shutil.rmtree(work, ignore_errors=True)


if __name__ == "__main__":
    if "--list" in sys.argv:
        for m in MUTANTS:
            print(m[0])
        sys.exit(0)
    only = sys.argv[sys.argv.index("--only") + 1] if "--only" in sys.argv else ""
    selected = [m for m in MUTANTS if only in m[0] or only in m[1]]
    if "--shard" in sys.argv:
        try:
            shard_i, shard_n = (int(x) for x in sys.argv[sys.argv.index("--shard") + 1].split("/"))
            assert 1 <= shard_i <= shard_n
        except (IndexError, ValueError, AssertionError):
            sys.exit("--shard needs i/n with 1 <= i <= n")
        selected = selected[shard_i - 1::shard_n]
    if not selected:
        sys.exit(f"no mutant name or file contains {only!r}")
    os.umask(0o022)
    baseline = run((BASELINE, "README.md", "", ""))
    if baseline[1] != "SURVIVED":
        print(" | ".join(str(x) for x in baseline))
        print("The unmutated suite fails, so no mutant verdict would mean anything. Check `npm test`; if socket "
              "paths are too long, set FLEET_TEST_TMPDIR to a short directory.", file=sys.stderr)
        sys.exit(2)
    print("baseline (unmutated) passes", flush=True)
    killed = 0
    for mutant in selected:
        outcome = run(mutant)
        print(" | ".join(str(x) for x in outcome), flush=True)
        if outcome[1] == "KILLED":
            killed += 1
    print(f"{killed}/{len(selected)} mutants killed")
    sys.exit(0 if killed == len(selected) else 1)
