# Sistema de audio (ICS-007)

`@ics/audio` conecta los comandos del runtime con un backend de reproducción intercambiable.
El runtime sigue siendo la autoridad narrativa: el adaptador no modifica variables ni crea
reglas. El backend Web Audio comparte un `AudioContext` por instancia; el núcleo también admite
un backend simulado para pruebas.

## API

```ts
import { createAudioController, createWebAudioBackend } from "@ics/audio";

const audio = createAudioController(engine, {
  assets: project.assets,
  backend: createWebAudioBackend(),
  baseUrl: new URL("/", window.location.href),
  onDiagnostic: (diagnostic) => console.warn(diagnostic),
});
audio.start(); // Antes de engine.start()
// En el manejador de un clic real:
await audio.unlock();
const id = audio.play({ assetId: "music", channel: "music", loop: true });
audio.setChannelVolume("music", 0.5);
audio.fade(id, 0, 1000);
// Más tarde: audio.stopPlayback(id); al desmontar: audio.dispose().
```

`play` admite identificador, canal, volumen, bucle y ámbito; `crossfade`, `fade` y
`stopPlayback` permiten controlar reproducciones individuales; `stopChannel` detiene todas las
reproducciones de un canal. `setVolume` controla el maestro;
`setChannelVolume` y `setChannelMuted` controlan cada canal; `setMuted` silencia el conjunto.
`getSnapshot`, `subscribe`, `getPlaybackStatus` y `getPosition` exponen estado y posición para
herramientas o sincronización futura. `stop` desconecta el adaptador y `start` permite conectarlo
de nuevo; `dispose` libera el backend. `releaseResources` permite liberar recursos ya no usados.
Los errores se notifican mediante `onDiagnostic`. El backend y el resolver se inyectan; sus
interfaces no exponen nodos Web Audio a los consumidores.
El snapshot distingue el estado del contexto (`contextState`), el desbloqueo (`unlocked`) y los
estados de reproducción `loading`, `blocked`, `playing`, `paused`, `stopped`, `failed` y
`finished`.

## Canales y preferencias

Los canales son `music`, `ambience`, `effects` y `voice`. El volumen efectivo combina volumen
maestro, volumen del canal y volumen individual. Silenciar no pausa ni reinicia las fuentes.
El volumen maestro y cada canal parten de 1 y sin silencio; los valores se normalizan entre 0 y 1.
El límite predeterminado de efectos simultáneos es 8 y se puede ajustar con
`maxConcurrentEffects`. El backend mezcla las fuentes mediante un compresor común para reducir
el clipping al superponer sonidos.
Para persistir preferencias se puede leer y actualizar
`PreferencesManager` de `@ics/storage` y aplicar sus valores al controlador; el motor de audio
no escribe en almacenamiento. Las preferencias actuales de storage incluyen silencio global
pero no silencios individuales de canal.

## Recursos y formatos

Los identificadores se resuelven contra el registro de assets del proyecto y deben ser de tipo
audio. El resolver incorporado comprueba rutas relativas y origen; también puede inyectarse un
resolver del anfitrión. Las cargas concurrentes del mismo recurso comparten decodificación.
Las cargas pendientes se cancelan cuando dejan de ser necesarias; `releaseResources` libera
recursos decodificados inactivos y `dispose` libera el resto. La descarga y
`decodeAudioData` pueden fallar, por ejemplo si el navegador no soporta el formato; estos
errores se notifican sin modificar las variables narrativas. WAV, MP3, OGG y Opus dependen del
soporte de cada navegador.

## Runtime y ciclo de vida

Conecte el controlador antes de `engine.start()` para recibir los comandos iniciales. Los
comandos `audio.play` y `audio.stop` conservan el token emitido por el runtime. Solo una
finalización natural válida se comunica como `audio.finished`; una parada, cancelación, pausa
o error no debe dispararla. El runtime detiene el audio de ámbito `scene` al cambiar de escena
y conserva el de ámbito `story`; al restaurar una partida no se reproducen voces o efectos
históricos. El anfitrión sigue siendo responsable de iniciar y avanzar el motor narrativo.
Si falla una reproducción solicitada por el runtime, se informa el error pero no se fabrica una
finalización: el runtime puede seguir considerando activa esa reproducción hasta que la historia
la detenga o abandone la escena. En particular, una voz fallida puede mantener inestable un
checkpoint; el anfitrión debe ofrecer una vía narrativa de recuperación.

El desbloqueo debe solicitarse directamente desde un gesto real del usuario. La pausa manual y
la visibilidad son motivos independientes: volver a mostrar una pestaña no debe reanudar una
partida pausada manualmente. El anfitrión debe desconectar y liberar el controlador al terminar.
La pausa del contexto conserva la posición temporal; `getPosition` proporciona segundos para
futuros subtítulos o animaciones. Web Audio no proporciona streaming adaptativo, audio espacial
ni síntesis de voz en esta fase.

`useAudioHost` conecta y desconecta el controlador en React y gestiona la visibilidad sin crear
un bucle de temporización adicional. No destruye el controlador: su propietario debe llamar a
`dispose` cuando ya no vaya a reutilizarlo. Las preferencias de audio no se sincronizan
automáticamente con storage.

## Demo y pruebas

```sh
pnpm install --frozen-lockfile
pnpm dev:audio
pnpm build:audio
pnpm exec vitest run packages/audio/src/tests/audio-controller.test.ts
pnpm test
pnpm test:e2e
```

El demo se sirve en `http://localhost:4176`. Sus WAV y gráficos son originales; la señal usada
en el canal de voz **no contiene voz grabada**. Puede sustituirse por una grabación propia
compatible con el navegador. No se incluyen síntesis ni contenido de terceros.
Las pruebas unitarias utilizan un backend simulado y el runtime real; Playwright requiere
Chromium y usa el backend Web Audio del navegador.
