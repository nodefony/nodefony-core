/**
 * La mire dans le mélangeur (ADR `0034-media-contrat.md`, D19, étape 2) : l'image
 * générée là où tourne le cœur (`web/mixer/generated.ts`), donnée au VRAI
 * cœur (`core.ts`) — horloge, minuteur, rendu et images factices. Ce qu'on
 * garde : la mire sort en PASSAGE DIRECT (ni dessin, ni GPU) dès qu'elle est
 * seule à l'antenne ; immobile, elle ne coûte rien ; aucune image n'est
 * perdue ni fermée deux fois. Et le calcul reste hors du Worker tant qu'il
 * n'est pas demandé (morceau à part).
 */
import path from "node:path";
import { rolldown } from "rolldown";
import { describe, expect, it } from "vitest";
import { createMixerCore } from "../src/web/mixer/core";
import type { ICoreImage, IMixerCoreHost } from "../src/web/mixer/core";
import { generatedSources } from "../src/web/mixer/generated";
import { soloGenerated } from "../src/web/mixer/solo";
import type { IGeneratedImage } from "../src/web/mixer/generated";
import {
  MixerError,
  colorBarsSource,
  countdownSource,
  fromCanvas,
  generatedFeed,
} from "../src/web/mixer/sources";
import { GenerateError } from "../src/generate";
import { layoutLayers } from "../src/switcher";
import { LIFE } from "./patience";

/** Les images ouvertes du banc en cours : elles doivent toutes finir fermées. */
let alive = new Set<Frame>();

class Frame implements ICoreImage {
  closed = false;
  constructor(
    readonly name: string,
    readonly displayWidth = 1920,
    readonly displayHeight = 1080,
  ) {
    alive.add(this);
  }
  close(): void {
    if (this.closed) throw new Error(`${this.name} fermée deux fois`);
    this.closed = true;
    alive.delete(this);
  }
}

/** Laisse passer les tâches en attente (le calcul « chargé », les copies dues). */
const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

function bench(options: { shown?: boolean; fail?: boolean } = {}) {
  alive = new Set<Frame>();
  let now = 0;
  let timers: { at: number; fn: () => void; live: boolean; id: number }[] = [];
  let ids = 0;
  let made = 0;
  let clones = 0;
  const uploads: string[] = [];
  const draws: number[] = [];
  /** Sorties : le nom de l'image reprise (passage direct), `drawn` sinon. */
  const outputs: string[] = [];
  const faults: string[] = [];
  /** Ce que le morceau donne au cœur : l'image et son instant de régie. */
  const pushes: string[] = [];
  let wanted = false;
  const asked: IGeneratedImage[] = [];
  const generated = generatedSources<Frame>({
    make(image, step) {
      asked.push(image);
      if (options.fail === true) return Promise.reject(new Error("refus"));
      const master =
        image.type === "countdown"
          ? new Frame(`pas${String(step ?? 10)}`)
          : new Frame(`mire${++made}`);
      return Promise.resolve(master);
    },
    clone: (f) => {
      clones++;
      return new Frame(`${f.name}'`, f.displayWidth, f.displayHeight);
    },
    close: (f) => f.close(),
    push(id, frame, when, at) {
      pushes.push(`${frame.name}@${String(when)}`);
      core.frame(id, frame, at ?? now, when);
    },
    fail: (id) => faults.push(id),
    now: () => now,
    later(fn, ms) {
      const t = { at: now + ms, fn, live: true, id: ++ids };
      timers.push(t);
      return () => {
        t.live = false;
      };
    },
  });
  const host: IMixerCoreHost<Frame> = {
    get wanted() {
      return wanted;
    },
    renderer: {
      width: 1920,
      height: 1080,
      shown: options.shown === true,
      upload: (id, image) => uploads.push(`${id}:${image.name}`),
      forget: () => undefined,
      define: () => null,
      draw: () => draws.push(now),
    },
    now: () => now,
    later(fn, ms) {
      const t = { at: now + ms, fn, live: true, id: ++ids };
      timers.push(t);
      return t.id;
    },
    cancel(handle) {
      for (const t of timers) if (t.id === handle) t.live = false;
    },
    output(_at, image, repeat) {
      outputs.push(
        `${image === null ? "drawn" : image.name}${repeat === true ? "*" : ""}`,
      );
    },
    state: (s) => generated.state(s),
    take: () => undefined,
    fault: () => undefined,
  };
  const core = createMixerCore(host, {});
  const advance = (to: number): void => {
    for (;;) {
      const due = timers
        .filter((t) => t.live && t.at <= to)
        .toSorted((a, b) => a.at - b.at)[0];
      if (due === undefined) break;
      due.live = false;
      now = Math.max(now, due.at);
      due.fn();
    }
    timers = timers.filter((t) => t.live);
    now = to;
  };
  return {
    core,
    generated,
    advance,
    /** Les sources entrent ; le noir du départ (aucune image encore) écarté. */
    start(...names: string[]) {
      for (const id of names) core.add(id, id === "cam");
      advance(1);
      outputs.length = 0;
      draws.length = 0;
      uploads.length = 0;
    },
    uploads,
    draws,
    outputs,
    faults,
    pushes,
    asked,
    /** Copies données au cœur. */
    clones: () => clones,
    want: (on: boolean) => {
      wanted = on;
    },
  };
}

