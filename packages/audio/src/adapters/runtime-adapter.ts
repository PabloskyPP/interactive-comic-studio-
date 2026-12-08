import { useEffect, useMemo } from "react";
import type { AudioController } from "../types.js";

type VisibilityDocument = Pick<Document, "visibilityState" | "addEventListener" | "removeEventListener">;

export type AudioHostOptions = {
  /** Silence audio while the document is hidden. Default true. */
  pauseWhenHidden?: boolean;
  /** Injectable visibility source for tests and non-global browser hosts. */
  document?: VisibilityDocument;
};

export type AudioHostHandle = {
  /** Call directly from a user-gesture handler to unlock Web Audio. */
  unlock(): Promise<void>;
};

/**
 * Starts/stops the adapter with the host lifecycle, but never permanently disposes it. Runtime
 * pause commands remain authoritative; document visibility is tracked as a separate pause reason.
 * The hook never unlocks audio automatically, so the first unlock can occur in a user gesture.
 */
export function useAudioHost(controller: AudioController, options: AudioHostOptions = {}): AudioHostHandle {
  const { pauseWhenHidden = true } = options;
  const doc = options.document ?? (typeof document === "undefined" ? undefined : document);

  useEffect(() => {
    controller.start();
    return () => controller.stop();
  }, [controller]);

  useEffect(() => {
    if (!pauseWhenHidden || !doc) {
      controller.setHidden(false);
      return;
    }
    const updateVisibility = () => controller.setHidden(doc.visibilityState === "hidden");
    updateVisibility();
    doc.addEventListener("visibilitychange", updateVisibility);
    return () => {
      doc.removeEventListener("visibilitychange", updateVisibility);
      controller.setHidden(false);
    };
  }, [controller, doc, pauseWhenHidden]);

  return useMemo(() => ({ unlock: () => controller.unlock() }), [controller]);
}
