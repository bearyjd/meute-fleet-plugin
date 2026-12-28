import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc } from "@getpaseo/plugin/client";
import { FlatList } from "@getpaseo/plugin/client/ui";
import { useMemo, useSyncExternalStore } from "react";
import { Pressable, Text, TextInput, View } from "react-native";
import { listFindingsRpc, type Finding } from "../shared/contracts";
import { isGithubPullUrl } from "../shared/results";
import { sanitizeText } from "../shared/validate";
import { AuditSummary } from "./audit-summary";
import { ActionButton, Badge, Chip, FreshnessBanner } from "./common";
import { repoSelection } from "./repo-selection";
import { usePolled } from "./use-polled";
import {
  countInOtherRepos, DEFAULT_INBOX_FILTERS, effectiveRepos, filterFindings, findingStatus, freshness, MAX_SEARCH_CHARS, pickerRepos, reportAge,
  SEVERITY_FILTERS, severityTone, sortFindings, sortOldestFirst, toggleRepo, type InboxFilters,
} from "./viewmodel";

const INBOX_POLL_MS = 30_000; // findings --json parses every report, so poll gently
const STATES: ReadonlyArray<{ value: InboxFilters["state"]; label: string }> = [
  { value: "all", label: "All" },
  { value: "new", label: "New" },
  { value: "open", label: "Open" },
  { value: "dismissed", label: "Dismissed" },
];
const ORDERS: ReadonlyArray<{ value: InboxFilters["order"]; label: string }> = [
  { value: "severity", label: "Most severe first" },
  { value: "oldest", label: "Oldest first" },
];

interface Props {
  theme: PluginTheme;
  compact: boolean;
  filters: InboxFilters;
  onFilters(next: InboxFilters): void;
  /** `order`: the ids of the rows shown when this one was pressed, in their order. */
  onSelect(id: string, order: readonly string[]): void;
}

