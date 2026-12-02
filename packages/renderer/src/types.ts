import type { Asset, Project } from "@ics/schema";
import type { EngineSnapshot, NarrativeEngine } from "@ics/runtime";
import type { CSSProperties, ReactNode } from "react";
import type { StageGeometry } from "./geometry/stage-geometry.js";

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
  /**
   * Optional overlay rendered inside the stage container (after the drawing). A function receives
   * the exact `StageGeometry` used to draw, for overlays that must share it (interactions).
   */
  children?: ReactNode | ((geometry: StageGeometry) => ReactNode);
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
