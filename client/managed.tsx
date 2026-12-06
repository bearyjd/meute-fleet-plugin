import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc } from "@getpaseo/plugin/client";
import { useRef, useState } from "react";
import { Text, TextInput, View } from "react-native";
import { ManagedIdSchema, managedListRpc, managedStartRpc, managedStopRpc, type ManagedRun } from "../shared/contracts";
import { ActionButton, Card, FreshnessBanner } from "./common";
import { usePolled } from "./use-polled";
import { freshness } from "./viewmodel";

const POLL_MS = 5_000;
type Intent = { kind: "start" | "stop"; id: string; label: string };
const phaseLabels: Record<ManagedRun["phase"], string> = {
  launching: "Starting",
  running: "Running",
  stopping: "Stop requested",
  stopped: "Stopped",
  finished: "Finished",
  unconfirmed: "Unconfirmed",
};
const outcome = (run: ManagedRun) =>
  phaseLabels[run.phase] + (run.phase === "finished" && run.exit_code ? ` (exit ${run.exit_code})` : "");

export function ManagedRunsCard({ theme }: { theme: PluginTheme }) {
  const list = useRpc(managedListRpc);
  const start = useRpc(managedStartRpc);
  const stop = useRpc(managedStopRpc);
  const { state, now, refresh } = usePolled(list, {}, POLL_MS);
  const [selection, setSelection] = useState("");
  const [intent, setIntent] = useState<Intent | null>(null);
  const [message, setMessage] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const inFlight = useRef(false);
  const stale = freshness(state, now, POLL_MS).stale;
  const data = state.data;
  if (!data && state.error?.code === "disabled") return null;
  const active = data?.runs.filter((run) => run.can_stop || run.phase === "stopping") ?? [];
  const recent = data?.runs.filter((run) => !run.can_stop && run.phase !== "stopping").slice(0, 25) ?? [];

  const submit = async (next: Intent) => {
    if (inFlight.current || stale) return;
    inFlight.current = true;
    setSubmitting(true);
    setMessage("");
    try {
      const result = next.kind === "start"
        ? await start({ selectionId: next.id })
        : await stop({ runId: next.id });
      if (result.ok) {
        setMessage(`${outcome(result.data)} · ${result.data.id}`);
        setIntent(null);
        if (next.kind === "start") setSelection("");
      } else {
        setMessage(result.error.message);
      }
    } catch {
      setMessage("Paseo did not receive a reply. Confirm again to retry the same request.");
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
          <ActionButton theme={theme} label={next.kind === "start" ? "Confirm start" : "Confirm stop"}
            onPress={() => void submit(next)} />
          <ActionButton theme={theme} label="Cancel" onPress={() => setIntent(null)} />
        </View>
      ) : null}
    </View>
  );

  return (
    <Card theme={theme} title="Managed runs">
      <FreshnessBanner theme={theme} state={state} now={now} baseMs={POLL_MS} />
      {message ? <Text accessibilityLiveRegion="polite" style={{ color: theme.colors.foreground }}>{message}</Text> : null}
      {data?.canStart && !stale ? (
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
      {data?.runs.length === 0 ? <Text style={{ color: theme.colors.foregroundMuted }}>No managed runs yet</Text> : null}
      {data ? [...active, ...recent].map((run) => {
        const name = `${run.origin === "scheduled" ? "Scheduled" : "Manual"} ${run.slot}`;
        const stopLabel = `Stop ${name.toLowerCase()} run ${run.id}`;
        return (
          <View key={run.id} style={{ gap: 4, borderTopWidth: 1, borderColor: theme.colors.border, paddingTop: 8 }}>
            <Text style={{ color: theme.colors.foreground }}>{name} · {outcome(run)}</Text>
            <Text selectable style={{ color: theme.colors.foregroundMuted }}>{run.id}</Text>
            {run.reason ? <Text style={{ color: theme.colors.foregroundMuted }}>{run.reason}</Text> : null}
            {run.scratch_cleanup_pending ? <Text style={{ color: theme.colors.foregroundMuted }}>Scratch cleanup pending</Text> : null}
            {data.canStop && !stale ? (
              intent?.kind === "stop" && intent.id === run.id ? confirmation(intent)
                : run.can_stop && !submitting ? (
                  <ActionButton theme={theme} label="Stop run"
                    onPress={() => setIntent({ kind: "stop", id: run.id, label: `${stopLabel}?` })} />
                ) : null
            ) : null}
          </View>
        );
      }) : null}
      <ActionButton theme={theme} label="Refresh managed runs" onPress={refresh} />
    </Card>
  );
}
