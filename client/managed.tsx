import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc } from "@getpaseo/plugin/client";
import { useEffect, useRef, useState } from "react";
import { Text, TextInput, View } from "react-native";
import { ManagedIdSchema, managedListRpc, managedReconcileRpc, managedStartRpc, managedStopRpc, type ManagedRun } from "../shared/contracts";
import { ActionButton, Card, FreshnessBanner } from "./common";
import { usePolled } from "./use-polled";
import { describeThrown, freshness } from "./viewmodel";

const POLL_MS = 5_000;
type Intent = { kind: "start" | "stop" | "reconcile"; id: string; label: string };
const phaseLabels: Record<ManagedRun["phase"], string> = {
  launching: "Starting",
  running: "Running",
  stopping: "Stop requested",
  stopped: "Stopped",
  finished: "Finished",
  unconfirmed: "Unconfirmed",
  unknown: "Unknown state",
};
/** A short next step for the refusals where one helps; the message itself comes from the backend. */
const hints: Partial<Record<string, string>> = {
  fleet_held: "Find the unconfirmed run below and reconcile it.",
  run_active: "Wait for the run below to finish, or stop it, then press Start again.",
  selection_changed: "Stage the selection again in Meute, then start it.",
  selection_inactive: "Stage a new selection in Meute, then start it.",
  evidence_unavailable: "The hold stays in place; try again later.",
  unavailable: "You can press the same button again.",
  timeout: "You can press the same button again.",
};
const outcome = (run: ManagedRun) =>
  run.reconciliation ? "Unconfirmed · reconciled"
    : phaseLabels[run.phase] + (run.phase === "finished" && run.exit_code ? ` (exit ${run.exit_code})` : "");

