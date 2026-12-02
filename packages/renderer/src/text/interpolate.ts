export type InterpolationResult = {
  text: string;
  missingVariables: string[];
};

export function interpolateText(
  template: string,
  variables: Record<string, string | number | boolean>,
): InterpolationResult {
  const missingVariables = new Set<string>();
  const text = template.replace(/\{\{([^{}]+)\}\}/g, (marker, rawId: string) => {
    const id = rawId.trim();
    if (Object.hasOwn(variables, id)) return String(variables[id]);
    missingVariables.add(id);
    return marker;
  });
  return { text, missingVariables: [...missingVariables] };
}
