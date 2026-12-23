// The repo picker over Meute's managed API: read the scope, change it, start one review.
import { z } from "zod";
import {
  ManagedKnownRowSchema, type RepoReviewInput, type ScopeData, ScopeDataSchema, ScopeRepoSchema, type ScopeSetInput, ScopeSetSchema,
} from "../shared/contracts";
import { REVIEW_UNCONFIRMED } from "../shared/scope";
import { api, connection, disabled, failed, type Managed, success } from "./managed";

const MAX_REPOS = 2000;
// Meute lists up to 1000 GitHub repos, each with up to 200 characters of description: more than the usual cap.
const MAX_LIST = 4 * 1024 * 1024;
// No reply, or one that cannot be read, leaves the outcome of a write unknown: Meute may have done it.
const UNCLEAR: readonly string[] = ["timeout", "unavailable", "malformed", "too_large"];
const Session = z.object({
  scopes: z.array(z.string().max(32)).max(32), capabilities: z.array(z.string().max(32)).max(64).default([]),
});
const Raw = z.object({
  revision: z.string(), writable: z.boolean(), running: z.string().max(300).nullable(),
  repos: z.array(z.unknown()),
  capacity: z.object({
    runs_per_week: z.number().nullable(), limited_by: z.string(), affordable_per_week: z.number().nullable(),
    avg_cost: z.number().nullable(), spent: z.string(), held_until: z.string().nullable(),
    ceiling: z.object({ kind: z.string().nullable(), value: z.string().nullable() }),
    host: z.object({ ok: z.boolean() }),
  }),
  github: z.object({ account: z.string().nullable(), loading: z.boolean(), error: z.string().nullable(), partial: z.number() }),
});
const RawRepo = z.object({
  id: z.string(), name: z.string(), state: z.string(), source: z.string(), github: z.string().nullable(),
  private: z.boolean().nullable(), description: z.string(), ready: z.boolean(), reviews: z.array(z.string()),
  avg_cost: z.number().nullable(), last_run: z.string(), activity: z.string(), rank: z.number().optional(),
});

function readRepo(raw: unknown) {
  const row = RawRepo.safeParse(raw);
  if (!row.success) return null;
  const { avg_cost: avgCost, last_run: lastRun, rank = 0, ...rest } = row.data;
  const parsed = ScopeRepoSchema.safeParse({ ...rest, avgCost, lastRun, rank });
  return parsed.success ? parsed.data : null;
}

export async function readScope(config: Managed) {
  if (config.allowManagedRuns !== true) return disabled();
  const connected = await connection(config.meuteRoot);
  if (!connected.ok) return connected;
  const session = await api(connected.data, "session", Session);
  if (!session.ok) return session;
  if (!session.data.capabilities.includes("repos")) {
    return failed("unsupported_version", "This Meute has no repo picker yet. Update Meute and restart its managed listener.");
  }
  const raw = await api(connected.data, "repos", Raw, undefined, MAX_LIST);
  if (!raw.ok) return raw;
  const { capacity, github } = raw.data;
  const repos = raw.data.repos.slice(0, MAX_REPOS).map(readRepo);
  const readable = repos.filter((row) => row !== null);
  const parsed = ScopeDataSchema.safeParse({
    revision: raw.data.revision, writable: raw.data.writable, running: raw.data.running, repos: readable,
    unreadable: raw.data.repos.length - readable.length,
    canSet: session.data.scopes.includes("repos"), canReview: session.data.scopes.includes("start"),
    github: { account: github.account, loading: github.loading, failed: github.error !== null, partial: github.partial > 0 },
    capacity: {
      runsPerWeek: capacity.runs_per_week, limitedBy: capacity.limited_by, affordablePerWeek: capacity.affordable_per_week,
      avgCost: capacity.avg_cost, spent: capacity.spent, ceiling: capacity.ceiling, hostOk: capacity.host.ok,
      heldUntil: capacity.held_until,
    },
  } satisfies Record<keyof ScopeData, unknown>);
  return parsed.success ? success(parsed.data) : failed("malformed", "Invalid repo list response");
}

/** Compare-and-set against the revision the list was read at. Meute records the operator from the token. */
export async function setScope(config: Managed, input: ScopeSetInput) {
  if (config.allowManagedRuns !== true) return disabled();
  const connected = await connection(config.meuteRoot);
  if (!connected.ok) return connected;
  const result = await api(connected.data, "repos", ScopeSetSchema.extend({ ok: z.literal(true) }), input);
  if (!result.ok && UNCLEAR.includes(result.error.code)) {
    return failed(result.error.code, "Meute did not confirm the change. Check the list before trying again.");
  }
  return result.ok ? success(ScopeSetSchema.parse(result.data)) : result;
}

/** One read-only report, now. The app makes a new request key for each confirmation, so asking again can start a second run. */
export async function reviewRepo(config: Managed, input: RepoReviewInput) {
  if (config.allowManagedRuns !== true) return disabled();
  const connected = await connection(config.meuteRoot);
  if (!connected.ok) return connected;
  const { requestKey, ...rest } = input;
  const result = await api(connected.data, "review", ManagedKnownRowSchema, { ...rest, request_key: requestKey });
  if (!result.ok && UNCLEAR.includes(result.error.code)) {
    return failed(result.error.code, REVIEW_UNCONFIRMED);
  }
  return result;
}
