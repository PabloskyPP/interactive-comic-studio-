# 07 — Motor visual (`@ics/renderer`, ICS-003)

`@ics/renderer` representa un `Project` validado y un `EngineSnapshot` inmutable. El paquete no valida ni cambia los datos de entrada, no ejecuta reglas y no mantiene estado narrativo. `ComicStage` es visual; `RuntimeComicStage` es un adaptador React opcional.

## API pública

```tsx
<ComicStage project={project} snapshot={snapshot} resolveAsset={resolveAsset} />
<RuntimeComicStage project={project} engine={engine} resolveAsset={resolveAsset} />
```

- `ComicStage` recibe `project: Project`, `snapshot: EngineSnapshot`, `resolveAsset: AssetResolver` y `options` visuales opcionales (`className`, `style`, `backgroundColor`, `showDiagnostics`, `margin`).
- `RuntimeComicStage` recibe las mismas props, excepto `snapshot`, y añade `engine: NarrativeEngine`.
- `AssetResolver` es `(asset: Asset) => string | undefined`. El anfitrión elige dónde se alojan sus recursos.
- La geometría pura se exporta desde el punto de entrada: `containViewport`, `cameraMatrix`, `panelMatrix`, `panelToViewportMatrix`, `clientToStage`, `clientToPanel`, `panelToClient` y operaciones matriciales.
- `interpolateText` acepta variables string, number y boolean. El resultado contiene el texto plano y la lista de nombres desconocidos.

Las viñetas conservan las dimensiones exactas de cada instancia; por ello una razón de aspecto distinta de la definición aplica escalado no uniforme. Las capas se escalan dentro de su rectángulo usando `contain` y mantienen transparencia. Las capas y viñetas se ordenan por `zIndex`, conservando el orden de declaración en empates. Las viñetas recortan sus capas y bocadillos en su rectángulo local. Los textos largos hacen wrap y se recortan dentro del rectángulo (sin desbordar la viñeta). Un marcador desconocido se conserva literalmente y puede mostrar un indicador no bloqueante.

La interpolación ocurre en un único paso y se inserta como texto React, nunca HTML. `false`, `0` y `""` se convierten en texto; se consultan únicamente propiedades propias. Aunque el renderer maneja los tres escalares, el validador actual del esquema solo permite variables de tipo string en `Bubble.text`. No se modifica esa regla del contrato; la discrepancia requiere revisión técnica antes de ampliar el esquema.

## Coordenadas y cámara

Todos los espacios tienen origen arriba a la izquierda, X hacia la derecha y Y hacia abajo. Los ángulos están en grados; una rotación positiva es visualmente horaria. Las matrices usan vectores columna:

```text
V = T(offsetX, offsetY) · S(fitScale)
C = T(stageWidth/2, stageHeight/2) · R(-camera.rotation)
    · S(camera.zoom) · T(-camera.x, -camera.y)
P = T(x + width/2, y + height/2) · R(panel.rotation)
    · S(width/panelWidth, height/panelHeight) · T(-panelWidth/2, -panelHeight/2)
```

La ruta de dibujo y la inversa de interacción usan las mismas matrices. `panelToViewportMatrix` compone `V · C · P`; `clientToPanel` resta además el origen client del viewport antes de invertir la composición. La cámara neutra centrada en el escenario produce un encuadre sin desplazamiento. `containViewport` admite márgenes y devuelve escala cero para dimensiones no válidas o contenedores vacíos.

`ComicStage` mide su contenedor con `ResizeObserver` (y usa `window.resize` como fallback), desconectando el observador al desmontar. El viewport mantiene el contain y recorta en los límites del escenario. Cambiar la pantalla solo cambia `V`, no las coordenadas del proyecto.

## Recursos y seguridad

El renderer resuelve únicamente recursos usados por las instancias de la escena actual. `createAssetResolver(project, { baseUrl, allowedOrigins })` es un helper opcional para URLs relativas por HTTP(S): verifica que el recurso pertenezca al registro del proyecto, rechaza traversal, rutas absolutas, protocolos ejecutables y orígenes no autorizados. No admite `blob:`; los hosts que necesiten ese tipo de URL pueden inyectar un resolutor propio y administrar su ciclo de vida.

Las imágenes se muestran mediante `<img>` y los fallos producen placeholders. Los SVG no se insertan como HTML. Las fuentes se cargan como `FontFace` con un nombre de familia generado, y se quitan de `document.fonts` al desmontar; si faltan o fallan, se usa una fuente del sistema. El contenido del proyecto no define CSS.

## Integración con runtime

El adaptador se suscribe a `engine.subscribe`, lee el snapshot inicial y cancela la suscripción al cambiar de motor o desmontar. No llama `start()`, `tick()`, ni crea relojes, audio o animaciones. `getSnapshot()` del runtime puede depender del tiempo activo: el hook solo vuelve a leerlo al instalar la suscripción, y luego usa los snapshots notificados.

Las keys visuales incluyen `runId`, `sceneGeneration` e `instanceId`, evitando reutilizar estado local de recursos entre partidas o generaciones. Un adaptador futuro de interacciones debe tomar de un mismo snapshot `runId`, `sceneGeneration`, `instanceId`, `interactionId` y el `activationToken` activo. `submitInteraction` debe incluir `sceneGeneration` y `activationToken`; `advance` debe enviar `sceneGeneration`. El renderer no captura entradas ni envía `advance` al pulsar una viñeta.

## Demo

Desde PowerShell en Windows, con Node 22 y pnpm 10.11.0:

```powershell
corepack enable
corepack prepare pnpm@10.11.0 --activate
pnpm install --frozen-lockfile
pnpm dev:renderer
```

Abre la URL local que imprime Vite. El demo usa `projects/renderer-demo/project.json`, que valida con `@ics/schema`, tres instancias simultáneas (dos de la misma definición), transformaciones, variables y un recurso inexistente deliberado. El botón de composición envía `advance` válido al runtime. Cámara, visibilidad y override son datos de simulación visual copiados; no mutan el snapshot. Para compilar:

```powershell
pnpm build:renderer
```

Verificación manual reproducible: abrir el demo a 1440 × 900; el escenario 800 × 450 debe centrarse en contain, mostrar las viñetas superpuestas y dejar bandas laterales. Redimensionar a 900 × 700: la composición lógica conserva su orden y coordenadas, solo cambia su escala. Cambiar a escenario 600 × 600 debe añadir bandas verticales; usar zoom/rotación debe transformar conjuntamente las viñetas. El placeholder rojo rayado corresponde a `missing.png`. Cambiar composición debe alternar entre tres instancias y una, e incrementar la generación del runtime.

## Pruebas y limitaciones

`pnpm test` ejecuta pruebas Vitest de geometría, conversión client↔viñeta, interpolación segura, resolución de recursos, renderizado SSR y una integración con runtime. `pnpm typecheck` cubre paquetes y demo; `pnpm build:renderer` compila el sitio con Vite. Las pruebas SSR no verifican el layout de un navegador; seguir el procedimiento visual anterior para comprobar resize, contain y recorte reales.

En esta revisión no hay formas poligonales, hit-testing/captura de interacciones, animación temporal, audio, efectos, filtros ni ajuste tipográfico avanzado. Antes de interacciones, el host debe traducir client a local de viñeta usando las utilidades exportadas y enviar los identificadores/token de generación vigentes. Antes de animación, una integración debe preservar la propiedad narrativa del runtime y definir explícitamente reloj, interpolación y limpieza.
