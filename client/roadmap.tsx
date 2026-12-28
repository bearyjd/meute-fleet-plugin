// The Roadmap section: what Meute is delivering, what it needs from you, and the controls. It asks for
// things through fleet.roadmap.act and then reads the roadmap again: it never guesses what an action did.
import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc } from "@getpaseo/plugin/client";
import { ScrollView } from "@getpaseo/plugin/client/ui";
import { useRef, useState, type ReactNode } from "react";
import { Text, TextInput, View } from "react-native";
import { roadmapActRpc, roadmapRpc } from "../shared/contracts";
import { isItemList, isPrRef, isSpec, isTitle, NO_STEP, SPEC_MAX, textProblem, TITLE_MAX, type RoadmapAction, type RoadmapData, type RoadmapItem } from "../shared/roadmap";
import { sanitizeText } from "../shared/validate";
import { ActionButton, Badge, Card, Chip, FreshnessBanner } from "./common";
import { usePolled } from "./use-polled";
import { describeThrown, freshness, type Tone } from "./viewmodel";

const POLL_MS = 10_000;
const ROW = { flexDirection: "row", gap: 8, flexWrap: "wrap", alignItems: "center" } as const;
const STEP: Readonly<Record<RoadmapItem["state"], string>> = {
  proposed: "Needs your approval", ready: "Up next", building: "Building", review: "In review", resolve: "Fixing review findings",
  "review-2": "Second review", publish: "Opening the draft PR", merge: "Ready for you to merge", delivered: "Delivered",
  blocked: "Blocked", skipped: "Skipped",
};
const TONE: Partial<Record<RoadmapItem["state"], Tone>> = { merge: "success", blocked: "danger", proposed: "warning" };
const isWorking = (item: RoadmapItem) => ["building", "review", "resolve", "review-2", "publish"].includes(item.state);

/** `cancelled`: what to say when a stop that takes back a request finds no step to stop. */
type Act = (action: RoadmapAction, cancelled?: string) => Promise<boolean>;

export function Roadmap({ theme, compact }: { theme: PluginTheme; compact: boolean }) {
  const read = useRpc(roadmapRpc);
  const send = useRpc(roadmapActRpc);
  const { state, loading, now, refresh } = usePolled(read, {}, POLL_MS);
  const [notice, setNotice] = useState<{ text: string; good: boolean } | null>(null);
  const [sending, setSending] = useState(false);
  const busy = useRef(false);
  const data = state.data;
  const stale = freshness(state, now, POLL_MS).label !== null;
  const muted = { color: theme.colors.foregroundMuted, fontSize: 13 };

  const act: Act = async (action, cancelled) => {
    if (busy.current) return false; // a double press must not send twice
    busy.current = true;
    setSending(true);
    let good = false;
    try {
      const answer = await send(action);
      good = answer.ok && answer.data.outcome === "done";
      const said = answer.ok && good && answer.data.message === NO_STEP ? cancelled : undefined;
      setNotice({ good, text: answer.ok ? said ?? answer.data.message : `${answer.error.message}. Nothing changed.` });
    } catch (error) {
      setNotice({ good, text: `${describeThrown(error).message}. Check the roadmap before you try again.` });
    }
    busy.current = false;
    setSending(false);
    refresh();
    return good;
  };

  const live = data?.allowed === true && !stale && !sending;
  const pick = (test: (item: RoadmapItem) => boolean) => (data?.items ?? []).filter(test);
  const proposed = pick((item) => item.state === "proposed");
  const show = (items: RoadmapItem[]) => items.map((item) => <Item key={item.id} theme={theme} item={item} live={live} act={act} />);

  return (
    <ScrollView contentContainerStyle={{ padding: compact ? 12 : 20, gap: 12 }}>
      <FreshnessBanner theme={theme} state={state} now={now} baseMs={POLL_MS} onFixed={refresh} />
      {notice ? (
        <Text accessibilityRole="alert" accessibilityLiveRegion="polite" style={{ color: notice.good ? theme.colors.foreground : theme.colors.statusWarning }}>
          {notice.text}
        </Text>
      ) : null}
      {data === undefined ? <Text style={muted}>{loading ? "Loading…" : "The roadmap is unavailable."}</Text> : (
        <>
          <Overview theme={theme} data={data} live={live} stale={stale} act={act} />
          <Group theme={theme} title="Waiting for your approval" items={proposed}>
            {live && proposed.length > 1
              ? <ActionButton theme={theme} label={`Approve all ${proposed.length}`} onPress={() => void act({ action: "approve_all", rev: data.proposed_rev })} />
              : null}
            {show(proposed)}
          </Group>
          <Group theme={theme} title="Blocked" items={pick((i) => i.state === "blocked")}>{show(pick((i) => i.state === "blocked"))}</Group>
          <Group theme={theme} title="Ready for you to merge" items={pick((i) => i.state === "merge")}>{show(pick((i) => i.state === "merge"))}</Group>
          <Group theme={theme} title="In progress" items={pick(isWorking)}>{show(pick(isWorking))}</Group>
          <Group theme={theme} title="Up next" items={pick((i) => i.state === "ready")}>{show(pick((i) => i.state === "ready"))}</Group>
          <Group theme={theme} title="Delivered" items={pick((i) => i.state === "delivered")}>{show(pick((i) => i.state === "delivered"))}</Group>
          <Group theme={theme} title="Skipped" items={pick((i) => i.state === "skipped")}>{show(pick((i) => i.state === "skipped"))}</Group>
          {data.allowed ? <AddWork theme={theme} data={data} live={live} act={act} /> : null}
        </>
      )}
    </ScrollView>
  );
}

