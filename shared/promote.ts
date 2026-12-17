// Validators for promoting a finding to a Meute ticket. Pure: used by the daemon (which decides) and
// the app (which only mirrors the rules). Meute's `promote` has no request key and no expected
// revision, so the revision on screen is the plugin's own compare-and-swap token (server/promote.ts).
import { isRevision } from "./decisions";
import { parseFindingId } from "./validate";

/** The id Meute prints for a ticket it wrote, for example SA-1. Never taken from anywhere else. */
const TICKET_ID_RE = /^[A-Z0-9]{1,16}-[0-9]{1,6}$/;
export const isTicketId = (value: unknown): value is string => typeof value === "string" && TICKET_ID_RE.test(value);

export interface PromoteRequest {
  readonly id: string;
  readonly expectedRevision: string;
}

/** Why a request cannot be sent, in words for the operator; null when it can. */
export function promoteProblem(request: PromoteRequest): string | null {
  if (parseFindingId(request.id) === null) return "Invalid finding id";
  if (!isRevision(request.expectedRevision)) return "This Meute version cannot record decisions from here.";
  return null;
}
