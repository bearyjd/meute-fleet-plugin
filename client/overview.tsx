// The "Needs you" section: what waits for the operator, and whether the fleet is healthy. It only reads,
// and only these three sources: the server refuses more than 4 concurrent Meute children.
import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc } from "@getpaseo/plugin/client";
import { ScrollView } from "@getpaseo/plugin/client/ui";
import { Text } from "react-native";
import { healthRpc, listFindingsRpc, roadmapRpc } from "../shared/contracts";
import { ActionButton, Card, FreshnessBanner, toneColor } from "./common";
import { HEALTH_POLL_MS, LIST_POLL_MS, overviewView, type Source } from "./overview-model";
import { usePolled } from "./use-polled";
import type { TextTone } from "./viewmodel";

interface Props {
  theme: PluginTheme;
  compact: boolean;
  onOpen(section: "inbox" | "roadmap" | "run"): void;
}

/** No `onFixed` for the banner: it would offer "Fix permissions", and this section has no write action. */
function SourceCard({ theme, title, source, baseMs, lines, open, onOpen }: {
  theme: PluginTheme; title: string; source: Source<unknown>; baseMs: number; lines: readonly TextTone[]; open: string; onOpen(): void;
}) {
  return (
    <Card theme={theme} title={title}>
      <FreshnessBanner theme={theme} state={source.state} now={source.now} baseMs={baseMs} />
      {lines.map((line, index) => <Text key={index} style={{ color: toneColor(theme, line.tone) }}>{line.text}</Text>)}
      <ActionButton theme={theme} label={open} onPress={onOpen} />
    </Card>
  );
}

export function Overview({ theme, compact, onOpen }: Props) {
  const findings = usePolled(useRpc(listFindingsRpc), {}, LIST_POLL_MS);
  const roadmap = usePolled(useRpc(roadmapRpc), {}, LIST_POLL_MS);
  const health = usePolled(useRpc(healthRpc), {}, HEALTH_POLL_MS);
  const view = overviewView(findings, roadmap, health);
  return (
    <ScrollView contentContainerStyle={{ padding: compact ? 12 : 20, gap: 12 }}>
      {view.nothingWaiting ? <Text style={{ color: toneColor(theme, "success"), fontSize: 20, fontWeight: "600" }}>Nothing is waiting for you</Text> : null}
      <SourceCard theme={theme} title="Findings" source={findings} baseMs={LIST_POLL_MS} lines={view.findings}
        open="Open Inbox" onOpen={() => onOpen("inbox")} />
      <SourceCard theme={theme} title="Roadmap" source={roadmap} baseMs={LIST_POLL_MS} lines={view.roadmap}
        open="Open Roadmap" onOpen={() => onOpen("roadmap")} />
      <SourceCard theme={theme} title="Fleet health" source={health} baseMs={HEALTH_POLL_MS} lines={view.health}
        open="Open Health & run" onOpen={() => onOpen("run")} />
    </ScrollView>
  );
}
