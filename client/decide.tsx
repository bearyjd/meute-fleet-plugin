// Dismiss or resolve one finding: choose, fill in, confirm, send. The revision is the one on screen
// when the form was opened, and one request key is kept until Meute gives a definite answer.
import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc } from "@getpaseo/plugin/client";
import { TextInput } from "@getpaseo/plugin/client/ui";
import { useRef, useState } from "react";
import { Text, View } from "react-native";
import { decideRpc, listFindingsRpc, type DecisionResult } from "../shared/contracts";
import {
  decisionProblem, DISMISS_REASONS, MAX_NOTE_LENGTH, MAX_PR_LENGTH, type DecisionAction, type DecisionRequest,
} from "../shared/decisions";
import { ActionButton, Card, Chip } from "./common";
import { usePolled } from "./use-polled";
import { findingStateGroup } from "./viewmodel";

const newKey = (): string =>
  `fleet-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}${Math.random().toString(36).slice(2, 10)}`;

interface Draft {
  action: DecisionAction;
  reason: string;
  note: string;
  pr: string;
  revision: string;
}

type Step =
  | { at: "closed" }
  | { at: "form" }
  | { at: "confirm"; request: DecisionRequest }
  | { at: "sending"; request: DecisionRequest }
  | { at: "answered"; request: DecisionRequest; result: DecisionResult };

const EMPTY: Draft = { action: "dismiss", reason: "", note: "", pr: "", revision: "" };

export function Decide({ theme, id, onDecided }: { theme: PluginTheme; id: string; onDecided(): void }) {
  const list = useRpc(listFindingsRpc);
  const send = useRpc(decideRpc);
  const { state, refresh } = usePolled(list, {}, null);
  const [draft, setDraft] = useState<Draft>(EMPTY);
  const [step, setStep] = useState<Step>({ at: "closed" });
  const busy = useRef(false);

  const finding = state.data?.findings.find((entry) => entry.id === id);
  const muted = { color: theme.colors.foregroundMuted, fontSize: 13 };
  const plain = { color: theme.colors.foreground };
  const input = { ...plain, borderWidth: 1, borderColor: theme.colors.border, borderRadius: 8, padding: 8 };

  // Nothing is offered unless actions are on and the list answering that is current.
  if (!state.data?.decisions || !finding) return null;
  const close = () => { setStep({ at: "closed" }); setDraft(EMPTY); };
  const reload = () => { close(); refresh(); onDecided(); };

  const submit = async (request: DecisionRequest) => {
    if (busy.current) return; // a double press must not send twice
    busy.current = true;
    setStep({ at: "sending", request });
    let result: DecisionResult;
    try {
      const answer = await send(request);
      result = answer.ok ? answer.data : { outcome: "retry", replayed: false, message: answer.error.message };
    } catch {
      result = { outcome: "retry", replayed: false, message: "The Paseo daemon did not answer. It may or may not have been recorded." };
    }
    busy.current = false;
    setStep({ at: "answered", request, result });
    if (result.outcome === "recorded") { refresh(); onDecided(); }
  };

  const open = (action: DecisionAction) => {
    setDraft({ ...EMPTY, action, revision: finding.revision });
    setStep({ at: "form" });
  };

  if (step.at === "closed") {
    const group = findingStateGroup(finding.state);
    if (state.error || (group !== "new" && group !== "open")) return null;
    if (finding.revision === "") {
      return <Text style={muted}>This Meute version cannot record decisions from here.</Text>;
    }
    return (
      <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
        <ActionButton theme={theme} label="Dismiss…" onPress={() => open("dismiss")} />
        <ActionButton theme={theme} label="Resolve…" onPress={() => open("resolve")} />
      </View>
    );
  }

  const verb = draft.action === "dismiss" ? "Dismiss" : "Resolve";
  if (step.at === "form") {
    // A new key per reviewed request: changed details are a different request.
    const request: DecisionRequest = {
      id, action: draft.action, reason: draft.reason, note: draft.note.trim(), pr: draft.pr.trim(),
      expectedRevision: draft.revision, requestKey: newKey(),
    };
    const problem = decisionProblem(request);
    return (
      <Card theme={theme} title={`${verb} this finding`}>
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
          {problem ? null : <ActionButton theme={theme} label="Review" onPress={() => setStep({ at: "confirm", request })} />}
          <ActionButton theme={theme} label="Cancel" onPress={close} />
        </View>
      </Card>
    );
  }

  const { request } = step;
  const summary = (
    <>
      <Text selectable style={plain}>{request.id}</Text>
      <Text style={plain}>{finding.title}</Text>
      {request.reason ? <Text style={muted}>{`Reason: ${request.reason}`}</Text> : null}
      {request.note ? <Text style={muted}>{`Note: ${request.note}`}</Text> : null}
      {request.pr ? <Text style={muted}>{`Pull request: ${request.pr}`}</Text> : null}
    </>
  );

  if (step.at === "confirm") {
    return (
      <Card theme={theme} title={`Confirm: ${verb.toLowerCase()} this finding`}>
        {summary}
        <Text style={{ color: theme.colors.statusWarning }}>
          {request.action === "dismiss"
            ? "Meute has no undo command. A dismissal also hides later repeats of this finding."
            : "Meute has no undo command."}
        </Text>
        <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
          <ActionButton theme={theme} label={`Confirm ${verb.toLowerCase()}`} onPress={() => void submit(request)} />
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
        {result.outcome === "retry" ? <ActionButton theme={theme} label="Try again" onPress={() => void submit(request)} /> : null}
        <ActionButton theme={theme} label={result.outcome === "recorded" ? "Done" : "Close and reload"} onPress={reload} />
      </View>
    </Card>
  );
}
