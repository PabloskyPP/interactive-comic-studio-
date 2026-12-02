import type { Asset } from "@ics/schema";
import type { AssetResolver } from "../types.js";

const SCHEME = /^([a-zA-Z][a-zA-Z0-9+.-]*):/;
const CONTROL_OR_SPACE = /[\u0000-\u0020\u007f-\u009f\\]/;
const TRUSTED_PROTOCOLS = new Set(["http", "https", "blob"]);

/**
 * Valida en el punto de consumo una URL devuelta por un `AssetResolver`.
 * Solo se admiten http(s), `blob:` (URLs de objeto creadas por el anfitrión) y
 * URLs relativas sin esquema. Se rechazan `javascript:`, `data:`, `vbscript:`,
 * `file:` y cualquier URL con espacios, caracteres de control o barras
 * invertidas, que los navegadores normalizan de forma engañosa.
 */
export function sanitizeAssetUrl(url: string | undefined): string | undefined {
  if (typeof url !== "string" || url.length === 0 || CONTROL_OR_SPACE.test(url)) return undefined;
  const scheme = SCHEME.exec(url)?.[1];
  if (scheme === undefined) return url.startsWith("//") ? undefined : url;
  return TRUSTED_PROTOCOLS.has(scheme.toLowerCase()) ? url : undefined;
}

export function resolveSafeAssetUrl(resolve: AssetResolver, asset: Asset): string | undefined {
  try {
    return sanitizeAssetUrl(resolve(asset));
  } catch {
    return undefined;
  }
}
