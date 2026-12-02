import { useState } from "react";
import type { Asset, Layer } from "@ics/schema";
import type { AssetResolver } from "../types.js";
import { resolveSafeAssetUrl } from "../assets/safe-url.js";

type Props = {
  layer: Layer;
  asset: Asset | undefined;
  resolveAsset: AssetResolver;
  opacity: number;
  visible: boolean;
  showDiagnostics: boolean;
};

export function LayerRenderer({
  layer,
  asset,
  resolveAsset,
  opacity,
  visible,
  showDiagnostics,
}: Props) {
  const [failedSrc, setFailedSrc] = useState<string>();
  if (!visible) return null;
  const src = asset?.kind === "image" ? resolveSafeAssetUrl(resolveAsset, asset) : undefined;
  const failed = !!src && failedSrc === src;
  const missing = !src || failed;

  return (
    <div
      data-layer-id={layer.id}
      data-asset-missing={missing ? "true" : undefined}
      style={{
        position: "absolute",
        left: layer.rect.x,
        top: layer.rect.y,
        width: layer.rect.width,
        height: layer.rect.height,
        opacity,
        overflow: "hidden",
        pointerEvents: "none",
      }}
    >
      {src && !failed ? (
        <img
          alt=""
          draggable={false}
          src={src}
          onError={() => setFailedSrc(src)}
          style={{ display: "block", width: "100%", height: "100%", objectFit: "contain" }}
        />
      ) : showDiagnostics ? (
        <div
          aria-label="Recurso gráfico no disponible"
          style={{
            width: "100%",
            height: "100%",
            boxSizing: "border-box",
            display: "grid",
            placeItems: "center",
            color: "#781d1d",
            background: "repeating-linear-gradient(135deg,#f8dede 0 8px,#fff 8px 16px)",
            border: "1px dashed #a33",
            font: "12px sans-serif",
          }}
        >
          Recurso no disponible
        </div>
      ) : null}
    </div>
  );
}
