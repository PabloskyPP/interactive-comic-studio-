import type { Asset, Project } from "@ics/schema";
import type { AssetResolver, AssetResolverOptions } from "../types.js";

const unsafePathPart = (part: string): boolean =>
  !part || part === "." || part === ".." || /[%\\\u0000-\u001f]/.test(part);

export function createAssetResolver(
  project: Project,
  options: AssetResolverOptions,
): AssetResolver {
  const base = new URL(options.baseUrl);
  if (base.protocol !== "https:" && base.protocol !== "http:") {
    throw new TypeError("Asset baseUrl must use HTTP or HTTPS.");
  }
  const allowedOrigins = new Set([base.origin, ...(options.allowedOrigins ?? [])]);
  const assets = new Map(project.assets.map((asset) => [asset.id, asset]));

  return (requested: Asset): string | undefined => {
    const registered = assets.get(requested.id);
    if (
      !registered ||
      registered.kind !== requested.kind ||
      registered.path !== requested.path ||
      registered.mime !== requested.mime ||
      requested.path.startsWith("/") ||
      requested.path.includes("\\") ||
      requested.path.includes(":") ||
      requested.path.split("/").some(unsafePathPart)
    ) {
      return undefined;
    }
    const resolved = new URL(requested.path, base);
    if (
      (resolved.protocol !== "https:" && resolved.protocol !== "http:") ||
      !allowedOrigins.has(resolved.origin) ||
      !resolved.pathname.startsWith(base.pathname.endsWith("/") ? base.pathname : `${base.pathname}/`)
    ) {
      return undefined;
    }
    return resolved.href;
  };
}
