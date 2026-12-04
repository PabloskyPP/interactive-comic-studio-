import { useSyncExternalStore } from "react";
import type { SaveManager, SaveState } from "../core/save-manager.js";

/** Observable save status for the interface. Pure subscription: it never writes or restarts anything. */
export function useSaveState(manager: SaveManager): SaveState {
  return useSyncExternalStore(manager.subscribe, manager.getState, manager.getState);
}
