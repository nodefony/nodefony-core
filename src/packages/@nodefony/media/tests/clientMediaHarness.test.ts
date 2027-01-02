/**
 * Le harnais des bancs Chrome (ADR `0034-media-contrat.md`, D25, décision de
 * l'auteur du 2026-12-22) : un Chrome muet au lancement n'est relancé que si
 * la machine est SATURÉE, et la relance est toujours écrite dans la ligne de
 * résumé du banc ; machine libre, le banc échoue. Aucun Chrome n'est lancé
 * ici : le lancement et le témoin de charge sont remplacés.
 */
import { globSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ChromeMuteError, launchChrome } from "./headlessChrome";
import type { IHeadlessChrome, ILaunchDeps } from "./headlessChrome";
import { STARVED_SHARE, nodeClock, nodeLoad } from "./machineClock";
import { benchSummary } from "./machineWitness";

type Launched = Omit<IHeadlessChrome, "launch">;

const fakeChrome = (): Launched => ({
  product: "HeadlessChrome/test",
  targetId: "t",
  evaluate: () => Promise.reject(new Error("factice")),
  screenshot: () => Promise.resolve(""),
  cdp: () => Promise.resolve({}),
  close: () => Promise.resolve(),
});

/** `mute` lancements muets, puis un Chrome ; `share` : la part refusée pendant chaque attente. */
function deps(mute: number, share: number): ILaunchDeps & { calls: number } {
  const d = {
    calls: 0,
    once: (): Promise<Launched> => {
      d.calls++;
      return d.calls <= mute
        ? Promise.reject(new ChromeMuteError(new Error("sans réponse"), ""))
        : Promise.resolve(fakeChrome());
    },
    witness: () => () => nodeLoad(share * 80_000, 80_000),
  };
  return d;
}

describe("harnais — la relance de Chrome au lancement", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("Chrome répond du premier coup : un lancement, rien à écrire", async () => {
    const d = deps(0, 0);
    const chrome = await launchChrome("chrome", [], d);
    expect(d.calls).toBe(1);
    expect(chrome.launch).toEqual({ attempts: 1, relaunches: [], text: "" });
  });

  it("machine LIBRE : aucune relance, le lancement échoue et dit de chercher la cause", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const d = deps(1, 0.02);
    await expect(launchChrome("chrome", [], d)).rejects.toThrow(
      /machine libre.*pas de relance sur une machine libre, chercher la cause/u,
    );
    expect(d.calls).toBe(1);
    expect(warn).not.toHaveBeenCalled();
  });

  it("machine SATURÉE : relancé, dit à l'instant, et gardé pour le résumé du banc", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const d = deps(2, 0.5);
    const chrome = await launchChrome("chrome", [], d);
    expect(d.calls).toBe(3);
    expect(chrome.launch.attempts).toBe(3);
    expect(chrome.launch.relaunches).toHaveLength(2);
    expect(chrome.launch.text).toMatch(
      /^Chrome RELANCÉ 2 fois au lancement \(essai 1\/3 muet, machine SATURÉE/u,
    );
    expect(warn).toHaveBeenCalledTimes(2);
    expect(String(warn.mock.calls[0]?.[0])).toContain("machine SATURÉE");
  });

  it("machine SATURÉE : trois lancements au plus, puis l'échec", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const d = deps(9, 0.5);
    await expect(launchChrome("chrome", [], d)).rejects.toThrow(
      /en 3 lancements/u,
    );
    expect(d.calls).toBe(3);
  });

  it("une autre erreur qu'un Chrome muet n'est jamais relancée", async () => {
    let calls = 0;
    await expect(
      launchChrome("chrome", [], {
        once: () => {
          calls++;
          return Promise.reject(new Error("CDP : refus"));
        },
        witness: () => () => nodeLoad(80_000, 80_000),
      }),
    ).rejects.toThrow("CDP : refus");
    expect(calls).toBe(1);
  });

  it("le seuil est celui du témoin de charge : au-delà de 10 % du temps refusé", () => {
    expect(STARVED_SHARE).toBe(0.1);
    expect(nodeLoad(1000, 10_000).starved).toBe(false);
    expect(nodeLoad(1001, 10_000).starved).toBe(true);
    expect(nodeLoad(0, 0).starved).toBe(false);
    expect(nodeLoad(500, 10_000).text).toBe(
      "machine libre (temps refusé au test : 5 % sur 10000 ms)",
    );
  });

  it("l'horloge témoin rend son minuteur", () => {
    const set = vi.spyOn(globalThis, "setInterval");
    const clear = vi.spyOn(globalThis, "clearInterval");
    const clock = nodeClock();
    expect(clock.load().starved).toBe(false);
    clock.stop();
    expect(set).toHaveBeenCalledTimes(1);
    expect(clear).toHaveBeenCalledWith(set.mock.results[0]?.value);
  });
});

