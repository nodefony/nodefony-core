/**
 * Le verdict d'une sortie NON SOLLICITÉE du serveur de développement
 * (`service/dev/crashVerdict.ts`) : la ligne écrite, sa couleur, la reprise.
 *
 * Fonction pure : chaque branche s'éprouve sans lancer un process. Son
 * application par le superviseur réel — compteur de reprises, relance, plafond
 * — est éprouvée par `devSupervisorCrash.test.ts`.
 */
import { describe, expect, it, vi } from "vitest";
import { SysExit } from "../cli/sysexits";
import {
  crashVerdict,
  FAST_CRASH_MS,
  MAX_SPAWN_RETRIES,
  type ICrashVerdict,
} from "../service/dev/crashVerdict";

const NO_BOOT_ADVICE = "corrige puis sauvegarde (voir le diagnostic ci-dessus)";
const WAIT_FOR_CHANGE = "en attente d'un changement";
const GIVE_UP = "abandon ; corrige puis sauvegarde";

const noBoot = (why: string, code: number): ICrashVerdict => ({
  message: `le serveur ne démarre pas (${why}, code ${code}) — ${NO_BOOT_ADVICE}`,
  color: "red",
  retry: false,
});
const externalSignal = (signal: NodeJS.Signals): ICrashVerdict => ({
  message:
    `serveur tué par un signal EXTERNE (${signal}) — un autre process a pris ` +
    "les ports (autre lancement dev, kill de port ?). Sauvegarde un fichier " +
    "pour relancer ICI, ou arrête ce superviseur (Ctrl+C) si l'autre runtime " +
    "est légitime",
  color: "yellow",
  retry: false,
});
const stopped = (
  code: number | null,
  color: "red" | "yellow",
): ICrashVerdict => ({
  message: `serveur arrêté (code ${code}) — ${WAIT_FOR_CHANGE}`,
  color,
  retry: false,
});
const retried = (uptimeMs: number, attempt: number): ICrashVerdict => ({
  message: `crash rapide (${uptimeMs}ms) — retry ${attempt}/3`,
  color: "yellow",
  retry: true,
});
const gaveUp = (crashes: number): ICrashVerdict => ({
  message: `crash rapide ×${crashes} — ${GIVE_UP}`,
  color: "red",
  retry: false,
});

type Case = readonly [
  title: string,
  code: number | null,
  signal: NodeJS.Signals | null,
  uptimeMs: number,
  retries: number,
  expected: ICrashVerdict,
];

const LATE = FAST_CRASH_MS + 1;

function check(cases: readonly Case[]): void {
  for (const [title, code, signal, uptimeMs, retries, expected] of cases) {
    it(title, () => {
      expect(crashVerdict(code, signal, uptimeMs, retries)).to.deep.equal(
        expected,
      );
    });
  }
}

describe("crashVerdict — les seuils", () => {
  it("un crash est « rapide » jusqu'à 3 s de vie, et se reprend 3 fois au plus", () => {
    expect([FAST_CRASH_MS, MAX_SPAWN_RETRIES]).to.deep.equal([3000, 3]);
  });
});

describe("crashVerdict — boot raté : le serveur ne démarre pas, aucune reprise", () => {
  check([
    [
      "EX_CONFIG (78) : « configuration invalide », en rouge",
      SysExit.CONFIG,
      null,
      10,
      0,
      noBoot("configuration invalide", 78),
    ],
    [
      "EX_UNAVAILABLE (69) : « aucun serveur démarré », en rouge",
      SysExit.UNAVAILABLE,
      null,
      10,
      0,
      noBoot("aucun serveur démarré", 69),
    ],
    [
      "EX_CONFIG après une longue vie : même verdict, la durée n'y change rien",
      SysExit.CONFIG,
      null,
      60_000,
      0,
      noBoot("configuration invalide", 78),
    ],
    [
      "EX_UNAVAILABLE au plafond de reprises : même verdict, ni reprise ni abandon",
      SysExit.UNAVAILABLE,
      null,
      10,
      MAX_SPAWN_RETRIES,
      noBoot("aucun serveur démarré", 69),
    ],
    [
      "EX_CONFIG sous un signal qui n'est ni SIGTERM ni SIGKILL : toujours un boot raté",
      SysExit.CONFIG,
      "SIGINT",
      10,
      0,
      noBoot("configuration invalide", 78),
    ],
  ]);
});

