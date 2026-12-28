import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc } from "@getpaseo/plugin/client";
import { ScrollView } from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import { Text, View } from "react-native";
import { resultsRpc } from "../shared/contracts";
import { ActionButton, Badge, Card, Chip, FreshnessBanner } from "./common";
import {
  CHECKS_SNAPSHOT_NOTE, EMPTY_RESULTS, filterResults, NO_MATCH, NOT_REPORTED, resultView, type ResultFilter,
} from "./results-model";
import { usePolled } from "./use-polled";
import { freshness } from "./viewmodel";

// `meute results` only reads three small state files, but it starts a python process: poll gently.
const RESULTS_POLL_MS = 30_000;

interface Props {
  theme: PluginTheme;
  compact: boolean;
}

function Line({ theme, label, children }: { theme: PluginTheme; label: string; children: string }) {
  return (
    <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>
      {`${label}: `}
      <Text style={{ color: theme.colors.foreground }}>{children}</Text>
    </Text>
  );
}

/** Read-only: where each tier-3 ticket stands. Gated by nothing but the Meute settings, like the inbox. */
export function Results({ theme, compact }: Props) {
  const call = useRpc(resultsRpc);
  const { state, loading, now, refresh } = usePolled(call, {}, RESULTS_POLL_MS);
  const stale = freshness(state, now, RESULTS_POLL_MS).stale;
  const data = state.data;
  // The choice lives here only: nothing is stored or sent.
  const [filter, setFilter] = useState<ResultFilter>("all");
  const [chosenRepo, setChosenRepo] = useState<string | null>(null);
  const view = filterResults(data?.results ?? [], filter, chosenRepo);
  // With unreadable or cut answers, the counts are not of every ticket.
  const listed = data && (data.unreadable > 0 || data.truncated) ? "listed " : "";
  const muted = { color: theme.colors.foregroundMuted };

  return (
    <ScrollView contentContainerStyle={{ padding: compact ? 12 : 20, gap: 12 }}>
      <FreshnessBanner theme={theme} state={state} now={now} baseMs={RESULTS_POLL_MS} onFixed={refresh} />
      <Text style={muted}>{CHECKS_SNAPSHOT_NOTE}</Text>
      {data && data.unreadable > 0 ? (
        <Text style={{ color: theme.colors.statusWarning }}>
          {`${data.unreadable} ticket(s) could not be read: this list is incomplete.`}
        </Text>
      ) : null}
      {data?.truncated ? (
        <Text style={{ color: theme.colors.statusWarning }}>More tickets exist than Meute lists here; these are the newest.</Text>
      ) : null}
      {data === undefined ? (
        <Text style={muted}>{loading ? "Loading…" : state.error ? "The results are unavailable." : "No data"}</Text>
      ) : data.results.length === 0 ? (
        <Text style={muted}>{data.unreadable > 0 ? "No ticket could be read." : EMPTY_RESULTS}</Text>
      ) : null}
      {data && data.results.length > 0 ? (
        <>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
            {view.chips.map(({ id, label }) => (
              <Chip key={id} theme={theme} label={label} selected={filter === id} onPress={() => setFilter(id)} />
            ))}
          </View>
          {view.repos.length > 0 ? (
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
              <Chip theme={theme} label="All repos" selected={view.repo === null} onPress={() => setChosenRepo(null)} />
              {view.repos.map((name) => (
                <Chip key={name} theme={theme} label={name} selected={view.repo === name} onPress={() => setChosenRepo(name)} />
              ))}
            </View>
          ) : null}
          <Text style={muted}>{`${view.shown.length} of ${data.results.length} ${listed}tickets`}</Text>
          {view.shown.length === 0 ? <Text style={muted}>{NO_MATCH}</Text> : null}
        </>
      ) : null}
      {view.shown.map((row, index) => {
        const card = resultView(row, stale);
        return (
          <Card key={`${row.key ?? "unnamed"}-${index}`} theme={theme}>
            <Text accessibilityRole="header" numberOfLines={2} style={{ color: theme.colors.foreground, fontSize: 15, opacity: stale ? 0.5 : 1 }}>
              {card.title}
            </Text>
            <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
              <Badge theme={theme} tone={card.stage.tone} label={`stage: ${card.stage.label}`} />
              {card.outcome ? <Badge theme={theme} tone={card.outcome.tone} label={card.outcome.label} /> : null}
            </View>
            <View style={{ flexDirection: "row", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
              <Text style={muted}>Review verdict:</Text>
              <Badge theme={theme} tone={card.verdict.tone} label={card.verdict.text} />
            </View>
            <Line theme={theme} label="Reviewed commit">{card.reviewedHead}</Line>
            <Line theme={theme} label="Branch">{card.branch}</Line>
            <View style={{ flexDirection: "row", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
              <Text style={muted}>Draft PR:</Text>
              {card.prUrl !== null ? (
                // Selectable text, never a tappable link: this client opens nothing a Meute file named.
                <Text selectable style={{ color: theme.colors.foreground }}>{card.prUrl}</Text>
              ) : (
                <Text style={{ color: theme.colors.foreground }}>{NOT_REPORTED}</Text>
              )}
            </View>
            <View style={{ flexDirection: "row", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
              <Text style={muted}>Checks:</Text>
              <Badge theme={theme} tone={card.checks.tone} label={card.checks.text} />
            </View>
            <Line theme={theme} label="Last log line for this ticket">{card.updated}</Line>
          </Card>
        );
      })}
      <ActionButton theme={theme} label="Refresh results" onPress={refresh} />
    </ScrollView>
  );
}
