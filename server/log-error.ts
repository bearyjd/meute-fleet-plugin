// What the server log may say about an unexpected error: its name, its code and the function names of its
// stack. Never the message, a path or any other text: those can hold host paths, tokens or report content.
// Every part is matched against a narrow shape and dropped when it does not fit.

const NAME_RE = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;
const CODE_RE = /^[A-Z][A-Z0-9_]{0,63}$/;
// "    at [async] [new] fn [as alias] (location:line:column)". The function name has no slash, space or dash, so
// no path fits; the location is matched only to be thrown away. Frames with no function name are skipped.
const FRAME_RE = /^ {4}at (?:async )?(?:new )?([A-Za-z_$<][A-Za-z0-9_$.<>]{0,79})(?: \[as [^\]]*\])? \(.*?(?::(\d{1,7}):\d{1,7})?\)$/;
const MAX_FRAMES = 8;

/** The stack's lines after its message. If the message cannot be located, nothing is taken from the stack. */
function frameLines(error: Error): string[] {
  const { stack, message, name } = error;
  if (typeof stack !== "string" || typeof message !== "string") return [];
  if (message === "") {
    const [header, ...rest] = stack.split("\n");
    return header === name || header === `${name}: ` ? rest : [];
  }
  const at = stack.indexOf(message);
  return at === -1 ? [] : stack.slice(at + message.length).split("\n").slice(1);
}

export function describeError(error: unknown): string {
  try {
    if (!(error instanceof Error)) return "unknown";
    const name = NAME_RE.test(error.name) ? error.name : "Error";
    const { code } = error as NodeJS.ErrnoException;
    const frames: string[] = [];
    for (const line of frameLines(error)) {
      const [, fn, row] = FRAME_RE.exec(line) ?? [];
      if (fn !== undefined) frames.push(row === undefined ? fn : `${fn}:${row}`);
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