export function ManagedRunsCard({ theme }: { theme: PluginTheme }) {
  const list = useRpc(managedListRpc);
  const start = useRpc(managedStartRpc);
  const stop = useRpc(managedStopRpc);
  const reconcile = useRpc(managedReconcileRpc);
  const { state, now, refresh } = usePolled(list, {}, POLL_MS);
  const [selection, setSelection] = useState("");
  const [intent, setIntent] = useState<Intent | null>(null);
  const [message, setMessage] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const inFlight = useRef(false);
  const stale = freshness(state, now, POLL_MS).stale;
  const data = state.data;
  const disabled = state.error?.code === "disabled";
  const canStopRun = (run: ManagedRun) => run.can_stop && (run.phase === "launching" || run.phase === "running");
  // A pending confirmation must not outlive its reason: clear it when the card is switched off or
  // when the list no longer offers that action, so it cannot reappear after an off-then-on toggle.
  useEffect(() => {
    if (submitting) return;
    const stillOffered = !disabled && data !== undefined && intent !== null && (
      intent.kind === "start" ? data.canStart
        : data.runs.some((run) => run.id === intent.id && (intent.kind === "stop"
          ? data.canStop && canStopRun(run)
          : data.canReconcile && run.phase === "unconfirmed" && !run.reconciliation)));
    if (intent !== null && !stillOffered) setIntent(null);
    if (disabled) { setMessage(""); setSelection(""); }
  });
  // Turned off in the settings (or switched off while open): show nothing, offer nothing, keep nothing.
  if (disabled) return null;
  const needsAttention = (run: ManagedRun) => canStopRun(run) || run.phase === "stopping" || run.fleet_hold;
  const active = data?.runs.filter(needsAttention) ?? [];
  const recent = data?.runs.filter((run) => !needsAttention(run)).slice(0, 25) ?? [];
  const fleetHeld = active.some((run) => run.fleet_hold);

  const submit = async (next: Intent) => {
    if (inFlight.current || stale) return;
    inFlight.current = true;
    setSubmitting(true);
    setMessage("");
    try {
      const result = next.kind === "start"
        ? await start({ selectionId: next.id })
        : next.kind === "stop" ? await stop({ runId: next.id }) : await reconcile({ runId: next.id });
      if (result.ok) {
        setMessage(`${outcome(result.data)} · ${result.data.id}`);
        setIntent(null);
        if (next.kind === "start") setSelection("");
      } else {
        const hint = hints[result.error.code];
        setMessage(hint ? `${result.error.message} ${hint}` : result.error.message);
      }
    } catch (error) {
      setMessage(`${describeThrown(error).message}. It may or may not have gone through. Confirm again to retry the same request.`);
    } finally {
      inFlight.current = false;
      setSubmitting(false);
      refresh();
    }
  };

  const confirmation = (next: Intent) => (
    <View style={{ gap: 8 }}>
      <Text style={{ color: theme.colors.foreground }}>{next.label}</Text>
      {!submitting ? (
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
          <ActionButton theme={theme} label={{ start: "Confirm start", stop: "Confirm stop",
            reconcile: "Confirm reconciliation" }[next.kind]}
            onPress={() => void submit(next)} />
          <ActionButton theme={theme} label="Cancel" onPress={() => setIntent(null)} />
        </View>
      ) : null}
    </View>
  );

  return (
    <Card theme={theme} title="Managed runs">
      <FreshnessBanner theme={theme} state={state} now={now} baseMs={POLL_MS} onFixed={refresh} />
      {message ? <Text accessibilityLiveRegion="polite" style={{ color: theme.colors.foreground }}>{message}</Text> : null}
      {fleetHeld ? <Text style={{ color: theme.colors.statusWarning }}>
        The fleet is held while a managed run is stopping or awaits reconciliation.
      </Text> : null}
      {data?.canStart && !stale && !fleetHeld ? (
        <View style={{ gap: 8 }}>
          <TextInput
            accessibilityLabel="Staged selection ID"
            placeholder="Staged selection ID"
            placeholderTextColor={theme.colors.foregroundMuted}
            autoCapitalize="none"
            autoCorrect={false}
            value={selection}
            onChangeText={(value) => {
              setSelection(value);
              if (intent?.kind === "start") setIntent(null);
            }}
            editable={!submitting}
            style={{ color: theme.colors.foreground, borderColor: theme.colors.border,
              borderWidth: 1, borderRadius: 8, padding: 10 }}
          />
          {intent?.kind === "start" ? confirmation(intent)
            : ManagedIdSchema.safeParse(selection.trim()).success && !submitting
              ? <ActionButton theme={theme} label="Start managed run"
                  onPress={() => setIntent({ kind: "start", id: selection.trim(), label: "Start this staged host run?" })} />
              : null}
        </View>
      ) : null}
      {data?.truncated ? <Text style={{ color: theme.colors.foregroundMuted }}>
        Showing the {data.runs.length} most recent runs. Active, stopping, unconfirmed and held runs are always listed.
      </Text> : null}
      {data?.liveOverCap ? <Text style={{ color: theme.colors.foregroundMuted }}>
        There are more live runs than the usual list limit; all of them are shown.
      </Text> : null}
      {data && data.unreadable > 0 ? <Text style={{ color: theme.colors.statusWarning }}>
        {data.unreadable} {data.unreadable === 1 ? "run" : "runs"} from Meute could not be read and {data.unreadable === 1 ? "is" : "are"} not shown.
      </Text> : null}
      {data?.runs.length === 0 && data.unreadable === 0 ? <Text style={{ color: theme.colors.foregroundMuted }}>No managed runs yet</Text> : null}
      {data ? [...active, ...recent].map((run) => {
        const name = `${run.origin === "scheduled" ? "Scheduled" : "Manual"} ${run.slot}`;
        const stopLabel = `Stop ${name.toLowerCase()} run ${run.id}`;
        const selected = (intent?.kind === "stop" || intent?.kind === "reconcile") && intent.id === run.id;
        const canReconcile = data.canReconcile && run.phase === "unconfirmed" && !run.reconciliation;
        return (
          <View key={run.id} style={{ gap: 4, borderTopWidth: 1, borderColor: theme.colors.border, paddingTop: 8 }}>
            <Text style={{ color: theme.colors.foreground }}>{name} · {outcome(run)}</Text>
            <Text selectable style={{ color: theme.colors.foregroundMuted }}>{run.id}</Text>
            {run.reason ? <Text style={{ color: theme.colors.foregroundMuted }}>{run.reason}</Text> : null}
            {run.phase === "stopped" && run.retire_pending ? <Text style={{ color: theme.colors.foregroundMuted }}>Unit not yet retired</Text> : null}
            {run.scratch_cleanup_pending ? <Text style={{ color: theme.colors.foregroundMuted }}>Scratch cleanup pending</Text> : null}
            {!stale && selected ? confirmation(intent) : null}
            {!stale && !selected && !submitting && data.canStop && canStopRun(run) ?
              <ActionButton theme={theme} label="Stop run"
                onPress={() => setIntent({ kind: "stop", id: run.id, label: `${stopLabel}?` })} /> : null}
            {!stale && !selected && !submitting && canReconcile ?
              <ActionButton theme={theme} label="Reconcile run"
                onPress={() => setIntent({ kind: "reconcile", id: run.id,
                  label: `Verify that run ${run.id} has drained and release its hold?` })} /> : null}
          </View>
        );
      }) : null}
      <ActionButton theme={theme} label="Refresh managed runs" onPress={refresh} />
    </Card>
  );
}
