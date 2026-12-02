import type { Asset, Project } from "@ics/schema";
import type { EngineSnapshot, NarrativeEngine } from "@ics/runtime";
import type { CSSProperties } from "react";

export type AssetResolver = (asset: Asset) => string | undefined;

export type RendererOptions = {
  className?: string;
  style?: CSSProperties;
  backgroundColor?: string;
  showDiagnostics?: boolean;
  margin?: number;
};

export type ComicStageProps = {
  project: Project;
  snapshot: EngineSnapshot;
  resolveAsset: AssetResolver;
  options?: RendererOptions;
};

export type RuntimeComicStageProps = Omit<ComicStageProps, "snapshot"> & {
  engine: NarrativeEngine;
};

export type AssetResolverOptions = {
  baseUrl: string;
  allowedOrigins?: string[];
};

export type VirtualViewport = {
  offsetX: number;
  offsetY: number;
  scale: number;
  width: number;
  height: number;
};