describe("harnais — la ligne de résumé d'un banc", () => {
  const launch =
    "Chrome RELANCÉ 1 fois au lancement (essai 1/3 muet, machine SATURÉE)";

  it("une relance y est toujours écrite, même sans critère de temps réel", () => {
    const s = benchSummary("banc", { judged: 0, skipped: 0 }, launch);
    expect(s?.warn).toBe(true);
    expect(s?.text).toContain("banc : aucun critère de temps réel.");
    expect(s?.text).toContain(launch);
  });

  it("elle suit les critères jugés et les critères non jugés", () => {
    expect(
      benchSummary("banc", { judged: 4, skipped: 0 }, launch)?.text,
    ).toContain(launch);
    expect(
      benchSummary("banc", { judged: 1, skipped: 2 }, launch)?.text,
    ).toContain(launch);
    expect(
      benchSummary("banc", { judged: 0, skipped: 2 }, launch)?.text,
    ).toContain(launch);
  });

  it("sans relance : la ligne d'avant, ou rien", () => {
    expect(benchSummary("banc", { judged: 0, skipped: 0 }, "")).toBeNull();
    expect(benchSummary("banc", { judged: 3, skipped: 0 }, "")).toEqual({
      warn: false,
      text: "banc : 3 critères de temps réel jugés, machine libre.",
    });
  });
});

describe("harnais — un geste pendant un rendu sous Node passe par renderScene (#1488)", () => {
  /** Un `suspend()` direct est parfois refusé par le paquet : le geste ne se joue pas. */
  const direct = (code: string): boolean =>
    /^(?:import|\}) .*from "node-web-audio-api"/m.test(code) &&
    code.replaceAll(/`[^`]*`/g, "``").includes(".suspend(");

  it("aucun test n'appelle suspend() lui-même", () => {
    const found = globSync("**/*.ts", { cwd: import.meta.dirname }).filter(
      (f) => direct(readFileSync(join(import.meta.dirname, f), "utf8")),
    );
    expect(found).toEqual([]);
  });

  it("le contrôle mord sur un appel direct", () => {
    const head = 'import { OfflineAudioContext } from "node-web-audio-api";\n';
    expect(direct(head + "void ctx.suspend(0.3).then(act);")).toBe(true);
    expect(direct(head + "at(0.3, act);")).toBe(false);
  });
});

describe("harnais — les échantillons rendus sous Node sont copiés (#1461)", () => {
  /** Une lecture de `getChannelData()` faite sur un rendu : sa mémoire peut être déjà rendue. */
  const READ =
    /startRendering\(\)\)\s*\.getChannelData|const (\w+) = await \w+\.startRendering\(\)(?:(?!\n\}\n)[^])*?\b\1\.getChannelData\(/;
  const unsafe = (code: string): boolean =>
    /^(?:import|\}) .*from "node-web-audio-api"/m.test(code) &&
    // Le code d'une page Chrome, écrit dans un gabarit, n'est pas concerné.
    READ.test(code.replaceAll(/`[^`]*`/g, "``"));

  it("aucun test ne lit un rendu par getChannelData()", () => {
    const found = globSync("**/*.ts", { cwd: import.meta.dirname }).filter(
      (f) => unsafe(readFileSync(join(import.meta.dirname, f), "utf8")),
    );
    expect(found).toEqual([]);
  });

  it("le contrôle mord : les deux formes d'une lecture directe", () => {
    const head = 'import { OfflineAudioContext } from "node-web-audio-api";\n';
    expect(
      unsafe(head + "(await ctx.startRendering()).getChannelData(0);"),
    ).toBe(true);
    expect(
      unsafe(
        head +
          "const b = await ctx.startRendering();\nreturn b.getChannelData(0);",
      ),
    ).toBe(true);
    expect(unsafe(head + "buffer.getChannelData(0).set(tone);")).toBe(false);
  });
});
