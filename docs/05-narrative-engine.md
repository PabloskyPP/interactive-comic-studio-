# 05 — Motor narrativo (ICS-002 / ICS-002B)

`@ics/runtime` (`packages/runtime`) es el motor narrativo puro. Depende solo de `@ics/schema`: no usa React, DOM, audio real ni servicios externos. La semántica normativa está en `docs/03-data-model.md` §4 y §6.

## API pública

- `createEngine(input: unknown, options?)`: valida con `validateProject`, clona y congela el proyecto. Lanza `ProjectValidationError` si es inválido. Opciones: `clock` (por defecto `monotonicClock`) y `maxAutoTransitions` (32).
- `start()`, `getSnapshot()`, `subscribe(listener)`, `onCommand(listener)`.
- `submitInteraction(input)`: entrega texto, tecla o elección. Devuelve `accepted`, `rejected` o `ignored` con un motivo.
- `send(event)`: `advance`, `animation.finished`, `audio.finished`.
- `tick()`: resuelve temporizadores y timeouts vencidos.
- `pause()` / `resume()`: contrato de pausa descrito más abajo.
- `createCheckpoint()`, `getLastCheckpoint()`, `createSaveGame(checkpoint, {saveId, createdAt, updatedAt?})`, `restoreSaveGame(save)`.
- `Clock`, `monotonicClock`, `FakeClock` para pruebas deterministas.
- `evaluateCondition` y `resolveOperand`.

Los snapshots están congelados. El motor emite comandos tipados (`scene.entered`, `scene.restored`, `animation.play`, `animation.cancel`, `animation.cancelTracks`, `audio.play/stop`, `runtime.paused`, `runtime.resumed`, `checkpoint.created`, `story.ended`) que el anfitrión ejecuta; el motor nunca los ejecuta él mismo. Los comandos están congelados en profundidad. `animation.play` incluye `atMs`: el `activePlayMs` en que arranca la reproducción (ICS-005, ver `docs/09-animation-system.md`).

## Semántica

- Cola FIFO determinista. Las reglas se evalúan en orden de declaración sobre el estado ya actualizado.
- `otherwise` solo se ejecuta si el disparador coincide y la condición falla. `once` se consume al ejecutar una rama no vacía y se reinicia al entrar en la escena.
- `scene.goto` y `story.end` son terminales: lo que queda de la transacción se descarta.
- `checkpoint.save` se confirma al terminar la transacción.
- Las interacciones se consumen por activación. Cada activación lleva un token; las respuestas con token obsoleto se ignoran. Cada escena tiene una generación, y los eventos en cola de una generación anterior se descartan.
- Un checkpoint solo es posible en estado estable (sin animaciones, temporizadores, interacciones con plazo ni voz activos).
- Restaurar no reemite `scene.enter`.

## Decisiones y ambigüedades

