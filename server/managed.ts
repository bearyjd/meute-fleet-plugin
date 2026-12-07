import { createHash } from "node:crypto";
import { request } from "node:http";
import { z } from "zod";
import {
  ManagedIdSchema, ManagedRunSchema, ManagedRunsSchema, type Envelope, type ErrorCode,
} from "../shared/contracts";
import { managedSocket, readManagedConnection } from "./safefs";

const Connection = z.object({
  token: z.string().regex(/^[A-Za-z0-9_-]{43,128}$/),
}).strict();
type Connection = z.infer<typeof Connection> & { socketPath: string };
const Session = z.object({ scopes: z.array(z.enum(["read", "start", "stop", "reconcile"])) });
const RunList = ManagedRunsSchema.pick({ runs: true });
const MAX_RESPONSE = 512 * 1024;
type ManagedAction = "start" | "stop" | "reconcile";
type Route = "session" | "runs" | ManagedAction;

const failed = (code: ErrorCode, message: string): Envelope<never> => ({
  ok: false, observedAt: new Date().toISOString(), error: { code, message },
});
const success = <T>(data: T): Envelope<T> => ({ ok: true, observedAt: new Date().toISOString(), data });

async function connection(root: string): Promise<Envelope<Connection>> {
  const file = await readManagedConnection(root);
  if (!file.ok) {
    return file.code === "not_found"
      ? failed("disabled", "Managed run controls are not configured on this host")
      : failed(file.code, file.message);
  }
  try {
    const credential = Connection.parse(JSON.parse(file.text));
    const socket = await managedSocket(root);
    return socket.ok ? success({ ...credential, socketPath: socket.path }) : failed(socket.code, socket.message);
  } catch {
    return failed("invalid_config", "Managed connection file is invalid");
  }
}

function api<T>(config: Connection, route: Route, schema: z.ZodType<T>,
  data?: Record<string, string>): Promise<Envelope<T>> {
  return new Promise((resolve) => {
    const body = data === undefined ? undefined : JSON.stringify(data);
    const req = request({
      socketPath: config.socketPath, path: "/api/v1/managed/" + route,
      method: body === undefined ? "GET" : "POST", agent: false,
      headers: {
        Host: "localhost",
        Authorization: "Bearer " + config.token,
        ...(body === undefined ? {} : {
          "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body),
        }),
      },
    });
    const deadline = setTimeout(() => {
      resolve(failed("timeout", "Meute did not finish the request in time"));
      req.destroy();
    }, 22_000);
    const settle = (outcome: Envelope<T>) => {
      clearTimeout(deadline);
      resolve(outcome);
    };
    const unavailable = () => settle(failed("unavailable", "Meute managed API did not answer"));
    req.once("error", unavailable);
    req.once("response", (response) => {
      response.on("error", unavailable);
      response.once("aborted", unavailable);
      const status = response.statusCode ?? 0;
      if (status !== 200 && status !== 202) {
        if (status === 401 || status === 403) {
          settle(failed("unavailable", "Meute refused this credential or the operation is disabled"));
        } else if (status === 404) {
          settle(failed("not_found", "Managed endpoint, run or selection was not found"));
        } else if (status === 409) {
          settle(failed("invalid_input", route === "reconcile"
            ? "Meute could not reconcile this run. Its hold remains in place."
            : "Meute rejected this request or selection"));
        } else {
          unavailable();
        }
        response.destroy();
        return;
      }
      let size = 0;
      const chunks: Buffer[] = [];
      response.on("data", (chunk: Buffer) => {
        size += chunk.length;
        if (size > MAX_RESPONSE) {
          settle(failed("too_large", "Meute managed response is too large"));
          response.destroy();
          return;
        }
        chunks.push(chunk);
      });
      response.once("end", () => {
        try {
          const result = schema.safeParse(JSON.parse(Buffer.concat(chunks).toString("utf8")));
          settle(result.success ? success(result.data) : failed("malformed", "Invalid managed run response"));
        } catch {
          settle(failed("malformed", "Invalid managed run response"));
        }
      });
    });
    req.end(body);
  });
}

export async function listManaged(root: string): Promise<Envelope<z.infer<typeof ManagedRunsSchema>>> {
  const config = await connection(root);
  if (!config.ok) return config;
  const [session, result] = await Promise.all([
    api(config.data, "session", Session),
    api(config.data, "runs", RunList),
  ]);
  if (!session.ok) return session;
  if (!result.ok) return result;
  return success({
    runs: result.data.runs,
    canStart: session.data.scopes.includes("start"),
    canStop: session.data.scopes.includes("stop"),
    canReconcile: session.data.scopes.includes("reconcile"),
  });
}

export async function writeManaged(root: string, operation: ManagedAction, target: string) {
  if (!ManagedIdSchema.safeParse(target).success) return failed("invalid_input", "Invalid run or selection ID");
  const config = await connection(root);
  if (!config.ok) return config;
  // Each operation has one intent per target. The key is stable across client and daemon
  // restarts, and Meute scopes it to the credential's own operator and operation.
  const key = "paseo-" + createHash("sha256").update(operation + "\0" + target).digest("hex");
  const field = operation === "start" ? "selection_id" : "run_id";
  const result = await api(config.data, operation, ManagedRunSchema, { [field]: target, request_key: key });
  if (result.ok && operation !== "start" && result.data.id !== target) {
    return failed("malformed", "Meute returned a different run identity");
  }
  if (result.ok && operation === "reconcile" &&
      (result.data.phase !== "unconfirmed" || !result.data.reconciliation || result.data.fleet_hold)) {
    return failed("malformed", "Meute did not return a reconciliation receipt");
  }
  return result;
}
