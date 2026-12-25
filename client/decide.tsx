// Dismiss or resolve one finding: choose, fill in, confirm, send. The revision is the one on screen
// when the form was opened, and one request key is kept until Meute gives a definite answer.
import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc } from "@getpaseo/plugin/client";
import { TextInput } from "@getpaseo/plugin/client/ui";
import { useEffect, useRef, useState } from "react";
import { Text, View } from "react-native";
import { decideRpc, listFindingsRpc, type DecisionResult } from "../shared/contracts";
import {
  decisionProblem, DISMISS_REASONS, MAX_NOTE_LENGTH, MAX_PR_LENGTH, type DecisionAction, type DecisionRequest,
} from "../shared/decisions";
import { ActionButton, Card, Chip } from "./common";
import { usePolled } from "./use-polled";
import { describeThrown, findingStateGroup, findingStatus } from "./viewmodel";

export const newKey = (): string =>
  `fleet-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}${Math.random().toString(36).slice(2, 10)}`;

interface Draft {
  action: DecisionAction;
  reason: string;
  note: string;
  pr: string;
  revision: string;
  title: string;
}

type Step =
  | { at: "closed" }
  | { at: "form" }
  | { at: "confirm"; request: DecisionRequest; title: string }
  | { at: "sending"; request: DecisionRequest; title: string }
  | { at: "answered"; request: DecisionRequest; title: string; result: DecisionResult };

const EMPTY: Draft = { action: "dismiss", reason: "", note: "", pr: "", revision: "", title: "" };

interface Props {
  theme: PluginTheme;
  id: string;
  /** The screen's Reload button: each change fetches the list again. */
  reloadToken?: number;
  onDecided(): void;
  /** True while a request is being sent or has no definite answer yet. Answers false once the finding was left: do not send. */
  onPending?(pending: boolean): boolean;
}

const unanswered = (result: DecisionResult) => result.outcome === "retry" || result.outcome === "indeterminate";

