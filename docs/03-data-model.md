# ICS — Contrato de datos v0.1.0

Estado: borrador normativo para el primer prototipo. Las decisiones propuestas deben revisarse antes de fusionar la implementación. No es una implementación ejecutable.

## 1. Alcance y fuentes de verdad

El proyecto editable contiene definiciones; el runtime contiene instancias y estado mutable; la partida contiene una instantánea persistente. El editor y el lector comparten esquemas Zod y el renderer. TypeScript se infiere de los esquemas (`z.infer`), no se mantiene una segunda definición manual. JSON es el formato de intercambio. No se admite código arbitrario ni `eval`.

El proyecto se carga como un objeto normalizado en memoria aunque en disco esté repartido en archivos. El manifiesto enumera explícitamente los archivos; no se depende del orden de carpetas. El empaquetado público omite originales y datos privados. Los identificadores son opacos, estables y únicos dentro de cada colección; las referencias se comprueban por tipo. No se reciclan IDs. Los IDs de instancias, reglas, interacciones y pistas son únicos dentro de su escena. Usar UUID o prefijos legibles con sufijo estable; nunca deducir orden narrativo del ID.

## 2. Entidades y relaciones

| Entidad | Responsabilidad |
|---|---|
| ProjectManifest | Identidad, versión, escena inicial, escenario y rutas de archivos |
| Chapter | Agrupación editorial, no determina el flujo |
| Asset | Archivo publicado, tipo, dimensiones cuando proceda |
| VariableDefinition | Tipo y valor inicial de una variable de partida |
| PanelDefinition | Tamaño intrínseco, capas y bocadillos reutilizables |
| Scene | Instancias, composición inicial, interacciones y reglas |
| PanelInstance | Identidad y transformación de una aparición concreta de una viñeta |
| AnimationClip | Pistas temporales que modifican propiedades permitidas |
| Interaction | Entrada habilitable y normalización de resultados |
| Rule | Evento, condición y acciones ordenadas |
| SaveGame | Identidad de partida, versión del contenido y checkpoint |

Una escena es una unidad de ejecución, no necesariamente una página. Una viñeta reutilizada dos veces tiene dos IDs de instancia. Las zonas clicables pertenecen a una instancia y usan coordenadas locales. Las composiciones son listas de instancias y propiedades, no copias de imágenes.

## 3. Tipos conceptuales

La siguiente notación TypeScript expresa el contrato; la implementación debe construir esquemas estrictos, validar números finitos y no aceptar claves desconocidas. `Id` y `AssetPath` son cadenas validadas; los tipos de referencia se verifican semánticamente.

```ts
type Id = string;
type Scalar = string | number | boolean;
type VariableDefinition =
  | { id: Id; type: 'string'; initial: string }
  | { id: Id; type: 'number'; initial: number }
  | { id: Id; type: 'boolean'; initial: boolean };
type Rect = { x: number; y: number; width: number; height: number };
type Transform = Rect & { rotation: number; opacity: number; zIndex: number; visible: boolean };
type Asset = { id: Id; kind: 'image' | 'audio' | 'font'; path: string; mime: string };
type Layer = { id: Id; assetId: Id; rect: Rect; opacity: number; visible: boolean; zIndex: number };
type Bubble = { id: Id; rect: Rect; text: string; backgroundAssetId?: Id; fontAssetId?: Id };
type PanelDefinition = { id: Id; width: number; height: number; layers: Layer[]; bubbles: Bubble[] };
type PanelInstance = { id: Id; panelId: Id; transform: Transform };
type Camera = { x: number; y: number; zoom: number; rotation: number };
type Chapter = { id: Id; title: string; sceneIds: Id[] };
type ProjectManifest = {
  schemaVersion: '0.1.0'; projectId: Id; contentVersion: string; title: string;
  stage: { width: number; height: number }; entrySceneId: Id;
  files: { assets: string; variables: string; chapters: string[]; panels: string[]; scenes: string[]; animations: string[] };
};
```

Coordenadas: escenario inicial 1920 × 1080 unidades lógicas, origen superior izquierdo, Y hacia abajo; se escala uniformemente al viewport con bandas si hace falta. Rectángulos de capas, bocadillos y zonas de clic en unidades locales de la viñeta original. Instancias en unidades del escenario. Anchura/altura positivas, opacidad 0..1, rotaciones en grados alrededor del centro, zIndex entero (empates por orden de declaración). La cámara tiene centro x/y en escenario y zoom positivo; valor inicial (960,540,1,0) para 1920 × 1080. El renderer aplica transformaciones inversas para detectar clics. No deformar imágenes: usar ajuste contain dentro de su rectángulo en v0.1. El texto se interpola como texto plano, nunca HTML; `{{nombre}}` referencia una variable existente de tipo string, number o boolean (el validador rechaza referencias inexistentes). El tamaño de letra y el margen se derivan de las dimensiones del bocadillo; el texto que no cabe se recorta dentro de su rectángulo, por lo que el autor debe comprobar el desbordamiento (véase `docs/07-visual-renderer.md`).