function Group({ theme, title, items, children }: { theme: PluginTheme; title: string; items: RoadmapItem[]; children: ReactNode }) {
  if (items.length === 0) return null;
  return (
    <View style={{ gap: 8 }}>
      <Text accessibilityRole="header" style={{ color: theme.colors.foreground, fontSize: 15 }}>{`${title} (${items.length})`}</Text>
      {children}
    </View>
  );
}

function Overview({ theme, data, live, stale, act }: { theme: PluginTheme; data: RoadmapData; live: boolean; stale: boolean; act: Act }) {
  const [confirming, setConfirming] = useState(false);
  const plain = { color: theme.colors.foreground };
  const muted = { color: theme.colors.foregroundMuted, fontSize: 13 };
  const planned = data.items.filter((item) => item.state !== "skipped").length;
  const delivered = data.items.filter((item) => item.state === "delivered").length;
  const current = data.working_on;
  const item = data.items.find((entry) => entry.id === current?.item);
  const running = data.desired === "running";
  const stoppable = (running && !data.finished) || current !== null;
  const label = data.finished ? "Finished" : running ? (current ? "Working" : "Waiting") : data.desired === "paused" ? "Paused" : "Stopped";
  const share = planned === 0 ? 0 : Math.round((100 * delivered) / planned);
  return (
    <Card theme={theme}>
      <View style={ROW}>
        <Badge theme={theme} tone={stale ? "muted" : data.finished || (running && current) ? "success" : "warning"} label={label} />
        <Text style={plain}>{planned === 0 ? "Nothing on the roadmap yet" : `${delivered} of ${planned} delivered`}</Text>
      </View>
      {planned > 0 ? (
        <View accessibilityRole="progressbar" accessibilityValue={{ min: 0, max: planned, now: delivered }}
          style={{ height: 6, borderRadius: 3, backgroundColor: theme.colors.border, overflow: "hidden" }}>
          <View style={{ height: 6, width: `${share}%`, backgroundColor: stale ? theme.colors.foregroundMuted : theme.colors.statusSuccess }} />
        </View>
      ) : null}
      {current ? <Text style={plain}>{item ? `${STEP[item.state]}: ${item.title}` : `${data.plan?.kind === "discover" ? "Researching new features for" : "Reading the roadmap of"} ${data.plan?.repo ?? "a repo"}`}</Text> : null}
      {!current && data.wait ? <Text style={plain}>{`Waiting: ${data.wait}`}</Text> : null}
      {data.plan && !current ? (
        <Text style={data.plan.state === "failed" ? { color: theme.colors.statusWarning } : muted}>
          {`${data.plan.kind === "discover" ? "New features" : "Plan"} for ${data.plan.repo}: ${data.plan.message ?? "requested"}`}
        </Text>
      ) : null}
      {data.setup.flatMap((entry) => entry.problems).map((problem) => (
        <Text key={problem} style={{ color: theme.colors.statusWarning }}>{`Set up on the Meute host: ${problem}`}</Text>
      ))}
      {!data.installed && !data.driver_running ? (
        <Text style={{ color: theme.colors.statusWarning }}>
          Nothing on the Meute host works through the roadmap yet. Run `meute roadmap install` there once.
        </Text>
      ) : null}
      {!data.allowed ? <Text style={muted}>To control the roadmap from here, turn on &quot;Allow roadmap controls&quot; in Settings.</Text> : null}
      {live && confirming ? (
        <View style={{ gap: 8 }}>
          <Text style={{ color: theme.colors.statusWarning }}>
            Meute will build every approved item, one at a time, on your Claude and Codex subscriptions, within its budget and quota limits.
            In a repo with push on, each reviewed item becomes a draft pull request on GitHub. Merging stays with you.
          </Text>
          <View style={ROW}>
            <ActionButton theme={theme} label="Start building" onPress={() => { setConfirming(false); void act({ action: "start" }); }} />
            <ActionButton theme={theme} label="Cancel" onPress={() => setConfirming(false)} />
          </View>
        </View>
      ) : live ? (
        <View style={ROW}>
          {!running && !data.finished && planned > 0 ? <ActionButton theme={theme} label="Start…" onPress={() => setConfirming(true)} /> : null}
          {running && !data.finished ? <ActionButton theme={theme} label="Pause after this step" onPress={() => void act({ action: "pause" })} /> : null}
          {/* A requested plan or research run waits for the driver, running or not: Meute's stop takes it back. */}
          {stoppable || data.plan?.state === "requested"
            ? <ActionButton theme={theme} label={stoppable ? "Stop now" : running ? "Cancel the request and stop the roadmap" : "Cancel the request"}
                onPress={() => void act({ action: "stop" }, stoppable ? undefined
                  : running ? "The request was cancelled and the roadmap is stopped." : "The request was cancelled.")} /> : null}
        </View>
      ) : null}
    </Card>
  );
}

