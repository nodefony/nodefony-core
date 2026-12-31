/**
 * La place des inserts sur une tranche ou un bus, tant qu'aucun n'y est posé :
 * leur code (`inserts.ts`, avec le rattrapage du retard, `align.ts`) se charge
 * au premier `add`. La console ne porte que cette façade.
 */
import { MediaGraphError } from "../engine/AudioGraph";
import type { IInsertPath, IInsertRack, IInsertRackHost } from "./inserts";

/** Qui attend qui, quand un insert retarde (`IConsole.delays`). */
export interface IInsertDelays {
  /**
   * Vrai par défaut : tous les chemins qui se rejoignent y arrivent ensemble.
   * Faux : personne n'attend, et le mélange d'un chemin retardé avec un autre
   * peut creuser le timbre (effet de peigne).
   */
  readonly on: boolean;
  /** Fait attendre les chemins (vrai), ou plus personne (faux). */
  readonly enable: (on: boolean) => void;
  /** Les tranches en direct (`setLive`). */
  readonly live: readonly string[];
  /**
   * Une tranche EN DIRECT n'attend jamais et n'est attendue par personne : la
   * voix de quelqu'un qui s'écoute en parlant. Un sous-groupe ou un auxiliaire
   * qui ne porte que des directs n'attend pas non plus ; dans un sous-groupe
   * mêlé, elle attend avec lui.
   *
   * @throws MediaGraphError `unknown` : pas une tranche
   */
  readonly setLive: (id: string, on: boolean) => void;
  /**
   * Dit que la tranche `id` ramène le son de l'auxiliaire `auxId` (le retour
   * d'une réverbération) : la console ne le voit pas, l'application a fait le
   * branchement. Le direct attend alors ce que l'auxiliaire a retardé.
   * `null` : plus aucun.
   *
   * @throws MediaGraphError `unknown` : pas une tranche, pas un auxiliaire
   */
  readonly returnOf: (id: string, auxId: string | null) => void;
  /**
   * Le retard du son, en secondes, à la sortie d'une tranche, d'un bus, du
   * master ou d'une sortie (son `delayMs` compris). C'est ce dont une image
   * doit attendre pour rester avec le son : `soundDelayS` de `createMp4Capture`.
   * 0 : rien ne retarde, ou point inconnu. Un changement s'installe en glissant,
   * en 1 à 2 secondes ; ceci donne l'arrivée.
   */
  readonly at: (id: string) => number;
  /** Prévenu quand un retard change ; rend de quoi se désabonner. */
  readonly onChange: (run: () => void) => () => void;
}

/**
 * @param check - lève si cette place ne porte pas d'insert
 * @param load - charge le code, et ouvre les vrais inserts de cette place
 */
export function createInsertPoint(
  check: () => void,
  load: () => Promise<IInsertRackHost>,
): IInsertRackHost {
  let real: IInsertRackHost | null = null;
  let closed = false;
  const paths = new Set<(host: IInsertRackHost) => void>();
  const watchers = new Set<() => void>();
  const unknown = (name: string): MediaGraphError =>
    new MediaGraphError("unknown", `insert « ${name} » : sa place n'est plus`);
  /** Par une fonction : la place a pu partir pendant le chargement. */
  const open = async (name: string): Promise<IInsertRack> => {
    const host = real ?? (await load());
    if (closed) throw unknown(name);
    // Deux poses en même temps : la première arrivée a ouvert.
    if (real === null) {
      real = host;
      for (const path of paths) path(host);
      host.rack.onChange(() => {
        for (const run of watchers) run();
      });
    }
    return real.rack;
  };
  const opened = (name: string): IInsertRack => {
    if (real === null) throw unknown(name);
    return real.rack;
  };
  return {
    rack: {
      get list() {
        return real?.rack.list ?? [];
      },
      get latencyS() {
        return real?.rack.latencyS ?? 0;
      },
      async add(name, driver, options) {
        check();
        return (await open(name)).add(name, driver, options);
      },
      move: (name, at) => {
        opened(name).move(name, at);
      },
      remove: (name) => {
        opened(name).remove(name);
      },
      onChange(run) {
        watchers.add(run);
        return () => {
          watchers.delete(run);
        };
      },
    },
    path(channels, bed, splice) {
      if (real !== null) return real.path(channels, bed, splice);
      let path: IInsertPath | null = null;
      let place = { channels, bed };
      const born = (host: IInsertRackHost): void => {
        path = host.path(place.channels, place.bed, splice);
      };
      paths.add(born);
      return {
        replace(n, field) {
          place = { channels: n, bed: field };
          path?.replace(n, field);
        },
        drop() {
          paths.delete(born);
          path?.drop();
        },
      };
    },
    dispose() {
      closed = true;
      watchers.clear();
      real?.dispose();
    },
  };
}
