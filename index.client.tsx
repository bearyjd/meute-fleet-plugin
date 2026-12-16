import type { PluginClientContext, PluginSidebarItemProps } from "@getpaseo/plugin/client";
import { SidebarRow } from "@getpaseo/plugin/client/ui";
import { useEffect } from "react";
import { clearFleetOnTop, publishFleetOnTop } from "./client/screen-cover";
import { FleetScreen } from "./client/fleet-screen";
import { FleetSettings } from "./client/settings-screen";

function FleetItem({ host, currentScreen, openScreen }: PluginSidebarItemProps) {
  const onTop = currentScreen?.screenId === "fleet";
  // Clear on unmount (a phone drawer closing): with no publisher left a "covered" report could never
  // be corrected when the user returns to the screen, so it must not outlive the item. Failing open
  // costs some polling while covered; failing closed would pause polling silently and indefinitely.
  useEffect(() => {
    publishFleetOnTop(host.id, onTop);
  }, [host.id, onTop]);
  useEffect(() => () => clearFleetOnTop(host.id), [host.id]);
  return (
    <SidebarRow
      icon="Activity"
      active={onTop}
      onPress={() => openScreen({ screenId: "fleet" })}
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
  return () => {};
}
