// The server log: enough to find a failure, never a message, path, token or report text.
import { readFile } from "node:fs/promises";
import { describe, expect, it, vi } from "vitest";
import contribute from "../index.server";
import { describeError } from "../server/log-error";

const SECRET = "ghp_0123456789abcdefSECRET";

function readSecretFile(message: string): never {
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
    const line = describeError(thrown(() => readSecretFile(`cannot read /home/op/${SECRET}`)));
    expect(line).toMatch(/^TypeError at readSecretFile:\d+/);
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
    const line = describeError(thrown(() => readSecretFile(message)));
    expect(line).toMatch(/readSecretFile/);
    expect(line).not.toContain("SECRET");
  });

  it("takes nothing from the stack when the message was changed or emptied after the fact", () => {
    for (const later of ["replaced", ""]) {
      const error = thrown(() => readSecretFile(`boom\n    at ${SECRET} (x:1:1)\nend`));
      void error.stack;
      error.message = later;
      expect(describeError(error)).toBe("TypeError");
    }
  });

  it("still names frames of an error with no message", () => {
    expect(describeError(thrown(() => readSecretFile("")))).toMatch(/^TypeError at readSecretFile:\d+/);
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
    const readSettings = async () => {
      throw Object.assign(new Error(`cannot open /home/op/${SECRET}`), { code: "EACCES" });
    };
    contribute({
      registerSettings: () => ({ read: readSettings }),
      handle: (_rpc: unknown, handler: (input: object) => Promise<unknown>) => handlers.push(handler),
    } as unknown as Parameters<typeof contribute>[0]);
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      expect(await handlers[0]!({})).toMatchObject({ ok: false, error: { code: "internal" } });
      const line = log.mock.calls.flat().join(" ");
      expect(line).toMatch(/^meute-fleet handler failed: Error code=EACCES at .*readSettings:\d+/);
      expect(line).not.toMatch(/SECRET|\/home/);
    } finally {
      log.mockRestore();
    }
  });
});
