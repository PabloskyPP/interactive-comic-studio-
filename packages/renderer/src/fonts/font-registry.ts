type Listener = (family: string | undefined) => void;

type Entry = {
  key: string;
  refs: number;
  family: string;
  ready: boolean;
  disposed: boolean;
  face: FontFace | undefined;
  listeners: Set<Listener>;
};

const entries = new Map<string, Entry>();
let counter = 0;

function load(entry: Entry, url: string): void {
  let face: FontFace;
  try {
    face = new FontFace(entry.family, `url(${JSON.stringify(url)})`);
  } catch {
    return;
  }
  entry.face = face;
  face
    .load()
    .then((loaded) => {
      if (entry.disposed) return;
      document.fonts.add(loaded);
      entry.face = loaded;
      entry.ready = true;
      for (const listener of entry.listeners) listener(entry.family);
    })
    .catch(() => {
      // Un fallo de carga deja el tipo de letra del sistema.
    });
}

/**
 * Obtiene una referencia compartida a una fuente identificada por recurso y URL.
 * Todas las instancias con la misma clave comparten una única `FontFace`; esta
 * solo se elimina de `document.fonts` cuando se libera la última referencia.
 * Devuelve la función de liberación (idempotente).
 */
export function acquireFont(key: string, url: string, listener: Listener): () => void {
  if (typeof FontFace === "undefined" || typeof document === "undefined" || !document.fonts) {
    return () => undefined;
  }
  let entry = entries.get(key);
  if (!entry) {
    entry = {
      key,
      refs: 0,
      family: `ics-font-${++counter}`,
      ready: false,
      disposed: false,
      face: undefined,
      listeners: new Set(),
    };
    entries.set(key, entry);
    load(entry, url);
  }
  entry.refs += 1;
  entry.listeners.add(listener);
  if (entry.ready) listener(entry.family);

  const owner = entry;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    owner.listeners.delete(listener);
    owner.refs -= 1;
    if (owner.refs > 0) return;
    owner.disposed = true;
    if (entries.get(owner.key) === owner) entries.delete(owner.key);
    if (owner.ready && owner.face) document.fonts.delete(owner.face);
  };
}

export function fontRegistrySize(): number {
  return entries.size;
}
