import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc } from "@getpaseo/plugin/client";
import { FlatList } from "@getpaseo/plugin/client/ui";
import { useEffect, useRef, useState, type ReactElement } from "react";
import { Pressable, Text, TextInput, View } from "react-native";
import { type ManagedRun, repoReviewRpc, scopeRpc, scopeSetRpc, type ScopeData, type ScopeRepo, type ScopeSetInput } from "../shared/contracts";
import {
  everyText, filterRepos, FIT_WEEKS, fitScope, githubName, limitText, MAX_SPEC, pick, type Picks, projectScope, REVIEW_UNCONFIRMED, runsNeeded,
  type ScopeFilter, scopeRequest, wanted,
} from "../shared/scope";
import { ActionButton, Badge, Card, Chip, FreshnessBanner } from "./common";
import { newKey } from "./decide";
import { usePolled } from "./use-polled";
import { freshness } from "./viewmodel";

const POLL_MS = 30_000;
// Only while GitHub is loading, which is short. Each read makes Meute build the whole list, so a run, which can
// take an hour, does not speed it up. The list goes stale after two periods, and the next read starts after one:
// an answer has one period to arrive, and Meute can take 8 seconds over its git questions alone.
const WAIT_MS = 10_000;
const FILTERS: ReadonlyArray<{ id: ScopeFilter; label: string }> = [
  { id: "all", label: "All" }, { id: "on", label: "In scope" }, { id: "off", label: "Off" }, { id: "new", label: "Not added" },
];
/** What a review will do once confirmed: a listed repo, or a GitHub name that was typed. */
type Review = { key: string; name: string; task: string; add: ScopeSetInput["add"][number] | null };

/**
 * What an accepted review's run says. Meute keeps the phase "launching" when its launch command failed or gave no
 * answer, and then gives a reason; a launch that went well has none. An exit code beside a live phase is a run that is ending.
 */
function reviewOutcome({ phase, exit_code: exit, reason }: ManagedRun): "started" | "over" | "unconfirmed" {
  if (phase === "finished" && exit === 0) return "started";
  if (phase === "stopped" || (phase === "finished" && exit !== null)) return "over";
  return (phase === "launching" || phase === "running") && exit === null && !reason ? "started" : "unconfirmed";
}

function ago(iso: string, now: number): string {
  const at = Date.parse(iso);
  if (Number.isNaN(at)) return "never";
  const days = Math.floor((now - at) / 86_400_000);
  return days < 1 ? "today" : days === 1 ? "yesterday" : days < 60 ? `${days} days ago` : `${Math.round(days / 30.4)} months ago`;
}

function Switch({ theme, label, on, changed, disabled, onPress }: {
  theme: PluginTheme; label: string; on: boolean; changed: boolean; disabled: boolean; onPress(): void;
}) {
  return (
    <Pressable
      accessibilityRole="switch" accessibilityLabel={label} accessibilityState={{ checked: on, disabled }}
      aria-checked={on} // react-native-web ignores accessibilityState; it takes aria-disabled from `disabled`
      disabled={disabled} hitSlop={10} onPress={onPress}
      style={{
        width: 42, height: 24, borderRadius: 12, padding: 2, borderWidth: 1, justifyContent: "center",
        alignItems: on ? "flex-end" : "flex-start", opacity: disabled ? 0.5 : 1,
        borderColor: changed ? theme.colors.statusWarning : on ? theme.colors.accent : theme.colors.border,
        backgroundColor: on ? theme.colors.accent : theme.colors.surface1,
      }}
    >
      <View style={{ width: 18, height: 18, borderRadius: 9, backgroundColor: on ? theme.colors.accentForeground : theme.colors.foregroundMuted }} />
    </Pressable>
  );
}

function Field({ theme, label, placeholder, value, onChange }: {
  theme: PluginTheme; label: string; placeholder: string; value: string; onChange(value: string): void;
}) {
  return (
    <TextInput
      accessibilityLabel={label} placeholder={placeholder} placeholderTextColor={theme.colors.foregroundMuted}
      autoCapitalize="none" autoCorrect={false} maxLength={MAX_SPEC} value={value} onChangeText={onChange}
      style={{ color: theme.colors.foreground, borderColor: theme.colors.border, borderWidth: 1, borderRadius: 8, padding: 10 }}
    />
  );
}

