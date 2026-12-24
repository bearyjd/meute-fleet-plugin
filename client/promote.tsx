// Promote one finding to a Meute ticket: confirm, send, read the answer. The revision is the one on
// screen when the confirmation was opened, never a fresh one. Meute has no request key for this, so
// the panel never offers to send again after an answer that may have written (see docs/proposals/promote.md).
import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc } from "@getpaseo/plugin/client";
import { useEffect, useRef, useState } from "react";
import { Text, View } from "react-native";
import { listFindingsRpc, promoteRpc, type PromoteResult } from "../shared/contracts";
import { isRevision } from "../shared/decisions";
import type { PromoteRequest } from "../shared/promote";
import { ActionButton, Card } from "./common";
import { usePolled } from "./use-polled";
import { describeThrown, findingStatus } from "./viewmodel";

type Step =
  | { at: "closed" }
  | { at: "confirm"; request: PromoteRequest; title: string }
  | { at: "sending"; request: PromoteRequest; title: string }
  | { at: "answered"; request: PromoteRequest; title: string; result: PromoteResult };

interface Props {
  theme: PluginTheme;
  id: string;
  /** The screen's Reload button: each change fetches the list again. */
  reloadToken?: number;
  onPromoted(): void;
  /** True while a request is being sent or has no definite answer yet. Answers false once the finding was left: do not send. */
  onPending?(pending: boolean): boolean;
}

const unanswered = (result: PromoteResult) => result.outcome === "retry" || result.outcome === "indeterminate";

export function Promote({ theme, id, reloadToken = 0, onPromoted, onPending }: Props) {
  const list = useRpc(listFindingsRpc);
  const send = useRpc(promoteRpc);
  const { state, loading, refresh } = usePolled(list, {}, null);
  useEffect(() => {
    if (reloadToken > 0) refresh();
  }, [reloadToken, refresh]);
  const [step, setStep] = useState<Step>({ at: "closed" });
  // The step as it is now. `step` is the one on screen, which the buttons belong to: more can happen before the next render.
  const latest = useRef(step);
  const go = (next: Step) => { latest.current = next; setStep(next); };
  const pending = step.at === "sending"
    || (step.at === "answered" && unanswered(step.result));
  useEffect(() => { onPending?.(pending); }, [pending, onPending]);

  const finding = state.data?.findings.find((entry) => entry.id === id);
  const muted = { color: theme.colors.foregroundMuted, fontSize: 13 };
  const plain = { color: theme.colors.foreground };
  const row = { flexDirection: "row", gap: 8, flexWrap: "wrap" } as const;
  const current = !loading && !state.resumed && !state.error;
  // Decided, or settled by Meute another way: nothing to work on.
  const settled = finding !== undefined && findingStatus(finding).group !== "new";
  // Only what is on screen can be closed: not a request that went out since, nor its answer.
  const unseen = () => latest.current !== step && (latest.current.at === "sending" || latest.current.at === "answered");
  const close = () => { if (!unseen()) go({ at: "closed" }); };
  const reload = () => { if (unseen()) return; close(); refresh(); onPromoted(); };

  const submit = async (request: PromoteRequest, title: string) => {
    if (latest.current !== step) return; // a double press must not send twice, nor send over an answer not yet shown
    // Now, not after the next render: a quick press on Next must not drop this request, nor one after it send anything.
    if (onPending?.(true) === false) return;
    go({ at: "sending", request, title });
    let result: PromoteResult;
    try {
      const answer = await send(request);
      // An envelope failure is a refusal made before anything was spawned.
      result = answer.ok ? answer.data : { outcome: "refused", unpicked: false, message: `${answer.error.message}. Nothing was written.` };
    } catch (error) {
      // The reply was lost: a ticket may exist, and there is no request key to ask Meute about it.
      result = {
        outcome: "indeterminate", unpicked: false,
        message: `${describeThrown(error).message}. A ticket may or may not have been written. Do not promote again: check state/tickets.yaml on the Meute host.`,
      };
    }
    onPending?.(unanswered(result)); // here too: the effect does not run when "sending" was never rendered
    go({ at: "answered", request, title, result });
    if (result.outcome === "recorded") { refresh(); onPromoted(); }
  };

  if (step.at === "closed") {
    // Only once promoting is known to be on and the list is current: a read-only screen says nothing about it.
    if (!current || !state.data?.promote || !finding) return null;
    if (settled || !isRevision(finding.revision)) return null;
    const request: PromoteRequest = { id, expectedRevision: finding.revision };
    return (
      <View style={row}>
        <ActionButton theme={theme} label="Promote to ticket…" onPress={() => go({ at: "confirm", request, title: finding.title })} />
      </View>
    );
  }

  const { request, title } = step;
  const summary = (
    <>
      <Text selectable style={plain}>{request.id}</Text>
      <Text style={plain}>{title}</Text>
    </>
  );

  if (step.at === "confirm") {
    // Turned off, or the finding was decided or left the list, before anything was sent: nothing to confirm.
    if (state.data && (!state.data.promote || !finding || settled)) return null;
    return (
      <Card theme={theme} title="Confirm: promote this finding">
        {summary}
        <Text style={{ color: theme.colors.statusWarning }}>
          This writes a ticket into Meute&apos;s ticket file. Meute&apos;s weekly run will later try to draft a fix on a local branch, using the
          Claude subscription. Meute pushes only for a repo set up for it in its manifest (push, review, a publish token), after its own review approves the reviewed commit, as a draft pull request; it never merges. Otherwise nothing is pushed. Meute has no undo.
        </Text>
        <View style={row}>
          <ActionButton theme={theme} label="Confirm promote" onPress={() => void submit(request, title)} />
          <ActionButton theme={theme} label="Cancel" onPress={close} />
        </View>
      </Card>
    );
  }

  if (step.at === "sending") {
    return <Card theme={theme}>{summary}<Text style={muted}>Sending…</Text></Card>;
  }

  const { result } = step;
  return (
    <Card theme={theme}>
      {summary}
      <Text accessibilityRole="alert" style={{ color: result.outcome === "recorded" ? theme.colors.statusSuccess : theme.colors.statusWarning }}>
        {result.message}
      </Text>
      {result.ticketId ? <Text selectable style={muted}>{`Ticket: ${result.ticketId}`}</Text> : null}
      <View style={row}>
        {/* Only an answer that says nothing was written may be sent again, with the same revision. */}
        {result.outcome === "retry" ? <ActionButton theme={theme} label="Try again" onPress={() => void submit(request, title)} /> : null}
        <ActionButton theme={theme} label={result.outcome === "recorded" ? "Done" : "Close and reload"} onPress={reload} />
      </View>
    </Card>
  );
}
