/**
 * Chargeur commun des processeurs : un module chargé UNE fois par contexte et
 * par processeur. Son FICHIER d'abord (`*.processor.ts`, bâti à part) : une
 * CSP stricte (`script-src 'self'`) n'admet que lui. À défaut, son texte, servi
 * par une adresse `blob:`.
 */

const modules = new WeakMap<BaseAudioContext, Map<string, Promise<void>>>();

/**
 * Un fichier BÂTI et servi : `.js`, en HTTP. Un autre n'est pas demandé au
 * réseau : Vite recopie un `new URL("./x.ts")` sans le compiler, ou
 * l'incorpore en `data:`.
 */
const BUILT = /^http.+\.js\b/;

/**
 * Charge un module dans ce contexte, une seule fois par `name`.
 *
 * @param source - le texte du module, pour l'adresse `blob:`
 * @param file - l'adresse de son fichier, essayé d'abord s'il est bâti ;
 *   refusé ou absent, `source` prend le relais
 * @throws si `AudioWorklet` manque (contexte non sécurisé : page servie en
 *   HTTP hors localhost) ou si le module est refusé (CSP) ; un échec n'est
 *   pas gardé en cache, un nouvel appel retente.
 */
export function loadWorklet(
  ctx: BaseAudioContext,
  name: string,
  source: () => string,
  file?: () => URL,
): Promise<void> {
  let loaded = modules.get(ctx);
  if (loaded === undefined) {
    loaded = new Map();
    modules.set(ctx, loaded);
  }
  const known = loaded.get(name);
  if (known !== undefined) return known;
  const fromText = (): Promise<void> => {
    const url = URL.createObjectURL(
      new Blob([source()], { type: "text/javascript" }),
    );
    return ctx.audioWorklet.addModule(url).finally(() => {
      URL.revokeObjectURL(url);
    });
  };
  const load = async (): Promise<void> => {
    try {
      const href = String(file?.());
      if (BUILT.test(href)) {
        await ctx.audioWorklet.addModule(href);
        return;
      }
    } catch {
      // Refusé, absent, ou pas d'`import.meta.url` (script classique) : le texte.
    }
    return fromText();
  };
  const ready = load();
  loaded.set(name, ready);
  ready.catch(() => loaded.delete(name));
  return ready;
}
