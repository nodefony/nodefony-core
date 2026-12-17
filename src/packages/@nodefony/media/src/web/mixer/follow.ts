/**
 * Le son qui suit l'image (AFV, ADR D16) : le mélangeur MÈNE la tranche. À
 * chaque état du mélangeur, chaque tranche qui suit reçoit le gain de son
 * image (`afvGainIn` : sa part à puissance constante, le fondu au noir
 * compris) — et rien ne part au fil audio si ce gain n'a pas changé (l'état
 * arrive à chaque image d'une transition ; hors transition, rien).
 *
 * La lib ne sait pas QUELLE tranche suit QUELLE image : l'application le dit
 * (même identifiant, et `channel(id)` rend la tranche, ou `null`). Une
 * tranche qui cesse de suivre, ou qu'on oublie, retrouve son son (`afv(1)`) ;
 * le fader ne bouge jamais.
 */
import { afvGainIn } from "../../switcher/switcher";
import type { ISwitcherState } from "../../switcher/switcher";

/** Ce qu'il faut d'une tranche : `IConsoleChannel` (`media/web`) l'est. */
export interface IFollowTarget {
  afv(gain: number): void;
}

/** Ce qu'il faut du mélangeur : son état et son événement `state` (`IMixer` l'est). */
export interface IFollowSource {
  readonly state: ISwitcherState;
  on(type: "state", listener: (s: ISwitcherState) => void): () => void;
}

export interface IFollowImage {
  /** La tranche `id` suit l'image `id`, ou plus (son son revient). */
  set(id: string, on: boolean): void;
  follows(id: string): boolean;
  /** Oublie `id` (image ou tranche retirée) : son son revient s'il suivait. */
  forget(id: string): void;
  /** Ne mène plus rien : chaque tranche menée retrouve son son. */
  stop(): void;
}

export function followImage(
  mixer: IFollowSource,
  channel: (id: string) => IFollowTarget | null,
  initial: Iterable<readonly [string, boolean]> = [],
): IFollowImage {
  const follows = new Map<string, boolean>(initial);
  /** Le dernier gain envoyé à chaque tranche menée. */
  const sent = new Map<string, number>();
  let stopped = false;
  const send = (id: string, gain: number): void => {
    if (sent.get(id) === gain) return;
    const target = channel(id);
    // Pas (encore) de tranche : rien n'est noté — elle recevra son gain au
    // prochain `set` ou au prochain état.
    if (target === null) return;
    sent.set(id, gain);
    target.afv(gain);
  };
  const apply = (s: ISwitcherState): void => {
    for (const [id, on] of follows) send(id, on ? afvGainIn(s, id) : 1);
  };
  const off = mixer.on("state", apply);
  apply(mixer.state);
  return {
    set(id, on) {
      if (stopped) return;
      follows.set(id, on);
      send(id, on ? afvGainIn(mixer.state, id) : 1);
    },
    follows: (id) => follows.get(id) === true,
    forget(id) {
      if (follows.get(id) === true) channel(id)?.afv(1);
      follows.delete(id);
      sent.delete(id);
    },
    stop() {
      if (stopped) return;
      stopped = true;
      off();
      for (const [id, gain] of sent) if (gain !== 1) channel(id)?.afv(1);
      sent.clear();
    },
  };
}
