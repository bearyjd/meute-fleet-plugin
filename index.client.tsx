import type { PluginClientContext, PluginSidebarItemProps } from "@getpaseo/plugin/client";
import { SidebarRow } from "@getpaseo/plugin/client/ui";
import { useEffect, useRef } from "react";
import { clearFleetOnTop, newOpenParams, openIdOf, publishFleetOnTop } from "./client/screen-cover";
import { FleetScreen } from "./client/fleet-screen";
import { FleetSettings } from "./client/settings-screen";

function FleetItem({ host, currentScreen, openScreen }: PluginSidebarItemProps) {
  const onTop = currentScreen?.screenId === "fleet";
  const openId = openIdOf(currentScreen?.params);
  // Clear on unmount (a phone drawer closing): with no publisher left a "covered" report could never
  // be corrected when the user returns to the screen, so it must not outlive the item. Failing open
  // costs some polling while covered; failing closed would pause polling silently and indefinitely.
  // The item's first report is trusted only when it says "on top". A first "not on top" may just be
  // an item that mounted before navigation settled, after the screen already reported itself, and
  // it would pause polling with no later change to correct it. A later change is a real transition.
  const reportedHost = useRef<string | null>(null);
  useEffect(() => {
    if (reportedHost.current !== host.id && !onTop) {
      reportedHost.current = host.id;
      return;
    }
    reportedHost.current = host.id;
    publishFleetOnTop(host.id, onTop, onTop ? openId : undefined);
  }, [host.id, onTop, openId]);
  useEffect(() => () => clearFleetOnTop(host.id), [host.id]);
  return (
    <SidebarRow
      icon="Activity"
      active={onTop}
      // openScreen always pushes a route, so opening Fleet again would stack a second copy on this one.
      onPress={() => { if (!onTop) openScreen({ screenId: "fleet", params: newOpenParams() }); }}
    />
  );
}

export default function contribute(client: PluginClientContext) {
  client.addScreen({ id: "fleet", title: "Meute Fleet", Component: FleetScreen });
  client.addSidebarHeaderItem({ id: "fleet", title: "Meute Fleet", Component: FleetItem });
  client.addSettingsScreen({ id: "meute-fleet", title: "Meute Fleet", icon: "Settings", Component: FleetSettings });
  client.addCommandCenterItem({
    id: "open-settings",
    title: "Meute Fleet: open settings",
    icon: "Settings",
    keywords: ["meute", "fleet", "settings"],
    context: "global",
    onSelect: (ctx) => ctx.openSettings("meute-fleet"),
  });
  client.addCommandCenterItem({
    id: "open-fleet",
    title: "Meute Fleet: open",
    icon: "Activity",
    keywords: ["meute", "fleet", "inbox", "findings", "health"],
    context: "global",
    onSelect: (ctx) => {
      // The SDK types always have openScreen, but no minimum Paseo version is documented for it here.
      // The callback does not say whether Fleet is on top, so this may stack a second screen: each has
      // its own `open` param, and covered ones stop polling.
      if (typeof ctx.openScreen === "function") ctx.openScreen({ screenId: "fleet", params: newOpenParams() });
      else ctx.openSettings("meute-fleet");
    },
  });
  return () => {};
}