describe("crashVerdict — signal externe : SIGTERM ou SIGKILL, en jaune, aucune reprise", () => {
  check([
    [
      "SIGTERM : le signal est nommé",
      null,
      "SIGTERM",
      10,
      0,
      externalSignal("SIGTERM"),
    ],
    [
      "SIGKILL : le signal est nommé",
      null,
      "SIGKILL",
      10,
      0,
      externalSignal("SIGKILL"),
    ],
    [
      "SIGKILL après une longue vie et des reprises : même verdict",
      null,
      "SIGKILL",
      60_000,
      2,
      externalSignal("SIGKILL"),
    ],
    [
      "le signal prime sur un code de boot raté",
      SysExit.CONFIG,
      "SIGTERM",
      10,
      0,
      externalSignal("SIGTERM"),
    ],
    [
      "le signal prime sur un code de crash",
      1,
      "SIGKILL",
      10,
      0,
      externalSignal("SIGKILL"),
    ],
  ]);
});

// #1273 — le serveur a CAPTÉ le signal (annoncé sur le canal) et il est sorti
// proprement : `signal` vaut null, le code est celui de son arrêt.
const announcedStop = (signal: NodeJS.Signals): ICrashVerdict => ({
  message:
    `serveur arrêté par un ${signal} venu d'un autre process — ` +
    "sauvegarde un fichier ou /restart pour le relancer, Ctrl+C pour quitter",
  color: "yellow",
  retry: false,
});

describe("crashVerdict — signal annoncé par le serveur : nommé, en jaune, aucune reprise", () => {
  const cases: readonly (readonly [
    string,
    number | null,
    NodeJS.Signals | null,
    number,
    NodeJS.Signals,
    ICrashVerdict,
  ])[] = [
    [
      "SIGTERM capté, sortie en 0",
      0,
      null,
      60_000,
      "SIGTERM",
      announcedStop("SIGTERM"),
    ],
    [
      "SIGHUP capté, sortie en 0",
      0,
      null,
      60_000,
      "SIGHUP",
      announcedStop("SIGHUP"),
    ],
    [
      "arrêt raté après le signal (code 1) : la cause reste le signal",
      1,
      null,
      10,
      "SIGTERM",
      announcedStop("SIGTERM"),
    ],
    [
      "code d'un boot raté : la cause reste le signal",
      SysExit.CONFIG,
      null,
      10,
      "SIGINT",
      announcedStop("SIGINT"),
    ],
    [
      "mort d'un signal APRÈS l'annonce (SIGKILL d'insistance) : le signal de mort prime",
      null,
      "SIGKILL",
      10,
      "SIGTERM",
      externalSignal("SIGKILL"),
    ],
  ];
  for (const [title, code, signal, uptimeMs, announced, expected] of cases) {
    it(title, () => {
      expect(crashVerdict(code, signal, uptimeMs, 0, announced)).to.deep.equal(
        expected,
      );
    });
  }

  it("sans annonce, une sortie en 0 reste « serveur arrêté (code 0) »", () => {
    expect(crashVerdict(0, null, 60_000, 0, null)).to.deep.equal(
      stopped(0, "yellow"),
    );
  });
});

describe("crashVerdict — serveur arrêté sans code d'erreur : en jaune, aucune reprise", () => {
  check([
    ["code 0 : sortie propre", 0, null, 10, 0, stopped(0, "yellow")],
    [
      "code 0 après une longue vie et des reprises : même verdict",
      0,
      null,
      60_000,
      2,
      stopped(0, "yellow"),
    ],
    [
      "ni code ni signal : « code null »",
      null,
      null,
      10,
      0,
      stopped(null, "yellow"),
    ],
    [
      "mort d'un signal qui n'est ni SIGTERM ni SIGKILL : « code null », le signal n'est pas nommé",
      null,
      "SIGINT",
      10,
      0,
      stopped(null, "yellow"),
    ],
  ]);
});

describe("crashVerdict — crash tardif : passé le seuil, en rouge, aucune reprise", () => {
  check([
    [
      "code 1, une milliseconde passé le seuil",
      1,
      null,
      LATE,
      0,
      stopped(1, "red"),
    ],
    [
      "le code de sortie est repris tel quel",
      SysExit.SOFTWARE,
      null,
      60_000,
      0,
      stopped(70, "red"),
    ],
    [
      "au plafond de reprises : « serveur arrêté », pas « abandon »",
      1,
      null,
      LATE,
      MAX_SPAWN_RETRIES,
      stopped(1, "red"),
    ],
  ]);
});

