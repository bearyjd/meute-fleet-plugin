import { Platform } from "react-native";

/** iOS has no font called "monospace"; Menlo ships with it. */
export const monoFont = (): string => (Platform.OS === "ios" ? "Menlo" : "monospace");