const BARS: IGeneratedImage = { type: "bars", look: {} };

describe("mélangeur — la mire faite par le cœur (D19)", () => {
  it("seule à l'antenne : elle sort en passage direct, ni dessin ni GPU ; immobile, plus rien ne sort", async () => {
    const b = bench();
    b.start("mire");
    b.generated.set("mire", BARS);
    await settle();
    b.advance(1000);
    expect(b.outputs).toEqual(["mire1'"]);
    expect(b.draws).toEqual([]);
    expect(b.uploads).toEqual([]);
    expect(b.core.stats.direct).toBe(1);
    b.generated.stop();
    b.core.stop();
    expect(alive.size).toBe(0);
  });

  it("à la fin d'un fondu vers la mire, avec un lecteur à répétitions : sa première image sort pour TOUS (pas en répétition)", async () => {
    // L'antenne montrée (un écran) : comme dans la console.
    const b = bench({ shown: true });
    b.start("cam", "mire");
    b.want(true);
    b.generated.set("mire", BARS);
    await settle();
    for (let t = 20; t <= 400; t += 40) {
      b.advance(t);
      b.core.frame("cam", new Frame(`c${String(t)}`), t);
    }
    b.core.gesture({ g: "auto" });
    // Pas de 10 ms : la copie de la mire, demandée quand elle devient seule à
    // l'antenne, arrive moins d'une demi-case après la dernière sortie du
    // fondu — dans une case déjà servie.
    for (let t = 410; t <= 1600; t += 10) {
      b.advance(t);
      if (t % 40 === 0) b.core.frame("cam", new Frame(`c${String(t)}`), t);
      await settle();
    }
    b.advance(2400);
    const mire = b.outputs.filter((o) => o.startsWith("mire"));
    // La première image de la mire après le fondu : une sortie, pas une répétition.
    expect(mire[0]).toBe("mire1'");
    expect(mire.slice(1).every((o) => o === "mire1'*")).toBe(true);
    b.generated.stop();
    b.core.stop();
    expect(alive.size).toBe(0);
  });

  it("un lecteur qui arrive (une prise lancée sur la mire) reçoit l'image tenue, en passage direct", async () => {
    const b = bench();
    b.start("mire");
    b.generated.set("mire", BARS);
    await settle();
    b.advance(1000);
    expect(b.outputs).toEqual(["mire1'"]);
    // Immobile : plus rien ne sortait — une prise lancée maintenant restait sans image.
    b.core.renew();
    b.advance(1100);
    expect(b.outputs).toEqual(["mire1'", "mire1'"]);
    expect(b.draws).toEqual([]);
    expect(b.core.stats.direct).toBe(2);
    b.generated.stop();
    b.core.stop();
    expect(alive.size).toBe(0);
  });

  it("lue avec répétitions (l'enregistreur) : dès qu'elle est là, chaque case reçoit la même image, toujours sans dessin", async () => {
    const b = bench();
    b.start("mire");
    b.want(true);
    b.generated.set("mire", BARS);
    await settle();
    b.advance(400);
    // Les premières cases peuvent répéter la sortie d'avant (le noir) ;
    // ensuite, la mire seule, sans une copie de plus.
    const from = b.outputs.findIndex((o) => o.startsWith("mire"));
    expect(from).toBeGreaterThanOrEqual(0);
    const after = b.outputs.slice(from);
    expect(after.length).toBeGreaterThanOrEqual(7);
    expect(new Set(after.map((o) => o.replace("*", "")))).toEqual(
      new Set(["mire1'"]),
    );
    expect(b.draws).toEqual([]);
    expect(b.clones()).toBe(1);
    b.generated.stop();
    b.core.stop();
    expect(alive.size).toBe(0);
  });

  it("PRÊTE puis coupée à l'antenne : sa texture d'abord, puis le passage direct — sans attendre", async () => {
    const b = bench();
    b.start("cam", "mire");
    b.generated.set("mire", BARS);
    await settle();
    // La caméra à l'antenne : la mire, PRÊTE, part au GPU (sa texture).
    expect(b.uploads).toEqual(["mire:mire1'"]);
    b.advance(30);
    b.core.frame("cam", new Frame("c1"), 30);
    expect(b.outputs).toEqual(["c1"]);
    b.advance(70);
    b.core.gesture({ g: "cut" });
    await settle();
    b.advance(200);
    // La copie de la mire, sitôt la coupe faite : passage direct.
    expect(b.outputs).toEqual(["c1", "mire1'"]);
    expect(b.draws).toEqual([]);
    expect(b.core.stats.direct).toBeGreaterThanOrEqual(2);
    b.generated.stop();
    b.core.stop();
    expect(alive.size).toBe(0);
  });

  it("après un fondu au noir et retour : de nouveau en passage direct (le noir, lui, est dessiné)", async () => {
    const b = bench();
    b.start("mire");
    b.generated.set("mire", BARS);
    await settle();
    b.core.gesture({ g: "ftb" });
    b.advance(1100);
    expect(b.draws.length).toBeGreaterThan(0);
    b.outputs.length = 0;
    b.core.gesture({ g: "ftb" });
    b.advance(2200);
    await settle();
    b.advance(2240);
    expect(b.outputs.at(-1)).toBe("mire1'");
    b.generated.stop();
    b.core.stop();
    expect(alive.size).toBe(0);
  });

  it("dans une composition : son image est donnée à l'écran PRÊT quand la composition devient PRÊTE, et quand ses cases changent — jamais une fois par image", async () => {
    const b = bench();
    b.start("cam", "tv", "mire");
    b.generated.set("mire", BARS);
    await settle();
    const ready: string[] = [];
    b.core.preview({
      upload: (id, f) => ready.push(`${id}:${f.name}`),
      show: () => undefined,
      forget: () => undefined,
    });
    const compose = (ids: readonly string[]) =>
      b.core.gesture({
        g: "compose",
        id: "duo",
        layers: layoutLayers("side", ids),
      });
    compose(["cam", "mire"]);
    b.core.gesture({ g: "preview", id: "duo" });
    await settle();
    expect(ready).toEqual(["mire:mire1'"]);
    b.advance(1000);
    await settle();
    expect(ready).toHaveLength(1);
    compose(["mire", "tv"]);
    await settle();
    expect(ready).toHaveLength(2);
    // Un écran PRÊT rebranché la redemande.
    b.generated.refresh("duo");
    await settle();
    expect(ready).toHaveLength(3);
    b.generated.stop();
    b.core.stop();
    expect(alive.size).toBe(0);
  });

  it("une image faite pour un réglage dépassé est jetée, jamais donnée ; retirée, plus aucune copie", async () => {
    const b = bench();
    b.start("mire");
    b.generated.set("mire", BARS);
    b.generated.set("mire", { type: "bars", look: { pattern: "ebu" } });
    await settle();
    b.advance(200);
    expect(b.asked.length).toBe(2);
    expect(b.outputs).toEqual(["mire2'"]);
    const clones = b.clones();
    // Retirée : sa dernière image tient (comme toute source), rien de neuf.
    b.generated.set("mire", null);
    b.core.gesture({ g: "ftb" });
    b.advance(1500);
    b.core.gesture({ g: "ftb" });
    b.advance(3000);
    await settle();
    expect(b.clones()).toBe(clones);
    b.generated.stop();
    b.core.stop();
    expect(alive.size).toBe(0);
  });

  it("l'image n'a pas pu être faite : dite (fail), rien ne sort", async () => {
    const b = bench({ fail: true });
    b.start("mire");
    b.generated.set("mire", BARS);
    await settle();
    expect(b.faults).toEqual(["mire"]);
    expect(b.outputs).toEqual([]);
    b.generated.stop();
    b.core.stop();
  });

  it("arrêtée avant d'être faite : l'image arrivée après est fermée", async () => {
    const b = bench();
    b.start("mire");
    b.generated.set("mire", BARS);
    b.generated.stop();
    await settle();
    expect(b.outputs).toEqual([]);
    b.core.stop();
    expect(alive.size).toBe(0);
  });
});

