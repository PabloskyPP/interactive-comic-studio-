import {
  ProjectSchema,
  type Action,
  type AnimationClip,
  type Condition,
  type Interaction,
  type Operand,
  type Project,
  type Scene,
  type Trigger,
  type VariableDefinition,
} from "./schema.js";

export type Diagnostic = {
  severity: "error" | "warning";
  code: string;
  entityId?: string;
  path: string;
  message: string;
};

export type ValidationResult = {
  valid: boolean;
  diagnostics: Diagnostic[];
  project?: Project;
};

type ValueType = "string" | "number" | "boolean" | "unknown";

const typeOfValue = (value: string | number | boolean): ValueType => typeof value as ValueType;

const isSafeRelativePath = (path: string): boolean => {
  if (
    path.startsWith("/") ||
    /^[a-zA-Z]:/.test(path) ||
    path.startsWith("\\") ||
    /^[a-zA-Z][a-zA-Z\d+.-]*:/.test(path) ||
    path.includes("\0")
  ) {
    return false;
  }
  try {
    let decoded = path;
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const next = decodeURIComponent(decoded);
      if (next === decoded) break;
      decoded = next;
    }
    const normalized = decoded.replaceAll("\\", "/");
    return (
      !normalized.startsWith("/") &&
      !/^[a-zA-Z]:/.test(normalized) &&
      !/%(?:2e|2f|5c)/i.test(normalized) &&
      !normalized.split("/").includes("..")
    );
  } catch {
    return false;
  }
};

const structuralEntityId = (root: unknown, path: PropertyKey[]): string | undefined => {
  let current: unknown = root;
  let found: string | undefined;
  for (const part of path) {
    if (typeof current === "object" && current !== null && "id" in current) {
      const currentId = (current as { id?: unknown }).id;
      if (typeof currentId === "string") found = currentId;
    }
    if (Array.isArray(current) && typeof part === "number") current = current[part];
    else if (typeof current === "object" && current !== null && part in current) {
      current = (current as Record<PropertyKey, unknown>)[part];
    } else {
      break;
    }
  }
  if (typeof current === "object" && current !== null && "id" in current) {
    const currentId = (current as { id?: unknown }).id;
    if (typeof currentId === "string") found = currentId;
  }
  return found;
};

const inspectInputLimits = (input: unknown): Diagnostic | undefined => {
  const pending: { value: unknown; path: string; depth: number; exit?: object }[] = [
    { value: input, path: "", depth: 0 },
  ];
  const active = new WeakSet<object>();
  let count = 0;
  while (pending.length > 0) {
    const item = pending.pop()!;
    if (item.exit) {
      active.delete(item.exit);
      continue;
    }
    count += 1;
    if (count > 100_000) {
      return {
        severity: "error",
        code: "structure.size-limit",
        path: item.path,
        message: "Project exceeds the 100,000-value validation limit.",
      };
    }
    if (item.depth > 64) {
      return {
        severity: "error",
        code: "structure.depth-limit",
        path: item.path,
        message: "Project exceeds the maximum nesting depth of 64.",
      };
    }
    if (typeof item.value === "string" && item.value.length > 1_000_000) {
      return {
        severity: "error",
        code: "structure.string-limit",
        path: item.path,
        message: "A project string exceeds the 1,000,000-character validation limit.",
      };
    }
    if (typeof item.value !== "object" || item.value === null) continue;
    if (active.has(item.value)) {
      return {
        severity: "error",
        code: "structure.circular-reference",
        path: item.path,
        message: "Project input must be a JSON-compatible tree without circular references.",
      };
    }
    active.add(item.value);
    pending.push({ value: undefined, path: item.path, depth: item.depth, exit: item.value });
    const children = Array.isArray(item.value)
      ? item.value.map((value, index) => [String(index), value] as const)
      : Object.entries(item.value);
    for (const [key, value] of children) {
      pending.push({
        value,
        path: item.path ? `${item.path}.${key}` : key,
        depth: item.depth + 1,
      });
    }
  }
  return undefined;
};

