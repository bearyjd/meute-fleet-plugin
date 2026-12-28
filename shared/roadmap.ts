// The roadmap Meute delivers (`meute roadmap`), as the plugin shows and controls it. Pure: the daemon
// validates with these before anything is spawned, and the app only mirrors the rules.
import { z } from "zod";
import { isGithubPullUrl } from "./results";
import { isSafeName } from "./validate";

export const ROADMAP_SCHEMA = 1;
export const MAX_ROADMAP_ITEMS = 200;
export const TITLE_MAX = 120;
export const SPEC_MAX = 6000;
export const ROADMAP_STATES = [
  "proposed", "ready", "building", "review", "resolve", "review-2", "publish", "merge", "delivered", "blocked", "skipped",
] as const;
export type RoadmapState = (typeof ROADMAP_STATES)[number];

const ITEM_RE = /^R-[1-9][0-9]{0,5}$/;
const REV_RE = /^[0-9a-f]{16}$/;
export const isItemId = (value: unknown): value is string => typeof value === "string" && ITEM_RE.test(value);
export const isItemRev = (value: unknown): value is string => typeof value === "string" && REV_RE.test(value);
/** `R-1,R-2`: the items a new one waits for. */
export const isItemList = (value: unknown): value is string =>
  typeof value === "string" && value.length <= 400 && value.split(",").every(isItemId);

/** What `meute roadmap deliver --pr` takes: a pull request number, or its https://github.com/... address. */
export const isPrRef = (value: unknown): value is string =>
  typeof value === "string" && (/^#?[1-9][0-9]{0,9}$/.test(value) || isGithubPullUrl(value));

// A value that starts with "-" would be read as a flag by the command it is passed to.
const plain = (value: unknown, max: number, controls: RegExp): value is string =>
  typeof value === "string" && value.trim() !== "" && value.length <= max && !value.startsWith("-") && !controls.test(value);
// eslint-disable-next-line no-control-regex
export const isTitle = (value: unknown): value is string => plain(value, TITLE_MAX, /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/);
// eslint-disable-next-line no-control-regex
export const isSpec = (value: unknown): value is string => plain(value, SPEC_MAX, /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/);
/** Why a typed title or details cannot be sent, in words; null when it can, or is still empty. */
export function textProblem(what: "title" | "details", typed: string): string | null {
  const value = typed.trim();
  if (value === "" || (what === "title" ? isTitle(value) : isSpec(value))) return null;
  return value.startsWith("-")
    ? `The ${what} cannot start with "-". Put a word before it.`
    : `The ${what} cannot be sent: too long, or it has a hidden character such as those inside some emoji.`;
}

const itemId = z.string().refine(isItemId);
const rev = z.string().refine(isItemRev);
const repo = z.string().refine(isSafeName);

/** Everything the app can ask for. Each action is one fixed `meute roadmap` command. */
export const RoadmapActionSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("start") }).strict(),
  z.object({ action: z.literal("pause") }).strict(),
  z.object({ action: z.literal("stop") }).strict(),
  // An approval names the revision that was on screen: Meute refuses it if the text changed since.
  z.object({ action: z.literal("approve"), id: itemId, rev }).strict(),
  z.object({ action: z.literal("approve_all"), rev }).strict(),
  z.object({ action: z.literal("retry"), id: itemId }).strict(),
  z.object({ action: z.literal("skip"), id: itemId }).strict(),
  z.object({ action: z.literal("restore"), id: itemId }).strict(),
  // Cannot be undone. Meute's driver asks GitHub that the pull request is merged before it records anything.
  z.object({ action: z.literal("deliver"), id: itemId, pr: z.string().refine(isPrRef) }).strict(),
  z.object({ action: z.literal("plan"), repo }).strict(),
  z.object({ action: z.literal("discover"), repo }).strict(),
  z.object({
    action: z.literal("add"), repo, title: z.string().refine(isTitle), spec: z.string().refine(isSpec),
    after: z.string().refine(isItemList).optional(),
  }).strict(),
]);
export type RoadmapAction = z.infer<typeof RoadmapActionSchema>;

const text = z.string();
export const RoadmapItemSchema = z.object({
  id: itemId, repo: text, title: text, spec: text, after: z.array(itemId), waits_for: z.array(itemId),
  state: z.enum(ROADMAP_STATES), reason: text.nullable(), branch: text.nullable(),
  pr_url: z.string().refine(isGithubPullUrl).nullable().catch(null),
  checks: z.enum(["none", "pending", "pass", "fail"]).nullable().catch(null),
  // A delivery the plugin asked for and Meute's driver has not recorded: still to be checked, or refused and why.
  delivery: z.object({ pr: z.string().refine(isGithubPullUrl), state: z.enum(["waiting", "refused"]), message: text.nullable() })
    .nullable().catch(null),
  needs_pull: z.boolean(), rev, actions: z.array(z.string()), updated: text,
});
export type RoadmapItem = z.infer<typeof RoadmapItemSchema>;

export const RoadmapSchema = z.object({
  desired: z.enum(["running", "paused", "stopped"]),
  installed: z.boolean(), driver_running: z.boolean(), finished: z.boolean(),
  working_on: z.object({ item: itemId.nullable(), state: text, since: text }).nullable(),
  // Meute pulls merged work into the local base branch itself; `needs_pull` then means that it could not.
  sync: z.boolean().catch(false),
  wait: text.nullable(),
  plan: z.object({ kind: z.enum(["plan", "discover"]), repo: text, state: z.enum(["requested", "done", "failed"]), message: text.nullable(),
    at: text.nullable().catch(null) }).nullable(),
  proposed_rev: rev,
  items: z.array(RoadmapItemSchema).max(MAX_ROADMAP_ITEMS),
  setup: z.array(z.object({ repo: text, problems: z.array(text) })),
  repos: z.array(z.string()),
});
/** `allowed`: the operator turned roadmap controls on in the settings. */
export const RoadmapDataSchema = RoadmapSchema.extend({ allowed: z.boolean() });
export type RoadmapData = z.infer<typeof RoadmapDataSchema>;

export const RoadmapAnswerSchema = z.object({
  // done: Meute did it. stale, refused: nothing changed. unknown: look at the roadmap before asking again.
  outcome: z.enum(["done", "stale", "refused", "unknown"]),
  message: z.string(),
});
export type RoadmapAnswer = z.infer<typeof RoadmapAnswerSchema>;
/** Meute's answer to a stop when its driver was not running. */
export const NO_STEP = "No step is running.";
