/**
 * Logique du solo — epic §9 `console/SoloLogic.ts`, §12 « sémantique
 * piégeuse », isolée et pure pour être testée sans Web Audio.
 *
 * Solo « en place » (comme Tone.js `Channel.solo`) : dès qu'UNE tranche est en
 * solo, toutes les autres se taisent — sauf celles qui sont elles-mêmes en
 * solo, et celles qui sont PROTÉGÉES (« solo safe », réglage d'une console
 * pro, posé à la main). Une tranche `broadcast` ne l'est PAS d'office : écouter
 * une autre tranche seule la fait taire aussi (cf `Console.ts`).
 */
export interface ISoloState {
  id: string;
  solo: boolean;
  /** Jamais coupée par le solo d'une autre. */
  safe: boolean;
}

/** Les tranches que le solo fait taire. Aucun solo actif : aucune. */
export function soloMutes(channels: readonly ISoloState[]): Set<string> {
  const muted = new Set<string>();
  if (!channels.some((c) => c.solo)) return muted;
  for (const c of channels) if (!c.solo && !c.safe) muted.add(c.id);
  return muted;
}