## 4. Condiciones, eventos y acciones

```ts
type Operand = { kind: 'literal'; value: Scalar } | { kind: 'variable'; id: Id } | { kind: 'eventField'; field: 'value' | 'reactionMs' | 'outcome' };
type Condition =
  | { op: 'eq' | 'ne' | 'lt' | 'lte' | 'gt' | 'gte'; left: Operand; right: Operand }
  | { op: 'all' | 'any'; items: Condition[] }
  | { op: 'not'; item: Condition };
type Trigger =
  | { type: 'scene.enter' }
  | { type: 'advance' }
  | { type: 'interaction.result'; interactionId: Id }
  | { type: 'timer.elapsed'; timerId: Id }
  | { type: 'animation.finished'; clipId: Id }
  | { type: 'audio.finished'; playbackId: Id };
type Action =
  | { type: 'variable.set'; variableId: Id; value: Operand }
  | { type: 'variable.add'; variableId: Id; amount: number }
  | { type: 'panel.patch'; instanceId: Id; patch: Partial<Transform> }
  | { type: 'layer.patch'; instanceId: Id; layerId: Id; patch: { opacity?: number; visible?: boolean } }
  | { type: 'camera.set'; camera: Camera }
  | { type: 'animation.play'; clipId: Id }
  | { type: 'audio.play'; assetId: Id; playbackId: Id; channel: 'music' | 'ambience' | 'effects' | 'voice'; loop: boolean; scope: 'scene' | 'story'; volume: number }
  | { type: 'audio.stop'; playbackId: Id }
  | { type: 'interaction.enable' | 'interaction.disable'; interactionId: Id }
  | { type: 'timer.start'; timerId: Id; durationMs: number }
  | { type: 'timer.cancel'; timerId: Id }
  | { type: 'scene.goto'; sceneId: Id }
  | { type: 'story.end' }
  | { type: 'checkpoint.save' };
type Rule = { id: Id; trigger: Trigger; when?: Condition; actions: Action[]; otherwise?: Action[]; once?: boolean };
type Interaction =
  | { id: Id; type: 'click'; instanceId: Id; zone: Rect; label: string; initiallyEnabled: boolean }
  | { id: Id; type: 'key'; code: string; initiallyEnabled: boolean; timeoutMs?: number; label: string }
  | { id: Id; type: 'text'; prompt: string; maxLength: number; initiallyEnabled: boolean }
  | { id: Id; type: 'choice'; prompt: string; options: { id: Id; label: string }[]; initiallyEnabled: boolean };
type Scene = { id: Id; instances: PanelInstance[]; camera: Camera; interactions: Interaction[]; rules: Rule[] };
```

Semántica normativa:

- Una cola FIFO serializa eventos; cada evento se procesa hasta completar sus acciones. Las reglas coincidentes se evalúan en orden de declaración contra el estado actualizado. `otherwise` solo se ejecuta si coincide el trigger y falla la condición. `once` consume una regla cuando ejecuta una rama no vacía, durante esa entrada a escena. No hay `eval` ni coerción implícita. Comparación de orden solo entre números. Un campo de evento ausente hace fallar la condición; si se usa en una acción, se informa un error de runtime. Validar compatibilidad de tipos siempre que sea estáticamente posible.
- `scene.goto` y `story.end` son terminales: última acción de su rama, descartan reglas restantes para el evento, cancelan recursos de escena y eventos pendientes de esa generación; en la siguiente escena se emite `scene.enter`. Audio de ámbito story puede continuar; audio de escena se detiene. `checkpoint.save` debe ser la última acción de su rama y se confirma tras completar la transacción; no se combina con transiciones en la misma rama.
- Los efectos externos (audio, animación, reloj) se representan como comandos del runtime; sus resultados vuelven como eventos. Los adaptadores no mutan directamente las variables. Las finalizaciones tardías de escenas antiguas se ignoran; usar un token de entrada y de reproducción.
- Al entrar se inicializan las instancias, capas, cámara, reglas once e interacciones; las variables de partida permanecen. La interacción deshabilitada o de una escena antigua no emite resultados. `advance` solo se produce mediante control explícito, nunca por cualquier clic que ya haya consumido una interacción.
- Las interacciones producen `interaction.result` con `outcome: 'success' | 'timeout'`, `value` para texto/opción y `reactionMs` cuando corresponda. Para clic/tecla sin texto, value puede omitirse. `KeyboardEvent.code` representa tecla física; ignorar repetición automática, composición IME y escritura en inputs. Medir con reloj monotónico desde habilitación efectiva; el plazo comienza al habilitar, no al cargar. Una interacción se consume tras resultado; reactivar explícitamente para repetir. Pausar reloj al ocultar pestaña o pausar juego; no contabilizar carga ni tiempo fuera del juego. Empates: resultado aceptado si timestamp activo <= deadline; resolución única por activación.
- En v0.1 no se incluyen eventos recursivos de cambio de variable, scripts ni minijuegos arbitrarios. Incorporar después mediante adaptadores registrados. Imponer límite de transiciones automáticas por cadena y de profundidad de condiciones; un error debe mostrar diagnóstico, no bloquear el navegador.

