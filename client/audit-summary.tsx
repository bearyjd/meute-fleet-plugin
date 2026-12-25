import type { PluginTheme } from "@getpaseo/plugin";
import { useMemo, useState } from "react";
import { Text, View } from "react-native";
import type { Finding } from "../shared/contracts";
import { sanitizeText } from "../shared/validate";
import { ActionButton } from "./common";
import { auditTotalLine, auditTotals } from "./viewmodel";

/** `findings`: those of the repos picked, before any other filter. */
export function AuditSummary({ theme, findings, stale }: { theme: PluginTheme; findings: readonly Finding[]; stale: boolean }) {
  const [open, setOpen] = useState(false);
  const totals = useMemo(() => (open ? auditTotals(findings) : []), [open, findings]);
  if (findings.length === 0) return null;
  return (
    <View style={{ gap: 8 }}>
      <ActionButton theme={theme} label={open ? "Hide totals by audit" : "Show totals by audit"} onPress={() => setOpen(!open)} />
      {open ? (
        <View style={{ gap: 4, opacity: stale ? 0.5 : 1 }}>
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>
            All findings of the repos picked, whatever the other filters say.
          </Text>
          {totals.map((entry) => (
            <Text key={entry.audit} style={{ color: theme.colors.foreground }}>{sanitizeText(auditTotalLine(entry), 400)}</Text>
          ))}
        </View>
      ) : null}
    </View>
  );
}
