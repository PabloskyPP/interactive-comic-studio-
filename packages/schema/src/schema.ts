import { z } from "zod";

const finite = z.number().finite();
const positive = finite.positive();
const opacity = finite.min(0).max(1);
const id = z.string().min(1);
const scalar = z.union([z.string(), finite, z.boolean()]);

export const OperandSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("literal"), value: scalar }).strict(),
  z.object({ kind: z.literal("variable"), id }).strict(),
  z
    .object({
      kind: z.literal("eventField"),
      field: z.enum(["value", "reactionMs", "outcome"]),
    })
    .strict(),
]);

type RecursiveCondition =
  | {
      op: "eq" | "ne" | "lt" | "lte" | "gt" | "gte";
      left: z.infer<typeof OperandSchema>;
      right: z.infer<typeof OperandSchema>;
    }
  | { op: "all" | "any"; items: RecursiveCondition[] }
  | { op: "not"; item: RecursiveCondition };

export const ConditionSchema: z.ZodType<RecursiveCondition> = z.lazy(() =>
  z.discriminatedUnion("op", [
    z
      .object({
        op: z.enum(["eq", "ne", "lt", "lte", "gt", "gte"]),
        left: OperandSchema,
        right: OperandSchema,
      })
      .strict(),
    z.object({ op: z.enum(["all", "any"]), items: z.array(ConditionSchema) }).strict(),
    z.object({ op: z.literal("not"), item: ConditionSchema }).strict(),
  ]),
);

export const VariableDefinitionSchema = z.discriminatedUnion("type", [
  z.object({ id, type: z.literal("string"), initial: z.string() }).strict(),
  z.object({ id, type: z.literal("number"), initial: finite }).strict(),
  z.object({ id, type: z.literal("boolean"), initial: z.boolean() }).strict(),
]);

export const RectSchema = z
  .object({ x: finite, y: finite, width: positive, height: positive })
  .strict();

export const TransformSchema = RectSchema.extend({
  rotation: finite,
  opacity,
  zIndex: z.number().int().finite(),
  visible: z.boolean(),
}).strict();

export const CameraSchema = z
  .object({ x: finite, y: finite, zoom: positive, rotation: finite })
  .strict();

export const AssetSchema = z
  .object({
    id,
    kind: z.enum(["image", "audio", "font"]),
    path: z.string().min(1),
    mime: z.string().min(1),
  })
  .strict();

export const LayerSchema = z
  .object({
    id,
    assetId: id,
    rect: RectSchema,
    opacity,
    visible: z.boolean(),
    zIndex: z.number().int().finite(),
  })
  .strict();

export const BubbleSchema = z
  .object({
    id,
    rect: RectSchema,
    text: z.string(),
    backgroundAssetId: id.optional(),
    fontAssetId: id.optional(),
  })
  .strict();

export const PanelDefinitionSchema = z
  .object({
    id,
    width: positive,
    height: positive,
    layers: z.array(LayerSchema),
    bubbles: z.array(BubbleSchema),
  })
  .strict();

export const PanelInstanceSchema = z
  .object({ id, panelId: id, transform: TransformSchema })
  .strict();

export const ChapterSchema = z
  .object({ id, title: z.string(), sceneIds: z.array(id) })
  .strict();

export const ProjectManifestSchema = z
  .object({
    schemaVersion: z.literal("0.1.0"),
    projectId: id,
    contentVersion: z.string().min(1),
    title: z.string().min(1),
    stage: z.object({ width: positive, height: positive }).strict(),
    entrySceneId: id,
    files: z
      .object({
        assets: z.string().min(1),
        variables: z.string().min(1),
        chapters: z.array(z.string().min(1)),
        panels: z.array(z.string().min(1)),
        scenes: z.array(z.string().min(1)),
        animations: z.array(z.string().min(1)),
      })
      .strict(),
  })
  .strict();

export const TriggerSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("scene.enter") }).strict(),
  z.object({ type: z.literal("advance") }).strict(),
  z.object({ type: z.literal("interaction.result"), interactionId: id }).strict(),
  z.object({ type: z.literal("timer.elapsed"), timerId: id }).strict(),
  z.object({ type: z.literal("animation.finished"), clipId: id }).strict(),
  z.object({ type: z.literal("audio.finished"), playbackId: id }).strict(),
]);

export const ActionSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("variable.set"), variableId: id, value: OperandSchema }).strict(),
  z.object({ type: z.literal("variable.add"), variableId: id, amount: finite }).strict(),
  z.object({ type: z.literal("panel.patch"), instanceId: id, patch: TransformSchema.partial().strict() }).strict(),
  z
    .object({
      type: z.literal("layer.patch"),
      instanceId: id,
      layerId: id,
      patch: z.object({ opacity, visible: z.boolean() }).partial().strict(),
    })
    .strict(),
  z.object({ type: z.literal("camera.set"), camera: CameraSchema }).strict(),
  z.object({ type: z.literal("animation.play"), clipId: id }).strict(),
  z
    .object({
      type: z.literal("audio.play"),
      assetId: id,
      playbackId: id,
      channel: z.enum(["music", "ambience", "effects", "voice"]),
      loop: z.boolean(),
      scope: z.enum(["scene", "story"]),
      volume: opacity,
    })
    .strict(),
  z.object({ type: z.literal("audio.stop"), playbackId: id }).strict(),
  z
    .object({
      type: z.enum(["interaction.enable", "interaction.disable"]),
      interactionId: id,
    })
    .strict(),
  z.object({ type: z.literal("timer.start"), timerId: id, durationMs: positive }).strict(),
  z.object({ type: z.literal("timer.cancel"), timerId: id }).strict(),
  z.object({ type: z.literal("scene.goto"), sceneId: id }).strict(),
  z.object({ type: z.literal("story.end") }).strict(),
  z.object({ type: z.literal("checkpoint.save") }).strict(),
]);

