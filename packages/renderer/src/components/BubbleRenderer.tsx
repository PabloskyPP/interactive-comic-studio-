import { useEffect, useState } from "react";
import type { Asset, Bubble } from "@ics/schema";
import type { AssetResolver } from "../types.js";
import { interpolateText } from "../text/interpolate.js";

type Props = {
  bubble: Bubble;
  variables: Record<string, string | number | boolean>;
  assets: Map<string, Asset>;
  resolveAsset: AssetResolver;
  showDiagnostics: boolean;
};

function useFont(fontUrl: string | undefined, bubbleId: string): string | undefined {
  const [family, setFamily] = useState<string>();

  useEffect(() => {
    if (!fontUrl || typeof FontFace === "undefined" || !document.fonts) {
      setFamily(undefined);
      return;
    }
    let active = true;
    const safeId = Array.from(bubbleId, (character) => character.codePointAt(0)!.toString(16)).join("-");
    const fontFamily = `ics-font-${safeId}`;
    let face: FontFace;
    try {
      face = new FontFace(fontFamily, `url(${JSON.stringify(fontUrl)})`);
    } catch {
      setFamily(undefined);
      return;
    }
    void face
      .load()
      .then((loaded) => {
        if (active) {
          document.fonts.add(loaded);
          setFamily(fontFamily);
        }
      })
      .catch(() => {
        if (active) setFamily(undefined);
      });
    return () => {
      active = false;
      document.fonts.delete(face);
    };
  }, [fontUrl, bubbleId]);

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
  let backgroundUrl: string | undefined;
  let fontUrl: string | undefined;
  try {
    if (background?.kind === "image") backgroundUrl = resolveAsset(background);
    if (font?.kind === "font") fontUrl = resolveAsset(font);
  } catch {
    backgroundUrl = undefined;
    fontUrl = undefined;
  }
  const backgroundFailed = !!backgroundUrl && failedBackgroundUrl === backgroundUrl;
  const fontFamily = useFont(fontUrl, bubble.id);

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
        fontFamily: fontFamily ?? "Arial, Helvetica, sans-serif",
        color: "#171717",
        padding: 12,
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
      <span style={{ position: "relative", zIndex: 1 }}>{result.text}</span>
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
