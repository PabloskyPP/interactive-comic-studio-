# 05 — Motor narrativo (ICS-002)

`@ics/runtime` (`packages/runtime`) es el motor narrativo puro. Depende solo de `@ics/schema`: no usa React, DOM, audio real ni servicios externos. La semántica normativa está en `docs/03-data-model.md` §4 y §6.

## API pública

- `createEngine(input: unknown, options?)`: valida con `validateProject`, clona y congela el proyecto. Lanza `ProjectValidationError` si es inválido. Opciones: `clock` (por defecto `monotonicClock`) y `maxAutoTransitions` (32).
- `start()`, `getSnapshot()`, `subscribe(listener)`, `onCommand(listener)`.
- `submitInteraction(input)`: entrega texto, tecla o elección. Devuelve `accepted`, `rejected` o `ignored` con un motivo.
- `send(event)`: `advance`, `animation.finished`, `audio.finished`.
- `tick()`: resuelve temporizadores y timeouts vencidos.
- `pause()` / `resume()`.
- `createCheckpoint()`, `getLastCheckpoint()`, `createSaveGame(checkpoint, {saveId, createdAt, updatedAt?})`, `restoreSaveGame(save)`.
- `Clock`, `monotonicClock`, `FakeClock` para pruebas deterministas.
- `evaluateCondition` y `resolveOperand`.

Los snapshots están congelados. El motor emite comandos tipados (`scene.entered`, `scene.restored`, `animation.play/cancel`, `audio.play/stop`, `checkpoint.created`, `story.ended`) que el anfitrión ejecuta; el motor nunca los ejecuta él mismo.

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
7. **Animaciones.** Una escritura directa o un clip más reciente se hace con la propiedad; un clip que queda vacío se cancela en silencio. Al recibir `animation.finished` se aplican los últimos valores.
8. **Bucles.** Más de `maxAutoTransitions` transiciones automáticas encadenadas dejan el estado en `faulted` con el diagnóstico `transition.limit`.
9. **Checkpoints.** No guardan el conjunto de interacciones consumidas. Al restaurar, las interacciones habilitadas reciben activaciones nuevas y se incrementa la generación. El audio de historia o escena se silencia con comandos. Un checkpoint con plazo de tecla se trata como inestable.
10. **Guardados.** `restoreSaveGame` comprueba, en orden: esquema, `projectId`, `contentVersion` y la semántica del checkpoint (escena, tipos de variable, paneles, interacciones, reglas). Los sellos de tiempo los aporta quien llama.
11. **Reentrada.** Un bucle `pump` con guarda evita la reentrada; las excepciones de los oyentes se convierten en diagnósticos `listener.error`.

## Limitaciones

- No hay renderizado, audio real ni persistencia: eso corresponde al anfitrión.
- El motor depende de que el anfitrión llame a `tick()`.
- El fixture `projects/runtime-demo` cubre texto, tecla con plazo, elección, `once`, `otherwise` y checkpoint.