function Item({ theme, item, live, act }: { theme: PluginTheme; item: RoadmapItem; live: boolean; act: Act }) {
  const [open, setOpen] = useState(item.state === "proposed");
  const plain = { color: theme.colors.foreground };
  const muted = { color: theme.colors.foregroundMuted, fontSize: 13 };
  const can = (action: string) => live && item.actions.includes(action);
  return (
    <Card theme={theme}>
      <Text style={{ ...plain, fontSize: 15 }}>{item.title}</Text>
      <View style={ROW}>
        <Text style={muted}>{`${item.id} · ${item.repo}`}</Text>
        <Badge theme={theme} tone={live ? TONE[item.state] ?? "muted" : "muted"} label={STEP[item.state]} />
        {item.state === "merge" && item.checks ? <Text style={muted}>{`Checks: ${item.checks}`}</Text> : null}
      </View>
      {item.reason ? <Text style={plain}>{item.reason}</Text> : null}
      {item.waits_for.length > 0 ? <Text style={muted}>{`Waits for ${item.waits_for.join(", ")}`}</Text> : null}
      {item.needs_pull ? <Text style={muted}>Merged. Items that need it start once the Meute host has pulled it.</Text> : null}
      {/* Selectable text, never a tappable link: this client opens nothing a Meute file named. */}
      {item.pr_url ? <Text selectable style={plain}>{item.pr_url}</Text> : item.branch ? <Text selectable style={muted}>{`Branch: ${item.branch}`}</Text> : null}
      {open ? <Text selectable style={muted}>{item.spec}</Text> : null}
      <View style={ROW}>
        {can("approve") ? <ActionButton theme={theme} label={`Approve ${item.id}`} onPress={() => void act({ action: "approve", id: item.id, rev: item.rev })} /> : null}
        {can("retry") ? <ActionButton theme={theme} label={`Try ${item.id} again`} onPress={() => void act({ action: "retry", id: item.id })} /> : null}
        {can("skip") ? <ActionButton theme={theme} label={`Skip ${item.id}`} onPress={() => void act({ action: "skip", id: item.id })} /> : null}
        {can("restore") ? <ActionButton theme={theme} label={`Bring back ${item.id}`} onPress={() => void act({ action: "restore", id: item.id })} /> : null}
        <ActionButton theme={theme} label={open ? "Hide details" : `Details of ${item.id}`} onPress={() => setOpen(!open)} />
      </View>
      {/* Stays mounted while an action is sent, so that a refused pull request is still typed. */}
      {item.delivery ? (
        <Text selectable style={item.delivery.state === "refused" ? { color: theme.colors.statusWarning } : muted}>
          {item.delivery.state === "refused"
            ? `Not marked delivered by ${item.delivery.pr}: ${item.delivery.message}`
            : `Waiting for Meute to check ${item.delivery.pr}${item.delivery.message ? `. ${item.delivery.message}` : ""}`}
        </Text>
      ) : null}
      {item.actions.includes("deliver") ? <Deliver theme={theme} id={item.id} live={live} act={act} /> : null}
    </Card>
  );
}