export function Decide({ theme, id, reloadToken = 0, onDecided, onPending }: Props) {
  const list = useRpc(listFindingsRpc);
  const send = useRpc(decideRpc);
  const { state, loading, refresh } = usePolled(list, {}, null);
  useEffect(() => {
    if (reloadToken > 0) refresh();
  }, [reloadToken, refresh]);
  const [draft, setDraft] = useState<Draft>(EMPTY);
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
  const input = { ...plain, borderWidth: 1, borderColor: theme.colors.border, borderRadius: 8, padding: 8 };

  // The list is current only once this session's own call has answered. A request already made stays
  // on screen whatever happens to the list: its outcome and "Try again" must not disappear.
  const current = !loading && !state.resumed && !state.error;
  // Only what is on screen can be closed: not a request that went out since, nor its answer.
  const unseen = () => latest.current !== step && (latest.current.at === "sending" || latest.current.at === "answered");
  const close = () => { if (unseen()) return; go({ at: "closed" }); setDraft(EMPTY); };
  const reload = () => { if (unseen()) return; close(); refresh(); onDecided(); };

  const submit = async (request: DecisionRequest, title: string) => {
    if (latest.current !== step) return; // a double press must not send twice, nor send over an answer not yet shown
    // Now, not after the next render: a quick press on Next must not drop this request, nor one after it send anything.
    if (onPending?.(true) === false) return;
    go({ at: "sending", request, title });
    let result: DecisionResult;
    try {
      const answer = await send(request);
      result = answer.ok ? answer.data : { outcome: "retry", replayed: false, message: answer.error.message };
    } catch (error) {
      result = { outcome: "retry", replayed: false, message: `${describeThrown(error).message}. It may or may not have been recorded.` };
    }
    onPending?.(unanswered(result)); // here too: the effect does not run when "sending" was never rendered
    go({ at: "answered", request, title, result });
    if (result.outcome === "recorded") { refresh(); onDecided(); }
  };

  const open = (action: DecisionAction) => {
    setDraft({ ...EMPTY, action, revision: finding?.revision ?? "", title: finding?.title ?? "" });
    go({ at: "form" });
  };

  if (step.at === "closed") {
    // Only once actions are known to be on: a read-only screen says nothing about them.
    if (state.error && state.data?.decisions) return <Text style={muted}>The finding&apos;s state could not be checked. Reload to try again.</Text>;
    if (!current || !finding) return null;
    // Still new, but Meute has settled it another way: say how. It can still be decided.
    const status = findingStatus(finding);
    const settled = finding.state === "new" && status.group !== "new" ? <Text style={muted}>{`State: ${status.label}`}</Text> : null;
    if (!state.data?.decisions) return settled;
    const group = findingStateGroup(finding.state);
    if (group !== "new" && group !== "open") return <Text style={muted}>{`State: ${finding.state}`}</Text>;
    if (finding.revision === "") {
      return <>{settled}<Text style={muted}>This Meute version cannot record decisions from here.</Text></>;
    }
    return (
      <>
        {settled}
        <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
          <ActionButton theme={theme} label="Dismiss…" onPress={() => open("dismiss")} />
          <ActionButton theme={theme} label="Resolve…" onPress={() => open("resolve")} />
        </View>
      </>
    );
  }

  if (step.at === "form") {
    // Turned off, or the finding left the list, before anything was sent: nothing to fill in.
    if (state.data && (!state.data.decisions || !finding)) return null;
    // A new key per reviewed request: changed details are a different request.
    const request: DecisionRequest = {
      id, action: draft.action, reason: draft.reason, note: draft.note.trim(), pr: draft.pr.trim(),
      expectedRevision: draft.revision, requestKey: newKey(),
    };
    const problem = decisionProblem(request);
    // Not once the form was cancelled, before that was rendered: it would come back as a card.
    const review = () => { if (latest.current === step) go({ at: "confirm", request, title: draft.title }); };
    return (
      <Card theme={theme} title={`${draft.action === "dismiss" ? "Dismiss" : "Resolve"} this finding`}>
        {draft.action === "dismiss" ? (
          <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
            {DISMISS_REASONS.map((reason) => (
              <Chip key={reason} theme={theme} label={reason} selected={draft.reason === reason}
                onPress={() => setDraft({ ...draft, reason })} />
            ))}
          </View>
        ) : null}
        <TextInput accessibilityLabel="Note" placeholder={draft.action === "dismiss" ? "Note (optional)" : "What was done"}
          placeholderTextColor={theme.colors.foregroundMuted} maxLength={MAX_NOTE_LENGTH} value={draft.note}
          onChangeText={(note) => setDraft((current) => ({ ...current, note }))} style={input} />
        {draft.action === "resolve" ? (
          <TextInput accessibilityLabel="Pull request URL" placeholder="Pull request URL" autoCapitalize="none" autoCorrect={false}
            placeholderTextColor={theme.colors.foregroundMuted} maxLength={MAX_PR_LENGTH} value={draft.pr}
            onChangeText={(pr) => setDraft((current) => ({ ...current, pr }))} style={input} />
        ) : null}
        {problem ? <Text style={muted}>{problem}</Text> : null}
        <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
          {problem ? null : <ActionButton theme={theme} label="Review" onPress={review} />}
          <ActionButton theme={theme} label="Cancel" onPress={close} />
        </View>
      </Card>
    );
  }

  // Only what will be sent, or was: the draft can have changed since.
  const { request, title } = step;
  const summary = (
    <>
      <Text selectable style={plain}>{request.id}</Text>
      <Text style={plain}>{title}</Text>
      {request.reason ? <Text style={muted}>{`Reason: ${request.reason}`}</Text> : null}
      {request.note ? <Text style={muted}>{`Note: ${request.note}`}</Text> : null}
      {request.pr ? <Text style={muted}>{`Pull request: ${request.pr}`}</Text> : null}
    </>
  );

  if (step.at === "confirm") {
    return (
      <Card theme={theme} title={`Confirm: ${request.action} this finding`}>
        {summary}
        <Text style={{ color: theme.colors.statusWarning }}>
          {request.action === "dismiss"
            ? "Meute has no undo command. A dismissal also hides later repeats of this finding."
            : "Meute has no undo command."}
        </Text>
        <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
          <ActionButton theme={theme} label={`Confirm ${request.action}`} onPress={() => void submit(request, title)} />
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
      <Text accessibilityRole="alert"
        style={{ color: result.outcome === "recorded" ? theme.colors.statusSuccess : theme.colors.statusWarning }}>
        {result.message}
      </Text>
      <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
        {result.outcome === "retry" ? <ActionButton theme={theme} label="Try again" onPress={() => void submit(request, title)} /> : null}
        <ActionButton theme={theme} label={result.outcome === "recorded" ? "Done" : "Close and reload"} onPress={reload} />
      </View>
    </Card>
  );
}
