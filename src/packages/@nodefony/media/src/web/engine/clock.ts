/**
 * L'heure du graphe vue d'un instant de `performance` : la trame que le
 * graphe CALCULE à cet instant, en s de contexte — la sortie
 * (`getOutputTimestamp`, Web Audio API §1.2.8) plus ce qui sépare le calcul
 * de la sortie (`baseLatency` + `outputLatency`, §1.2.1). Mesuré au banc :
 * une `<video>` dont le son passe par le graphe montre l'image quand ce son
 * ENTRE dans le graphe, pas quand il sort ; dater l'image par la trame
 * calculée garde l'accord de la source (dater par la trame entendue
 * décalait l'image de `outputLatency` : 240 ms dans Chrome sans écran).
 *
 * UNE définition pour la prise (`createMp4Capture` date ses images ainsi),
 * pour la source fichier (son image sur l'horloge du son, D15) et pour le son
 * décodé d'un direct (`openLiveAudio` se cale ainsi) : tous doivent lire la
 * même heure, sinon la prise décale ce que l'écoute accorde.
 *
 * UN échantillonneur par contexte (ADR D18, étape 2a) : la correspondance
 * (instant `performance` ↔ trame calculée) est relevée au plus une fois par
 * {@link SAMPLE_MS}, et TOUS les lecteurs l'extrapolent. Avant, chaque appel
 * relevait `getOutputTimestamp` — ≈ 240 fois par seconde pour un fichier qui
 * joue (mesuré, D18 « Les mesures de perf "avant" »), un objet neuf à chaque
 * fois. L'écart dû à l'extrapolation est la dérive des quartz sur une
 * seconde : ≈ 18 µs au Mac (D18, banc refait).
 *
 * Un SAUT de l'horloge audio (rendu qui cale, silence, sortie changée) se
 * voit par une sentinelle sans allocation : l'écart entre la prédiction et
 * `currentTime`. `currentTime` avance par paquets (hypothèse : un paquet =
 * `baseLatency`, 21,3 ms en `"playback"` au Mac, D18) ; l'écart oscille
 * donc dans une bande de la largeur d'un paquet. La sentinelle apprend la
 * bande (plus petit et plus grand écarts vus depuis le relevé) et relève
 * quand l'écart en sort de plus de {@link SLACK_S} : une fois la bande vue
 * (un paquet de lectures), un saut de plus de 5 ms est vu ; plus petit, il
 * l'est au relevé suivant. Si l'hypothèse est fausse (paquets plus grands),
 * la sentinelle relève plus souvent : plus de relevés, jamais une heure
 * fausse. Un changement d'état du contexte ou de sortie relève aussi.
 */
const outputs = (ctx: BaseAudioContext): ctx is AudioContext =>
  "getOutputTimestamp" in ctx;

/** Une correspondance relevée au plus une fois par période (ms). */
export const SAMPLE_MS = 1000;

/** L'horloge de la régie d'un contexte (ADR D18) : la lecture partagée. */
export interface IRegieClock {
  /** La trame calculée à l'instant `perfMs` de `performance`, en s de contexte. */
  graphAt(perfMs: number): number;
  /** Relève à la prochaine lecture (origine d'une prise, battement de son Worker). */
  invalidate(): void;
  /**
   * L'instant `performance` du dernier relevé (ms), NaN avant le premier : un
   * relevé neuf se voit à ce qu'il change (le temps de régie, `web/clock`).
   */
  readonly at: number;
}

/** Marge de la sentinelle au-delà de la bande d'un paquet (s). */
export const SLACK_S = 0.005;

/**
 * L'horloge d'un contexte qui sort du son. État en nombres (pas d'objet
 * gardé du relevé) : la lecture n'alloue rien.
 */
function createRegieClock(ctx: AudioContext): IRegieClock {
  /** Instant `performance` du relevé (ms), NaN avant le premier. */
  let atMs = Number.NaN;
  /** Trame calculée à `atMs` (s de contexte). */
  let graphS = 0;
  /** Prochain relevé dû (ms de `performance`) ; 0 : relever. */
  let dueMs = 0;
  /** La bande de l'écart prédiction − `currentTime` vue depuis le relevé (s). */
  let lo = 0;
  let hi = 0;
  /** Largeur d'un paquet de `currentTime` plus la marge (s). */
  let band = 0;
  const invalidate = (): void => {
    dueMs = 0;
  };
  ctx.addEventListener("statechange", invalidate);
  ctx.addEventListener("sinkchange", invalidate);

  return {
    graphAt(perfMs) {
      const now = performance.now();
      const d = graphS + (now - atMs) / 1000 - ctx.currentTime;
      if (d < lo) lo = d;
      if (d > hi) hi = d;
      // NaN (jamais relevé) échoue à la comparaison : relevé.
      if (!(now < dueMs && hi - lo < band)) {
        const t = ctx.getOutputTimestamp();
        const p = t.performanceTime ?? 0;
        // Rien de sorti encore : l'instant calculé.
        if (p <= 0) return ctx.currentTime + (perfMs - now) / 1000;
        // Absentes ou NaN (certains navigateurs) : 0, pas NaN.
        const base = ctx.baseLatency || 0;
        const out = ctx.outputLatency || 0;
        atMs = p;
        graphS = (t.contextTime ?? 0) + base + out;
        dueMs = now + SAMPLE_MS;
        lo = hi = graphS + (now - p) / 1000 - ctx.currentTime;
        band = base + SLACK_S;
      }
      return graphS + (perfMs - atMs) / 1000;
    },
    invalidate,
    get at() {
      return atMs;
    },
  };
}

/** Une horloge par contexte : tous les lecteurs partagent le même relevé. */
const clocks = new WeakMap<AudioContext, IRegieClock>();

/** L'horloge de la régie d'un contexte qui sort du son (créée au premier appel). */
export function regieClockOf(ctx: AudioContext): IRegieClock {
  let c = clocks.get(ctx);
  if (c === undefined) clocks.set(ctx, (c = createRegieClock(ctx)));
  return c;
}

export function graphTimeAt(ctx: BaseAudioContext, perfMs: number): number {
  return outputs(ctx)
    ? regieClockOf(ctx).graphAt(perfMs)
    : // Contexte hors ligne : l'instant calculé.
      ctx.currentTime + (perfMs - performance.now()) / 1000;
}

/** Relève l'horloge du contexte à sa prochaine lecture (sans effet hors ligne). */
export function resampleClock(ctx: BaseAudioContext): void {
  if (outputs(ctx)) regieClockOf(ctx).invalidate();
}