1. **Tiempo activo.** El tiempo lógico se congela con la pausa. El motor no tiene temporizadores propios: el anfitrión debe llamar a `tick()`.
2. **Límites de plazo.** Un timeout de tecla se acepta si el tiempo activo es <= plazo; vence con `now > plazo`. Un `timer.start` vence con `plazo <= now`. Los vencimientos se procesan uno a uno, ordenados por plazo y luego por orden de creación.
3. **Condiciones fallidas.** Si falta un campo de evento, toda la condición se aborta (también bajo `not`), se ejecuta `otherwise` y se registra un aviso. Otros fallos (tipos distintos, variable inexistente, profundidad > 32) omiten la regla con un diagnóstico de error. Una acción que lee un campo ausente se omite con un error.
4. **Sin coerción.** `eq`/`ne` exigen el mismo tipo; los órdenes exigen números.
5. **`reactionMs`.** Se proporciona en toda interacción de tecla con éxito y está ausente en un timeout.
6. **Longitud de texto.** Se cuenta en puntos de código.
7. **Animaciones.** Cada reproducción (`clipId` + `token`) posee un conjunto de pistas. Una escritura directa o un clip más reciente se hace con la propiedad: la reproducción pierde esa pista y el motor emite `animation.cancelTracks {clipId, token, targets}` (el adaptador debe dejar de animar solo esas pistas). Si no queda ninguna pista, emite `animation.cancel` y la reproducción desaparece sin `animation.finished`. Al recibir `animation.finished` se aplican los valores finales **solo** de las pistas que aún posee, de modo que un clip antiguo nunca pisa a uno posterior ni a una escritura directa. Reproducir de nuevo el mismo clip cancela la reproducción anterior (`animation.cancel` con su token) y las finalizaciones con el token antiguo se ignoran.
8. **Bucles.** Más de `maxAutoTransitions` transiciones automáticas encadenadas dejan el estado en `faulted` con el diagnóstico `transition.limit`.
9. **Checkpoints.** No guardan el conjunto de interacciones consumidas. Al restaurar, las interacciones habilitadas reciben activaciones nuevas y se incrementa la generación. El audio de historia o escena se silencia con comandos. Un checkpoint con plazo de tecla se trata como inestable.
10. **Guardados.** `restoreSaveGame` comprueba, en orden: esquema, `projectId`, `contentVersion` y la semántica del checkpoint. La validación semántica exige: instancias guardadas = instancias de la escena (sin duplicados ni extras, con su `panelId`); capas modificadas existentes en la viñeta de su instancia y sin overrides duplicados; reglas consumidas existentes, sin duplicados y con `once`; interacciones habilitadas existentes, sin duplicados y sin plazo; historial con escenas e interacciones existentes y valores acordes al tipo (texto con longitud válida, opción existente, sin valor en tecla/clic, `timeout` solo en teclas con plazo y sin datos). Un checkpoint inválido se rechaza antes de tocar el estado y sin emitir comandos ni notificaciones. Los sellos de tiempo los aporta quien llama.
11. **Reentrada.** Las llamadas públicas (`submitInteraction`, `send`, `tick`, `pause`, `resume`) hechas desde un oyente no se ejecutan en línea: se encolan y el bucle `pump` las ejecuta en orden tras la notificación; devuelven `{status:"deferred", reason:"reentrant"}` y se ejecutan una sola vez, en orden FIFO. Toda operación pública notifica a los suscriptores los cambios provocados por temporizadores vencidos, incluso si la entrada es rechazada. `start()` lanza error, `restoreSaveGame` devuelve `reason: "reentrant"` y `createCheckpoint` devuelve `ok:false` si se llaman desde un oyente. Las excepciones de los oyentes se convierten en diagnósticos `listener.error`.
12. **Pausa (contrato).** `pause()` primero resuelve lo ya vencido, luego congela el reloj lógico y emite `runtime.paused`; `resume()` emite `runtime.resumed`. Con el motor en pausa: `submitInteraction` y `advance` se ignoran (`paused`); los temporizadores y plazos no avanzan; las finalizaciones `animation.finished` / `audio.finished` con token válido se **difieren** (`{status:"deferred", reason:"paused"}`) sin tocar la narrativa, y un duplicado se ignora (`duplicate-completion`). Al reanudar se procesan en orden de llegada, volviendo a validar su token y vaciando la cola tras cada una (si una cambia de escena, las siguientes dejan de ser válidas y se descartan). Un estado con finalizaciones diferidas no es estable para checkpoints. `start()` y las restauraciones salen de la pausa emitiendo `runtime.resumed`.
13. **Identificadores obligatorios para adaptadores.** Los adaptadores DEBEN enviar `sceneGeneration` y `activationToken` (tomados del snapshot) en `submitInteraction`, `sceneGeneration` en `advance`, `token` en las finalizaciones y `code` físico en entradas de teclado (se rechaza `wrong-key`). Distinción: una llamada sin esos campos es una entrada de simulación de confianza (pruebas, herramientas); una entrada real de adaptador sin ellos es un defecto del adaptador. El motor no puede distinguirlas, así que no los exige. Son opcionales en el tipo solo por comodidad de pruebas: sin ellos el motor no puede distinguir una interacción de una escena anterior que comparta ID con la nueva.
14. **Orden temporal.** En `submitInteraction` y `send` se resuelven primero los temporizadores y plazos vencidos (en orden de plazo y creación, cada uno con su drenaje completo) y solo después se validan generación, activación y token contra el estado resultante. Una pulsación exactamente en el plazo se acepta. Orden de una entrada externa: vencimientos → evento → reglas.
15. **Tiempo congelado.** Al pasar a `ended` o `faulted` el reloj activo deja de avanzar.
16. **Límite de temporizadores.** Más de `maxTimerFirings` (1000) vencimientos en un mismo avance dejan el motor en `faulted` con `timer.limit`.

## Hallazgos de la revisión complementaria (ICS-002B)

- Un `timer.start` calcula el plazo desde el tiempo activo actual, por lo que no puede encadenar vencimientos retroactivos; se añade igualmente `maxTimerFirings` como defensa.
- La profundidad de condiciones (32) ya se comprueba en `evaluateCondition`; no se detectaron cambios necesarios.
- `consumedInteractionIds` no forma parte del checkpoint (el esquema de partidas no se amplía): tras restaurar, el conjunto queda vacío aunque el historial refleje interacciones resueltas. No afecta a la lógica, solo a la observación.
- `click` aún no tiene origen de entrada propio en el motor: se trata como una interacción sin valor.
- Los snapshots y los comandos se congelan en profundidad; antes los comandos eran mutables por los oyentes.

## Limitaciones

- No hay renderizado, audio real ni persistencia: eso corresponde al anfitrión.
- El motor depende de que el anfitrión llame a `tick()`.
- El fixture `projects/runtime-demo` cubre texto, tecla con plazo, elección, `once`, `otherwise` y checkpoint.