function Stat({ theme, value, label }: { theme: PluginTheme; value: string; label: string }) {
  return (
    <View style={{ flexGrow: 1, flexBasis: 130 }}>
      <Text style={{ color: theme.colors.foreground, fontSize: 20, fontWeight: "600" }}>{value}</Text>
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>{label}</Text>
    </View>
  );
}

function Capacity({ theme, data, picks, locked, onFit }: {
  theme: PluginTheme; data: ScopeData; picks: Picks; locked: boolean; onFit(weeks: number): void;
}) {
  const cap = data.capacity;
  const plan = projectScope(cap, data.repos.filter((row) => wanted(row, picks)).length);
  return (
    <Card theme={theme}>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 12 }}>
        <Stat theme={theme} value={String(plan.on)} label="repos in scope" />
        <Stat theme={theme} value={everyText(plan.weeks)} label="each repo gets a run" />
        <Stat theme={theme} value={cap.runsPerWeek === null ? "?" : String(Math.round(cap.runsPerWeek * 10) / 10)} label="runs a week" />
        <Stat theme={theme} value={plan.cost === null ? "?" : `$${plan.cost.toFixed(2)}`}
          label={cap.ceiling.kind === "cost" ? `a week, of $${cap.ceiling.value}` : "a week, estimated"} />
      </View>
      <Text style={{ color: theme.colors.foregroundMuted }}>{limitText(cap)}</Text>
      {!cap.hostOk ? <Text style={{ color: theme.colors.statusWarning }}>The Meute host is busy or low on disk: a run started now would be skipped.</Text> : null}
      {cap.heldUntil ? <Text style={{ color: theme.colors.statusWarning }}>The fleet is paused until {new Date(cap.heldUntil).toLocaleString()}.</Text> : null}
      {cap.runsPerWeek && !locked ? (
        <View style={{ gap: 6 }}>
          <Text style={{ color: theme.colors.foreground }}>Fit the scope so each repo gets a run every</Text>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
            {FIT_WEEKS.map((weeks) => (
              <Chip key={weeks} theme={theme} label={weeks === 1 ? "week" : `${weeks} weeks`} onPress={() => onFit(weeks)} />
            ))}
          </View>
        </View>
      ) : null}
    </Card>
  );
}

