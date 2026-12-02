import { useEffect, useState } from "react";
import type { Asset, Bubble } from "@ics/schema";
import type { AssetResolver } from "../types.js";
import { acquireFont } from "../fonts/font-registry.js";
import { resolveSafeAssetUrl } from "../assets/safe-url.js";
import { bubbleTypography } from "../text/typography.js";
import { interpolateText } from "../text/interpolate.js";

type Props = {
  bubble: Bubble;
  variables: Record<string, string | number | boolean>;
  assets: Map<string, Asset>;
  resolveAsset: AssetResolver;
  showDiagnostics: boolean;
};

function useFont(asset: Asset | undefined, fontUrl: string | undefined): string | undefined {
  const [family, setFamily] = useState<string>();
  const assetId = asset?.id;

  useEffect(() => {
    setFamily(undefined);
    if (!assetId || !fontUrl) return;
    return acquireFont(JSON.stringify([assetId, fontUrl]), fontUrl, setFamily);
  }, [assetId, fontUrl]);

  return family;
}

export function BubbleRenderer({
  bubble,
  variables,
  assets,
  resolveAsset,
  showDiagnostics,
}: Props) {
  const [failedBackgroundUrl, setFailedBackgroundUrl] = useState<string>();
  const result = interpolateText(bubble.text, variables);
  const background = bubble.backgroundAssetId
    ? assets.get(bubble.backgroundAssetId)
    : undefined;
  const font = bubble.fontAssetId ? assets.get(bubble.fontAssetId) : undefined;
  const backgroundUrl = background?.kind === "image" ? resolveSafeAssetUrl(resolveAsset, background) : undefined;
  const fontUrl = font?.kind === "font" ? resolveSafeAssetUrl(resolveAsset, font) : undefined;
  const typography = bubbleTypography(bubble.rect.width, bubble.rect.height);
  const backgroundFailed = !!backgroundUrl && failedBackgroundUrl === backgroundUrl;
  const fontFamily = useFont(font, fontUrl);

  return (
    <div
      data-bubble-id={bubble.id}
      data-missing-variables={result.missingVariables.join(",") || undefined}
      title={result.missingVariables.length ? `Variables desconocidas: ${result.missingVariables.join(", ")}` : undefined}
      style={{
        position: "absolute",
        left: bubble.rect.x,
        top: bubble.rect.y,
        width: bubble.rect.width,
        height: bubble.rect.height,
        boxSizing: "border-box",
        overflow: "hidden",
        overflowWrap: "anywhere",
        whiteSpace: "pre-wrap",
        fontFamily: fontFamily ? `"${fontFamily}", Arial, Helvetica, sans-serif` : "Arial, Helvetica, sans-serif",
        color: "#171717",
        padding: typography.padding,
        fontSize: typography.fontSize,
        lineHeight: typography.lineHeight,
        wordBreak: "break-word",
      }}
    >
      {backgroundUrl && !backgroundFailed ? (
        <img
          alt=""
          aria-hidden="true"
          src={backgroundUrl}
          onError={() => setFailedBackgroundUrl(backgroundUrl)}
          style={{ position: "absolute", inset: 0, width: "100%", height: "100%", objectFit: "contain" }}
        />
      ) : null}
      {!backgroundUrl || backgroundFailed ? (
        <div
          aria-hidden="true"
          style={{
            position: "absolute",
            inset: 0,
            borderRadius: 16,
            background: "rgba(255,255,255,.92)",
            border: "2px solid #252525",
          }}
        />
      ) : null}
      <span data-bubble-text="true" style={{ position: "relative", zIndex: 1, display: "block" }}>{result.text}</span>
      {showDiagnostics && result.missingVariables.length > 0 ? (
        <span
          aria-label="Hay variables de texto desconocidas"
          style={{ position: "absolute", right: 3, top: 0, color: "#a30", fontSize: 12 }}
        >
          !
        </span>
      ) : null}
    </div>
  );
}
