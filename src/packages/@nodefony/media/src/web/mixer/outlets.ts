/**
 * Où vont les images de sortie du mélangeur : la page (ses abonnés,
 * `output.subscribe`), et les canaux directs vers d'autres fils
 * (`output.pipe` : le Worker d'encodage d'une prise). Chacun a SA
 * `VideoFrame` — une copie de la poignée (`clone`, mêmes points), l'original
 * au dernier — et chacune part TRANSFÉRÉE. Personne : l'image est fermée, et
 * le mélangeur n'en tire plus (`onWant(false)`).
 */
import { pipeSender } from "../engine/frames";
import type { IPipeSender } from "../engine/frames";

export interface IOutlets {
  /** La page lit-elle les sorties ? */
  setPage(on: boolean): void;
  /** Un canal direct, désigné par `n`. */
  pipe(n: number, port: MessagePort): void;
  unpipe(n: number): void;
  /** Une image de sortie, datée `at` (horloge du fil) ; elle est donnée ou fermée. */
  send(frame: VideoFrame, at: number): void;
  /** Images fermées faute de place dans un canal (le fil d'en face en retard). */
  readonly dropped: number;
  close(): void;
}

export function createOutlets(
  toPage: (frame: VideoFrame, at: number) => void,
  /** La date d'un canal : ms depuis l'époque Unix. */
  toEpoch: (at: number) => number,
  onWant: (on: boolean) => void,
): IOutlets {
  let page = false;
  const pipes = new Map<number, IPipeSender>();
  /** Les canaux en tableau, refait à chaque branchement : parcouru sans itérateur à chaque image. */
  let senders: IPipeSender[] = [];
  let dropped = 0;
  const changed = (): void => {
    senders = [...pipes.values()];
    onWant(page || senders.length > 0);
  };
  return {
    setPage(on) {
      page = on;
      changed();
    },
    pipe(n, port) {
      pipes.get(n)?.close();
      pipes.set(n, pipeSender(port));
      changed();
    },
    unpipe(n) {
      const s = pipes.get(n);
      if (s === undefined) return;
      dropped += s.dropped;
      s.close();
      pipes.delete(n);
      changed();
    },
    send(frame, at) {
      let left = senders.length + (page ? 1 : 0);
      if (left === 0) {
        frame.close();
        return;
      }
      if (senders.length > 0) {
        const epoch = toEpoch(at);
        for (let i = 0; i < senders.length; i++) {
          senders.at(i)?.send(--left === 0 ? frame : frame.clone(), epoch);
        }
      }
      if (page) toPage(frame, at);
    },
    get dropped() {
      let n = dropped;
      for (let i = 0; i < senders.length; i++) n += senders.at(i)?.dropped ?? 0;
      return n;
    },
    close() {
      for (const s of pipes.values()) s.close();
      pipes.clear();
      senders = [];
    },
  };
}
