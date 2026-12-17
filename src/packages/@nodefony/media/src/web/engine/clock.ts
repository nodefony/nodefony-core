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
 * seconde : ≈ 18 µs au Mac (D18, banc refait). Un SAUT (contexte suspendu,
 * sortie changée, silence) est vu sans attendre : une sentinelle compare, à
 * chaque lecture, la prédiction à `currentTime` (sans allocation) et relève
 * à nouveau au-delà de {@link sentinelS} ; `statechange` relève aussi.
 */
const outputs = (ctx: BaseAudioContext): ctx is AudioContext =>
  "getOutputTimestamp" in ctx;

/** Une correspondance relevée au plus une fois par période (ms). */
export const SAMPLE_MS = 1000;

/** L'horloge de la régie d'un contexte (ADR D18) : la lecture partagée. */
export interface IRegieClock {
  /** La trame calculée à l'instant `perfMs` de `performance`, en s de contexte. */
  graphAt(perfMs: number): number;
}

/**
 * L'horloge d'un contexte qui sort du son. État en nombres (pas d'objet
 * gardé du relevé) : la lecture n'alloue rien. Un contexte suspendu puis
 * repris, une sortie changée, un silence : `currentTime` s'écarte de la
 * prédiction, la sentinelle relève — pas d'écouteur à poser ni à retirer.
 */
function createRegieClock(ctx: AudioContext): IRegieClock {
  /** Instant `performance` du relevé (ms), NaN avant le premier. */
  let atMs = Number.NaN;
  /** Trame calculée à `atMs` (s de contexte). */
  let graphS = 0;
  /** Prochain relevé dû (ms de `performance`). */
  let dueMs = 0;
  /** Trame calculée moins `currentTime`, au relevé (s). */
  let lead = 0;
  /**
   * Écart toléré entre prédiction et `currentTime` (s) : `currentTime`
   * avance par paquets de la taille du tampon (21,3 ms en `"playback"` au
   * Mac, D18) ; deux paquets, plus 10 ms.
   */
  let sentinel = 0;

  return {
    graphAt(perfMs) {
      const now = performance.now();
      const drift = graphS + (now - atMs) / 1000 - ctx.currentTime - lead;
      // NaN (jamais relevé) échoue aux trois comparaisons : relevé.
      if (!(now < dueMs && drift < sentinel && drift > -sentinel)) {
        const t = ctx.getOutputTimestamp();
        const p = t.performanceTime ?? 0;
        // Rien de sorti encore : l'instant calculé.
        if (p <= 0) return ctx.currentTime + (perfMs - now) / 1000;
        const base = Number.isFinite(ctx.baseLatency) ? ctx.baseLatency : 0;
        // Absente (certains navigateurs) : 0, pas NaN.
        const out = Number.isFinite(ctx.outputLatency) ? ctx.outputLatency : 0;
        atMs = p;
        graphS = (t.contextTime ?? 0) + base + out;
        dueMs = now + SAMPLE_MS;
        lead = graphS + (now - p) / 1000 - ctx.currentTime;
        sentinel = Math.max(0.03, 2 * base + 0.01);
      }
      return graphS + (perfMs - atMs) / 1000;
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
