/**
 * Où vont les images de sortie du mélangeur : la page (ses abonnés,
 * `output.subscribe`), et les canaux directs vers d'autres fils
 * (`output.pipe` : le Worker d'encodage d'une prise). Chacun a SA
 * `VideoFrame` — une copie de la poignée (`clone`, mêmes points), l'original
 * au dernier — et chacune part TRANSFÉRÉE. Personne : l'image est fermée, et
 * le mélangeur n'en tire plus (`onWant(false)`).
 */
import { PIPE_IN_FLIGHT, pipeSender } from "../engine/frames";
import type { IPipeSender } from "../engine/frames";

export interface IOutlets {
  /** La page lit-elle les sorties, et les répétitions ? `joined` : un abonné de plus. */
  setPage(on: boolean, repeats: boolean, joined?: boolean): void;
  /** Un canal direct, désigné par `n` (`repeats` : il veut les répétitions). */
  pipe(n: number, port: MessagePort, repeats: boolean): void;
  unpipe(n: number): void;
  /** Une image de sortie, datée `at` (horloge du fil) ; elle est donnée ou fermée. `repeat` : à ceux qui veulent les répétitions seulement. */
  send(frame: VideoFrame, at: number, repeat?: boolean): void;
  /** Images fermées faute de place dans un canal (le fil d'en face en retard). */
  readonly dropped: number;
  close(): void;
}

type Post = (frame: VideoFrame, at: number, repeat: boolean) => void;

/** L'envoi des sorties à la page, d'un Worker : borné par ses accusés. */
export interface IPageSender {
  /** Envoie l'image, ou la garde : page en retard, seule la plus récente attend. */
  readonly send: Post;
  /** La page a reçu une image. */
  got(): void;
  /** Ferme l'image qui attendait. */
  close(): void;
}

/**
 * Au-delà de {@link PIPE_IN_FLIGHT} images sans accusé, la page est bloquée :
 * la dernière image attend ici, les sautées sont fermées — une page bloquée
 * quatre secondes en recevait cent (Chrome 159, 2027-01-01).
 */
export function pageSender(post: Post): IPageSender {
  let flying = 0;
  let held: VideoFrame | null = null;
  let heldAt = 0;
  let heldRepeat = false;
  const flush = (): void => {
    if (held === null || flying >= PIPE_IN_FLIGHT) return;
    const frame = held;
    held = null;
    flying++;
    post(frame, heldAt, heldRepeat);
  };
  return {
    send(frame, at, repeat) {
      if (held !== null && repeat && !heldRepeat) {
        // La même image que celle qui attend, neuve : elle doit aller à TOUS.
        frame.close();
        return;
      }
      held?.close();
      held = frame;
      heldAt = at;
      heldRepeat = repeat;
      flush();
    },
    got() {
      flying--;
      flush();
    },
    close: () => held?.close(),
  };
}

export function createOutlets(
  toPage: (frame: VideoFrame, at: number, repeat: boolean) => void,
  /** La date d'un canal : ms depuis l'époque Unix. */
  toEpoch: (at: number) => number,
  /**
   * Quelqu'un lit les sorties ; `repeats` : quelqu'un veut les répétitions ;
   * `joined` : un lecteur de plus (un canal, un abonné), à qui ressortir
   * l'image tenue.
   */
  onWant: (on: boolean, repeats: boolean, joined: boolean) => void,
): IOutlets {
  let page = false;
  let pageRepeats = false;
  const pipes = new Map<number, { s: IPipeSender; r: boolean }>();
  /** Les canaux en tableau, refait à chaque branchement : parcouru sans itérateur à chaque image. */
  let senders: IPipeSender[] = [];
  /** Ceux qui veulent les répétitions (un sous-ensemble de `senders`). */
  let repeaters: IPipeSender[] = [];
  let dropped = 0;
  const changed = (joined: boolean): void => {
    senders = [];
    repeaters = [];
    for (const p of pipes.values()) {
      senders.push(p.s);
      if (p.r) repeaters.push(p.s);
    }
    onWant(
      page || senders.length > 0,
      pageRepeats || repeaters.length > 0,
      joined,
    );
  };
  return {
    setPage(on, repeats, joined = false) {
      page = on;
      pageRepeats = on && repeats;
      changed(on && joined);
    },
    pipe(n, port, repeats) {
      pipes.get(n)?.s.close();
      pipes.set(n, { s: pipeSender(port), r: repeats });
      changed(true);
    },
    unpipe(n) {
      const s = pipes.get(n)?.s;
      if (s === undefined) return;
      dropped += s.dropped;
      s.close();
      pipes.delete(n);
      changed(false);
    },
    send(frame, at, repeat = false) {
      const to = repeat ? repeaters : senders;
      const toP = repeat ? pageRepeats : page;
      let left = to.length + (toP ? 1 : 0);
      if (left === 0) {
        frame.close();
        return;
      }
      if (to.length > 0) {
        const epoch = toEpoch(at);
        for (let i = 0; i < to.length; i++) {
          to.at(i)?.send(--left === 0 ? frame : frame.clone(), epoch);
        }
      }
      if (toP) toPage(frame, at, repeat);
    },
    get dropped() {
      let n = dropped;
      for (let i = 0; i < senders.length; i++) n += senders.at(i)?.dropped ?? 0;
      return n;
    },
    close() {
      for (const p of pipes.values()) p.s.close();
      pipes.clear();
      senders = [];
      repeaters = [];
    },
  };
}
