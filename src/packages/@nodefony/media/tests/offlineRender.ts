/*
 * Rendu hors ligne des bancs de mesure, sous Node, par `node-web-audio-api`
 * (2.2.0, IRCAM). Deux défauts du paquet y sont contournés, une fois pour
 * toutes : un banc qui les contourne chacun à sa façon finit par en oublier un.
 *
 * 1. LES ÉCHANTILLONS RENDUS SONT COPIÉS, jamais lus par `getChannelData()`.
 *    Le `Float32Array` que rend `AudioBuffer.getChannelData()` est une vue
 *    EXTERNE sur la mémoire Rust du tampon, créée sans finaliseur
 *    (`Float32ArraySlice::from_external(…, noop_finalize)`,
 *    `src/audio_buffer.rs`, marqué `@FIXME`, ticket #80 du paquet) : elle ne
 *    retient pas l'`AudioBuffer`. Dès que celui-ci n'est plus référencé, le
 *    ramasse-miettes le libère, et la vue pointe sur de la mémoire rendue à
 *    l'allocateur — que le rendu SUIVANT reprend. Les échantillons d'un rendu
 *    déjà fini changent alors sous les yeux du test.
 *    Mesuré le 2026-12-06 (cas minimal hors de la lib : un rendu à 1, on ne
 *    garde que la vue, ramasse-miettes, quatre rendus à 0,25) : 21 rendus sur
 *    50 relus à 0,25 ; 0 sur 50 par `copyFromChannel()`. C'était la cause des
 *    échecs d'assertion « au hasard » : toujours une comparaison entre un
 *    rendu et une référence rendue AVANT lui (mix inchangé, témoins).
 *    Écrire par `getChannelData(i).set(…)` reste sûr tant que l'`AudioBuffer`
 *    est tenu : c'est le cas d'un tampon qu'on remplit puis qu'on donne à sa
 *    source.
 *
 * 2. UN GESTE DONT LE `suspend()` EST REJETÉ N'EST JAMAIS JUGÉ.
 *    `suspend(t)` n'enregistre son point d'arrêt qu'à l'exécution de sa tâche
 *    native (tokio), APRÈS l'appel ; `startRendering()` retire le moteur de
 *    rendu de son verrou, et tout `suspend()` arrivé après panique
 *    (« cannot suspend when rendering has already started », que napi rend
 *    en `InvalidStateError`). Rien, côté JavaScript, ne dit qu'un point est
 *    enregistré : on laisse donc un délai avant de rendre, et si un point est
 *    quand même refusé, le rendu — auquel un geste a manqué — est JETÉ et la
 *    scène refaite à neuf, avec un délai plus long. Ce n'est pas réessayer
 *    une mesure : aucune assertion n'a vu le rendu jeté.
 *
 * Ce fichier accompagne `clientMediaRender.test.ts` (il part avec lui).
 */

/**
 * Programme un geste à l'instant `t` du rendu : le rendu s'arrête au quantum
 * qui contient `t` (128 échantillons, arrondi au-dessus), le geste se joue —
 * s'il rend une promesse, elle est attendue —, puis le rendu reprend.
 */
export type At = (t: number, act: () => void | Promise<void>) => void;

/**
 * Délai laissé au paquet pour enregistrer les `suspend()`, à chaque essai.
 * Mesuré le 2026-12-06 sur un cas minimal (un `suspend()`, puis
 * `startRendering()`), machine chargée : 78 rendus refusés sur 2000 sans
 * délai, 0 sur 1000 avec 20 ms. Et quand le point est enregistré, le geste
 * tombe TOUJOURS au même échantillon (4822 gestes sur 4822 au quantum 113
 * pour `suspend(0.3)`) : il n'y a pas d'autre aléa que le refus. Les essais
 * suivants ne servent qu'aux machines étouffées.
 */
const SETTLE_MS = [20, 100, 500, 2000] as const;

const wait = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

const asError = (e: unknown): Error =>
  e instanceof Error ? e : new Error(String(e));

/**
 * Les échantillons d'un tampon, COPIÉS canal par canal dans des tableaux qui
 * appartiennent à JavaScript (défaut 1 de l'en-tête).
 */
export function channelsOf(buffer: AudioBuffer): Float32Array[] {
  return Array.from({ length: buffer.numberOfChannels }, (_, channel) => {
    const copy = new Float32Array(buffer.length);
    buffer.copyFromChannel(copy, channel);
    return copy;
  });
}

/** Rend un contexte sans geste, et copie ses canaux. */
export async function renderChannels(
  ctx: OfflineAudioContext,
): Promise<Float32Array[]> {
  return channelsOf(await ctx.startRendering());
}

/**
 * Rend une scène à gestes. `build` crée le contexte, y construit le graphe,
 * programme ses gestes par `at`, et rend le contexte. Elle est rappelée, à
 * neuf, si le paquet a refusé un `suspend()` (défaut 2 de l'en-tête) : elle ne
 * doit donc rien garder d'un appel à l'autre.
 *
 * Un geste qui lève fait échouer le rendu avec SON erreur, après la reprise :
 * il ne laisse pas le rendu suspendu jusqu'au délai du test.
 */
export async function renderScene(
  build: (at: At) => OfflineAudioContext | Promise<OfflineAudioContext>,
): Promise<Float32Array[]> {
  let refusal: unknown = null;
  for (const settleMs of SETTLE_MS) {
    const planned: { t: number; act: () => void | Promise<void> }[] = [];
    let open = true;
    const ctx = await build((t, act) => {
      if (!open)
        throw new Error("at() après la construction : le geste serait perdu");
      planned.push({ t, act });
    });
    open = false;
    const failures: Error[] = [];
    const gestures = planned.map(({ t, act }) =>
      ctx.suspend(t).then(
        async () => {
          try {
            await act();
          } catch (e) {
            failures.push(asError(e));
          }
          await ctx.resume();
          return true;
        },
        (e: unknown) => {
          refusal = e;
          return false;
        },
      ),
    );
    if (gestures.length > 0) await wait(settleMs);
    const channels = channelsOf(await ctx.startRendering());
    const played = await Promise.all(gestures);
    const failure = failures.at(0);
    if (failure !== undefined) throw failure;
    if (played.every(Boolean)) return channels;
  }
  throw new Error(
    `suspend() refusé ${String(SETTLE_MS.length)} fois de suite par node-web-audio-api : ${asError(refusal).message}`,
  );
}
