import { useEffect, useMemo, useState } from "react";
import type { EngineSnapshot } from "@ics/runtime";
import type { PanelDefinition, Project } from "@ics/schema";
import type { AssetResolver, ComicStageProps, VirtualViewport } from "../types.js";
import { computeStageGeometry } from "../geometry/stage-geometry.js";
import { cameraMatrix, toCssMatrix } from "../geometry/matrices.js";
import { PanelRenderer } from "./PanelRenderer.js";
import { stableInstanceOrder } from "../stable-order.js";

function useElementSize(element: HTMLDivElement | null): { width: number; height: number } {
  const [size, setSize] = useState({ width: 0, height: 0 });

  useEffect(() => {
    if (!element) return;
    const update = () => {
      const bounds = element.getBoundingClientRect();
      setSize((previous) =>
        previous.width === bounds.width && previous.height === bounds.height
          ? previous
          : { width: bounds.width, height: bounds.height },
      );
    };
    update();
    if (typeof ResizeObserver !== "undefined") {
      const observer = new ResizeObserver(update);
      observer.observe(element);
      return () => observer.disconnect();
    }
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, [element]);

  return size;
}

export function ComicStage({ project, snapshot, resolveAsset, options = {}, children }: ComicStageProps) {
  const [container, setContainer] = useState<HTMLDivElement | null>(null);
  const size = useElementSize(container);
  const { width: stageWidth, height: stageHeight } = project.manifest.stage;
  const geometry = computeStageGeometry({
    container: size,
    stage: project.manifest.stage,
    camera: snapshot.camera,
    instances: snapshot.instances,
    panels: project.panels,
    margin: options.margin ?? 0,
  });
  const { viewport } = geometry;
  const scene = project.scenes.find((candidate) => candidate.id === snapshot.sceneId);
  const panels = useMemo(
    () => new Map(project.panels.map((panel) => [panel.id, panel])),
    [project.panels],
  );
  const assets = useMemo(
    () => new Map(project.assets.map((asset) => [asset.id, asset])),
    [project.assets],
  );
  const instances = useMemo(
    () => stableInstanceOrder(snapshot.instances),
    [snapshot.instances],
  );
  const showDiagnostics = options.showDiagnostics ?? true;

  return (
    <div
      ref={setContainer}
      className={options.className}
      data-testid="comic-stage"
      data-run-id={snapshot.runId}
      data-scene-generation={snapshot.sceneGeneration}
      style={{
        position: "relative",
        width: "100%",
        height: "100%",
        overflow: "hidden",
        background: options.backgroundColor ?? "#171717",
        ...options.style,
      }}
    >
      {viewport.scale > 0 ? (
        <div
          data-virtual-stage="true"
          style={{
            position: "absolute",
            left: viewport.offsetX,
            top: viewport.offsetY,
            width: stageWidth * viewport.scale,
            height: stageHeight * viewport.scale,
            overflow: "hidden",
            background: "#fff",
          }}
        >
          <div
            style={{
              position: "absolute",
              left: 0,
              top: 0,
              width: stageWidth,
              height: stageHeight,
              transform: `scale(${viewport.scale})`,
              transformOrigin: "0 0",
            }}
          >
            <div
              data-camera="true"
              style={{
                position: "absolute",
                left: 0,
                top: 0,
                width: stageWidth,
                height: stageHeight,
                transform: toCssMatrix(cameraMatrix(snapshot.camera, stageWidth, stageHeight)),
                transformOrigin: "0 0",
              }}
            >
              {scene
                ? instances.map((instance) => {
                    const definition: PanelDefinition | undefined = panels.get(instance.panelId);
                    if (!definition) {
                      return showDiagnostics ? (
                        <div
                          key={instance.id}
                          role="status"
                          data-instance-id={instance.id}
                          style={{
                            position: "absolute",
                            left: instance.transform.x,
                            top: instance.transform.y,
                            padding: 8,
                            background: "#fee",
                            color: "#700",
                          }}
                        >
                          Viñeta desconocida: {instance.panelId}
                        </div>
                      ) : null;
                    }
                    return (
                      <PanelRenderer
                        key={`${snapshot.runId}:${snapshot.sceneGeneration}:${instance.id}`}
                        instance={instance}
                        definition={definition}
                        snapshot={snapshot}
                        assets={assets}
                        resolveAsset={resolveAsset}
                        showDiagnostics={showDiagnostics}
                      />
                    );
                  })
                : null}
            </div>
          </div>
        </div>
      ) : null}
      {typeof children === "function" ? children(geometry) : children}
    </div>
  );
}

export type { AssetResolver, EngineSnapshot, Project, VirtualViewport };
