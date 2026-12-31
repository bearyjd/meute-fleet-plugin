// What the server log may say about an unexpected error: its name, its code, and for its stack the names of this
// plugin's own functions with line numbers. Never the message or a path: those can hold host paths, tokens or report
// content. The stack is a string that starts with the message, and a message changed after the stack was captured
// can pass its own lines off as frames. So no text is copied from a frame: a function is named only from the list
// below, and every other one is "?".

const NAME_RE = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;
const CODE_RE = /^[A-Z][A-Z0-9_]{0,63}$/;
// "    at [async] [new] fn [as alias] (location:line:column)". Only the line number of the location is used.
// Frames with no function name are skipped.
const FRAME_RE = /^ {4}at (?:async )?(?:new )?([A-Za-z_$<][A-Za-z0-9_$.<>]{0,79})(?: \[as [^\]]*\])? \(.*?(?::(\d{1,7}):\d{1,7})?\)$/;
const MAX_FRAMES = 8;
// Every function declared in index.server.ts, server/ and shared/; tests/log-error.test.ts keeps it that way.
export const KNOWN_FUNCTIONS: ReadonlySet<string> = new Set(`
api bad buildArgv buildEnv ceiling change checkAncestors checkCodeTree checkExecutable checkRunnerPath
checkRuntimeDir clean collect connection connects consider contribute currentUser daemonUid decide decisionProblem
describeError disabled discard done effectiveGraceMs effectiveMaxOutputBytes effectiveTimeoutMs envelope
escapeRegExp execute extractFindingExcerpt fail failed failure findingLocation finish fixPermissions fixableByOwner frameLines
fromFs fromResult fromRun fsFail getFinding guarded health isDismissReason isFindingNumber isGithubPullUrl isHeadSha
isLive isNote isPrRef isPrUrl isPrivateEmptyDir isQueueEntry isReportId isRequestKey isRevision isSafeAbsolutePath isSafeName
isSafePathList isTicketId killGroup knownList knownName knownPaths late later list listFindings listManaged listResults look
managedSocket named now octal oneLine openContained openEntry openError optionalPath outside parseDecision
parseFindingId parseFindings parseHealth parseJson parseLockInfo parseLogLine parsePlanQueue parseReadiness
parseResults parsed part positive prepareEnv privateHome probePid probeProc procProbe procUsable procWorks promote
promoteProblem pyStrip readBudget readLockInfo readManagedConnection readPlanQueue readRegular readReportFile
readRow readText readiness reason redactKnownPaths redactLocation redactPaths refusal refuse releaseHome removePrivateHomes resolveConfig
resolveUnchecked result run runAllowlisted runFix runStatus safetyFields sanitizeText savedForm scan setBudget
setProcProbeForTests settle shortHead shown stampOf stop success tailLog takeHome text textProblem timeout unavailable unsafe
unsure verifiedOrNew viaFd writeManaged
everyText filterRepos fitScope githubName limitText pick projectScope readRepo readScope reviewRepo runsNeeded
scopeRequest setScope wanted
actOnRoadmap cleaned isItemId isItemList isItemRev isSpec isTitle ok parse plain readRoadmap roadmap
getReport reportBody reportPages
isBlank parsePlanMarks readPlanMarks
`.trim().split(/\s+/));

// The daemon runs one bundle, where a repeated name gets a number ("viaFd2"), and a frame may say "Object.fn".
function knownName(fn: string): string {
  const bare = fn.slice(fn.lastIndexOf(".") + 1).replace(/\d+$/, "");
  return KNOWN_FUNCTIONS.has(bare) ? bare : "?";
}

/** The stack's lines after its message. Taken only when the message ends the header and frames follow at once. */
function frameLines(error: Error): string[] {
  const { stack, message, name } = error;
  if (typeof stack !== "string" || typeof message !== "string") return [];
  const header = message === "" ? name : message;
  const at = stack.indexOf(header);
  if (at === -1 || stack.slice(0, at).includes("\n")) return [];
  let rest = stack.slice(at + header.length);
  if (message === "" && rest.startsWith(": ")) rest = rest.slice(2);
  return rest.startsWith("\n    at ") ? rest.slice(1).split("\n") : [];
}

export function describeError(error: unknown): string {
  try {
    if (!(error instanceof Error)) return "unknown";
    const name = NAME_RE.test(error.name) ? error.name : "Error";
    const { code } = error as NodeJS.ErrnoException;
    const frames: string[] = [];
    for (const line of frameLines(error)) {
      const [, fn, row] = FRAME_RE.exec(line) ?? [];
      if (fn !== undefined) frames.push(row === undefined ? knownName(fn) : `${knownName(fn)}:${row}`);
      if (frames.length === MAX_FRAMES) break;
    }
    return [
      name,
      ...(typeof code === "string" && CODE_RE.test(code) ? [`code=${code}`] : []),
      ...(frames.length > 0 ? [`at ${frames.join(" < ")}`] : []),
    ].join(" ");
  } catch {
    return "unknown"; // a hostile getter must not turn a logged failure into a thrown one
  }
}