## 5. Animación y composición

```ts
type TrackTarget =
  | { kind: 'panel'; instanceId: Id; property: 'x' | 'y' | 'width' | 'height' | 'rotation' | 'opacity' }
  | { kind: 'layer'; instanceId: Id; layerId: Id; property: 'opacity' }
  | { kind: 'camera'; property: 'x' | 'y' | 'zoom' | 'rotation' };
type AnimationClip = { id: Id; sceneId: Id; durationMs: number; tracks: {
  target: TrackTarget; keyframes: { atMs: number; value: number; easing: 'linear' | 'easeIn' | 'easeOut' | 'easeInOut' }[]
}[] };
```

Tiempo entero en milisegundos. Pistas ordenadas, comienzan en 0, tiempos estrictamente crecientes dentro del clip. Se mantiene el último valor hasta completar. Easing corresponde al segmento que termina en ese keyframe. Una pista por propiedad y objetivo dentro del clip. Una nueva animación o acción directa que escribe una propiedad cancela la pista anterior que controla esa propiedad; si un clip queda sin pistas se cancela sin emitir finished. La finalización normal consolida el estado final. En el primer prototipo implementar opacidad, posición y zoom; iluminación mediante capas superpuestas transparentes. Máscaras complejas, desplazamiento de capas, efectos GPU y línea temporal avanzada quedan fuera de v0.1.

## 6. Partidas y checkpoints

```ts
type Checkpoint = {
  sceneId: Id; variables: Record<Id, Scalar>;
  instances: PanelInstance[]; camera: Camera;
  layerOverrides: { instanceId: Id; layerId: Id; opacity?: number; visible?: boolean }[];
  consumedRuleIds: Id[]; enabledInteractionIds: Id[];
  history: { sceneId: Id; interactionId: Id; outcome: 'success' | 'timeout'; value?: Scalar; reactionMs?: number }[];
  activePlayMs: number;
};
type SaveGame = { saveSchemaVersion: '0.1.0'; saveId: Id; projectId: Id; contentVersion: string; createdAt: string; updatedAt: string; checkpoint: Checkpoint };
```

El checkpoint v0.1 se permite solo en estado estable: sin animaciones, temporizadores, interacciones con plazo ni voces pendientes. Se admite música/ambiente de fondo que se reinicia desde una definición de ambiente de la escena o, provisionalmente, se silencia al restaurar; no se promete continuidad sonora exacta. La restauración aplica la instantánea sin emitir scene.enter ni repetir efectos, decisiones o mutaciones. El usuario vuelve al último checkpoint válido, no al milisegundo exacto. Los cambios posteriores pueden perderse si se cierra la pestaña; comunicarlo. Cada nueva partida tiene ID independiente. Guardar atómicamente por ID en IndexedDB, con exportación/importación posterior. No guardar datos personales innecesarios. Las preferencias de volumen son independientes de la partida. No permitir restauración sobre otra versión de contenido sin migración explícita o acceso a la versión original.

## 7. Validación y pruebas

Validación estructural (Zod strict), después semántica: IDs únicos, referencias existentes, tipos de asset y variable, campos de evento compatibles, rangos y números finitos, acciones terminales, tracks y objetivos válidos, rutas relativas sin traversal ni absolutas, escena inicial existente. Limitar tamaño/profundidad de archivos importados. Los diagnósticos incluyen severity, code, entityId, path, message. Escenas posiblemente inaccesibles y bucles son advertencias conservadoras, no pruebas de imposibilidad. Escena terminal explícita o avance/salida potencial; evitar falsas garantías de alcanzabilidad. Pruebas unitarias con reloj falso; pruebas del runtime independiente del navegador. Editor y lector importan el mismo esquema, sin duplicación.

## 8. Versionado y decisiones pendientes

`schemaVersion` describe la estructura, `contentVersion` identifica una edición inmutable del cómic publicado y `saveSchemaVersion` la estructura de partidas. Migraciones explícitas y probadas; rechazar versiones desconocidas. No reutilizar versiones publicadas para contenido distinto. Los archivos de autor pueden cambiar antes de publicar.

Pendientes antes de ampliar: historial de relectura, máscaras poligonales, accesibilidad de juegos cronometrados, sincronización exacta de audio, inventario tipado, composición persistente entre escenas, clips complejos, extensión .icomic, nube y Steam. La versión inicial reinicia la composición al cambiar de escena; para conservar viñetas dentro de una escena se usan instancias y panel.patch. Si se requiere continuidad entre escenas se incorporará una política explícita, no se asumirá implícitamente.

## 9. Criterio de aceptación de la primera implementación

Un esquema compartido acepta el proyecto de prueba, rechaza errores de forma y referencias rotas, y entrega diagnósticos claros. No requiere UI, servidor, base de datos, audio real ni renderer. El siguiente issue implementará el runtime puro con cola de eventos, dos ramas, temporizador simulado y checkpoints.