/** Record that a merged pull request has an item's work: typed, then confirmed, since Meute cannot undo it. */
function Deliver({ theme, id, live, act }: { theme: PluginTheme; id: string; live: boolean; act: Act }) {
  const [step, setStep] = useState<"closed" | "typing" | "confirming">("closed");
  const [typed, setTyped] = useState("");
  const pr = typed.trim();
  const warning = { color: theme.colors.statusWarning };
  const send = async () => {
    setStep("typing");
    if (await act({ action: "deliver", id, pr })) { setStep("closed"); setTyped(""); }
  };
  if (!live) return null;
  if (step === "closed") {
    return <View style={ROW}><ActionButton theme={theme} label={`${id} was delivered by a PR…`} onPress={() => setStep("typing")} /></View>;
  }
  if (step === "confirming") {
    return (
      <View style={{ gap: 8 }}>
        <Text style={warning}>
          {`Mark ${id} delivered by pull request ${pr}? This cannot be undone. Meute records it only if GitHub says the pull request `
            + "is merged into the base branch; it cannot tell whether it has this item's work. It then deletes the item's local "
            + "draft branch, if that is still at the reviewed commit."}
        </Text>
        <View style={ROW}>
          <ActionButton theme={theme} label={`Mark ${id} delivered`} onPress={() => void send()} />
          <ActionButton theme={theme} label="Back" onPress={() => setStep("typing")} />
        </View>
      </View>
    );
  }
  return (
    <View style={{ gap: 8 }}>
      <TextInput accessibilityLabel={`Pull request that delivered ${id}`} placeholder="Number or https://github.com/… address"
        placeholderTextColor={theme.colors.foregroundMuted} value={typed} maxLength={200} onChangeText={setTyped}
        style={{ color: theme.colors.foreground, borderColor: theme.colors.border, borderWidth: 1, borderRadius: 8, padding: 10 }} />
      {pr !== "" && !isPrRef(pr)
        ? <Text accessibilityLiveRegion="polite" style={warning}>Type a pull request number, or its https://github.com/owner/name/pull/1 address.</Text>
        : null}
      <View style={ROW}>
        {isPrRef(pr) ? <ActionButton theme={theme} label="Continue…" onPress={() => setStep("confirming")} /> : null}
        <ActionButton theme={theme} label="Cancel" onPress={() => { setStep("closed"); setTyped(""); }} />
      </View>
    </View>
  );
}

