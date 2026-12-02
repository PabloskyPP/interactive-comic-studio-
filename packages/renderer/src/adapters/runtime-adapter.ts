import { useEffect, useState } from "react";
import type { EngineSnapshot, NarrativeEngine } from "@ics/runtime";

export function useEngineSnapshot(engine: NarrativeEngine): EngineSnapshot {
  const [current, setCurrent] = useState(() => ({ engine, snapshot: engine.getSnapshot() }));

  useEffect(() => {
    let active = true;
    const unsubscribe = engine.subscribe((next) => {
      if (active) setCurrent({ engine, snapshot: next });
    });
    setCurrent({ engine, snapshot: engine.getSnapshot() });
    return () => {
      active = false;
      unsubscribe();
    };
  }, [engine]);

  return current.engine === engine ? current.snapshot : engine.getSnapshot();
}
