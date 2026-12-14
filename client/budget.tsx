import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc } from "@getpaseo/plugin/client";
import { useEffect, useRef, useState } from "react";
import { Text, TextInput, View } from "react-native";
import { budgetRpc, budgetSetRpc } from "../shared/contracts";
import { ActionButton, Card, FreshnessBanner } from "./common";
import { usePolled } from "./use-polled";
import { freshness } from "./viewmodel";

const POLL_MS = 30_000;
const AMOUNT = /^[0-9]{1,5}(\.[0-9]{1,2})?$/;
type Ceiling = { kind: "cost" | "runs" | null; value: string | null };

const WIDEST_SHOWN = 21;
/**
 * A number as Meute wrote it. Meute can report a ceiling thousands of digits wide; past 21 digits only the first
 * ones and the digit count are shown, so no value can run out of the card. Display only: never the `expect` token.
 */
const shown = (value: string | null) => {
  const whole = (value ?? "").split(".")[0] ?? "";
  return whole.length > WIDEST_SHOWN ? `${whole.slice(0, 6)}… (${whole.length} digits)` : value;
};
const phrase = (c: Ceiling) =>
  c.kind === "cost" ? `$${shown(c.value)} a week` : c.kind === "runs" ? `${shown(c.value)} runs a week` : "no ceiling";
/** The compare-and-set token Meute expects: exactly what was last read. */
const expectOf = (c: Ceiling) => (c.kind ? `${c.kind}:${c.value}` : "none");

/** The permanent weekly ceiling. Changing it needs Meute's separate `budget` scope on the plugin's token. */
export function BudgetCard({ theme }: { theme: PluginTheme }) {
  const read = useRpc(budgetRpc);
  const write = useRpc(budgetSetRpc);
  const { state, now, refresh } = usePolled(read, {}, POLL_MS);
  const [kind, setKind] = useState<"cost" | "runs">("cost");
  const [amount, setAmount] = useState("");
  // What the operator agreed to: the cap as read when the confirmation opened, and the proposal.
  const [pending, setPending] = useState<{ kind: "cost" | "runs"; amount: string; expect: string; from: Ceiling } | null>(null);
  // After a write attempt the form stays shut until a newer read has arrived.
  const [lockedOn, setLockedOn] = useState<unknown>(null);
  const [message, setMessage] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const inFlight = useRef(false);
  const stale = freshness(state, now, POLL_MS).stale;
  const data = state.data;
  const valid = AMOUNT.test(amount.trim()) && Number(amount) > 0 && (kind === "cost" || /^[0-9]+$/.test(amount.trim()));
  const settled = data !== undefined && data !== lockedOn;
  // The confirmation dies with the view it was made on: another change, a stale read or a lost permission.
  useEffect(() => {
    if (pending !== null && !submitting && (!data || stale || !data.canSet || expectOf(data.manifest) !== pending.expect)) {
      setPending(null);
    }
  });
  if (state.error?.code === "disabled") return null;

  const submit = async () => {
    if (!pending || !data || !data.canSet || inFlight.current || stale) return;
    inFlight.current = true;
    setSubmitting(true);
    setMessage("");
    setLockedOn(data);
    try {
      const result = await write({ kind: pending.kind, amount: pending.amount, expect: pending.expect });
      if (result.ok) {
        setMessage(result.data.changed
          ? `Weekly cap: ${phrase(result.data.old)} → ${phrase(result.data.new)}. Takes effect at the next run.`
          : `The cap is already ${phrase(result.data.new)}.`);
        setAmount("");
      } else {
        setMessage(result.error.message);
      }
    } catch {
      setMessage("Paseo did not receive a reply. Check the cap before trying again.");
    } finally {
      inFlight.current = false;
      setPending(null);
      setSubmitting(false);
      refresh();
    }
  };

  const muted = { color: theme.colors.foregroundMuted };
  return (
    <Card theme={theme} title="Weekly budget">
      <FreshnessBanner theme={theme} state={state} now={now} baseMs={POLL_MS} />
      {message ? <Text accessibilityLiveRegion="polite" style={{ color: theme.colors.foreground }}>{message}</Text> : null}
      {data ? (
        <View style={{ gap: 4 }}>
          <Text style={{ color: theme.colors.foreground }}>Cap: {phrase(data.manifest)}</Text>
          {data.override.length > 0 ? <Text style={{ color: theme.colors.statusWarning }}>
            A temporary override is in force: the effective cap is {phrase(data.effective)}.
          </Text> : null}
          <Text style={muted}>
            Week {data.week}: ${shown(data.spent)} spent{data.remaining !== null ? `, $${shown(data.remaining)} left` : ""}
          </Text>
        </View>
      ) : null}
      {data && !data.canSet ? <Text style={muted}>
        This connection can read the cap but not change it: its token has no budget permission.
      </Text> : null}
      {data?.canSet && !stale && settled ? (
        <View style={{ gap: 8 }}>
          <View style={{ flexDirection: "row", gap: 8 }}>
            <ActionButton theme={theme} label={kind === "cost" ? "Dollars ✓" : "Dollars"}
              onPress={() => { setKind("cost"); setPending(null); }} />
            <ActionButton theme={theme} label={kind === "runs" ? "Runs ✓" : "Runs"}
              onPress={() => { setKind("runs"); setPending(null); }} />
          </View>
          <TextInput
            accessibilityLabel={kind === "cost" ? "New weekly cap in dollars" : "New weekly cap in runs"}
            placeholder={kind === "cost" ? "Dollars per week, e.g. 20" : "Runs per week, e.g. 12"}
            placeholderTextColor={theme.colors.foregroundMuted}
            keyboardType="decimal-pad"
            autoCapitalize="none"
            autoCorrect={false}
            value={amount}
            onChangeText={(value) => { setAmount(value); setPending(null); }}
            editable={!submitting}
            style={{ color: theme.colors.foreground, borderColor: theme.colors.border,
              borderWidth: 1, borderRadius: 8, padding: 10 }}
          />
          {pending ? (
            <View style={{ gap: 8 }}>
              <Text style={{ color: theme.colors.foreground }}>
                Change the permanent weekly cap from {phrase(pending.from)} to {phrase({ kind: pending.kind, value: pending.amount })}?
              </Text>
              {!submitting ? (
                <View style={{ flexDirection: "row", gap: 8 }}>
                  <ActionButton theme={theme} label="Confirm new cap" onPress={() => void submit()} />
                  <ActionButton theme={theme} label="Cancel" onPress={() => setPending(null)} />
                </View>
              ) : null}
            </View>
          ) : valid && !submitting ? (
            <ActionButton theme={theme} label="Change weekly cap" onPress={() => setPending({ kind, amount: amount.trim(), expect: expectOf(data.manifest), from: data.manifest })} />
          ) : null}
        </View>
      ) : null}
      <ActionButton theme={theme} label="Refresh weekly budget" onPress={refresh} />
    </Card>
  );
}
