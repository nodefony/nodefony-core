/**
 * Le processeur de LECTURE d'un conteneur (ADR `0034-media-contrat.md`, D15,
 * « Symbiose console ↔ conteneur ») : UN processeur à N sorties, une par
 * piste audio, toutes lues sur UN compteur de trames commun — celui du
 * contexte. Deux pistes d'un même fichier ne peuvent donc pas s'écarter d'un
 * échantillon : elles avancent du même pas, dans le même appel de `process`.
 *
 * - Chaque piste a son anneau (sa fenêtre d'avance), rempli par le fil
 *   principal par blocs transférés (`postMessage`, aucun `SharedArrayBuffer`).
 *   Un bloc s'écrit à sa trame : la frontière de deux blocs n'existe pas pour
 *   la lecture.
 * - Une piste à une autre fréquence que le contexte est rééchantillonnée ici :
 *   sinc fenêtré par Kaiser, polyphasé (voir {@link containerWorkletMain}).
 * - Lecture, pause, saut et manque de données passent par un gain commun mené
 *   comme `setTargetAtTime` (τ = 10 ms, D5) : aucun saut de gain ; un fondu
 *   « à zéro » s'arrête à 8 τ (≈ −70 dB), comme un câble retiré (D5).
 *
 * Comme les autres processeurs de la lib : le module est le TEXTE de
 * {@link containerWorkletMain}, chargé par une adresse `blob:` ; la fonction
 * ne référence aucun symbole de module.
 *
 * Messages reçus : `{ t: "data", k, at, d, e }` (piste `k`, première trame
 * `at` dans la fréquence de la piste, canaux bout à bout, époque `e`),
 * `{ t: "end", k, at, e }` (la piste finit à `at`), `{ t: "play", at? }`
 * (part dès que les données sont là ; avec `at`, À la trame `at` du contexte
 * si les données sont là — à l'échantillon : la première trame du fichier
 * est écrite à sa place DANS le quantum de rendu, ADR D18 —, sinon dès
 * qu'elles le sont),
 * `{ t: "pause" }`, `{ t: "seek", n, e }` (repartir à la trame `n` du
 * contexte, nouvelle époque), `{ t: "stop" }`.
 * Messages postés : `{ t: "pos", n, at, s, run, want, e }` — la trame de
 * lecture `n` sonne à la trame `at` du contexte ; `s[k]` : première trame
 * encore utile de la piste `k` (ce qui précède est libre) — puis
 * `{ t: "seeked", e }`, `{ t: "ended", e }`.
 */
import type { IWorkletProcessor } from "../engine/worklets/scope";

/** Le nom du processeur de lecture d'un fichier auprès de l'`AudioWorklet`. */
export const CONTAINER_PROCESSOR = "nodefony-container";

/** Une piste, telle que le processeur la reçoit (`processorOptions.tracks`). */
export interface IContainerTrackOptions {
  /** Canaux de la piste. */
  readonly channels: number;
  /** Fréquence de la piste, en Hz. */
  readonly sampleRate: number;
  /** Taille de l'anneau, en trames de la piste. */
  readonly capacity: number;
}

/** Ce que le processeur lit de l'`AudioWorkletGlobalScope` (Web Audio API §1.32.2). */
export interface IContainerScope {
  /** La trame du contexte où commence le bloc. */
  readonly currentFrame: number;
  /** Du contexte, en Hz. */
  readonly sampleRate: number;
  /** La classe de base du navigateur. */
  readonly AudioWorkletProcessor: new () => IWorkletProcessor;
  /** Range un processeur sous un nom. */
  registerProcessor(
    name: string,
    processor: new (options: {
      processorOptions?: unknown;
    }) => IWorkletProcessor,
  ): void;
}

/**
 * Demi-longueur du filtre, en zéros du sinc de la fréquence la plus basse.
 * Recopiée dans {@link containerWorkletMain} (seul son texte voyage).
 */
export const HALF_TAPS = 32;

/**
 * Demi-longueur, en trames de la piste, du filtre qui passe de `rate` à
 * `out` : 1 (copie) à la même fréquence ; sinon {@link HALF_TAPS} zéros de
 * la fréquence la plus basse.
 */
export const halfTaps = (rate: number, out: number): number =>
  rate === out ? 1 : Math.ceil(HALF_TAPS * Math.max(1, rate / out));

