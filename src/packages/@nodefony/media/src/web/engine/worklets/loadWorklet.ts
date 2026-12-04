/**
 * Chargeur commun des processeurs de l'application : le texte d'un module,
 * servi par une adresse `blob:` (la CSP le permet : `worker-src 'self' blob:`),
 * chargé UNE fois par contexte et par processeur.
 */

const modules = new WeakMap<BaseAudioContext, Map<string, Promise<void>>>();

/**
 * Charge le module `source()` dans ce contexte, une seule fois par `name`.
 *
 * @throws si `AudioWorklet` manque (contexte non sécurisé : page servie en
 *   HTTP hors localhost) ou si le module est refusé (CSP) ; un échec n'est
 *   pas gardé en cache, un nouvel appel retente.
 */
export function loadWorklet(
  ctx: BaseAudioContext,
  name: string,
  source: () => string,
): Promise<void> {
  let loaded = modules.get(ctx);
  if (loaded === undefined) {
    loaded = new Map();
    modules.set(ctx, loaded);
  }
  const known = loaded.get(name);
  if (known !== undefined) return known;
  const url = URL.createObjectURL(
    new Blob([source()], { type: "text/javascript" }),
  );
  const ready = ctx.audioWorklet.addModule(url).finally(() => {
    URL.revokeObjectURL(url);
  });
  loaded.set(name, ready);
  ready.catch(() => loaded.delete(name));
  return ready;
}