describe("crashVerdict — crash rapide : reprise sous le plafond, abandon au plafond", () => {
  check([
    ["première reprise : 1/3, en jaune", 1, null, 0, 0, retried(0, 1)],
    ["deuxième reprise : 2/3", 1, null, 250, 1, retried(250, 2)],
    [
      "troisième reprise : 3/3 — et le seuil lui-même est encore « rapide »",
      1,
      null,
      FAST_CRASH_MS,
      2,
      retried(3000, 3),
    ],
    ["tout code d'erreur se reprend", 2, null, 5, 0, retried(5, 1)],
    [
      "au plafond : abandon, en rouge, sans reprise",
      1,
      null,
      10,
      MAX_SPAWN_RETRIES,
      gaveUp(3),
    ],
    [
      "au-delà du plafond : abandon aussi, le compte reçu est dit tel quel",
      1,
      null,
      10,
      MAX_SPAWN_RETRIES + 1,
      gaveUp(4),
    ],
  ]);
});

// Le compteur appartient à l'appelant. Ce modèle le tient comme
// `ICrashVerdict.retry` le prescrit — une reprise de plus sur `true`, zéro sur
// `false` — pour dérouler des SUITES de sorties. Il éprouve le contrat que rend
// la fonction, PAS le superviseur : ses reprises et son plafond sont éprouvés
// par `devSupervisorCrash.test.ts`, qui dit aussi pourquoi sa remise à zéro
// n'est observable d'aucun banc.
type Exit = readonly [
  code: number | null,
  signal: NodeJS.Signals | null,
  uptimeMs: number,
];

function replay(exits: readonly Exit[]): string[] {
  let retries = 0;
  return exits.map(([code, signal, uptimeMs]) => {
    const verdict = crashVerdict(code, signal, uptimeMs, retries);
    retries = verdict.retry ? retries + 1 : 0;
    return verdict.message;
  });
}

describe("crashVerdict — le compteur de reprises, tenu par l'appelant", () => {
  const fast: Exit = [1, null, 10];

  it("quatre crashs rapides : 1/3, 2/3, 3/3, abandon — et le suivant repart à 1/3", () => {
    expect(replay([fast, fast, fast, fast, fast])).to.deep.equal([
      "crash rapide (10ms) — retry 1/3",
      "crash rapide (10ms) — retry 2/3",
      "crash rapide (10ms) — retry 3/3",
      `crash rapide ×3 — ${GIVE_UP}`,
      "crash rapide (10ms) — retry 1/3",
    ]);
  });

  const withoutRetry: readonly (readonly [string, Exit])[] = [
    ["un boot raté EX_CONFIG", [SysExit.CONFIG, null, 10]],
    ["un boot raté EX_UNAVAILABLE", [SysExit.UNAVAILABLE, null, 10]],
    ["un SIGTERM externe", [null, "SIGTERM", 10]],
    ["un SIGKILL externe", [null, "SIGKILL", 10]],
    ["une sortie propre", [0, null, 10]],
    ["un crash tardif", [1, null, LATE]],
  ];
  for (const [label, exit] of withoutRetry) {
    it(`après ${label}, le crash rapide suivant repart à 1/3`, () => {
      const messages = replay([fast, fast, exit, fast]);
      expect([messages[0], messages[1], messages[3]]).to.deep.equal([
        "crash rapide (10ms) — retry 1/3",
        "crash rapide (10ms) — retry 2/3",
        "crash rapide (10ms) — retry 1/3",
      ]);
    });
  }
});

describe("crashVerdict — fonction pure", () => {
  it("ne lit pas l'horloge : la durée de vie lui est donnée", () => {
    const now = vi.spyOn(Date, "now");
    try {
      crashVerdict(1, null, 10, 0);
      crashVerdict(1, null, LATE, 0);
      expect(now.mock.calls).to.have.length(0);
    } finally {
      now.mockRestore();
    }
  });

  it("mêmes entrées, même verdict — et toujours les trois mêmes champs, dans le même ordre", () => {
    const inputs: readonly Exit[] = [
      [SysExit.CONFIG, null, 10],
      [null, "SIGKILL", 10],
      [0, null, 10],
      [1, null, LATE],
      [1, null, 10],
    ];
    for (const [code, signal, uptimeMs] of inputs) {
      for (const retries of [0, MAX_SPAWN_RETRIES]) {
        const verdict = crashVerdict(code, signal, uptimeMs, retries);
        expect(crashVerdict(code, signal, uptimeMs, retries)).to.deep.equal(
          verdict,
        );
        expect(Object.keys(verdict)).to.deep.equal([
          "message",
          "color",
          "retry",
        ]);
      }
    }
  });
});
