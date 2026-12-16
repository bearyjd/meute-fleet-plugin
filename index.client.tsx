import type { PluginClientContext, PluginSidebarItemProps } from "@getpaseo/plugin/client";
import { SidebarRow } from "@getpaseo/plugin/client/ui";
import { useEffect } from "react";
import { publishFleetOnTop } from "./client/screen-cover";
import { FleetScreen } from "./client/fleet-screen";
import { FleetSettings } from "./client/settings-screen";

function FleetItem({ host, currentScreen, openScreen }: PluginSidebarItemProps) {
  const onTop = currentScreen?.screenId === "fleet";
  // No cleanup on purpose: on a phone the item unmounts when the drawer closes, and clearing then
  // would resume polling while another route still covers the screen. The last report stands.
  useEffect(() => {
    publishFleetOnTop(host.id, onTop);
  }, [host.id, onTop]);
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
