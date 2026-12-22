import type { PluginScreenParams } from "@getpaseo/plugin/client";
import { createContext, useContext, useSyncExternalStore } from "react";

// Whether the Fleet screen is the route on top, per Paseo host. Paseo gives a screen no
// focus signal, but the sidebar item is told which of this plugin's screens is open on its
// host (`currentScreen`). The item publishes that here and polling reads it. The signal fails
// open: a host that never published counts as visible, so polling is paused only when the item
// positively reports another route on top. The report is cleared when the item unmounts
// (a phone drawer closing): a report with no publisher alive is unknown, so it counts as visible
// and polling resumes rather than staying paused with nothing left to correct it. A newly
// mounted Fleet screen also replaces a report that another route is on top.
//
// Paseo pushes a route for every openScreen call, so several Fleet screens can be mounted on one
// host with only the last one showing. The item opens each with its own `open` param, and
// `currentScreen.params` names the one on top; an instance with another value is covered.
// Two screens without the param (direct links) cannot be told apart, so both count as visible.
interface Report { readonly onTop: boolean; /** `open` of the screen on top ("" without one); undefined when unknown. */ readonly open: string | undefined }
const OPEN_PARAM = "open";
const current = new Map<string, Report>();
const listeners = new Set<() => void>();
const emit = () => { for (const listener of [...listeners]) listener(); };

/** Which opening of the Fleet screen these params belong to; "" when they do not say. */
export const openIdOf = (params: PluginScreenParams | undefined): string => params?.[OPEN_PARAM] ?? "";

/** Params that tell a new Fleet screen from those already mounted, also after a reload. */
export const newOpenParams = (): PluginScreenParams => ({ [OPEN_PARAM]: Date.now().toString(36) });

/** Publish whether the Fleet screen is on top for a host, and which opening of it when that is known. */
export function publishFleetOnTop(hostId: string, onTop: boolean, open?: string): void {
  const held = current.get(hostId);
  if (held !== undefined && held.onTop === onTop && held.open === open) return;
  current.set(hostId, { onTop, open });
  emit();
}

function isVisible(hostId: string, open: string): boolean {
  const report = current.get(hostId);
  return report === undefined || (report.onTop && (report.open === undefined || report.open === open));
}

/**
 * A freshly mounted Fleet screen: a report that no Fleet screen is on top is a leftover. A report that
 * names one is kept, because a plugin reload mounts the covered screens again too.
 */
export function correctFleetOnTop(hostId: string): void {
  if (current.get(hostId)?.onTop === false) publishFleetOnTop(hostId, true);
}

/** Forget a host's signal (reset); its screens count as visible again. */
export function clearFleetOnTop(hostId: string): void {
  if (current.delete(hostId)) emit();
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};

/** The host id of the surrounding Fleet screen, or null outside one (always visible). */
export const FleetHostContext = createContext<string | null>(null);

/** Which opening of the Fleet screen surrounds this; see openIdOf. */
export const FleetOpenContext = createContext("");

/** False only while the Fleet screen's host reports another route, or another Fleet screen, on top of it. */
export function useScreenVisible(): boolean {
  const hostId = useContext(FleetHostContext);
  const open = useContext(FleetOpenContext);
  return useSyncExternalStore(subscribe, () => hostId === null || isVisible(hostId, open));
}