const waitSentence = (ids: string[]) =>
  `Meute starts this item after ${ids.length > 1 ? `${ids.slice(0, -1).join(", ")} and ${ids.at(-1)} are` : `${ids[0]} is`} merged.`;

function AddWork({ theme, data, live, act }: { theme: PluginTheme; data: RoadmapData; live: boolean; act: Act }) {
  const [repo, setRepo] = useState<string | null>(null);
  const [title, setTitle] = useState("");
  const [spec, setSpec] = useState("");
  const [picked, setPicked] = useState<readonly string[]>([]);
  const muted = { color: theme.colors.foregroundMuted, fontSize: 13 };
  const input = { color: theme.colors.foreground, borderColor: theme.colors.border, borderWidth: 1, borderRadius: 8, padding: 10 };
  // Meute also waits for merged work until the Meute host has pulled it.
  const offered = data.items.filter((item) => item.repo === repo && item.state !== "skipped"
    && (item.state !== "delivered" || item.needs_pull));
  // Read from the current list: list order, and an item that is no longer offered is not sent.
  const waits = offered.map((item) => item.id).filter((id) => picked.includes(id));
  const after = waits.join(",");
  const tooMany = waits.length > 0 && !isItemList(after);
  const add = async () => {
    if (repo === null) return;
    const sent = await act({ action: "add", repo, title: title.trim(), spec: spec.trim(), ...(waits.length > 0 ? { after } : {}) });
    if (sent) { setTitle(""); setSpec(""); setPicked([]); }
  };
  return (
    <Card theme={theme} title="Add work">
      <View style={ROW}>
        {data.repos.map((name) => <Chip key={name} theme={theme} label={name} selected={repo === name}
          onPress={() => { setRepo(name); if (name !== repo) setPicked([]); }} />)}
      </View>
      {repo !== null ? (
        <>
          {live && data.plan?.state !== "requested" ? (
            <View style={ROW}>
              <ActionButton theme={theme} label={`Propose items from ${repo}'s own roadmap`} onPress={() => void act({ action: "plan", repo })} />
              <ActionButton theme={theme} label={`Research new features for ${repo}`} onPress={() => void act({ action: "discover", repo })} />
            </View>
          ) : null}
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: 13 }}>Each uses one run, and only proposes. Or write one item yourself:</Text>
          <TextInput accessibilityLabel="Item title" placeholder="What will be true when it is done" placeholderTextColor={theme.colors.foregroundMuted}
            value={title} maxLength={TITLE_MAX} onChangeText={setTitle} style={input} />
          <TextInput accessibilityLabel="Item details" placeholder="What to build, and how to tell it is done" placeholderTextColor={theme.colors.foregroundMuted}
            value={spec} maxLength={SPEC_MAX} multiline onChangeText={setSpec} style={{ ...input, minHeight: 80 }} />
          {[textProblem("title", title), textProblem("details", spec)].map((problem) => problem
            ? <Text key={problem} accessibilityLiveRegion="polite" style={{ color: theme.colors.statusWarning }}>{problem}</Text> : null)}
          {offered.length > 0 ? (
            <>
              <Text style={muted}>Wait for (optional)</Text>
              <View style={ROW}>
                {offered.map(({ id, title: name }) => (
                  <Chip key={id} theme={theme} label={`${id} · ${sanitizeText(name, 40)}`} selected={waits.includes(id)}
                    onPress={() => setPicked((ids) => ids.includes(id) ? ids.filter((other) => other !== id) : [...ids, id])} />
                ))}
              </View>
            </>
          ) : null}
          {tooMany ? <Text accessibilityLiveRegion="polite" style={{ color: theme.colors.statusWarning }}>Too many items to wait for.</Text>
            : waits.length > 0 ? <Text accessibilityLiveRegion="polite" style={muted}>{waitSentence(waits)}</Text> : null}
          {live && !tooMany && isTitle(title.trim()) && isSpec(spec.trim()) ? <ActionButton theme={theme} label="Add item" onPress={() => void add()} /> : null}
        </>
      ) : null}
    </Card>
  );
}
