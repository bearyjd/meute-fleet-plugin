// The "Needs you" section: what waits for the operator, and whether the fleet is healthy. It only reads,
// and only these four sources, at most three at once: the server refuses more than 4 concurrent Meute children.
import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc } from "@getpaseo/plugin/client";
import { ScrollView } from "@getpaseo/plugin/client/ui";
import { Text, View } from "react-native";
import { healthRpc, listFindingsRpc, resultsRpc, roadmapRpc } from "../shared/contracts";
import { ActionButton, Card, FreshnessBanner, toneColor } from "./common";
import { HEALTH_POLL_MS, LIST_POLL_MS, overviewView, type Source } from "./overview-model";
import { inTurn, type Turns } from "./turns";
import { usePolled } from "./use-polled";
import type { TextTone } from "./viewmodel";

interface Props {
  theme: PluginTheme;
  compact: boolean;
  /** Kept by the Fleet screen: this section unmounts when another is chosen, and its open calls must still count. */
  turns: Turns;
  onOpen(section: "inbox" | "roadmap" | "results" | "run"): void;
  /** Opens the inbox with its filters set to the findings counted as new. */
  onShowNew(): void;
}

/** No `onFixed` for the banner: it would offer "Fix permissions", and this section has no write action. */
function SourceCard({ theme, title, source, baseMs, lines, open, onOpen, more }: {
  theme: PluginTheme; title: string; source: Source<unknown>; baseMs: number; lines: readonly TextTone[]; open: string; onOpen(): void;
  more?: { label: string; onPress(): void } | undefined;
}) {
  return (
    <Card theme={theme} title={title}>
      <FreshnessBanner theme={theme} state={source.state} now={source.now} baseMs={baseMs} />
      {lines.map((line, index) => <Text key={index} style={{ color: toneColor(theme, line.tone) }}>{line.text}</Text>)}
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        <ActionButton theme={theme} label={open} onPress={onOpen} />
        {more ? <ActionButton theme={theme} label={more.label} onPress={more.onPress} /> : null}
      </View>
    </Card>
  );
}

export function Overview({ theme, compact, turns, onOpen, onShowNew }: Props) {
  const findings = usePolled(inTurn(turns.findings, useRpc(listFindingsRpc)), {}, LIST_POLL_MS);
  const roadmap = usePolled(inTurn(turns.roadmap, useRpc(roadmapRpc)), {}, LIST_POLL_MS);
  const health = usePolled(inTurn(turns.health, useRpc(healthRpc)), {}, HEALTH_POLL_MS);
  // After findings: the first call of each starts in this order.
  const results = usePolled(inTurn(turns.results, useRpc(resultsRpc)), {}, LIST_POLL_MS);
  const view = overviewView(findings, roadmap, health, results);
  return (
    <ScrollView contentContainerStyle={{ padding: compact ? 12 : 20, gap: 12 }}>
      {view.nothingWaiting ? <Text style={{ color: toneColor(theme, "success"), fontSize: 20, fontWeight: "600" }}>Nothing is waiting for you</Text> : null}
      <SourceCard theme={theme} title="Findings" source={findings} baseMs={LIST_POLL_MS} lines={view.findings}
        open="Open Inbox" onOpen={() => onOpen("inbox")}
        more={view.newCount > 0 ? { label: "Show the new findings", onPress: onShowNew } : undefined} />
      <SourceCard theme={theme} title="Roadmap" source={roadmap} baseMs={LIST_POLL_MS} lines={view.roadmap}
        open="Open Roadmap" onOpen={() => onOpen("roadmap")} />
      <SourceCard theme={theme} title="Tickets" source={results} baseMs={LIST_POLL_MS} lines={view.tickets}
        open="Open Results" onOpen={() => onOpen("results")} />
      <SourceCard theme={theme} title="Fleet health" source={health} baseMs={HEALTH_POLL_MS} lines={view.health}
        open="Open Health & run" onOpen={() => onOpen("run")} />
    </ScrollView>
  );
}
