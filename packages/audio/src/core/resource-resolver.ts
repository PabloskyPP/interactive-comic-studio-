import type { Asset } from "@ics/schema";
import type { AudioResourceSource, ResourceResolver } from "../types.js";

export type AssetResourceResolverOptions = {
  baseUrl?: string | URL;
  assets?: readonly Asset[];
  allowedOrigins?: string[];
};

const unsafePart = (part: string): boolean =>
  !part || part === "." || part === ".." || /[%\\\u0000-\u0020\u007f-\u009f]/.test(part);

function isSafePath(path: string): boolean {
  return (
    !path.startsWith("/") &&
    !path.includes("\\") &&
    !path.includes(":") &&
    path.split("/").every((part) => !unsafePart(part))
  );
}

/**
 * Resolves registered, relative asset paths. The same traversal, scheme, origin, and base-directory
 * checks used by the renderer are applied before audio paths reach fetch().
 */
export function createAssetResourceResolver(options: AssetResourceResolverOptions = {}): ResourceResolver {
  const registered = options.assets && new Map(options.assets.map((asset) => [asset.id, asset]));
  const base = options.baseUrl === undefined ? undefined : new URL(String(options.baseUrl));
  if (base && base.protocol !== "https:" && base.protocol !== "http:") {
    throw new TypeError("Audio asset baseUrl must use HTTP or HTTPS.");
  }
  const origins = new Set([base?.origin, ...(options.allowedOrigins ?? [])].filter(Boolean));
  return {
    resolve(asset: Asset): AudioResourceSource {
      const actual = registered?.get(asset.id);
      if (
        (registered && (!actual || actual.kind !== asset.kind || actual.path !== asset.path || actual.mime !== asset.mime)) ||
        asset.kind !== "audio" ||
        !isSafePath(asset.path)
      ) {
        throw new TypeError(`Unsafe or unregistered audio asset path: "${asset.path}".`);
      }
      if (!base) return asset.path;
      const resolved = new URL(asset.path, base);
      const basePath = base.pathname.endsWith("/") ? base.pathname : `${base.pathname}/`;
      if (
        (resolved.protocol !== "https:" && resolved.protocol !== "http:") ||
        !origins.has(resolved.origin) ||
        !resolved.pathname.startsWith(basePath)
      ) {
        throw new TypeError(`Audio asset is outside the configured base URL: "${asset.path}".`);
      }
      return resolved;
    },
  };
}
