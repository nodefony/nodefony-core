/**
 * Le registre des sources et ses TYPES (ADR `0034-media-contrat.md`, D26 ;
 * `media/web/sources`). Sans navigateur : un faux pilote dont le test commande
 * chaque promesse, et qui compte ce qu'il prend et ce qu'il rend.
 */
import { describe, expect, expectTypeOf, it, vi } from "vitest";
import {
  createSources,
  settleOnAbort,
  SourceError,
} from "../src/web/sources/index";
import type {
  IConsoleSource,
  IReloadable,
  ISourceDriver,
  ISourceHost,
  ITunable,
  SourceFact,
  SourcesHost,
  SourceState,
  SourceTracks,
  SourceTransport,
} from "../src/web/sources/index";

const host: SourcesHost = {
  // Le registre ne lit pas le contexte, il le transmet.
  context: {} as BaseAudioContext,
  element: () => {
    throw new Error("aucun élément ici");
  },
  input: () => {
    throw new Error("aucun flux ici");
  },
};
const code = (p: Promise<unknown>): Promise<unknown> =>
  p.then(
    () => "ouverte",
    (e: unknown) => (e instanceof SourceError ? e.reason : e),
  );

interface IAsk {
  readonly n: number;
}
/** Un pilote commandé par le test : `limit` places, prises DANS le geste. */
const bench = (limit: number | null = null, keyed = true) => {
  const asked: {
    host: ISourceHost;
    yes: () => void;
    no: (e: unknown) => void;
  }[] = [];
  const given: (() => void)[] = [];
  let taken = 0;
  let listeners = 0;
  let closes = 0;
  /** Vrai : `close` attend `given` pour rendre la place. */
  const slow = { on: false };
  const make = (h: ISourceHost): IConsoleSource => {
    let state: SourceState = { phase: "ready" };
    const runs = new Set<(fact: SourceFact) => void>();
    let leaving: Promise<void> | null = null;
    return {
      id: h.id,
      type: h.type,
      label: h.id,
      kind: "music",
      sound: null,
      image: null,
      transport: null,
      get state() {
        return state;
      },
      onChange(run) {
        runs.add(run);
        listeners++;
        return () => {
          if (runs.delete(run)) listeners--;
        };
      },
      close() {
        leaving ??= (async () => {
          closes++;
          state = { phase: "closed" };
          for (const run of runs) run("state");
          if (slow.on) await new Promise<void>((r) => given.push(r));
          taken--;
        })();
        return leaving;
      },
    };
  };
  const driver: ISourceDriver<IAsk, IConsoleSource> = {
    label: "Essai",
    keyOf: (ask) => (keyed ? String(ask.n) : null),
    room: () => (limit === null ? null : limit - taken),
    offers: null,
    prepare: () => Promise.resolve(),
    open: (_ask, h) => {
      taken++;
      return new Promise((resolve, reject) => {
        asked.push({
          host: h,
          yes: () => {
            resolve(make(h));
          },
          no: (e) => {
            taken--;
            reject(e instanceof Error ? e : new Error(String(e)));
          },
        });
      });
    },
  };
  return {
    driver,
    asked,
    given,
    slow,
    counts: () => ({ taken, listeners, closes }),
  };
};

