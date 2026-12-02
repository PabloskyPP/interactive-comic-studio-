import type { RuntimeComicStageProps } from "../types.js";
import { useEngineSnapshot } from "../adapters/runtime-adapter.js";
import { ComicStage } from "./Stage.js";

export function RuntimeComicStage({ engine, ...props }: RuntimeComicStageProps) {
  const snapshot = useEngineSnapshot(engine);
  return <ComicStage {...props} snapshot={snapshot} />;
}