/** Une amorce dont le 0 tombe à `zero` s (l'horloge du banc : ms, sans droite de régie). */
const leader = (zero: number, ident = "ESSAI"): IGeneratedImage => ({
  type: "countdown",
  zeroS: zero,
  zeroAtMs: zero * 1000,
  fps: 25,
  ident,
});

describe("mélangeur — l'amorce faite par le cœur (D19 5)", () => {
  /** Déroule le banc par cases de 40 ms, les promesses rendues entre deux. */
  const run = async (
    b: ReturnType<typeof bench>,
    from: number,
    to: number,
  ): Promise<void> => {
    for (let t = from; t <= to; t += 40) {
      b.advance(t);
      await settle();
    }
  };

  it("à l'arrêt : « 10 » et rien d'autre — aucun réveil, aucune image d'avance", async () => {
    const b = bench();
    b.start("amorce");
    b.generated.set("amorce", leader(Number.NaN));
    await settle();
    await run(b, 40, 3000);
    expect(b.pushes).toEqual(["pas10'@NaN"]);
    expect(b.outputs).toEqual(["pas10'"]);
    b.generated.stop();
    b.core.stop();
    expect(alive.size).toBe(0);
  });

  it("lancée : un chiffre par seconde de 9 à 3, le flash UNE case à zéro − 2, puis le noir — chacun sur SA case", async () => {
    const b = bench();
    b.start("amorce");
    b.want(true);
    // Le 0 à 12 s : l'entrée (« 10 ») à 2 s.
    b.generated.set("amorce", leader(12));
    await settle();
    const seen: string[] = [];
    let n = 0;
    for (let t = 40; t <= 13_000; t += 40) {
      b.advance(t);
      await settle();
      for (; n < b.outputs.length; n++)
        seen.push(`${String(t)}:${b.outputs.at(n) ?? ""}`);
    }
    // Chaque image donnée 1,5 s avant sa case, avec son instant de régie.
    expect(b.pushes).toEqual([
      "pas10'@NaN",
      "pas9'@3",
      "pas8'@4",
      "pas7'@5",
      "pas6'@6",
      "pas5'@7",
      "pas4'@8",
      "pas3'@9",
      "pas2'@10",
      "pas1'@10.04",
    ]);
    // Sorties : chacune à la case de son instant (la sortie d'une case suit son tic).
    const first = (name: string): number =>
      Number(seen.find((s) => s.endsWith(`:${name}'`))?.split(":")[0]);
    for (let k = 9; k >= 3; k--)
      expect(first(`pas${String(k)}`)).toBe((12 - k) * 1000);
    expect(first("pas2")).toBe(10_000);
    expect(first("pas1")).toBe(10_040);
    // Tout en passage direct : ni dessin ni GPU.
    expect(b.draws).toEqual([]);
    // Au plus trois chiffres tenus, puis le noir seul : 1 (attente) + 1 (noir).
    expect(alive.size).toBeLessThanOrEqual(4);
    b.generated.stop();
    b.core.stop();
    expect(alive.size).toBe(0);
  });

  it("le morceau ne tient jamais plus de 4 images d'une amorce, le cœur jamais plus de 3 d'avance (AHEAD = 4)", async () => {
    const b = bench();
    b.start("amorce");
    b.generated.set("amorce", leader(12));
    await settle();
    let most = 0;
    for (let t = 40; t <= 12_500; t += 40) {
      b.advance(t);
      await settle();
      // Vivantes : l'attente, les images tenues par le morceau, leurs copies au cœur (tenue + d'avance).
      most = Math.max(most, alive.size);
    }
    // Le pire, à zéro − 3,5 s : l'attente ; « 4 », « 3 », le flash et le noir
    // tenus ; au cœur « 4 » montrée, « 3 », le flash et le noir d'avance.
    expect(most).toBe(9);
    expect(b.core.stats.unseen).toBe(0);
    // Le noir à l'antenne : l'attente, le noir, sa copie.
    expect(alive.size).toBe(3);
    b.generated.stop();
    b.core.stop();
    expect(alive.size).toBe(0);
  });

  it("recalée en route : les images d'avance de l'ancienne amorce sont retirées, la nouvelle repart de « 10 »", async () => {
    const b = bench();
    b.start("amorce");
    b.generated.set("amorce", leader(12));
    await run(b, 40, 4200);
    // « 8 » à l'antenne, « 7 » d'avance. Arrêt : l'image d'attente, tout de suite.
    b.outputs.length = 0;
    b.generated.set("amorce", leader(Number.NaN));
    await run(b, 4240, 9000);
    expect(b.outputs).toEqual(["pas10'"]);
    expect(b.pushes.at(-1)).toBe("pas10'@NaN");
    b.generated.stop();
    b.core.stop();
    expect(alive.size).toBe(0);
  });

  it("devenue seule à l'antenne en route (un CUT vers elle) : l'image de l'instant, pas « 10 »", async () => {
    const b = bench({ shown: true });
    b.start("cam", "amorce");
    b.core.frame("cam", new Frame("c"), 1);
    b.generated.set("amorce", leader(12));
    await run(b, 40, 5480);
    const before = b.pushes.length;
    // À 5,5 s : « 7 » court (de 5 à 6 s).
    b.core.gesture({ g: "cutTo", id: "amorce" });
    await run(b, 5520, 5600);
    // (Le réveil de « 5 », 1,5 s avant sa case, tombe au même moment.)
    expect(b.pushes.slice(before)).toEqual(["pas7'@undefined", "pas5'@7"]);
    // Après le 0 : le noir.
    await run(b, 5640, 12_400);
    b.core.gesture({ g: "cutTo", id: "cam" });
    await settle();
    const n = b.pushes.length;
    b.core.gesture({ g: "cutTo", id: "amorce" });
    await run(b, 12_440, 12_520);
    expect(b.pushes.slice(n)).toEqual(["pas1'@undefined"]);
    b.generated.stop();
    b.core.stop();
    expect(alive.size).toBe(0);
  });

  it("lancée trop tard : les pas passés ne se rattrapent pas, les suivants tombent sur leur case", async () => {
    const b = bench();
    b.start("amorce");
    await run(b, 40, 6000);
    // Le 0 à 12 s, demandé à 6 s : « 9 » à « 6 » sont passés.
    b.generated.set("amorce", leader(12));
    await run(b, 6040, 12_400);
    expect(b.pushes).toEqual([
      "pas10'@NaN",
      "pas5'@7",
      "pas4'@8",
      "pas3'@9",
      "pas2'@10",
      "pas1'@10.04",
    ]);
    b.generated.stop();
    b.core.stop();
    expect(alive.size).toBe(0);
  });

  it("retirée en route : son réveil rendu, ses images fermées, plus rien n'est donné", async () => {
    const b = bench();
    b.start("amorce");
    b.generated.set("amorce", leader(12));
    await run(b, 40, 4200);
    const n = b.pushes.length;
    b.generated.set("amorce", null);
    b.core.remove("amorce");
    await run(b, 4240, 13_000);
    expect(b.pushes.length).toBe(n);
    b.generated.stop();
    b.core.stop();
    expect(alive.size).toBe(0);
  });
});

