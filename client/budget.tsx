import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc } from "@getpaseo/plugin/client";
import { useRef, useState } from "react";
import { Text, TextInput, View } from "react-native";
import { budgetRpc, budgetSetRpc } from "../shared/contracts";
import { ActionButton, Card, FreshnessBanner } from "./common";
import { usePolled } from "./use-polled";
import { freshness } from "./viewmodel";

const POLL_MS = 30_000;
const AMOUNT = /^[0-9]{1,5}(\.[0-9]{1,2})?$/;
type Ceiling = { kind: "cost" | "runs" | null; value: string | null };

const phrase = (c: Ceiling) =>
  c.kind === "cost" ? `$${c.value} a week` : c.kind === "runs" ? `${c.value} runs a week` : "no ceiling";
/** The compare-and-set token Meute expects: exactly what was last read. */
const expectOf = (c: Ceiling) => (c.kind ? `${c.kind}:${c.value}` : "none");

/** The permanent weekly ceiling. Changing it needs Meute's separate `budget` scope on the plugin's token. */
export function BudgetCard({ theme }: { theme: PluginTheme }) {
  const read = useRpc(budgetRpc);
  const write = useRpc(budgetSetRpc);
  const { state, now, refresh } = usePolled(read, {}, POLL_MS);
  const [kind, setKind] = useState<"cost" | "runs">("cost");
  const [amount, setAmount] = useState("");
  const [confirming, setConfirming] = useState(false);
  const [message, setMessage] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const inFlight = useRef(false);
  const stale = freshness(state, now, POLL_MS).stale;
  const data = state.data;
  if (state.error?.code === "disabled") return null;
  const valid = AMOUNT.test(amount.trim()) && Number(amount) > 0;

  const submit = async () => {
    if (!data || inFlight.current || stale || !valid) return;
    inFlight.current = true;
    setSubmitting(true);
    setMessage("");
    try {
      const result = await write({ kind, amount: amount.trim(), expect: expectOf(data.manifest) });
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
      setConfirming(false);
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
            Week {data.week}: ${data.spent} spent{data.remaining !== null ? `, $${data.remaining} left` : ""}
          </Text>
        </View>
      ) : null}
      {data && !data.canSet ? <Text style={muted}>
        This connection can read the cap but not change it: its token has no budget permission.
      </Text> : null}
      {data?.canSet && !stale ? (
        <View style={{ gap: 8 }}>
          <View style={{ flexDirection: "row", gap: 8 }}>
            <ActionButton theme={theme} label={kind === "cost" ? "Dollars ✓" : "Dollars"}
              onPress={() => { setKind("cost"); setConfirming(false); }} />
            <ActionButton theme={theme} label={kind === "runs" ? "Runs ✓" : "Runs"}
              onPress={() => { setKind("runs"); setConfirming(false); }} />
          </View>
          <TextInput
            accessibilityLabel={kind === "cost" ? "New weekly cap in dollars" : "New weekly cap in runs"}
            placeholder={kind === "cost" ? "Dollars per week, e.g. 20" : "Runs per week, e.g. 12"}
            placeholderTextColor={theme.colors.foregroundMuted}
            keyboardType="decimal-pad"
            autoCapitalize="none"
            autoCorrect={false}
            value={amount}
            onChangeText={(value) => { setAmount(value); setConfirming(false); }}
            editable={!submitting}
            style={{ color: theme.colors.foreground, borderColor: theme.colors.border,
              borderWidth: 1, borderRadius: 8, padding: 10 }}
          />
          {confirming && valid ? (
            <View style={{ gap: 8 }}>
              <Text style={{ color: theme.colors.foreground }}>
                Change the permanent weekly cap from {phrase(data.manifest)} to {phrase({ kind, value: amount.trim() })}?
              </Text>
              {!submitting ? (
                <View style={{ flexDirection: "row", gap: 8 }}>
                  <ActionButton theme={theme} label="Confirm new cap" onPress={() => void submit()} />
                  <ActionButton theme={theme} label="Cancel" onPress={() => setConfirming(false)} />
                </View>
              ) : null}
            </View>
          ) : valid && !submitting ? (
            <ActionButton theme={theme} label="Change weekly cap" onPress={() => setConfirming(true)} />
          ) : null}
        </View>
      ) : null}
      <ActionButton theme={theme} label="Refresh weekly budget" onPress={refresh} />
    </Card>
  );
}
