// Keeps the "Needs you" section at three calls at once: the server refuses more than 4 concurrent Meute children.
import type { Envelope, FindingsData, HealthData, ResultsData } from "../shared/contracts";
import type { RoadmapData } from "../shared/roadmap";

/** Runs one call at a time, in the order asked: `last` is the latest call given to it. */
type Lane = { last: Promise<unknown> };
/** One source's place in its lane: `queued` is its call that has not started yet. */
type Turn<Data> = { readonly lane: Lane; queued?: Promise<Envelope<Data>> | undefined };
export interface Turns {
  readonly findings: Turn<FindingsData>;
  readonly results: Turn<ResultsData>;
  readonly roadmap: Turn<RoadmapData>;
  readonly health: Turn<HealthData>;
}

/** Three lanes, so at most three calls at once: findings and results share one. */
export function newTurns(): Turns {
  const lane = (): Lane => ({ last: Promise.resolve() });
  const lists = lane();
  return { findings: { lane: lists }, results: { lane: lists }, roadmap: { lane: lane() }, health: { lane: lane() } };
}

/**
 * Calls once every earlier call in the lane has settled, well or not. On resume, or when the section is opened again, usePolled
 * asks while the call of its cancelled run may still be open: that one is waited for, and a call that has not started is shared.
 */
export function inTurn<Data>(turn: Turn<Data>, call: (input: Record<string, never>) => Promise<Envelope<Data>>) {
  return (input: Record<string, never>): Promise<Envelope<Data>> => {
    if (turn.queued) return turn.queued;
    const start = () => { turn.queued = undefined; return call(input); };
    const answer = turn.lane.last.then(start, start);
    turn.queued = answer;
    turn.lane.last = answer;
    return answer;
  };
}
