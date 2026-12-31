// The roadmap: read it, and pass the operator's decisions to `meute roadmap`. Meute does the work. Each action
// is one allowlisted command that only records what should happen and returns; the building, reviewing and
// publishing is done by Meute's own driver, a systemd user service outside this plugin, never by a child of it.
import type { Envelope } from "../shared/contracts";
import { ROADMAP_SCHEMA, RoadmapSchema, type RoadmapAction, type RoadmapAnswer, type RoadmapData } from "../shared/roadmap";
import { isSafeName, redactPaths, sanitizeText } from "../shared/validate";
import type { FleetConfig } from "./config";
import { runAllowlisted } from "./runner";

const now = () => new Date().toISOString();
const ok = <T>(data: T): Envelope<T> => ({ ok: true, observedAt: now(), data });
const fail = (code: "malformed" | "unsupported_version" | "disabled", message: string): Envelope<never> =>
  ({ ok: false, observedAt: now(), error: { code, message } });

// A whole link to a GitHub repo, issue or pull request (with its tabs and comment anchors), ending where the word ends:
// redaction would hide what an item points to. Longer links, such as to a file, are redacted: their tail can be any path.
// Nor is it a link when only marks part it from what may be a path after ".", "-" or "_", which redactPaths would miss.
const GITHUB_LINK = /(https:\/\/github\.com\/[A-Za-z0-9][A-Za-z0-9._-]{0,99}\/(?=\.*[A-Za-z0-9_-])[A-Za-z0-9._-]{1,100}(?:\/(?:issues|pull)\/[1-9][0-9]{0,9}(?:\/(?:files|commits|checks))?(?:#[A-Za-z0-9_-]{1,80})?)?\/?(?=$|[\s"'`*()<>[\],;:!?…]|\.{1,3}(?:\s|$))(?![^\s\w/]*[\w.-]\/))/;

/** Every string in Meute's answer, cleaned: models wrote some of it, and errors can carry host paths. */
function cleaned(value: unknown, config: FleetConfig): unknown {
  if (typeof value === "string") {
    // Splitting on one group leaves the links at the odd places.
    return sanitizeText(value, 6100).split(GITHUB_LINK)
      .map((part, index) => index % 2 === 1 ? part : redactPaths(part, [config.meuteRoot])).join("");
  }
  if (Array.isArray(value)) return value.map((entry) => cleaned(entry, config));
  if (typeof value === "object" && value !== null) {
    return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, cleaned(entry, config)]));
  }
  return value;
}

function parse(stdout: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(stdout);
    return typeof value === "object" && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : null;
  } catch {
    return null;
  }
}

export async function readRoadmap(config: FleetConfig): Promise<Envelope<RoadmapData>> {
  const outcome = await runAllowlisted(config, "roadmap_status");
  if (!outcome.ok) {
    // An older Meute answers "unknown command" with exit 1.
    const hint = outcome.code === "exit_nonzero" ? ". This view needs a Meute with `meute roadmap`" : "";
    return { ok: false, observedAt: now(), error: { code: outcome.code, message: `${outcome.message}${hint}` } };
  }
  const raw = parse(outcome.stdout);
  if (raw === null) return fail("malformed", "The roadmap was not valid JSON");
  if (raw["schema"] !== ROADMAP_SCHEMA) return fail("unsupported_version", "This Meute's roadmap format is not supported");
  const doc = RoadmapSchema.safeParse(cleaned(raw, config));
  if (!doc.success) return fail("malformed", "The roadmap had an unexpected shape");
  return ok({ ...doc.data, repos: doc.data.repos.filter(isSafeName), allowed: config.allowRoadmap === true });
}

export async function actOnRoadmap(config: FleetConfig, input: RoadmapAction): Promise<Envelope<RoadmapAnswer>> {
  if (config.allowRoadmap !== true) return fail("disabled", "Roadmap controls are turned off in the plugin settings");
  const { action, ...params } = input;
  const outcome = await runAllowlisted(config, `roadmap_${action}`, params as Record<string, string>);
  if (!outcome.ok) {
    if (outcome.ran || ["timeout", "truncated", "exit_nonzero"].includes(outcome.code)) {
      return ok({ outcome: "unknown", message: `${outcome.message}. Check the roadmap before you try again.` });
    }
    return { ok: false, observedAt: now(), error: { code: outcome.code, message: outcome.message } };
  }
  const answer = parse(outcome.stdout);
  const said = answer?.["message"];
  if (typeof said !== "string" || answer?.["ok"] !== (outcome.exitCode === 0)) {
    return ok({ outcome: "unknown", message: "Meute's answer could not be read. Check the roadmap before you try again." });
  }
  const message = redactPaths(sanitizeText(said, 600), [config.meuteRoot]);
  return ok({ outcome: outcome.exitCode === 0 ? "done" : outcome.exitCode === 3 ? "stale" : "refused", message });
}