/**
 * Le rééchantillonneur : interpolation à bande limitée (J. O. Smith et
 * P. Gossett, « A flexible sampling-rate conversion method », ICASSP 1984
 * [NV : cité, non relu ici]) — un sinc coupé à la moitié de la fréquence la
 * plus basse, fenêtré par Kaiser (β = 9 ; formules de Kaiser, Oppenheim et
 * Schafer, « Discrete-Time Signal Processing », §7.6 [NV : citées de
 * mémoire]) sur ±32 zéros, en table POLYPHASÉE : une rangée de coefficients
 * par phase du rapport réduit `M/L` (rapport exact, compté en entiers : aucune
 * dérive sur 2 h), chaque rangée ramenée à un gain continu de 1. Plus de
 * 1 024 phases (fréquences sans rapport
 * simple) : quantifiées au 1/1 024 de trame. La qualité et le coût sont
 * MESURÉS (`clientMediaContainer.test.ts`), pas déduits des formules.
 */
export function containerWorkletMain(
  scope: IContainerScope,
  name: string,
): void {
  const OUT = scope.sampleRate;
  const gcd = (a: number, b: number): number => (b === 0 ? a : gcd(b, a % b));
  // Fonction de Bessel modifiée I0, par sa série.
  const i0 = (x: number): number => {
    let sum = 1;
    let term = 1;
    for (let k = 1; k < 200 && term > sum * 1e-16; k++) {
      term *= (x / (2 * k)) ** 2;
      sum += term;
    }
    return sum;
  };
  const get = (o: unknown, key: string): unknown =>
    typeof o === "object" && o !== null ? Reflect.get(o, key) : undefined;
  const num = (o: unknown, key: string, fallback: number): number => {
    const v = get(o, key);
    return typeof v === "number" ? v : fallback;
  };

  class Track {
    channels: number;
    cap: number;
    half: number;
    taps: number;
    L: number;
    M: number;
    phases: number;
    table: Float32Array;
    ring: Float32Array[];
    /** Première trame encore utile, et trame suivant la dernière écrite. */
    start = 0;
    end = 0;
    /** Fin de la piste (trame), une fois connue. */
    last = Infinity;
    /** Position de lecture : trame entière, et reste de `n · M / L`. */
    ip = 0;
    frac = 0;
    bases = new Int32Array(128);
    rows = new Int32Array(128);
    constructor(channels: number, rate: number, capacity: number) {
      this.channels = channels;
      const g = gcd(OUT, rate);
      this.L = OUT / g;
      this.M = rate / g;
      this.half = rate === OUT ? 1 : Math.ceil(32 * Math.max(1, rate / OUT));
      this.taps = 2 * this.half;
      this.cap = capacity;
      this.ring = Array.from(
        { length: channels },
        () => new Float32Array(capacity + this.taps),
      );
      this.phases = rate === OUT ? 1 : Math.min(this.L, 1024);
      const T = this.taps;
      const H = this.half;
      const table = new Float32Array(rate === OUT ? 0 : this.phases * T);
      // Coupure : la moitié de la fréquence la plus basse, en unités de la piste.
      const cut = Math.min(1, OUT / rate);
      const norm = i0(9);
      for (let p = 0; p < table.length / T; p++) {
        let sum = 0;
        for (let k = 0; k < T; k++) {
          const x = k - H + 1 - p / this.phases;
          const r = x / H;
          const w = r * r < 1 ? i0(9 * Math.sqrt(1 - r * r)) / norm : 0;
          const s =
            x === 0 ? 1 : Math.sin(Math.PI * cut * x) / (Math.PI * cut * x);
          const c = cut * s * w;
          table[p * T + k] = c;
          sum += c;
        }
        for (let k = 0; k < T; k++)
          table[p * T + k] = (table[p * T + k] ?? 0) / sum;
      }
      this.table = table;
      this.seek(0);
    }
    /** Repart de la trame `n` du contexte : l'anneau est vidé. */
    seek(n: number): void {
      this.ip = Math.floor((n * this.M) / this.L);
      this.frac = n * this.M - this.ip * this.L;
      this.start = this.end = this.ip - this.half + 1;
      this.last = Infinity;
    }
    /**
     * Écrit un bloc à sa trame ; un trou se comble de silence, un recouvrement
     * est sauté. Les `taps` premières cases sont recopiées après la fin de
     * l'anneau : le filtre lit toujours d'un trait.
     */
    write(at: number, data: Float32Array): void {
      const { cap, taps } = this;
      const n = data.length / this.channels;
      const room = this.start + cap;
      const to = Math.min(at + n, room);
      this.ring.forEach((ring, c) => {
        for (let f = this.end; f < to; f++) {
          const slot = ((f % cap) + cap) % cap;
          const v = f < at ? 0 : (data[c * n + f - at] ?? 0);
          ring[slot] = v;
          if (slot < taps) ring[slot + cap] = v;
        }
      });
      if (to > this.end) this.end = to;
    }
    /** La piste finit à `at` : de quoi lire le filtre jusqu'au bout, du silence. */
    finish(at: number): void {
      this.last = at;
      this.write(this.end, new Float32Array(this.channels * this.taps));
    }
    /** Assez de trames pour `frames` trames du contexte (ou la piste est complète). */
    ready(frames: number): boolean {
      const need =
        Math.ceil((this.frac + frames * this.M) / this.L) + this.half;
      return this.end >= this.last || this.end - this.ip >= need;
    }
    /**
     * Les adresses de la quantité (une par trame : début dans l'anneau, rangée
     * de la table) d'abord, puis chaque canal d'un trait : le calcul ne fait
     * plus que multiplier et additionner. `from` : la première trame du quantum à
     * écrire (un départ programmé tombe dans le quantum, pas à son bord).
     */
    render(
      out: Float32Array[],
      gain: Float32Array,
      q: number,
      from: number,
    ): void {
      const {
        cap,
        taps: T,
        half: H,
        L,
        M,
        phases: P,
        table,
        bases,
        rows,
      } = this;
      let { ip, frac } = this;
      let live = from;
      for (let j = from; j < q; j++) {
        const lo = ip - H + 1;
        if (lo < this.last) live = j + 1;
        let b = ((lo % cap) + cap) % cap;
        let p = P === L ? frac : Math.round((frac * P) / L);
        if (p === P) {
          p = 0;
          b = b + 1 === cap ? 0 : b + 1;
        }
        bases[j] = b;
        rows[j] = p * T;
        frac += M;
        while (frac >= L) {
          frac -= L;
          ip++;
        }
      }
      this.ip = ip;
      this.frac = frac;
      this.start = ip - H + 1;
      const copy = T === 2 && P === 1;
      for (let c = 0; c < this.channels; c++) {
        const ring = this.ring.at(c);
        const o = out.at(c);
        if (!ring || !o) continue;
        for (let j = from; j < live; j++) {
          const b = bases[j] ?? 0;
          if (copy) {
            o[j] = (ring[b] ?? 0) * (gain[j] ?? 0);
            continue;
          }
          const r = rows[j] ?? 0;
          let s0 = 0;
          let s1 = 0;
          for (let k = 0; k < T; k += 2) {
            s0 += (table[r + k] ?? 0) * (ring[b + k] ?? 0);
            s1 += (table[r + k + 1] ?? 0) * (ring[b + k + 1] ?? 0);
          }
          o[j] = (s0 + s1) * (gain[j] ?? 0);
        }
      }
    }
  }

  class ContainerProcessor extends scope.AudioWorkletProcessor {
    tracks: Track[];
    /** Trame de lecture, dans la fréquence du contexte. */
    n = 0;
    /** Lecture voulue ; lecture en cours (le compteur avance). */
    want = false;
    run = false;
    /**
     * La trame du contexte qui suit le dernier bloc rendu. Le compteur du
     * contexte BÉGAIE dans Chrome quand des nœuds sont posés ou retirés (un
     * bloc relit la trame du précédent, un suivant rattrape ; le son, lui, est
     * entier) : seul, il faisait partir un son daté jusqu'à 256 trames tard.
     */
    next = 0;
    /** Trame du contexte avant laquelle la lecture ne part pas (`play` avec `at`). */
    due = -Infinity;
    g = 0;
    k: number;
    fade: number;
    every: number;
    /** L'avance à avoir pour partir, ou repartir après un trou (trames). */
    again: number;
    since = 0;
    epoch = 0;
    pending: [number, number] | null = null;
    alive = true;
    done = false;
    gains = new Float32Array(128);
    constructor(options: { processorOptions?: unknown }) {
      super();
      const o = options.processorOptions;
      const list = get(o, "tracks");
      this.tracks = (Array.isArray(list) ? list : []).map(
        (t: unknown) =>
          new Track(
            num(t, "channels", 2),
            num(t, "sampleRate", OUT),
            num(t, "capacity", OUT * 4),
          ),
      );
      const tau = num(o, "tau", 0.01);
      this.k = 1 - Math.exp(-1 / (tau * OUT));
      this.fade = Math.ceil(8 * tau * OUT);
      this.every = num(o, "every", 1024);
      this.again = num(o, "again", OUT / 8);
      // oxlint-disable-next-line unicorn/prefer-add-event-listener -- `onmessage` démarre le port ; `addEventListener` demanderait `start()`
      this.port.onmessage = (e: MessageEvent<unknown>) => {
        const m = e.data;
        const t = get(m, "t");
        const k = num(m, "k", -1);
        const track = k >= 0 ? this.tracks.at(k) : undefined;
        const current = num(m, "e", -1) === this.epoch;
        if (t === "data" && track !== undefined && current) {
          const d = get(m, "d");
          if (d instanceof Float32Array) track.write(num(m, "at", 0), d);
        } else if (t === "end" && track !== undefined && current)
          track.finish(num(m, "at", 0));
        else if (t === "play") {
          this.want = true;
          this.due = num(m, "at", -Infinity);
        } else if (t === "pause") this.want = false;
        else if (t === "seek") {
          this.pending = [num(m, "n", 0), num(m, "e", 0)];
          if (this.g === 0) this.apply();
        } else if (t === "stop") this.alive = false;
        if (t !== "data") this.report();
      };
    }
    apply(): void {
      const p = this.pending;
      if (p === null) return;
      this.pending = null;
      [this.n, this.epoch] = p;
      this.run = false;
      this.done = false;
      for (const t of this.tracks) t.seek(this.n);
      // oxlint-disable-next-line unicorn/require-post-message-target-origin -- un `MessagePort` n'a pas d'origine cible
      this.port.postMessage({ t: "seeked", e: this.epoch });
    }
    /** La trame du contexte, jamais derrière ce qui est déjà rendu. */
    now(): number {
      return Math.max(this.next, scope.currentFrame);
    }
    report(): void {
      this.since = 0;
      const { n, run, want, epoch: e } = this;
      const at = this.now();
      const s = this.tracks.map((t) => t.start);
      // oxlint-disable-next-line unicorn/require-post-message-target-origin -- un `MessagePort` n'a pas d'origine cible
      this.port.postMessage({ t: "pos", n, at, s, run, want, e });
    }
    process(_inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
      if (!this.alive) return false;
      const q = outputs[0]?.[0]?.length ?? 128;
      const was = this.run;
      const now = this.now();
      this.next = now + q;
      let target = 0;
      /** La première trame de ce quantum à jouer (un départ programmé). */
      let o = 0;
      if (this.pending === null && this.want) {
        const ok = (frames: number): boolean =>
          this.tracks.every((t) => t.ready(frames));
        if (
          !this.run &&
          this.next > this.due &&
          ok(q + this.fade + this.again)
        ) {
          this.run = true;
          o = Math.max(0, this.due - now);
        }
        if (this.run && ok(q + this.fade)) target = 1;
      }
      if (this.run) {
        const gains = this.gains;
        let g = this.g;
        for (let j = o; j < q; j++) {
          g += (target - g) * this.k;
          if (target === 0 && g < 3.4e-4) g = 0;
          else if (target === 1 && g > 1 - 3.4e-4) g = 1;
          gains[j] = g;
        }
        this.g = g;
        this.tracks.forEach((t, i) => t.render(outputs[i] ?? [], gains, q, o));
        this.n += q - o;
        if (g === 0) this.run = false;
      }
      if (this.g === 0) this.apply();
      // La fin : toutes les pistes complètes, et la plus longue jouée.
      const end = Math.max(
        ...this.tracks.map((t) => Math.ceil((t.last * t.L) / t.M)),
      );
      if (!this.done && this.n >= end) {
        this.done = true;
        this.want = this.run = false;
        this.g = 0;
        // oxlint-disable-next-line unicorn/require-post-message-target-origin -- un `MessagePort` n'a pas d'origine cible
        this.port.postMessage({ t: "ended", e: this.epoch });
      }
      this.since += q;
      if (this.since >= this.every || was !== this.run) this.report();
      return true;
    }
  }
  scope.registerProcessor(name, ContainerProcessor);
}

/** Le texte du module à charger par `audioWorklet.addModule()`. */
export function containerWorkletSource(): string {
  return `(${containerWorkletMain.toString()})(globalThis, ${JSON.stringify(CONTAINER_PROCESSOR)});`;
}
