import { createContext } from "react";

/**
 * False once the section around this has been left, also before that is rendered: a press that comes after a section chip
 * in the same batch belongs to a screen the user has left, so it does nothing.
 */
export const SectionLiveContext = createContext<() => boolean>(() => true);