export function validateProject(input: unknown): ValidationResult {
  const limitIssue = inspectInputLimits(input);
  if (limitIssue) return { valid: false, diagnostics: [limitIssue] };
  const parsed = ProjectSchema.safeParse(input);
  if (!parsed.success) {
    return {
      valid: false,
      diagnostics: parsed.error.issues.map((issue) => {
        const entityId = structuralEntityId(input, issue.path);
        return {
          severity: "error",
          code: `structure.${issue.code}`,
          ...(entityId ? { entityId } : {}),
          path: issue.path.map(String).join("."),
          message: issue.message,
        };
      }),
    };
  }

  const project = parsed.data;
  const diagnostics = validateSemantics(project);
  return { valid: !diagnostics.some(({ severity }) => severity === "error"), diagnostics, project };
}

function validateSemantics(project: Project): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
  const report = (
    severity: Diagnostic["severity"],
    code: string,
    path: string,
    message: string,
    entityId?: string,
  ): void => {
    diagnostics.push({ severity, code, ...(entityId ? { entityId } : {}), path, message });
  };
  const unique = (items: { id: string }[], path: string, label: string): Set<string> => {
    const ids = new Set<string>();
    for (const [index, item] of items.entries()) {
      if (ids.has(item.id)) {
        report("error", "id.duplicate", `${path}.${index}.id`, `Duplicate ${label} ID "${item.id}".`, item.id);
      }
      ids.add(item.id);
    }
    return ids;
  };

  const assetIds = unique(project.assets, "assets", "asset");
  unique(project.variables, "variables", "variable");
  unique(project.chapters, "chapters", "chapter");
  const panelIds = unique(project.panels, "panels", "panel");
  const sceneIds = unique(project.scenes, "scenes", "scene");
  unique(project.animations, "animations", "animation");
  const assetById = new Map(project.assets.map((asset) => [asset.id, asset]));
  const variablesById = new Map<string, VariableDefinition>(
    project.variables.map((variable) => [variable.id, variable]),
  );
  const panelsById = new Map(project.panels.map((panel) => [panel.id, panel]));
  const scenesById = new Map(project.scenes.map((scene) => [scene.id, scene]));
  const clipsById = new Map(project.animations.map((clip) => [clip.id, clip]));

  if (!sceneIds.has(project.manifest.entrySceneId)) {
    report("error", "reference.entry-scene", "manifest.entrySceneId", "Entry scene does not exist.");
  }

  for (const path of [
    project.manifest.files.assets,
    project.manifest.files.variables,
    ...project.manifest.files.chapters,
    ...project.manifest.files.panels,
    ...project.manifest.files.scenes,
    ...project.manifest.files.animations,
  ]) {
    if (!isSafeRelativePath(path)) {
      report("error", "path.unsafe", "manifest.files", `Path "${path}" must be relative and cannot traverse directories.`);
    }
  }

  for (const [index, asset] of project.assets.entries()) {
    if (!isSafeRelativePath(asset.path)) {
      report("error", "path.unsafe", `assets.${index}.path`, `Path "${asset.path}" must be relative and cannot traverse directories.`, asset.id);
    }
  }

  for (const [panelIndex, panel] of project.panels.entries()) {
    unique(panel.layers, `panels.${panelIndex}.layers`, "layer");
    unique(panel.bubbles, `panels.${panelIndex}.bubbles`, "bubble");
    for (const [layerIndex, layer] of panel.layers.entries()) {
      const asset = assetById.get(layer.assetId);
      if (!assetIds.has(layer.assetId)) {
        report("error", "reference.asset", `panels.${panelIndex}.layers.${layerIndex}.assetId`, "Layer asset does not exist.", layer.id);
      } else if (asset?.kind !== "image") {
        report("error", "reference.asset-kind", `panels.${panelIndex}.layers.${layerIndex}.assetId`, "A layer must reference an image asset.", layer.id);
      }
    }
    for (const [bubbleIndex, bubble] of panel.bubbles.entries()) {
      for (const [, placeholder] of bubble.text.matchAll(/\{\{([^{}]+)\}\}/g)) {
        const variable = placeholder ? variablesById.get(placeholder) : undefined;
        if (!variable) {
          report("error", "reference.text-variable", `panels.${panelIndex}.bubbles.${bubbleIndex}.text`, `Text references missing variable "${placeholder ?? ""}".`, bubble.id);
        } else if (variable.type !== "string") {
          report("error", "type.text-variable", `panels.${panelIndex}.bubbles.${bubbleIndex}.text`, `Text variable "${placeholder}" must have type string.`, bubble.id);
        }
      }
      for (const [field, expectedKind] of [
        ["backgroundAssetId", "image"],
        ["fontAssetId", "font"],
      ] as const) {
        const assetId = bubble[field];
        if (assetId) {
          const asset = assetById.get(assetId);
          if (!assetIds.has(assetId)) {
            report("error", "reference.asset", `panels.${panelIndex}.bubbles.${bubbleIndex}.${field}`, "Bubble asset does not exist.", bubble.id);
          } else if (asset?.kind !== expectedKind) {
            report("error", "reference.asset-kind", `panels.${panelIndex}.bubbles.${bubbleIndex}.${field}`, `Bubble ${field === "fontAssetId" ? "font" : "background"} must reference a ${expectedKind} asset.`, bubble.id);
          }
        }
      }
    }
  }

  for (const [chapterIndex, chapter] of project.chapters.entries()) {
    for (const [sceneIndex, sceneId] of chapter.sceneIds.entries()) {
      if (!sceneIds.has(sceneId)) {
        report("error", "reference.scene", `chapters.${chapterIndex}.sceneIds.${sceneIndex}`, `Chapter references missing scene "${sceneId}".`, chapter.id);
      }
    }
  }

  for (const [sceneIndex, scene] of project.scenes.entries()) {
    const basePath = `scenes.${sceneIndex}`;
    const instanceIds = unique(scene.instances, `${basePath}.instances`, "instance");
    const interactionIds = unique(scene.interactions, `${basePath}.interactions`, "interaction");
    unique(scene.rules, `${basePath}.rules`, "rule");
    const sceneScopedIds = new Map<string, string>();
    for (const [collection, items] of [
      ["instances", scene.instances],
      ["interactions", scene.interactions],
      ["rules", scene.rules],
    ] as const) {
      for (const [index, item] of items.entries()) {
        const previous = sceneScopedIds.get(item.id);
        if (previous && !previous.startsWith(`${collection}.`)) {
          report("error", "id.duplicate-scene", `${basePath}.${collection}.${index}.id`, `ID "${item.id}" is already used by ${previous} in this scene.`, item.id);
        } else if (!previous) {
          sceneScopedIds.set(item.id, `${collection}.${index}`);
        }
      }
    }
    const instanceById = new Map(scene.instances.map((instance) => [instance.id, instance]));
    const interactionById = new Map(scene.interactions.map((interaction) => [interaction.id, interaction]));
    const timerStarts = new Set<string>();
    const playbackStarts = new Set<string>();
    const timerCancels = new Set<string>();
    const playbackStops = new Set<string>();
    let hasTerminal = false;

    for (const [instanceIndex, instance] of scene.instances.entries()) {
      if (!panelIds.has(instance.panelId)) {
        report("error", "reference.panel", `${basePath}.instances.${instanceIndex}.panelId`, "Panel definition does not exist.", instance.id);
      }
    }

    for (const [interactionIndex, interaction] of scene.interactions.entries()) {
      if (interaction.type === "click" && !instanceIds.has(interaction.instanceId)) {
        report("error", "reference.instance", `${basePath}.interactions.${interactionIndex}.instanceId`, "Click interaction instance does not exist.", interaction.id);
      }
      if (interaction.type === "choice") {
        unique(interaction.options, `${basePath}.interactions.${interactionIndex}.options`, "choice option");
      }
    }

    const validateBranch = (actions: Action[], path: string, ruleId: string, trigger: Trigger): void => {
      const terminalIndex = actions.findIndex((action) => action.type === "scene.goto" || action.type === "story.end");
      if (terminalIndex >= 0) {
        hasTerminal = true;
        if (terminalIndex !== actions.length - 1) {
          report("error", "action.after-transition", `${path}.${terminalIndex + 1}`, "No action may follow a terminal scene transition.", ruleId);
        }
      }
      const checkpointIndex = actions.findIndex((action) => action.type === "checkpoint.save");
      if (checkpointIndex >= 0) {
        if (checkpointIndex !== actions.length - 1) {
          report("error", "action.after-checkpoint", `${path}.${checkpointIndex + 1}`, "checkpoint.save must be the final action in its branch.", ruleId);
        }
        if (actions.some((action) => action.type === "scene.goto" || action.type === "story.end")) {
          report("error", "action.checkpoint-transition", path, "checkpoint.save cannot share a branch with a scene transition.", ruleId);
        }
      }

      for (const [actionIndex, action] of actions.entries()) {
        const actionPath = `${path}.${actionIndex}`;
        if (action.type === "variable.set" || action.type === "variable.add") {
          const variable = variablesById.get(action.variableId);
          if (!variable) {
            report("error", "reference.variable", `${actionPath}.variableId`, "Variable does not exist.", ruleId);
          } else if (action.type === "variable.add") {
            if (variable.type !== "number") {
              report("error", "type.variable-add", actionPath, "variable.add requires a number variable.", ruleId);
            }
          } else {
            const valueType = operandType(action.value, variablesById, trigger, interactionById, `${actionPath}.value`, report, ruleId);
            if (valueType !== "unknown" && valueType !== variable.type) {
              report("error", "type.variable-set", `${actionPath}.value`, `Cannot assign ${valueType} to ${variable.type} variable "${variable.id}".`, ruleId);
            }
          }
        } else if (action.type === "panel.patch" || action.type === "layer.patch") {
          const instance = instanceById.get(action.instanceId);
          if (!instance) {
            report("error", "reference.instance", `${actionPath}.instanceId`, "Panel instance does not exist in this scene.", ruleId);
          } else if (action.type === "layer.patch") {
            const panel = panelsById.get(instance.panelId);
            if (!panel?.layers.some(({ id }) => id === action.layerId)) {
              report("error", "reference.layer", `${actionPath}.layerId`, "Layer does not exist on the referenced panel.", ruleId);
            }
          }
        } else if (action.type === "camera.set") {
          if (action.camera.zoom <= 0) {
            report("error", "range.camera-zoom", `${actionPath}.camera.zoom`, "Camera zoom must be positive.", ruleId);
          }
        } else if (action.type === "scene.goto") {
          if (!sceneIds.has(action.sceneId)) {
            report("error", "reference.scene", `${actionPath}.sceneId`, "Transition target scene does not exist.", ruleId);
          }
        } else if (action.type === "animation.play") {
          const clip = clipsById.get(action.clipId);
          if (!clip || clip.sceneId !== scene.id) {
            report("error", "reference.animation", `${actionPath}.clipId`, "Animation clip must exist in the current scene.", ruleId);
          }
        } else if (action.type === "audio.play") {
          const asset = assetById.get(action.assetId);
          if (!asset || asset.kind !== "audio") {
            report("error", "reference.audio-asset", `${actionPath}.assetId`, "audio.play must reference an audio asset.", ruleId);
          }
          playbackStarts.add(action.playbackId);
        } else if (action.type === "timer.start") {
          timerStarts.add(action.timerId);
        } else if (action.type === "timer.cancel") {
          timerCancels.add(action.timerId);
        } else if (action.type === "audio.stop") {
          playbackStops.add(action.playbackId);
        } else if (action.type === "interaction.enable" || action.type === "interaction.disable") {
          if (!interactionIds.has(action.interactionId)) {
            report("error", "reference.interaction", `${actionPath}.interactionId`, "Interaction does not exist in this scene.", ruleId);
          }
        }
      }
    };

    for (const [ruleIndex, rule] of scene.rules.entries()) {
      const rulePath = `${basePath}.rules.${ruleIndex}`;
      if (rule.trigger.type === "interaction.result" && !interactionIds.has(rule.trigger.interactionId)) {
        report("error", "reference.interaction", `${rulePath}.trigger.interactionId`, "Triggered interaction does not exist in this scene.", rule.id);
      } else if (rule.trigger.type === "animation.finished") {
        const clip = clipsById.get(rule.trigger.clipId);
        if (!clip || clip.sceneId !== scene.id) {
          report("error", "reference.animation", `${rulePath}.trigger.clipId`, "Triggered animation clip must exist in this scene.", rule.id);
        }
      }
      if (rule.when) {
        validateCondition(rule.when, rule.trigger, interactionById, variablesById, `${rulePath}.when`, report, rule.id);
      }
      validateBranch(rule.actions, `${rulePath}.actions`, rule.id, rule.trigger);
      if (rule.otherwise) validateBranch(rule.otherwise, `${rulePath}.otherwise`, rule.id, rule.trigger);
    }

    for (const [ruleIndex, rule] of scene.rules.entries()) {
      if (rule.trigger.type === "timer.elapsed" && !timerStarts.has(rule.trigger.timerId)) {
        report("error", "reference.timer", `${basePath}.rules.${ruleIndex}.trigger.timerId`, "No timer.start action declares this timer ID in the scene.", rule.id);
      }
      if (rule.trigger.type === "audio.finished" && !playbackStarts.has(rule.trigger.playbackId)) {
        report("error", "reference.playback", `${basePath}.rules.${ruleIndex}.trigger.playbackId`, "No audio.play action declares this playback ID in the scene.", rule.id);
      }
    }
    for (const id of timerCancels) {
      if (!timerStarts.has(id)) {
        report("error", "reference.timer", `${basePath}.rules`, `timer.cancel references undeclared timer "${id}".`, scene.id);
      }
    }
    for (const id of playbackStops) {
      if (!playbackStarts.has(id)) {
        report("error", "reference.playback", `${basePath}.rules`, `audio.stop references undeclared playback "${id}".`, scene.id);
      }
    }
    if (!hasTerminal) {
      report("warning", "flow.no-terminal", `${basePath}.rules`, "No explicit terminal transition is present; static validation does not prove scene reachability.", scene.id);
    }
  }

  for (const [clipIndex, clip] of project.animations.entries()) {
    const clipPath = `animations.${clipIndex}`;
    const scene = scenesById.get(clip.sceneId);
    if (!scene) {
      report("error", "reference.scene", `${clipPath}.sceneId`, "Animation scene does not exist.", clip.id);
      continue;
    }
    const targetKeys = new Set<string>();
    for (const [trackIndex, track] of clip.tracks.entries()) {
      const trackPath = `${clipPath}.tracks.${trackIndex}`;
      const key = JSON.stringify(track.target);
      if (targetKeys.has(key)) {
        report("error", "animation.duplicate-track", `${trackPath}.target`, "A clip may contain only one track per property and target.", clip.id);
      }
      targetKeys.add(key);
      const framePath = `${trackPath}.keyframes`;
      if (track.keyframes.length < 2) {
        report("error", "animation.keyframes", framePath, "A track needs at least two keyframes.", clip.id);
      } else {
        if (track.keyframes[0]?.atMs !== 0) {
          report("error", "animation.first-keyframe", `${framePath}.0.atMs`, "The first keyframe must start at 0 ms.", clip.id);
        }
        for (let frameIndex = 0; frameIndex < track.keyframes.length; frameIndex += 1) {
          const frame = track.keyframes[frameIndex];
          if (!frame) continue;
          if (frame.atMs > clip.durationMs) {
            report("error", "animation.keyframe-range", `${framePath}.${frameIndex}.atMs`, "Keyframe time cannot exceed clip duration.", clip.id);
          }
          if (frameIndex > 0 && frame.atMs <= (track.keyframes[frameIndex - 1]?.atMs ?? -1)) {
            report("error", "animation.keyframe-order", `${framePath}.${frameIndex}.atMs`, "Keyframe times must be strictly increasing.", clip.id);
          }
        }
      }
      const target = track.target;
      if (target.kind === "panel" || target.kind === "layer") {
        const instance = scene.instances.find(({ id }) => id === target.instanceId);
        if (!instance) {
          report("error", "reference.instance", `${trackPath}.target.instanceId`, "Animation target instance does not exist in its scene.", clip.id);
        } else if (target.kind === "layer") {
          const panel = panelsById.get(instance.panelId);
          if (!panel?.layers.some(({ id }) => id === target.layerId)) {
            report("error", "reference.layer", `${trackPath}.target.layerId`, "Animation target layer does not exist on its panel.", clip.id);
          }
        }
      }
      for (const [frameIndex, frame] of track.keyframes.entries()) {
        if (
          (track.target.kind === "panel" && track.target.property === "opacity") ||
          (track.target.kind === "layer" && track.target.property === "opacity")
        ) {
          if (frame.value < 0 || frame.value > 1) {
            report("error", "range.animation-opacity", `${framePath}.${frameIndex}.value`, "Animated opacity must be between 0 and 1.", clip.id);
          }
        }
        if (track.target.kind === "panel" && ["width", "height"].includes(track.target.property) && frame.value <= 0) {
          report("error", "range.animation-size", `${framePath}.${frameIndex}.value`, "Animated dimensions must be positive.", clip.id);
        }
        if (track.target.kind === "camera" && track.target.property === "zoom" && frame.value <= 0) {
          report("error", "range.animation-zoom", `${framePath}.${frameIndex}.value`, "Animated camera zoom must be positive.", clip.id);
        }
      }
    }
  }

  return diagnostics;
}

