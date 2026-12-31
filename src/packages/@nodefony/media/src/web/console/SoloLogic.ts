/**
 * Logique du solo — epic §9 `console/SoloLogic.ts`, §12 « sémantique
 * piégeuse », isolée et pure pour être testée sans Web Audio.
 *
 * Solo d'une console de sonorisation : une ÉCOUTE DE CONTRÔLE, pas un
 * réglage du mixage. Chaque point en solo est envoyé sur un bus à part (le
 * bus de solo) ; tant qu'il y en a au moins un, les haut-parleurs de la régie
 * écoutent ce bus AU LIEU du master. Le master, lui, ne change pas d'un
 * échantillon : ce que le public (ou l'enregistrement) reçoit continue.
 *
 *  - tranche : PFL (« pre-fader listen ») — pris AVANT le fader et le mute :
 *    on entend une tranche coupée, au fader fermé, ou affectée nulle part ;
 *  - bus : AFL (« after-fader listen ») — pris APRÈS le fader du bus, avant
 *    son mute : on entend le sous-groupe au niveau où il part.
 *
 * Avant (jusqu'au 29/11) : un solo « en place », qui coupait les AUTRES
 * tranches dans le mix lui-même — destructif, et muet dès que la tranche
 * soloée était coupée. Retiré.
 */
export interface ISoloPoint {
  /** La tranche ou le bus. */
  readonly id: string;
  /** En écoute. */
  readonly solo: boolean;
}

/**
 * Où le solo d'une TRANCHE prend son écoute (commutateur de la section
 * moniteur) : `pfl` avant le fader, `afl` après le fader et la balance. Les
 * deux sont pris avant le mute. Un sous-groupe est toujours écouté en AFL.
 */
export type SoloMode = "pfl" | "afl";

/** Ce que les haut-parleurs écoutent. */
export type MonitorSource = "master" | "solo";

/** Les points envoyés sur le bus de solo, dans l'ordre reçu. */
export function soloFeeds(points: readonly ISoloPoint[]): string[] {
  return points.filter((p) => p.solo).map((p) => p.id);
}

/** Un solo au moins : la régie écoute le bus de solo ; sinon, le master. */
export function monitorSource(points: readonly ISoloPoint[]): MonitorSource {
  return points.some((p) => p.solo) ? "solo" : "master";
}
