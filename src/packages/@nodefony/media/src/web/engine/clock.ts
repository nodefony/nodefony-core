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
 * UNE définition pour la prise (`createMp4Capture` date ses images ainsi)
 * et pour le son décodé d'un direct (`openLiveAudio` se cale ainsi) : les
 * deux doivent lire la même heure, sinon la prise décale ce que l'écoute
 * accorde.
 */
const outputs = (ctx: BaseAudioContext): ctx is AudioContext =>
  "getOutputTimestamp" in ctx;

export function graphTimeAt(ctx: BaseAudioContext, perfMs: number): number {
  if (outputs(ctx)) {
    const t = ctx.getOutputTimestamp();
    const p = t.performanceTime ?? 0;
    if (p > 0)
      return (
        (t.contextTime ?? 0) +
        ctx.baseLatency +
        ctx.outputLatency +
        (perfMs - p) / 1000
      );
  }
  // Rien de sorti encore (ou contexte hors ligne) : l'instant calculé.
  return ctx.currentTime + (perfMs - performance.now()) / 1000;
}