function Row({ theme, finding, stale, now, onSelect }: {
  theme: PluginTheme; finding: Finding; stale: boolean; now: number; onSelect(id: string): void;
}) {
  const { group, label } = findingStatus(finding);
  const age = reportAge(finding.report, now);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${finding.severity} ${finding.id}: ${finding.title}, ${label}${finding.location ? `, at ${finding.location}` : ""}${age ? `, ${age}` : ""}${stale ? ", not current" : ""}`}
      onPress={() => onSelect(finding.id)}
      style={{ paddingVertical: 12, paddingHorizontal: 4, gap: 4, borderBottomWidth: 1, borderBottomColor: theme.colors.border, opacity: stale ? 0.5 : 1 }}
    >
      <Text numberOfLines={1} style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>{finding.id}</Text>
      <Text numberOfLines={2} style={{ color: theme.colors.foreground, fontSize: 15 }}>{finding.title}</Text>
      {finding.location ? (
        <Text numberOfLines={1} style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>{finding.location}</Text>
      ) : null}
      {age ? <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>{age}</Text> : null}
      <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
        <Badge theme={theme} tone={severityTone(finding.severity)} label={finding.severity} />
        <Badge theme={theme} tone={group === "dismissed" || group === "closed" ? "muted" : "warning"} label={label} />
        {finding.verdict && finding.verdict !== label ? <Badge theme={theme} tone="muted" label={`verdict: ${finding.verdict}`} /> : null}
      </View>
      {isGithubPullUrl(finding.pr) ? <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>{finding.pr}</Text> : null}
    </Pressable>
  );
}

export function Inbox({ theme, compact, filters, onFilters, onSelect }: Props) {
  const call = useRpc(listFindingsRpc);
  const { state, loading, now, refresh } = usePolled(call, {}, INBOX_POLL_MS);
  const stale = freshness(state, now, INBOX_POLL_MS).stale;
  const filtered = filters.state !== DEFAULT_INBOX_FILTERS.state || filters.severity !== DEFAULT_INBOX_FILTERS.severity
    || filters.text !== DEFAULT_INBOX_FILTERS.text;
  const all = state.data?.findings;
  const remembered = useSyncExternalStore(repoSelection.subscribe, repoSelection.get);
  const repos = useMemo(() => (all ? pickerRepos(all) : []), [all]);
  const picked = useMemo(() => effectiveRepos(remembered, repos), [remembered, repos]);
  const visible = useMemo(() => {
    const sort = filters.order === "oldest" ? sortOldestFirst : sortFindings;
    return all ? sort(filterFindings(all, { ...filters, repo: "", repos: picked })) : [];
  }, [all, filters, picked]);
  const elsewhere = useMemo(() => (all ? countInOtherRepos(all, filters, picked) : 0), [all, filters, picked]);
  const ofPicked = useMemo(() => (all ? filterFindings(all, { ...DEFAULT_INBOX_FILTERS, repo: "", repos: picked }) : []), [all, picked]);

  const header = (
    <View style={{ gap: 10, paddingBottom: 8 }}>
      {state.data && state.data.skipped > 0 ? (
        <Text style={{ color: theme.colors.statusWarning }}>
          {`${state.data.skipped} report(s) could not be read: this list may be incomplete.`}
        </Text>
      ) : null}
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        {STATES.map((option) => (
          <Chip key={option.value} theme={theme} label={option.label} selected={filters.state === option.value}
            onPress={() => onFilters({ ...filters, state: option.value })} />
        ))}
      </View>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        <Chip theme={theme} label="Any severity" selected={filters.severity === ""} onPress={() => onFilters({ ...filters, severity: "" })} />
        {SEVERITY_FILTERS.map((severity) => (
          <Chip key={severity} theme={theme} label={severity} selected={filters.severity === severity}
            onPress={() => onFilters({ ...filters, severity })} />
        ))}
      </View>
      {repos.length > 0 ? (
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
          <Chip theme={theme} label="All repos" selected={picked.length === 0} onPress={() => repoSelection.set([])} />
          {repos.map((repo) => (
            <Chip key={repo} theme={theme} label={sanitizeText(repo, 128)} selected={picked.includes(repo)}
              onPress={() => repoSelection.set(toggleRepo(remembered, repo))} />
          ))}
        </View>
      ) : null}
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        {ORDERS.map((option) => (
          <Chip key={option.value} theme={theme} label={option.label} selected={filters.order === option.value}
            onPress={() => onFilters({ ...filters, order: option.value })} />
        ))}
      </View>
      <View style={{ flexDirection: compact ? "column" : "row", gap: 8, alignItems: compact ? "flex-start" : "center" }}>
        <Text style={{ color: theme.colors.foregroundMuted }}>
          {all ? `${visible.length} of ${all.length} findings` : loading ? "Loading…" : "No data"}
        </Text>
        <ActionButton theme={theme} label="Refresh" onPress={refresh} />
        {filtered ? (
          <ActionButton theme={theme} label="Clear filters" onPress={() => onFilters({ ...DEFAULT_INBOX_FILTERS, order: filters.order })} />
        ) : null}
      </View>
      {elsewhere > 0 ? (
        <Text style={{ color: theme.colors.foregroundMuted }}>
          {`${elsewhere} more ${elsewhere === 1 ? "matches" : "match"} in repos that are not picked`}
        </Text>
      ) : null}
      <AuditSummary theme={theme} findings={ofPicked} stale={stale} />
    </View>
  );

  // The banner sits above the list, not in its header, so it does not scroll away. So does the search box, so
  // that a new list never remounts it and takes the focus.
  return (
    <View style={{ flex: 1 }}>
      <View style={{ paddingHorizontal: compact ? 12 : 20 }}>
        <FreshnessBanner theme={theme} state={state} now={now} baseMs={INBOX_POLL_MS} onFixed={refresh} />
        <TextInput
          accessibilityLabel="Search findings" placeholder="Search title, location, id or repo" placeholderTextColor={theme.colors.foregroundMuted}
          autoCapitalize="none" autoCorrect={false} maxLength={MAX_SEARCH_CHARS} value={filters.text}
          onChangeText={(text) => onFilters({ ...filters, text })}
          style={{ color: theme.colors.foreground, borderColor: theme.colors.border, borderWidth: 1, borderRadius: 8, padding: 10, marginTop: 8 }}
        />
      </View>
      <FlatList
        data={visible}
        keyExtractor={(finding: Finding) => finding.id}
        renderItem={({ item }: { item: Finding }) => (
          <Row theme={theme} finding={item} stale={stale} now={now} onSelect={(id) => onSelect(id, visible.map((finding) => finding.id))} />
        )}
        ListHeaderComponent={header}
        ListEmptyComponent={
          <Text style={{ color: theme.colors.foregroundMuted, paddingVertical: 16 }}>
            {all ? "No findings match these filters." : state.error ? "The inbox is unavailable." : ""}
          </Text>
        }
        contentContainerStyle={{ padding: compact ? 12 : 20 }}
      />
    </View>
  );
}