function operandType(
  operand: Operand,
  variables: Map<string, VariableDefinition>,
  trigger: Trigger,
  interactions: Map<string, Interaction>,
  path: string,
  report: (severity: Diagnostic["severity"], code: string, path: string, message: string, entityId?: string) => void,
  entityId: string,
): ValueType {
  if (operand.kind === "literal") return typeOfValue(operand.value);
  if (operand.kind === "variable") {
    const variable = variables.get(operand.id);
    if (!variable) {
      report("error", "reference.variable", path, `Variable "${operand.id}" does not exist.`, entityId);
      return "unknown";
    }
    return variable.type;
  }
  if (trigger.type !== "interaction.result") {
    report("error", "event-field.unavailable", path, `Event field "${operand.field}" is unavailable for trigger "${trigger.type}".`, entityId);
    return "unknown";
  }
  const interaction = interactions.get(trigger.interactionId);
  if (!interaction) return "unknown";
  if (operand.field === "outcome") return "string";
  if (operand.field === "reactionMs") return "number";
  return interaction.type === "text" || interaction.type === "choice" ? "string" : "unknown";
}

function validateCondition(
  condition: Condition,
  trigger: Trigger,
  interactions: Map<string, Interaction>,
  variables: Map<string, VariableDefinition>,
  path: string,
  report: (severity: Diagnostic["severity"], code: string, path: string, message: string, entityId?: string) => void,
  entityId: string,
): void {
  if (condition.op === "all" || condition.op === "any") {
    condition.items.forEach((item, index) =>
      validateCondition(item, trigger, interactions, variables, `${path}.items.${index}`, report, entityId),
    );
    return;
  }
  if (condition.op === "not") {
    validateCondition(condition.item, trigger, interactions, variables, `${path}.item`, report, entityId);
    return;
  }
  if (!("left" in condition)) return;
  const leftType = operandType(condition.left, variables, trigger, interactions, `${path}.left`, report, entityId);
  const rightType = operandType(condition.right, variables, trigger, interactions, `${path}.right`, report, entityId);
  if (leftType === "unknown" || rightType === "unknown") return;
  if (["lt", "lte", "gt", "gte"].includes(condition.op)) {
    if (leftType !== "number" || rightType !== "number") {
      report("error", "type.comparison", path, "Ordering comparisons are valid only between numbers.", entityId);
    }
  } else if (leftType !== rightType) {
    report("error", "type.comparison", path, "Equality comparisons require operands of compatible types.", entityId);
  }
}
