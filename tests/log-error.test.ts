// The server log: enough to find a failure, never a message, path, token or report text.
import { readFileSync, readdirSync } from "node:fs";
import { readFile } from "node:fs/promises";
import ts from "typescript";
import { describe, expect, it, vi } from "vitest";
import contribute from "../index.server";
import { describeError, KNOWN_FUNCTIONS } from "../server/log-error";

const SECRET = "ghp_0123456789abcdefSECRET";

function readRegular(message: string): never {
  throw new TypeError(message);
}
const thrown = (run: () => unknown): Error => {
  try {
    run();
  } catch (error) {
    return error as Error;
  }
  throw new Error("did not throw");
};

describe("describeError", () => {
  it("names the error and the functions on its stack, with no path", () => {
    const line = describeError(thrown(() => readRegular(`cannot read /home/op/${SECRET}`)));
    expect(line).toMatch(/^TypeError at readRegular:\d+/);
    expect(line).not.toContain("/");
    expect(line).not.toContain(SECRET);
  });

  it("keeps an errno code and drops the path the system put in the message", async () => {
    const error = await readFile(`/nonexistent/${SECRET}`).then(() => null, (e: unknown) => e);
    const line = describeError(error);
    expect(line).toMatch(/^Error code=ENOENT/);
    expect(line).not.toMatch(/nonexistent|SECRET|\//);
  });

  it("takes no frame from a message shaped like a stack", () => {
    const message = `boom\n    at ${SECRET} (/home/op/x:1:1)`;
    const line = describeError(thrown(() => readRegular(message)));
    expect(line).toMatch(/readRegular/);
    expect(line).not.toContain("SECRET");
  });

  it("takes nothing from the stack when the message was changed or emptied after the fact", () => {
    const original = `first line\n    at ${SECRET} (x:4242:1)\nend`;
    // replaced, emptied, cut inside its first line, and two parts from the middle of it
    for (const later of ["replaced", "", "first li", "r", "st"]) {
      const error = thrown(() => readRegular(original));
      void error.stack;
      error.message = later;
      expect(describeError(error)).toBe("TypeError");
    }
    const tail = thrown(() => readRegular(`head\ntail\n    at x (x:4242:1)`));
    void tail.stack;
    tail.message = "tail";
    expect(describeError(tail)).toBe("TypeError");
  });

  it("copies no text from a frame, even when a shortened message passes its own lines off as frames", () => {
    for (const later of ["first line", ""]) {
      const error = thrown(() => readRegular(`first line\n    at ${SECRET} (x:1:1)\n    at Object.${SECRET}2 (x:2:1)`));
      void error.stack;
      error.message = later;
      expect(describeError(error)).not.toContain("SECRET");
    }
  });

  it("names a function the bundle renumbered or qualified, and no other", () => {
    const error = new Error("m");
    error.stack = "Error: m\n    at async Object.viaFd2 (/b:7:1)\n    at stranger (/b:8:1)";
    expect(describeError(error)).toBe("Error at viaFd:7 < ?:8");
  });

  it("lists exactly the functions the server code declares", () => {
    const root = new URL("..", import.meta.url);
    const files = ["index.server.ts", ...["server", "shared"].flatMap((dir) =>
      readdirSync(new URL(dir, root)).filter((file) => file.endsWith(".ts")).map((file) => `${dir}/${file}`))];
    const declared = new Set<string>();
    const isFunction = (node: ts.Node) => ts.isArrowFunction(node) || ts.isFunctionExpression(node);
    for (const file of files) {
      const walk = (node: ts.Node): void => {
        if ((ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node)) && node.name) declared.add(node.name.getText());
        if (ts.isVariableDeclaration(node) && node.initializer && isFunction(node.initializer)) declared.add(node.name.getText());
        ts.forEachChild(node, walk);
      };
      walk(ts.createSourceFile(file, readFileSync(new URL(file, root), "utf8"), ts.ScriptTarget.Latest, true));
    }
    expect([...KNOWN_FUNCTIONS].sort()).toEqual([...declared].sort());
  });

  it("still names frames of an error with no message", () => {
    expect(describeError(thrown(() => readRegular("")))).toMatch(/^TypeError at readRegular:\d+/);
  });

  it("drops a name or code that is not a plain identifier, and survives hostile values", () => {
    const error = Object.assign(new Error("m"), { code: `/home/op/${SECRET}` });
    error.name = `bad ${SECRET}`;
    expect(describeError(error)).not.toContain("SECRET");
    const trap = new Error("m");
    Object.defineProperty(trap, "name", { get: () => { throw new Error(SECRET); } });
    expect(describeError(trap)).toBe("unknown");
    expect(describeError(`string ${SECRET}`)).toBe("unknown");
  });
});

describe("the handlers' log line", () => {
  it("carries the code and the stack's functions, not the message", async () => {
    const handlers: Array<(input: object) => Promise<unknown>> = [];
    const readText = async () => {
      throw Object.assign(new Error(`cannot open /home/op/${SECRET}`), { code: "EACCES" });
    };
    contribute({
      registerSettings: () => ({ read: readText }),
      handle: (_rpc: unknown, handler: (input: object) => Promise<unknown>) => handlers.push(handler),
    } as unknown as Parameters<typeof contribute>[0]);
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      expect(await handlers[0]!({})).toMatchObject({ ok: false, error: { code: "internal" } });
      const line = log.mock.calls.flat().join(" ");
      expect(line).toMatch(/^meute-fleet handler failed: Error code=EACCES at .*readText:\d+/);
      expect(line).not.toMatch(/SECRET|\/home/);
    } finally {
      log.mockRestore();
    }
  });
});
