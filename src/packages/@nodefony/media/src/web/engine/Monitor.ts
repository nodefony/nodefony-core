/**
 * Mode contrôle — nodefony-core#1099. Ce qu'il faut au sonorisateur qui veut
 * seulement CONTRÔLER : écouter un programme au choix, voir les niveaux de
 * tous, lire la latence — sans ouvrir de console complète.
 *
 * Il ne demande JAMAIS l'accès au micro : il reçoit des nœuds déjà construits
 * (lecteurs, flux, bus) et ne touche pas à `navigator`. L'écoute passe par un
 * {@link IProgramSelector} (fondu croisé sans trou) ; chaque programme a son
 * vumètre, pris AVANT le sélecteur : on voit aussi ceux qu'on n'écoute pas.
 *
 * Le vumètre mesure ce que l'oreille ENTEND : un programme mono (une
 * audiodescription, une radio mono) sort des deux côtés du casque, mais un
 * séparateur de canaux (`ChannelSplitter`, interprétation `discrete`) ne
 * remplit que la gauche — le vumètre droit resterait muet. Le point mesuré
 * passe donc par un gain à deux canaux, interprétation `speakers` : mono
 * recopié à gauche et à droite, 5.1 réduit en stéréo, comme à l'écoute.
 */
import type { ILatencyReport, IStereoLevel } from "../../model/types";
import { latencyOf } from "./AudioSession";
import {
  createProgramSelector,
  type IProgramSelector,
  type IProgramSelectorOptions,
} from "./ProgramSelector";
import { createLevelTap, type ILevelTap } from "./taps/LevelTap";

/** Un programme à contrôler ; son nœud reste à l'appelant. */
export interface IMonitorProgram {
  /** Identifiant, unique dans ce contrôle. */
  readonly id: string;
  /** Nom à afficher. */
  readonly label: string;
  /** D'où sort son son. */
  readonly node: AudioNode;
  /** La source partagée avec d'autres programmes (une chaîne et ses langues) : fondu à amplitude constante entre eux. */
  readonly group?: string | undefined;
}

/** Réglages du contrôle : le fondu de l'écoute, la fenêtre des vumètres. */
export interface IMonitorOptions extends IProgramSelectorOptions {
  /** Fenêtre des vumètres (échantillons). Défaut 2048 : 43 ms à 48 kHz. */
  readonly fftSize?: number | undefined;
}

/** Écouter un programme au choix et voir le niveau de tous, sans console. */
export interface IMonitor {
  /** L'écoute : à brancher où l'on veut entendre (haut-parleurs, casque). */
  readonly output: AudioNode;
  /** Le sélecteur de l'écoute : `selector.select(id)`. */
  readonly selector: IProgramSelector;
  /** Les programmes contrôlés, dans l'ordre d'ajout. */
  readonly programs: readonly { id: string; label: string }[];
  /** Latence du contexte ; `null` là où le navigateur ne la dit pas. */
  readonly latency: ILatencyReport;
  /** Le niveau d'un programme, écouté ou non, dans `out`. Sans effet s'il est inconnu. */
  read(id: string, out: IStereoLevel): void;
  /**
   * Ajoute un programme et son vumètre ; le premier est écouté d'office.
   * `MediaGraphError` `duplicate` : identifiant pris.
   */
  add(program: IMonitorProgram): void;
  /** Retire un programme et son vumètre. */
  remove(id: string): void;
  /** Débranche tout ; les nœuds reçus restent à l'appelant. */
  dispose(): void;
}

/**
 * Ouvre un mode contrôle sur des nœuds déjà construits. Ne demande jamais le
 * micro ; `output` est à brancher par l'appelant.
 */
export function createMonitor(
  ctx: BaseAudioContext,
  programs: readonly IMonitorProgram[] = [],
  options: IMonitorOptions = {},
): IMonitor {
  const fftSize = options.fftSize ?? 2048;
  // Un seul tampon de lecture pour tous les vumètres (cf LevelTap).
  const buffer = new Float32Array(fftSize);
  const selector = createProgramSelector(ctx, options);
  const meters = new Map<
    string,
    { label: string; node: AudioNode; heard: GainNode; tap: ILevelTap }
  >();
  /** Le programme tel qu'on l'entend en stéréo (mono recopié, 5.1 réduit). */
  const asHeard = (node: AudioNode): GainNode => {
    const heard = ctx.createGain();
    heard.channelCount = 2;
    heard.channelCountMode = "explicit";
    heard.channelInterpretation = "speakers";
    node.connect(heard);
    return heard;
  };
  const unmeter = (m: { node: AudioNode; heard: GainNode; tap: ILevelTap }) => {
    m.tap.remove();
    try {
      m.node.disconnect(m.heard);
    } catch {
      // Source déjà retirée du graphe : rien à défaire.
    }
  };

  const monitor: IMonitor = {
    output: selector.output,
    selector,
    get programs() {
      return [...meters].map(([id, m]) => ({ id, label: m.label }));
    },
    get latency() {
      return latencyOf(ctx);
    },
    read(id, out) {
      meters.get(id)?.tap.read(out);
    },
    add({ id, label, node, group }) {
      selector.add(id, node, group);
      const heard = asHeard(node);
      meters.set(id, {
        label,
        node,
        heard,
        tap: createLevelTap(ctx, heard, fftSize, buffer),
      });
    },
    remove(id) {
      selector.remove(id);
      const m = meters.get(id);
      if (m !== undefined) unmeter(m);
      meters.delete(id);
    },
    dispose() {
      for (const m of meters.values()) unmeter(m);
      meters.clear();
      selector.dispose();
    },
  };
  for (const p of programs) monitor.add(p);
  return monitor;
}
