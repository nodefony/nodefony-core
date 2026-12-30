import { MediaRuntimeError } from "./errors";

/** Processeurs déjà chargés, par contexte audio : un nom ne s'enregistre qu'une fois. */
const loaded = new WeakMap<BaseAudioContext, Map<string, Promise<void>>>();

async function addFromText(
  worklet: AudioWorklet,
  source: string,
): Promise<void> {
  const url = URL.createObjectURL(
    new Blob([source], { type: "text/javascript" }),
  );
  try {
    await worklet.addModule(url);
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function load(
  context: BaseAudioContext,
  url: string,
  fallback: (() => string) | undefined,
): Promise<void> {
  // Absent hors contexte sécurisé, quoi qu'en dise le typage.
  if (!("audioWorklet" in context))
    throw new MediaRuntimeError(
      "insecure-context",
      "AudioWorklet absent : la page doit être servie en https, ou depuis localhost",
    );
  const worklet = context.audioWorklet;
  try {
    await worklet.addModule(url);
  } catch (cause) {
    if (fallback === undefined)
      throw new MediaRuntimeError(
        "processor-refused",
        `Processeur audio refusé : ${url}`,
        { cause },
      );
    try {
      await addFromText(worklet, fallback());
    } catch (second) {
      throw new MediaRuntimeError(
        "processor-refused",
        `Processeur audio refusé, repli compris : ${url}`,
        { cause: new AggregateError([cause, second]) },
      );
    }
  }
}

/**
 * Charge un processeur audio dans un contexte, une seule fois par adresse.
 *
 * Le FICHIER d'abord : c'est la seule forme acceptée partout. Le repli, un texte
 * chargé par `blob:`, sert quand le fichier manque ; une politique
 * `script-src 'self'` sans `'strict-dynamic'` le refuse.
 *
 * @param context - contexte audio qui recevra le processeur
 * @param url - `new URL("./x.processor.ts", import.meta.url)`
 * @param fallback - rend le texte du même processeur
 * @throws MediaRuntimeError `insecure-context` ou `processor-refused`
 * @experimental
 */
export function addProcessor(
  context: BaseAudioContext,
  url: URL | string,
  fallback?: () => string,
): Promise<void> {
  let known = loaded.get(context);
  if (known === undefined)
    loaded.set(context, (known = new Map<string, Promise<void>>()));
  const key = String(url);
  const pending = known.get(key);
  if (pending !== undefined) return pending;
  const loading = load(context, key, fallback);
  known.set(key, loading);
  // Un échec ne se mémorise pas : l'appel suivant réessaie.
  loading.catch(() => known.delete(key));
  return loading;
}