describe("mélangeur — countdownSource (D19 5)", () => {
  it("une source « generated » : à l'arrêt sans `zero`, l'identification gardée ; rien à pousser", () => {
    const idle = countdownSource({ ident: "ESSAI" });
    expect(idle.kind).toBe("generated");
    expect(idle.generated).toMatchObject({
      type: "countdown",
      ident: "ESSAI",
    });
    expect(
      idle.generated?.type === "countdown" &&
        Number.isNaN(idle.generated.zeroS),
    ).toBe(true);
    expect(countdownSource({ zeroS: 42 }).generated).toMatchObject({
      zeroS: 42,
      ident: "",
    });
  });
});

describe("mélangeur — colorBarsSource (D19)", () => {
  it("une source « generated » : l'allure copiée, rien à pousser", () => {
    const look = { pattern: "ebu" as const, gray1: 0 };
    const s = colorBarsSource(look);
    expect(s.kind).toBe("generated");
    expect(s.generated).toEqual({ type: "bars", look });
    expect(s.generated?.type === "bars" ? s.generated.look : look).not.toBe(
      look,
    );
  });

  it("un réglage hors bornes est refusé dans la page, codé", () => {
    let fault: string | undefined;
    try {
      colorBarsSource({ gray4: -1 });
    } catch (e) {
      fault = e instanceof GenerateError ? e.reason : "autre";
    }
    expect(fault).toBe("option");
  });

  it("le Worker du mélangeur ne charge le calcul qu'à la demande : un morceau à part", async () => {
    const media = path.join(import.meta.dirname, "../src/");
    const build = await rolldown({
      input: path.join(media, "web/mixer/mixer.worker.ts"),
      logLevel: "silent",
      external: (id) => !/^[./#]/.test(id) && !id.startsWith(media),
    });
    const { output } = await build.generate({ format: "esm" });
    await build.close();
    const chunks = output.filter((o) => o.type === "chunk");
    const entry = chunks.find((c) => c.isEntry);
    const lazy = chunks.filter((c) => !c.isEntry);
    expect(entry?.code).not.toContain("dimensions paires");
    expect(lazy.some((c) => c.code.includes("dimensions paires"))).toBe(true);
  });
});

// ── L'image générée SEULE (ADR D25, étape 4 : la mire ou l'amorce sur un écran) ──

function soloBench(image: IGeneratedImage, fail = false) {
  alive = new Set<Frame>();
  let now = 0;
  let timers: { at: number; fn: () => void; live: boolean }[] = [];
  let made = 0;
  let clones = 0;
  const solo = soloGenerated<Frame>(image, {
    make(_image, step) {
      made++;
      if (fail) return Promise.reject(new Error("refus"));
      return Promise.resolve(
        new Frame(
          image.type === "countdown" ? `pas${String(step ?? 10)}` : "mire",
        ),
      );
    },
    clone: (f) => {
      clones++;
      return new Frame(f.name);
    },
    close: (f) => {
      f.close();
    },
    now: () => now,
    later(fn, ms) {
      const t = { at: now + ms, fn, live: true };
      timers.push(t);
      return () => {
        t.live = false;
      };
    },
  });
  /** Un abonné comme la vue d'un écran : il note, et FERME. */
  const reader = () => {
    const got: string[] = [];
    const off = solo.subscribe((frame, at) => {
      got.push(`${frame.name}@${String(Math.round(at * 1000) / 1000)}`);
      // Jamais avant son instant.
      expect(at).toBeLessThanOrEqual(now);
      frame.close();
    });
    return { got, off };
  };
  const advance = async (to: number): Promise<void> => {
    for (;;) {
      const due = timers
        .filter((t) => t.live && t.at <= to)
        .toSorted((a, b) => a.at - b.at)[0];
      if (due === undefined) break;
      due.live = false;
      now = Math.max(now, due.at);
      due.fn();
      // L'image d'un pas est « faite » dans une promesse.
      await settle();
    }
    timers = timers.filter((t) => t.live);
    now = to;
  };
  return {
    solo,
    reader,
    advance,
    get made() {
      return made;
    },
    get clones() {
      return clones;
    },
    get waking() {
      return timers.filter((t) => t.live).length;
    },
  };
}

const soloLeader = (zero: number, zeroAt: number): IGeneratedImage => ({
  type: "countdown",
  zeroS: zero,
  zeroAtMs: zeroAt,
  fps: 25,
  ident: "",
});

describe("image générée seule, hors du mélangeur (D25 étape 4 : la mire ou l'amorce sur un écran)", () => {
  it("la mire : UNE image faite, une copie de poignée par abonné à son arrivée, puis RIEN — aucun réveil, aucune image par seconde", async () => {
    const b = soloBench({ type: "bars", look: {} });
    const early = b.reader();
    // Pas encore faite : rien ; faite : donnée à qui attendait.
    expect(early.got).toEqual([]);
    await settle();
    expect(early.got).toEqual(["mire@0"]);
    await b.advance(60_000);
    const late = b.reader();
    expect(late.got).toEqual(["mire@0"]);
    expect(early.got).toHaveLength(1);
    // Une copie de poignée pour l'image tenue, une par abonné.
    expect([b.made, b.clones, b.waking]).toEqual([1, 3, 0]);
    // Deux poignées sur la MÊME image vivent (celle du gestionnaire, celle montrée) : les abonnés ont fermé la leur.
    expect(alive.size).toBe(2);
    b.solo.close();
    b.solo.close();
    expect(alive.size).toBe(0);
  });

  it("l'amorce lancée : « 10 », un chiffre par seconde de 9 à 3, le flash UNE image à zéro − 2, puis le noir — chacune à son instant, jamais avant", async () => {
    const b = soloBench(soloLeader(100, 12_000));
    const { got } = b.reader();
    await settle();
    expect(got).toEqual(["pas10@0"]);
    let aheadMax = 0;
    for (let t = 100; t <= 13_000; t += 100) {
      await b.advance(t);
      aheadMax = Math.max(aheadMax, b.waking);
    }
    expect(got).toEqual([
      "pas10@0",
      "pas9@3000",
      "pas8@4000",
      "pas7@5000",
      "pas6@6000",
      "pas5@7000",
      "pas4@8000",
      "pas3@9000",
      // Le flash : une image (40 ms à 25 i/s), puis le noir.
      "pas2@10000",
      "pas1@10040",
    ]);
    // Le réveil du gestionnaire et, au plus, les images d'avance (« 3 », le flash, le noir).
    expect(aheadMax).toBeLessThanOrEqual(4);
    b.solo.close();
    expect([alive.size, b.waking]).toEqual([0, 0]);
  });

  it("un abonné qui arrive en route reçoit l'image de l'instant ; fermée en route, tout est rendu — images d'avance et réveils compris", async () => {
    const b = soloBench(soloLeader(100, 12_000));
    await settle();
    await b.advance(5500);
    const { got } = b.reader();
    expect(got).toEqual(["pas7@5000"]);
    // « 6 » est fait, en attente de son instant.
    expect(alive.size).toBeGreaterThan(1);
    b.solo.close();
    expect([alive.size, b.waking]).toEqual([0, 0]);
    await b.advance(13_000);
    expect(got).toEqual(["pas7@5000"]);
    // Fermée : un abonnement ne tient rien.
    const none = b.reader();
    expect(none.got).toEqual([]);
    expect(alive.size).toBe(0);
  });

  it("l'image n'a pas pu être faite : dit par `failed`, rien n'est donné, rien ne lève", async () => {
    const b = soloBench({ type: "bars", look: {} }, true);
    const { got } = b.reader();
    await settle();
    expect([b.solo.failed, got.length, alive.size]).toEqual([true, 0, 0]);
    b.solo.close();
  });

  it(
    "mémoire : 200 cycles brancher / débrancher sur la mire, puis 200 amorces ouvertes et fermées en route — chaque image fermée une fois, aucun réveil laissé",
    LIFE,
    async () => {
      const b = soloBench({ type: "bars", look: {} });
      await settle();
      for (let i = 0; i < 200; i++) {
        const offs = [b.reader(), b.reader(), b.reader()];
        for (const r of offs) r.off();
        expect(alive.size).toBe(2);
      }
      expect([b.made, b.clones, b.waking]).toEqual([1, 601, 0]);
      b.solo.close();
      expect(alive.size).toBe(0);
      for (let i = 0; i < 200; i++) {
        const l = soloBench(soloLeader(100, 12_000));
        const r = l.reader();
        await settle();
        // Fermée à un instant différent à chaque cycle : avant, pendant, après le flash.
        await l.advance(i * 65);
        if (i % 2 === 0) r.off();
        l.solo.close();
        expect([alive.size, l.waking]).toEqual([0, 0]);
      }
    },
  );

  it("`generatedFeed` : refuse, codé, une source qui n'est pas générée, et une amorce lancée sans temps de régie", async () => {
    await expect(
      generatedFeed(fromCanvas({} as HTMLCanvasElement)),
    ).rejects.toThrow(MixerError);
    await expect(generatedFeed(countdownSource({ zeroS: 12 }))).rejects.toThrow(
      RangeError,
    );
  });
});