describe("registre des sources", () => {
  it("ouvre plusieurs sources du même type, les liste, les ferme", async () => {
    const b = bench();
    const s = createSources(host, { essai: b.driver });
    const p = [s.types.essai.open({ n: 1 }), s.types.essai.open({ n: 2 })];
    expect(s.opening).toHaveLength(2);
    for (const a of b.asked) a.yes();
    const [one, two] = await Promise.all(p);
    expect(s.list).toEqual([one, two]);
    expect(s.list.map((x) => x.id)).toEqual(["essai:1", "essai:2"]);
    expect(s.opening).toHaveLength(0);
    await one?.close();
    expect(s.list).toEqual([two]);
    await s.close();
    expect(s.list).toHaveLength(0);
    expect(b.counts()).toEqual({ taken: 0, listeners: 0, closes: 2 });
  });

  it("appelle le pilote DANS le geste, sans rien attendre", () => {
    const b = bench();
    void code(
      createSources(host, { essai: b.driver }).types.essai.open({ n: 1 }),
    );
    expect(b.asked).toHaveLength(1);
  });

  it("la même demande : `busy` pendant l'ouverture et après, `holder` la rend", async () => {
    const b = bench();
    const { essai } = createSources(host, { essai: b.driver }).types;
    const first = essai.open({ n: 1 });
    expect(await code(essai.open({ n: 1 }))).toBe("busy");
    expect(essai.holder({ n: 1 })).toBeNull();
    b.asked[0]?.yes();
    const source = await first;
    expect(essai.holder({ n: 1 })).toBe(source);
    expect(await code(essai.open({ n: 1 }))).toBe("busy");
    expect(b.asked).toHaveLength(1);
  });

  it("sans clé, toujours une source neuve", async () => {
    const b = bench(null, false);
    const s = createSources(host, { essai: b.driver });
    const p = [s.types.essai.open({ n: 1 }), s.types.essai.open({ n: 1 })];
    for (const a of b.asked) a.yes();
    await Promise.all(p);
    expect(s.list).toHaveLength(2);
  });

  it("deux ouvertures à la fois pour UNE place : la seconde est refusée", async () => {
    const b = bench(1);
    const { essai } = createSources(host, { essai: b.driver }).types;
    const first = essai.open({ n: 1 });
    expect(await code(essai.open({ n: 2 }))).toBe("limit");
    b.asked[0]?.yes();
    await first;
    expect(essai.room()).toBe(0);
  });

  it("une place n'est rouverte qu'une fois RENDUE, et dès qu'elle l'est", async () => {
    const b = bench(1);
    b.slow.on = true;
    const { essai } = createSources(host, { essai: b.driver }).types;
    const p = essai.open({ n: 1 });
    b.asked[0]?.yes();
    const closing = (await p).close();
    expect(essai.holder({ n: 1 })).toBeNull();
    expect(await code(essai.open({ n: 1 }))).toBe("limit");
    b.given[0]?.();
    await closing;
    void code(essai.open({ n: 1 }));
    expect(b.asked).toHaveLength(2);
  });

  it("une source qui prévient DEPUIS son `close` n'est fermée qu'une fois", async () => {
    const b = bench();
    const s = createSources(host, { essai: b.driver });
    const p = s.types.essai.open({ n: 1 });
    b.asked[0]?.yes();
    await (await p).close();
    await s.close();
    expect(b.counts()).toEqual({ taken: 0, listeners: 0, closes: 1 });
  });

  it("annulée en route : la source arrivée trop tard rend tout, puis la demande échoue", async () => {
    const b = bench(1);
    const s = createSources(host, { essai: b.driver });
    const stop = new AbortController();
    const p = code(s.types.essai.open({ n: 1 }, stop.signal));
    stop.abort();
    expect(b.asked[0]?.host.signal.aborted).toBe(true);
    b.asked[0]?.yes();
    expect(await p).toBe("aborted");
    expect(b.counts()).toEqual({ taken: 0, listeners: 0, closes: 1 });
    expect(s.list).toHaveLength(0);
    expect(s.opening).toHaveLength(0);
  });

  it("fermer le registre pendant une ouverture : rien ne survit, plus rien ne s'ouvre", async () => {
    const b = bench();
    const s = createSources(host, { essai: b.driver });
    const p = code(s.types.essai.open({ n: 1 }));
    const closing = s.close();
    b.asked[0]?.yes();
    await closing;
    expect(await p).toBe("aborted");
    expect(b.counts()).toEqual({ taken: 0, listeners: 0, closes: 1 });
    expect(await code(s.types.essai.open({ n: 2 }))).toBe("aborted");
  });

  it("une panne du pilote a toujours un code, et libère la demande", async () => {
    const b = bench();
    const { essai } = createSources(host, { essai: b.driver }).types;
    const why = new Error("câble arraché");
    const p = essai.open({ n: 1 });
    b.asked[0]?.no(why);
    await expect(p).rejects.toMatchObject({ reason: "failed", cause: why });
    const q = code(essai.open({ n: 1 }));
    b.asked[1]?.no(new SourceError("denied", "refusé"));
    expect(await q).toBe("denied");
  });

  it("un pilote qui LÈVE au lieu de rejeter ne laisse rien d'ouvert", async () => {
    const s = createSources(host, {
      essai: {
        ...bench().driver,
        open: (_ask: IAsk): Promise<IConsoleSource> => {
          throw new Error("net");
        },
      },
    });
    expect(await code(s.types.essai.open({ n: 1 }))).toBe("failed");
    expect(s.opening).toHaveLength(0);
  });

  it("prévient à l'ouverture, à l'arrivée et à la fermeture, jamais entre", async () => {
    const b = bench();
    const s = createSources(host, { essai: b.driver });
    const seen = vi.fn();
    const off = s.onChange(seen);
    const p = s.types.essai.open({ n: 1 });
    b.asked[0]?.yes();
    const source = await p;
    await source.close();
    expect(seen).toHaveBeenCalledTimes(3);
    off();
    void code(s.types.essai.open({ n: 2 }));
    expect(seen).toHaveBeenCalledTimes(3);
  });

  /** Deux sources ouvertes, sur 2 et 9, et le `rekey` de la première. */
  const zapping = async () => {
    const b = bench();
    const s = createSources(host, { essai: b.driver });
    const { essai } = s.types;
    const p = [essai.open({ n: 2 }), essai.open({ n: 9 })];
    const rekey = b.asked[0]?.host.rekey;
    if (rekey === undefined) throw new Error("pilote pas appelé");
    // Avant l'ouverture : sans effet.
    rekey("5")(true);
    for (const a of b.asked) a.yes();
    const [source] = await Promise.all(p);
    if (source === undefined) throw new Error("pas ouverte");
    return { b, s, essai, rekey, source };
  };

  it("zapper : la demande suit la source, l'ancienne se libère une fois la neuve montrée", async () => {
    const { s, essai, rekey, source } = await zapping();
    const seen = vi.fn();
    s.onChange(seen);
    const done = rekey("5");
    // Pendant le chargement, personne ne prend ni l'une ni l'autre.
    expect(await code(essai.open({ n: 2 }))).toBe("busy");
    expect(await code(essai.open({ n: 5 }))).toBe("busy");
    done(true);
    done(false);
    expect(essai.holder({ n: 5 })).toBe(source);
    expect(essai.holder({ n: 2 })).toBeNull();
    expect(seen).toHaveBeenCalledTimes(2);
    expect(() => rekey("9")).toThrow(
      expect.objectContaining({ reason: "busy" }),
    );
  });

  it("un zap qui échoue rend la demande neuve et garde l'ancienne", async () => {
    const { essai, rekey, source } = await zapping();
    rekey("5")(false);
    expect(essai.holder({ n: 2 })).toBe(source);
    expect(essai.holder({ n: 5 })).toBeNull();
  });

  it("zapper 5, 7, 5, puis revenir : seule la dernière demande reste", async () => {
    const { essai, rekey, source } = await zapping();
    const [five, seven, again] = [rekey("5"), rekey("7"), rekey("5")];
    five(false);
    expect(essai.holder({ n: 5 })).toBe(source);
    seven(false);
    again(true);
    expect(essai.holder({ n: 5 })).toBe(source);
    // Parti vers 7 puis revenu à 5, le 7 arrivé quand même entre-temps.
    const [away, back] = [rekey("7"), rekey("5")];
    away(true);
    back(true);
    expect([2, 5, 7].map((n) => essai.holder({ n }) === source)).toEqual([
      false,
      true,
      false,
    ]);
  });

  it("fermée pendant un zap : les deux demandes sont libres, et le zap tardif ne reprend rien", async () => {
    const { b, essai, rekey, source } = await zapping();
    const done = rekey("5");
    await source.close();
    done(true);
    rekey("7")(true);
    for (const n of [2, 5, 7]) void code(essai.open({ n }));
    expect(b.asked).toHaveLength(5);
  });

  it("une source qui refuse d'être suivie rend sa place", async () => {
    const b = bench();
    const s = createSources(host, {
      essai: {
        ...b.driver,
        open: async (ask: IAsk, h: ISourceHost): Promise<IConsoleSource> => {
          const p = b.driver.open(ask, h);
          b.asked.at(-1)?.yes();
          const source = await p;
          vi.spyOn(source, "onChange").mockImplementation(() => {
            throw new Error("sourde");
          });
          return source;
        },
      },
    });
    expect(await code(s.types.essai.open({ n: 1 }))).toBe("failed");
    expect(b.counts()).toEqual({ taken: 0, listeners: 0, closes: 1 });
    expect(s.list).toHaveLength(0);
  });

  it("un écouteur qui lève n'arrête ni l'ouverture, ni la fermeture, ni les autres", async () => {
    const thrown: unknown[] = [];
    const later = vi
      .spyOn(globalThis, "queueMicrotask")
      .mockImplementation((run) => {
        try {
          run();
        } catch (e) {
          thrown.push(e);
        }
      });
    try {
      const b = bench();
      const s = createSources(host, { essai: b.driver });
      const other = vi.fn();
      s.onChange(() => {
        throw new Error("écran cassé");
      });
      s.onChange(other);
      const p = s.types.essai.open({ n: 1 });
      b.asked[0]?.yes();
      await (await p).close();
      expect(other).toHaveBeenCalledTimes(3);
      expect(thrown).toHaveLength(3);
      expect(b.counts()).toEqual({ taken: 0, listeners: 0, closes: 1 });
    } finally {
      later.mockRestore();
    }
  });

  it("un écouteur qui ferme la source dès qu'elle arrive : tout est rendu", async () => {
    const b = bench();
    const s = createSources(host, { essai: b.driver });
    s.onChange(() => {
      void s.list[0]?.close();
    });
    const p = s.types.essai.open({ n: 1 });
    b.asked[0]?.yes();
    await p;
    await s.close();
    expect(b.counts()).toEqual({ taken: 0, listeners: 0, closes: 1 });
    expect(s.list).toHaveLength(0);
  });

  it("annuler APRÈS l'arrivée ne touche pas la source vivante", async () => {
    const b = bench();
    const s = createSources(host, { essai: b.driver });
    const stop = new AbortController();
    const p = s.types.essai.open({ n: 1 }, stop.signal);
    const cancel = s.opening[0]?.cancel;
    expect(s.opening[0]?.id).toBe("essai:1");
    b.asked[0]?.yes();
    await p;
    cancel?.();
    stop.abort();
    expect(b.asked[0]?.host.signal.aborted).toBe(false);
    expect(s.list).toHaveLength(1);
  });

  it("un appel que le navigateur n'annule pas : la demande échoue tout de suite, ce qui arrive ensuite est rendu", async () => {
    const undone = vi.fn();
    let arrive: (v: string) => void = () => undefined;
    const prompt = new Promise<string>((r) => {
      arrive = r;
    });
    const s = createSources(host, {
      micro: {
        ...bench().driver,
        open: async (_ask: IAsk, h: ISourceHost): Promise<IConsoleSource> => {
          await settleOnAbort(prompt, h.signal, undone);
          throw new Error("jamais ici");
        },
      },
    });
    const p = code(s.types.micro.open({ n: 1 }));
    // L'invite de permission reste ouverte : le registre se ferme quand même.
    await s.close();
    expect(await p).toBe("aborted");
    expect(undone).not.toHaveBeenCalled();
    arrive("flux");
    await vi.waitFor(() => {
      expect(undone).toHaveBeenCalledExactlyOnceWith("flux");
    });
  });

  it("les refus du navigateur prennent leur code ; une panne du matériel n'est pas une annulation", async () => {
    const b = bench();
    const { essai } = createSources(host, { essai: b.driver }).types;
    const names = [
      ["NotAllowedError", "denied"],
      ["NotFoundError", "missing"],
      ["NotSupportedError", "unsupported"],
      ["AbortError", "failed"],
    ] as const;
    for (const [name, fault] of names) {
      const p = code(essai.open({ n: 1 }));
      b.asked.at(-1)?.no(new DOMException("refusé", name));
      expect(await p).toBe(fault);
    }
  });

  it("un pilote fautif est refusé : autre `type`, même objet deux fois, `keyOf` qui lève, `room` négatif", async () => {
    const b = bench(null, false);
    let same: IConsoleSource | null = null;
    const driver = (over: Partial<ISourceDriver<IAsk, IConsoleSource>>) => ({
      ...b.driver,
      ...over,
    });
    const s = createSources(host, {
      menteur: driver({
        open: (_ask, h) => {
          const p = b.driver.open(_ask, { ...h, type: "autre" });
          b.asked.at(-1)?.yes();
          return p;
        },
      }),
      double: driver({
        open: async (_ask, h) => {
          if (same !== null) return same;
          const p = b.driver.open(_ask, h);
          b.asked.at(-1)?.yes();
          return (same = await p);
        },
      }),
      sansCle: driver({
        keyOf: () => {
          throw new Error("clé");
        },
      }),
      negatif: driver({ room: () => -1 }),
    });
    const ask = { n: 1 };
    expect(await code(s.types.menteur.open(ask))).toBe("failed");
    expect(await code(s.types.sansCle.open(ask))).toBe("failed");
    expect(await code(s.types.negatif.open(ask))).toBe("limit");
    const source = await s.types.double.open(ask);
    expect(await code(s.types.double.open(ask))).toBe("failed");
    // La première, elle, vit toujours.
    expect(s.list).toEqual([source]);
    expect(source.state.phase).toBe("ready");
  });

  it("une source dont `close` LÈVE n'empêche pas de fermer les autres", async () => {
    const b = bench();
    const s = createSources(host, { essai: b.driver });
    const p = [s.types.essai.open({ n: 1 }), s.types.essai.open({ n: 2 })];
    for (const a of b.asked) a.yes();
    const [one, two] = await Promise.all(p);
    if (one === undefined || two === undefined) throw new Error("pas ouvertes");
    vi.spyOn(one, "close").mockImplementation(() => {
      throw new Error("cassée");
    });
    await s.close();
    expect(two.state.phase).toBe("closed");
    await s.close();
  });

  it("compte qui se sert d'une source, sans jamais la fermer", async () => {
    const b = bench();
    const s = createSources(host, { essai: b.driver });
    const p = s.types.essai.open({ n: 1 });
    b.asked[0]?.yes();
    const source = await p;
    const strip = s.hold(source, "tranche 1");
    const screen = s.hold(source, "écran TV");
    expect(s.holders(source)).toEqual(["tranche 1", "écran TV"]);
    strip();
    strip();
    expect(s.holders(source)).toEqual(["écran TV"]);
    screen();
    expect(s.holders(source)).toEqual([]);
    expect(source.state.phase).toBe("ready");
  });

  it("200 cycles, annulations comprises : aucune place, aucun écouteur ne reste", async () => {
    const b = bench(1);
    const s = createSources(host, { essai: b.driver });
    const stop = new AbortController();
    const added = vi.spyOn(stop.signal, "addEventListener");
    const removed = vi.spyOn(stop.signal, "removeEventListener");
    for (let i = 0; i < 200; i++) {
      const p = s.types.essai.open({ n: 1 }, stop.signal);
      const last = b.asked.at(-1);
      if (i % 3 === 0) s.opening[0]?.cancel();
      last?.yes();
      if (i % 3 === 0) expect(await code(p)).toBe("aborted");
      else await (await p).close();
    }
    expect(b.counts()).toEqual({ taken: 0, listeners: 0, closes: 200 });
    expect(s.list).toHaveLength(0);
    expect(s.opening).toHaveLength(0);
    expect(removed).toHaveBeenCalledTimes(added.mock.calls.length);
  });
});

