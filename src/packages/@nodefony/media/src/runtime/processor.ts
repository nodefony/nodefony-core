import { MediaRuntimeError } from "./errors";

/** Le texte d'un processeur, fabriqué seulement s'il sert. */
type ProcessorText = () => string;

/**
 * Processeurs déjà chargés, par contexte audio : un nom ne s'enregistre qu'une
 * fois. La clé est l'adresse du fichier ; sans adresse, la fonction de repli.
 */
const loaded = new WeakMap<
  BaseAudioContext,
  Map<string | ProcessorText, Promise<void>>
>();

/**
 * Une adresse qui ne mène pas à un fichier bâti et servi : une source `.ts`
 * recopiée sans être compilée, un fichier incorporé en `data:`, un module lu du
 * disque. Le repli passe alors d'abord ; l'adresse reste le dernier essai (Vite
 * sert un `.ts` compilé en développement).
 */
const NOT_BUILT = /^(?:data:|file:|[^?#]*\.ts(?:[?#]|$))/;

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
  url: string | null,
  fallback: ProcessorText | undefined,
): Promise<void> {
  // Absent hors contexte sécurisé, quoi qu'en dise le typage.
  if (!("audioWorklet" in context))
    throw new MediaRuntimeError(
      "insecure-context",
      "AudioWorklet absent : la page doit être servie en https, ou depuis localhost",
    );
  const worklet = context.audioWorklet;
  const fromFile = url === null ? null : () => worklet.addModule(url);
  const fromText =
    fallback === undefined ? null : () => addFromText(worklet, fallback());
  const textFirst = url !== null && NOT_BUILT.test(url);
  const causes: unknown[] = [];
  for (const attempt of textFirst ? [fromText, fromFile] : [fromFile, fromText])
    if (attempt !== null)
      try {
        await attempt();
        return;
      } catch (cause) {
        causes.push(cause);
      }
  throw new MediaRuntimeError(
    "processor-refused",
    `Processeur audio refusé${fallback === undefined ? "" : ", repli compris"} : ${url ?? "adresse introuvable"}`,
    { cause: causes.length > 1 ? new AggregateError(causes) : causes[0] },
  );
}

/** L'adresse demandée, ou `null` si elle ne se calcule pas. */
function resolveUrl(url: URL | string | (() => URL | string)): string | null {
  if (typeof url !== "function") return String(url);
  try {
    return String(url());
  } catch {
    // Pas d'`import.meta.url` : la lib est chargée en script classique.
    return null;
  }
}

/**
 * Charge un processeur audio dans un contexte, une seule fois par adresse.
 *
 * Le FICHIER d'abord : c'est la seule forme acceptée partout. Le repli, un texte
 * chargé par `blob:`, sert quand le fichier manque ou n'est pas bâti ; une
 * politique `script-src 'self'` sans `'strict-dynamic'` le refuse. Un échec
 * n'est pas gardé : l'appel suivant réessaie.
 *
 * @param context - contexte audio qui recevra le processeur
 * @param url - `new URL("./x.processor.ts", import.meta.url)` ; en fonction, une
 *   adresse qui ne se calcule pas (script classique) laisse la place au repli
 * @param fallback - rend le texte du même processeur ; passer toujours la même
 *   fonction, qui sert de clé quand l'adresse manque
 * @throws MediaRuntimeError `insecure-context` ou `processor-refused`
 * @experimental
 */
export function addProcessor(
  context: BaseAudioContext,
  url: URL | string | (() => URL | string),
  fallback?: () => string,
): Promise<void> {
  let known = loaded.get(context);
  if (known === undefined) {
    known = new Map<string | ProcessorText, Promise<void>>();
    loaded.set(context, known);
  }
  const href = resolveUrl(url);
  const key = href ?? fallback;
  // Ni adresse ni repli : rien à charger, `load` le refuse.
  if (key === undefined) return load(context, href, fallback);
  const pending = known.get(key);
  if (pending !== undefined) return pending;
  const loading = load(context, href, fallback);
  known.set(key, loading);
  loading.catch(() => known.delete(key));
  return loading;
}
