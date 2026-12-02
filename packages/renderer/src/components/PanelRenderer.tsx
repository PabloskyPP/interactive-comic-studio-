import type { Asset, Layer, PanelDefinition, PanelInstance } from "@ics/schema";
import type { EngineSnapshot } from "@ics/runtime";
import { useMemo } from "react";
import type { AssetResolver } from "../types.js";
import { panelMatrix, toCssMatrix } from "../geometry/matrices.js";
import { BubbleRenderer } from "./BubbleRenderer.js";
import { LayerRenderer } from "./LayerRenderer.js";
import { stableZOrder } from "../stable-order.js";

type Props = {
  instance: PanelInstance;
  definition: PanelDefinition;
  snapshot: EngineSnapshot;
  assets: Map<string, Asset>;
  resolveAsset: AssetResolver;
  showDiagnostics: boolean;
};

export function PanelRenderer({
  instance,
  definition,
  snapshot,
  assets,
  resolveAsset,
  showDiagnostics,
}: Props) {
  const layers = useMemo(() => stableZOrder(definition.layers), [definition.layers]);
  const overrides = useMemo(
    () => new Map(
      snapshot.layerOverrides
        .filter((override) => override.instanceId === instance.id)
        .map((override) => [override.layerId, override]),
    ),
    [snapshot.layerOverrides, instance.id],
  );

  return (
    <div
      data-instance-id={instance.id}
      data-panel-id={definition.id}
      style={{
        position: "absolute",
        left: 0,
        top: 0,
        width: definition.width,
        height: definition.height,
        overflow: "hidden",
        opacity: instance.transform.opacity,
        transform: toCssMatrix(panelMatrix(instance.transform, definition.width, definition.height)),
        transformOrigin: "0 0",
        display: instance.transform.visible ? undefined : "none",
      }}
    >
      {layers.map((layer: Layer) => {
        const override = overrides.get(layer.id);
        return (
          <LayerRenderer
            key={layer.id}
            layer={layer}
            asset={assets.get(layer.assetId)}
            resolveAsset={resolveAsset}
            opacity={override?.opacity ?? layer.opacity}
            visible={override?.visible ?? layer.visible}
            showDiagnostics={showDiagnostics}
          />
        );
      })}
      {definition.bubbles.map((bubble) => (
        <BubbleRenderer
          key={bubble.id}
          bubble={bubble}
          variables={snapshot.variables}
          assets={assets}
          resolveAsset={resolveAsset}
          showDiagnostics={showDiagnostics}
        />
      ))}
    </div>
  );
}