// ── Les types : ce fichier ne compile que s'ils tiennent (`npm run typecheck`) ──

type Fits<A, B> = [A] extends [B] ? true : false;

interface IRadio extends IConsoleSource {
  readonly sound: SourceTracks;
  readonly image: null;
  readonly transport: null;
}
interface IClip extends IConsoleSource, ITunable<{ readonly loop: boolean }> {
  readonly transport: SourceTransport;
}
interface IStation
  extends IConsoleSource, IReloadable<{ readonly service: number }> {
  readonly transport: null;
}

/** Jamais appelée : seuls ses types comptent. */
const usage = async (
  radio: ISourceDriver<{ readonly url: string }, IRadio>,
  clip: ISourceDriver<File, IClip>,
  tv: ISourceDriver<{ readonly service: number }, IStation>,
  flip: boolean,
): Promise<void> => {
  const s = createSources(host, { radio, clip, tv });
  const r = await s.types.radio.open({ url: "x" });
  expectTypeOf(r.image).toEqualTypeOf<null>();
  const t = await s.types.tv.open({ service: 2 });
  await t.load({ service: 3 });
  // Un type tiré au sort : la demande d'un seul des deux ne suffit pas.
  const either = s.types[flip ? "radio" : "tv"];
  const alone: Fits<
    typeof either.open,
    (ask: { readonly url: string }) => unknown
  > = false;
  expect(alone).toBe(false);
  for (const one of s.list) {
    if (one.type === "tv") await one.load({ service: 4 });
    else if (one.type === "clip") {
      one.transport.play();
      await one.tune({ loop: true });
    } else expectTypeOf(one.transport).toEqualTypeOf<null>();
  }
};

describe("types des sources", () => {
  it("refusent l'impossible à la compilation", () => {
    expect(usage).toBeTypeOf("function");
    const refused: readonly [
      // Une source vue de la console ne se règle pas.
      Fits<"tune" | "load", keyof IConsoleSource>,
      // Des réglages plus étroits ne passent pas pour de plus larges.
      Fits<
        ITunable<{ readonly q: "hd" }>,
        ITunable<{ readonly q: "hd" | "sd" }>
      >,
      // « Limite atteinte » n'est pas une perte ; une liste de pistes n'est jamais vide.
      Fits<{ readonly phase: "lost"; readonly loss: "limit" }, SourceState>,
      Fits<readonly [], SourceTracks>,
    ] = [false, false, false, false];
    expect(refused).not.toContain(true);
  });
});