/** What Meute works on and how thinly it is spread. Switches only collect changes; Apply sends them as one compare-and-set. */
export function Repos({ theme, compact }: { theme: PluginTheme; compact: boolean }) {
  const ask = useRpc(scopeRpc);
  const write = useRpc(scopeSetRpc);
  const start = useRpc(repoReviewRpc);
  const [baseMs, setBaseMs] = useState(POLL_MS);
  // Each list carries the number of writes begun or ended when it was asked for. One asked for before a write ended may
  // not show it, however late it arrives, so the list stays shut until one asked for afterwards is here.
  const writes = useRef(0);
  const read = async (input: Record<string, never>) => {
    const asked = writes.current;
    const answer = await ask(input);
    return answer.ok ? { ...answer, data: { ...answer.data, asked } } : answer;
  };
  const { state, loading, now, refresh } = usePolled(read, {}, baseMs);
  const [filter, setFilter] = useState<ScopeFilter>("all");
  const [query, setQuery] = useState("");
  const [picks, setPicks] = useState<Picks>(new Map());
  const [specs, setSpecs] = useState<ReadonlyMap<string, string>>(new Map());
  const [typedSpec, setTypedSpec] = useState("");
  const [tasks, setTasks] = useState<ReadonlyMap<string, string>>(new Map());
  const [review, setReview] = useState<Review | null>(null);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const data = state.data;
  const waiting = data !== undefined && data.github.loading;
  useEffect(() => setBaseMs(waiting ? WAIT_MS : POLL_MS), [waiting]);
  const padding = compact ? 12 : 20;
  const muted = { color: theme.colors.foregroundMuted, fontSize: 12 } as const;

  if (!data) {
    return (
      <View style={{ padding, gap: 12 }}>
        <FreshnessBanner theme={theme} state={state} now={now} baseMs={baseMs} onFixed={refresh} />
        <Text style={{ color: theme.colors.foregroundMuted }}>{loading ? "Reading your repos…" : "No repo list"}</Text>
        <ActionButton theme={theme} label="Refresh repos" onPress={refresh} />
      </View>
    );
  }

  const settled = !busy && data.asked === writes.current && !freshness(state, now, baseMs).stale;
  const canSet = data.canSet && data.writable && settled;
  const request = scopeRequest(data.repos, picks, specs);
  const before = everyText(projectScope(data.capacity, data.repos.filter((row) => row.state === "on").length).weeks);
  const after = everyText(projectScope(data.capacity, data.repos.filter((row) => wanted(row, picks)).length).weeks);
  const typed = githubName(query);
  const unlisted = typed !== null && data.github.account !== null
    && !data.repos.some((row) => row.github?.toLowerCase() === typed.toLowerCase()) ? typed : null;

  const act = async (work: () => Promise<string>) => {
    if (inFlight.current || !settled) return;
    inFlight.current = true;
    setBusy(true);
    setMessage("");
    writes.current += 1;
    try {
      setMessage(await work());
    } catch {
      setMessage("Paseo did not receive a reply. Check the list before trying again.");
    } finally {
      writes.current += 1;
      inFlight.current = false;
      setBusy(false);
      setReview(null);
      refresh();
    }
  };
  const apply = () => act(async () => {
    const result = await write({ expect: data.revision, enable: request.enable, disable: request.disable,
      add: request.add.map((item) => ({ ...item, enabled: true })) });
    if (!result.ok) return result.error.message;
    setPicks(new Map());
    setSpecs(new Map());
    return `Saved: ${result.data.enabled.length + result.data.added.length} switched on, ${result.data.disabled.length} switched off. It counts from the next run.`;
  });
  const addTyped = (github: string) => act(async () => {
    const result = await write({ expect: data.revision, enable: [], disable: [], add: [{ github, spec: typedSpec.trim(), enabled: true }] });
    if (!result.ok) return result.error.message;
    setQuery("");
    setTypedSpec("");
    return `Added ${result.data.added.join(", ")} to the scope.`;
  });
  const runReview = (wish: Review) => act(async () => {
    let name = wish.name;
    let added = ""; // said with any failure that follows: the list has changed by then
    if (wish.add) {
      // Added switched off: reviewed once, never scheduled.
      const change = await write({ expect: data.revision, enable: [], disable: [], add: [wish.add] });
      if (!change.ok) return change.error.message;
      name = change.data.added[0] ?? name;
      added = `Added ${name} to the list, switched off. `;
      setTypedSpec("");
    }
    const run = await start({ name, task: wish.task, requestKey: wish.key }).catch(() => null);
    if (run === null) return added + REVIEW_UNCONFIRMED;
    if (!run.ok) return added + run.error.message;
    const outcome = reviewOutcome(run.data);
    if (outcome === "unconfirmed") return added + REVIEW_UNCONFIRMED;
    if (outcome === "over") {
      return `${added}Meute accepted ${wish.task} on ${name}, but the run ended at once without success. Look at the newest manual run in Health & run.`;
    }
    return `Started ${wish.task} on ${name}. Its findings appear in the Inbox when it ends.`;
  });
  const fit = (weeks: number) => {
    const kept = [...picks].filter(([id]) => !id.startsWith("repo:"));
    setPicks(new Map([...fitScope(data.repos, data.capacity, weeks), ...kept]));
    const on = data.repos.filter((row) => row.state === "on").length;
    const more = runsNeeded(data.capacity, on, weeks);
    setMessage(more
      ? `Kept the most recently active repos. To keep all ${on} at that pace instead, ${more.runs} runs a week are needed${more.cost === null ? "" : `, about $${more.cost.toFixed(2)}`}${more.affordable ? ", which the ceiling allows" : ", which is over the ceiling"}: raise policy.daily_calendar on the Meute host.`
      : "Every configured repo fits at that pace.");
  };

  const confirmReview = (wish: Review, downloads: boolean): ReactElement => (
    <View style={{ gap: 8 }}>
      <Text style={{ color: theme.colors.foreground }}>
        Run {wish.task} on {wish.name} now? {downloads ? "Meute downloads it from GitHub, and its" : "Its"} code is sent to the model provider.
      </Text>
      {!busy && !settled ? <Text style={muted}>The list is not current. You can confirm once it has been read again.</Text> : null}
      {!busy ? (
        <View style={{ flexDirection: "row", gap: 8 }}>
          {settled ? <ActionButton theme={theme} label="Confirm review" onPress={() => void runReview(wish)} /> : null}
          <ActionButton theme={theme} label="Cancel review" onPress={() => setReview(null)} />
        </View>
      ) : null}
    </View>
  );

  const reviewPart = (row: ScopeRepo, spec: string): ReactElement | null => {
    if (data.running !== null && row.state !== "new" && data.running.split("/")[0] === row.name) {
      return <Badge theme={theme} tone="success" label="Reviewing…" />;
    }
    if (review?.name === row.name && (review.add === null) === (row.state !== "new")) return confirmReview(review, row.source !== "local");
    // A new repo is added first, which takes the `repos` scope and its one-line description.
    if (!data.canReview || !settled || data.running !== null || !row.ready || row.reviews.length === 0
      || (row.state === "new" && (!canSet || !spec))) return null;
    const task = tasks.get(row.id) ?? row.reviews[0]!;
    const next = row.reviews[(row.reviews.indexOf(task) + 1) % row.reviews.length]!;
    return (
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
        <ActionButton theme={theme} label={`Review ${row.name}`} onPress={() => {
          setReview({ key: newKey(), name: row.name, task, add: row.state === "new" ? { id: row.id, spec, enabled: false } : null });
        }} />
        {row.reviews.length > 1 ? (
          <Chip theme={theme} label={task} onPress={() => setTasks(new Map(tasks).set(row.id, next))} />
        ) : <Text style={muted}>{task}</Text>}
      </View>
    );
  };

  const renderRow = (row: ScopeRepo): ReactElement => {
    const on = wanted(row, picks);
    const changed = on !== (row.state === "on");
    const spec = specs.get(row.id) ?? row.description;
    const facts = [row.github, row.state === "new" ? null : `last run ${ago(row.lastRun, now)}`,
      row.activity ? `active ${ago(row.activity, now)}` : null, row.avgCost === null ? null : `$${row.avgCost.toFixed(2)} a run`];
    return (
      <View key={row.id} style={{
        flexDirection: "row", gap: 12, paddingVertical: 12, paddingHorizontal: padding, borderBottomWidth: 1,
        borderBottomColor: theme.colors.border, backgroundColor: changed ? theme.colors.surface1 : theme.colors.surface0,
      }}>
        <Switch theme={theme} label={`${row.name} in scope`} on={on} changed={changed} disabled={!canSet}
          onPress={() => setPicks(pick(picks, row, !on))} />
        <View style={{ flex: 1, gap: 6 }}>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
            <Text style={{ color: on ? theme.colors.foreground : theme.colors.foregroundMuted, fontWeight: "600" }}>{row.name}</Text>
            {row.private !== null ? <Badge theme={theme} tone="muted" label={row.private ? "private" : "public"} /> : null}
            {row.source !== "local" ? <Badge theme={theme} tone="muted" label="GitHub, no checkout needed" /> : null}
            {!row.ready ? <Badge theme={theme} tone="danger" label="checkout missing" /> : null}
          </View>
          <Text style={muted}>{facts.filter(Boolean).join("  ·  ")}</Text>
          {row.state === "new" && on ? (
            <Field theme={theme} label={`What ${row.name} is`} placeholder="One line on what it is (goes into every prompt)"
              value={spec} onChange={(value) => setSpecs(new Map(specs).set(row.id, value))} />
          ) : row.state === "new" && row.description ? <Text style={muted}>{row.description}</Text> : null}
          {reviewPart(row, spec.trim())}
        </View>
      </View>
    );
  };

  const github = data.github;
  const footer = github.account === null ? "GitHub repos are not listed: set scan.account in Meute's repos file."
    : github.loading ? `Loading ${github.account}'s GitHub repos…`
      : github.failed ? `Meute could not list ${github.account}'s GitHub repos. Check \`gh auth status\` on the host.`
        : github.partial ? "The GitHub list is incomplete: some sources could not be read." : null;
  const typedReview = unlisted !== null && review?.add != null && "github" in review.add && review.add.github === unlisted ? review : null;
  const firstTask = data.repos.find((row) => row.state === "new")?.reviews[0] ?? data.repos.find((row) => row.reviews.length > 0)?.reviews[0];
  const header = (
    <View style={{ padding, gap: 12 }}>
      <FreshnessBanner theme={theme} state={state} now={now} baseMs={baseMs} onFixed={refresh} />
      <Capacity theme={theme} data={data} picks={picks} locked={!canSet} onFit={fit} />
      {!data.canSet ? <Text style={muted}>This connection can read the scope but not change it: its token has no repos permission.</Text>
        : !data.writable ? <Text style={muted}>Read-only: this Meute has no repos.local.yaml yet.</Text> : null}
      {message ? <Text accessibilityLiveRegion="polite" style={{ color: theme.colors.foreground }}>{message}</Text> : null}
      <Field theme={theme} label="Find a repo" placeholder="Find a repo, or paste owner/name from GitHub" value={query} onChange={setQuery} />
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        {FILTERS.map(({ id, label }) => (
          <Chip key={id} theme={theme} selected={filter === id} onPress={() => setFilter(id)}
            label={`${label} ${id === "all" ? data.repos.length : data.repos.filter((row) => row.state === id).length}`} />
        ))}
      </View>
      {unlisted !== null && data.canSet && data.writable ? (
        <Card theme={theme} title="On GitHub, not in your list">
          <Text style={{ color: theme.colors.foreground, fontWeight: "600" }}>{unlisted}</Text>
          <Field theme={theme} label={`What ${unlisted} is`} placeholder="One line on what it is" value={typedSpec} onChange={setTypedSpec} />
          {typedReview ? confirmReview(typedReview, true) : typedSpec.trim() && settled ? (
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
              <ActionButton theme={theme} label="Add to scope" onPress={() => void addTyped(unlisted)} />
              {data.canReview && data.running === null && firstTask ? (
                <ActionButton theme={theme} label="Review once" onPress={() => setReview({
                  key: newKey(), name: unlisted, task: firstTask, add: { github: unlisted, spec: typedSpec.trim(), enabled: false },
                })} />
              ) : null}
            </View>
          ) : null}
        </Card>
      ) : null}
    </View>
  );

  return (
    <View style={{ flex: 1 }}>
      <FlatList
        data={filterRepos(data.repos, filter, query)}
        keyExtractor={(row: ScopeRepo) => row.id}
        renderItem={({ item }: { item: ScopeRepo }) => renderRow(item)}
        ListHeaderComponent={header}
        ListEmptyComponent={unlisted === null ? <Text style={{ ...muted, padding }}>No repo matches.</Text> : null}
        ListFooterComponent={
          <View style={{ padding, gap: 8 }}>
            {footer ? <Text style={muted}>{footer}</Text> : null}
            {data.unreadable > 0 ? <Text style={muted}>{data.unreadable} repo(s) could not be read by this plugin.</Text> : null}
            <ActionButton theme={theme} label="Refresh repos" onPress={refresh} />
          </View>
        }
      />
      {request.count > 0 ? (
        <View accessibilityLabel="Changes not applied yet" style={{
          padding, gap: 8, borderTopWidth: 1, borderTopColor: theme.colors.accent, backgroundColor: theme.colors.surface1,
        }}>
          <Text style={{ color: theme.colors.foreground, fontWeight: "600" }}>
            {[request.enable.length + request.add.length ? `+${request.enable.length + request.add.length}` : "",
              request.disable.length ? `−${request.disable.length}` : ""].filter(Boolean).join("  ")} {request.count === 1 ? "repo" : "repos"}
          </Text>
          <Text style={muted}>each repo gets a run {before === after ? `${after}, as now` : `${before} → ${after}`}</Text>
          {request.missing ? <Text style={{ color: theme.colors.statusWarning }}>Say what {request.missing.name} is to continue.</Text> : null}
          <View style={{ flexDirection: "row", gap: 8 }}>
            {canSet && !request.missing ? <ActionButton theme={theme} label="Apply changes" onPress={() => void apply()} /> : null}
            {!busy ? <ActionButton theme={theme} label="Discard changes" onPress={() => { setPicks(new Map()); setSpecs(new Map()); setMessage(""); }} /> : null}
          </View>
        </View>
      ) : null}
    </View>
  );
}