export const RuleSchema = z
  .object({
    id,
    trigger: TriggerSchema,
    when: ConditionSchema.optional(),
    actions: z.array(ActionSchema),
    otherwise: z.array(ActionSchema).optional(),
    once: z.boolean().optional(),
  })
  .strict();

export const InteractionSchema = z.discriminatedUnion("type", [
  z
    .object({
      id,
      type: z.literal("click"),
      instanceId: id,
      zone: RectSchema,
      label: z.string(),
      initiallyEnabled: z.boolean(),
    })
    .strict(),
  z
    .object({
      id,
      type: z.literal("key"),
      code: z.string().min(1),
      initiallyEnabled: z.boolean(),
      timeoutMs: positive.optional(),
      label: z.string(),
    })
    .strict(),
  z
    .object({
      id,
      type: z.literal("text"),
      prompt: z.string(),
      maxLength: z.number().int().positive(),
      initiallyEnabled: z.boolean(),
    })
    .strict(),
  z
    .object({
      id,
      type: z.literal("choice"),
      prompt: z.string(),
      options: z.array(z.object({ id, label: z.string() }).strict()).min(1),
      initiallyEnabled: z.boolean(),
    })
    .strict(),
]);

export const SceneSchema = z
  .object({
    id,
    instances: z.array(PanelInstanceSchema),
    camera: CameraSchema,
    interactions: z.array(InteractionSchema),
    rules: z.array(RuleSchema),
  })
  .strict();

const trackTargetSchema = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("panel"),
      instanceId: id,
      property: z.enum(["x", "y", "width", "height", "rotation", "opacity"]),
    })
    .strict(),
  z
    .object({ kind: z.literal("layer"), instanceId: id, layerId: id, property: z.literal("opacity") })
    .strict(),
  z.object({ kind: z.literal("camera"), property: z.enum(["x", "y", "zoom", "rotation"]) }).strict(),
]);

export const AnimationClipSchema = z
  .object({
    id,
    sceneId: id,
    durationMs: z.number().int().positive().finite(),
    tracks: z.array(
      z
        .object({
          target: trackTargetSchema,
          keyframes: z.array(
            z
              .object({
                atMs: z.number().int().nonnegative().finite(),
                value: finite,
                easing: z.enum(["linear", "easeIn", "easeOut", "easeInOut"]),
              })
              .strict(),
          ),
        })
        .strict(),
    ),
  })
  .strict();

export const CheckpointSchema = z
  .object({
    sceneId: id,
    variables: z.record(id, scalar),
    instances: z.array(PanelInstanceSchema),
    camera: CameraSchema,
    layerOverrides: z.array(
      z
        .object({
          instanceId: id,
          layerId: id,
          opacity: opacity.optional(),
          visible: z.boolean().optional(),
        })
        .strict(),
    ),
    consumedRuleIds: z.array(id),
    enabledInteractionIds: z.array(id),
    history: z.array(
      z
        .object({
          sceneId: id,
          interactionId: id,
          outcome: z.enum(["success", "timeout"]),
          value: scalar.optional(),
          reactionMs: finite.nonnegative().optional(),
        })
        .strict(),
    ),
    activePlayMs: finite.nonnegative(),
  })
  .strict();

export const SaveGameSchema = z
  .object({
    saveSchemaVersion: z.literal("0.1.0"),
    saveId: id,
    projectId: id,
    contentVersion: z.string().min(1),
    createdAt: z.string().datetime(),
    updatedAt: z.string().datetime(),
    checkpoint: CheckpointSchema,
  })
  .strict();

export const ProjectSchema = z
  .object({
    manifest: ProjectManifestSchema,
    assets: z.array(AssetSchema),
    variables: z.array(VariableDefinitionSchema),
    chapters: z.array(ChapterSchema),
    panels: z.array(PanelDefinitionSchema),
    scenes: z.array(SceneSchema),
    animations: z.array(AnimationClipSchema),
  })
  .strict();

export type Id = z.infer<typeof id>;
export type Scalar = z.infer<typeof scalar>;
export type Operand = z.infer<typeof OperandSchema>;
export type Condition = z.infer<typeof ConditionSchema>;
export type VariableDefinition = z.infer<typeof VariableDefinitionSchema>;
export type Rect = z.infer<typeof RectSchema>;
export type Transform = z.infer<typeof TransformSchema>;
export type Camera = z.infer<typeof CameraSchema>;
export type Asset = z.infer<typeof AssetSchema>;
export type Layer = z.infer<typeof LayerSchema>;
export type Bubble = z.infer<typeof BubbleSchema>;
export type PanelDefinition = z.infer<typeof PanelDefinitionSchema>;
export type PanelInstance = z.infer<typeof PanelInstanceSchema>;
export type Chapter = z.infer<typeof ChapterSchema>;
export type ProjectManifest = z.infer<typeof ProjectManifestSchema>;
export type Trigger = z.infer<typeof TriggerSchema>;
export type Action = z.infer<typeof ActionSchema>;
export type Rule = z.infer<typeof RuleSchema>;
export type Interaction = z.infer<typeof InteractionSchema>;
export type Scene = z.infer<typeof SceneSchema>;
export type AnimationClip = z.infer<typeof AnimationClipSchema>;
export type Checkpoint = z.infer<typeof CheckpointSchema>;
export type SaveGame = z.infer<typeof SaveGameSchema>;
export type Project = z.infer<typeof ProjectSchema>;
