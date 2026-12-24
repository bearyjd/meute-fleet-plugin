// The whole report behind a finding, one page per press. Nothing is read until the button is pressed, and nothing is polled.
import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc } from "@getpaseo/plugin/client";
import { useEffect, useRef, useState } from "react";
import { Text, View } from "react-native";
import { getReportRpc, type ApiError, type ReportPage } from "../shared/contracts";
import { sanitizeText } from "../shared/validate";
import { ActionButton, Card } from "./common";
import { monoFont } from "./mono-font";
import { describeThrown } from "./viewmodel";

export const READ_REPORT = "Read the whole report";

/** `reloadToken`: a new value reads the open page again, or the first one if it could not be read. */
export function ReportReader({ theme, id, reloadToken = 0 }: { theme: PluginTheme; id: string; reloadToken?: number }) {
  const call = useRpc(getReportRpc);
  const [shown, setShown] = useState<ReportPage | null>(null);
  const [loading, setLoading] = useState(false);
  const [changed, setChanged] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The request being waited for. Closing or leaving clears it, and its answer is then dropped.
  const waiting = useRef<object | null>(null);
  useEffect(() => () => { waiting.current = null; }, []);

  const read = async (page: number): Promise<{ ok: true; data: ReportPage } | { ok: false; error: ApiError }> => {
    try {
      return await call({ id, page });
    } catch (thrown) {
      return { ok: false, error: describeThrown(thrown) };
    }
  };
  const open = async (page: number) => {
    if (waiting.current !== null) return;
    const mine = {};
    waiting.current = mine;
    setLoading(true);
    setChanged(false);
    setError(null);
    let asked = page;
    let answer = await read(asked);
    const isNew = (got: typeof answer) => shown !== null && got.ok && got.data.digest !== shown.digest;
    let differs = isNew(answer);
    // not_found is a report that got shorter or one that is gone. Only page 1, with another digest, shows that it changed.
    const unsure = shown !== null && !answer.ok && answer.error.code === "not_found";
    if ((differs || unsure) && page !== 1 && waiting.current === mine) {
      const first = await read(1);
      if (differs || isNew(first)) {
        differs = true;
        asked = 1;
        answer = first;
      }
    }
    if (waiting.current !== mine) return;
    waiting.current = null;
    setLoading(false);
    setChanged(differs);
    if (answer.ok) setShown(answer.data);
    else setError(`Page ${asked} could not be read: ${answer.error.message}`);
  };
  // An answer still on its way may be older than the press on Reload, so it is dropped.
  const again = useRef(() => undefined as void);
  again.current = () => {
    if (shown === null && waiting.current === null && error === null) return;
    waiting.current = null;
    void open(shown?.page ?? 1);
  };
  useEffect(() => { if (reloadToken > 0) again.current(); }, [reloadToken]);
  const close = () => {
    waiting.current = null;
    setShown(null);
    setLoading(false);
    setChanged(false);
    setError(null);
  };

  const muted = { color: theme.colors.foregroundMuted };
  const warning = { color: theme.colors.statusWarning };
  return (
    <Card theme={theme}>
      <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
        {!shown && !loading ? <ActionButton theme={theme} label={READ_REPORT} onPress={() => void open(1)} /> : null}
        {shown && shown.page > 1 ? <ActionButton theme={theme} label="Previous page" onPress={() => void open(shown.page - 1)} /> : null}
        {shown ? <Text style={muted}>{`Page ${shown.page} of ${shown.pages}`}</Text> : null}
        {shown && shown.page < shown.pages ? <ActionButton theme={theme} label="Next page" onPress={() => void open(shown.page + 1)} /> : null}
        {shown || loading ? <ActionButton theme={theme} label="Close report" onPress={close} /> : null}
        {loading ? <Text style={muted}>Loading…</Text> : null}
      </View>
      {changed ? <Text accessibilityLiveRegion="polite" style={warning}>The report changed while you were reading</Text> : null}
      {error !== null ? <Text accessibilityLiveRegion="polite" style={warning}>{error}</Text> : null}
      {/* Report text is untrusted. It is shown only as plain, escaped Text: never as Markdown or HTML. */}
      {shown ? (
        <Text selectable style={{ color: theme.colors.foreground, fontFamily: monoFont(), fontSize: 13 }}>
          {sanitizeText(shown.text, 20_000)}
        </Text>
      ) : null}
    </Card>
  );
}
