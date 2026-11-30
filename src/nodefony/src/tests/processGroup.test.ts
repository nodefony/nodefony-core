/**
 * La sonde de GROUPE de processus (`isProcessGroupAlive`, `waitGroupDead`) :
 * le chef d'un groupe peut mourir pendant que ses descendants vivent — c'est
 * ce que l'arrêt du build doit attendre, pas la sortie du chef.
 */
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  isProcessGroupAlive,
  parseTaskkillTree,
  procGroupHasLiveMember,
  rememberKilledTree,
  waitGroupDead,
} from "../service/dev/devProcess";

const errno = (code: string): Error => Object.assign(new Error(code), { code });

describe("isProcessGroupAlive — sonde injectée", () => {
  it("POSIX : interroge le GROUPE (-pgid) ; ESRCH = mort, EPERM = vivant", () => {
    const asked: number[] = [];
    const alive = isProcessGroupAlive(42, {
      platform: "linux",
      probe: (pid) => {
        asked.push(pid);
      },
      liveMember: () => null,
    });
    expect(alive).to.equal(true);
    expect(asked).to.deep.equal([-42]);
    const throwing = (code: string) => (): void => {
      throw errno(code);
    };
    expect(
      isProcessGroupAlive(42, { platform: "linux", probe: throwing("ESRCH") }),
    ).to.equal(false);
    // EPERM = le groupe EXISTE, comme un succès : le même filtre des zombies
    // s'applique — injecté, sinon c'est le /proc du runner qu'on lit.
    const eperm = (liveMember: () => boolean | null) =>
      isProcessGroupAlive(42, {
        platform: "linux",
        probe: throwing("EPERM"),
        liveMember,
      });
    expect(eperm(() => null)).to.equal(true);
    expect(
      eperm(() => false),
      "EPERM, zombies seuls",
    ).to.equal(false);
  });

  it("une sonde qui lève autre chose qu'une erreur système : mort, sans lever", () => {
    expect(
      isProcessGroupAlive(42, {
        platform: "linux",
        probe: () => {
          // oxlint-disable-next-line typescript/only-throw-error -- le cas éprouvé : une valeur levée qui n'est PAS une Error
          throw null;
        },
      }),
    ).to.equal(false);
  });

  it("Windows : pas de groupes — le chef vivant suffit, sans sonder les descendants", () => {
    const asked: number[] = [];
    const alive = isProcessGroupAlive(42, {
      platform: "win32",
      probe: (pid) => {
        asked.push(pid);
      },
      treeMembers: () => [43, 44],
    });
    expect(alive).to.equal(true);
    expect(asked).to.deep.equal([42]);
  });

  it("Windows : chef mort, petit-enfant terminé par taskkill qui répond encore — VIVANT (#1001)", () => {
    // `TerminateProcess` est asynchrone : `taskkill /T /F` rend la main pendant
    // qu'un descendant meurt encore, et le chef part souvent le premier.
    const living = new Set([44]);
    const probe = (pid: number): void => {
      if (!living.has(pid)) throw errno("ESRCH");
    };
    const deps = {
      platform: "win32",
      probe,
      treeMembers: () => [43, 44],
    } as const;
    expect(isProcessGroupAlive(42, deps)).to.equal(true);
    living.delete(44);
    expect(isProcessGroupAlive(42, deps)).to.equal(false);
  });

  it("Windows : un arbre retenu par rememberKilledTree est celui que la sonde consulte", () => {
    // Racine fictive (morte), descendant = ce process (vivant) : l'entrée survit
    // à l'élagage, qui n'oublie que les arbres entièrement morts.
    const root = 2_147_483_000;
    rememberKilledTree(root, [process.pid]);
    const probe = (pid: number): void => {
      if (pid !== process.pid) throw errno("ESRCH");
    };
    expect(isProcessGroupAlive(root, { platform: "win32", probe })).to.equal(
      true,
    );
  });

  it("waitGroupDead rend false à l'échéance tant qu'un membre répond", async () => {
    expect(
      await waitGroupDead(42, 60, {
        platform: "linux",
        probe: () => {},
        liveMember: () => null,
      }),
    ).to.equal(false);
  });

  it("un groupe qui répond, mais ne garde que des zombies : mort, sans attendre la borne", async () => {
    const zombies = {
      platform: "linux",
      probe: () => {},
      liveMember: () => false,
    } as const;
    expect(isProcessGroupAlive(42, zombies)).to.equal(false);
    const t0 = Date.now();
    expect(await waitGroupDead(42, 2_000, zombies)).to.equal(true);
    expect(Date.now() - t0).to.be.below(1_000);
  });

  it("un membre vivant constaté, ou la capacité absente : vivant, comme la sonde le dit", () => {
    for (const liveMember of [() => true, () => null]) {
      expect(
        isProcessGroupAlive(42, {
          platform: "linux",
          probe: () => {},
          liveMember,
        }),
      ).to.equal(true);
    }
  });
});

describe("procGroupHasLiveMember — l'état lu dans /proc (faux /proc)", () => {
  /** Un faux `/proc` : une ligne `stat` par pid, au format du noyau. */
  function fakeProc(stats: Record<string, string>): string {
    const root = mkdtempSync(path.join(os.tmpdir(), "nf-fake-proc-"));
    for (const [name, line] of Object.entries(stats)) {
      mkdirSync(path.join(root, name));
      writeFileSync(path.join(root, name, "stat"), `${line} 0 -1 4194560\n`);
    }
    return root;
  }
  // `self` : NOUS, sous notre pid — sinon la capacité n'est pas constatée.
  const self = `${process.pid} (node) R 1 ${process.pid}`;

  it("le groupe ne garde que des zombies, ou des morts : aucun vivant", () => {
    const root = fakeProc({
      self,
      "14": "14 (node) Z 1 14",
      "21": "21 (node) Z 1 14",
      "23": "23 (sh) X 1 14",
      "30": "30 (node) S 1 99", // vivant, mais d'un AUTRE groupe
    });
    // Le chef vivant, mais d'un autre groupe (pid réutilisé) : il ne compte pas.
    const reused = fakeProc({ self, "14": "14 (node) S 1 99" });
    mkdirSync(path.join(root, "sys")); // pas un pid : ignoré
    try {
      expect(procGroupHasLiveMember(14, root)).to.equal(false);
      expect(procGroupHasLiveMember(14, reused)).to.equal(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
      rmSync(reused, { recursive: true, force: true });
    }
  });

  it("un membre vivant, même au nom piégé « ) », chef mort ou vivant : vivant", () => {
    const root = fakeProc({
      self,
      "14": "14 (node) Z 1 14",
      "22": "22 (a ) Z b)) S 14 14",
    });
    const alive = fakeProc({ self, "14": "14 (node) S 1 14" });
    try {
      expect(procGroupHasLiveMember(14, root)).to.equal(true);
      expect(procGroupHasLiveMember(14, alive)).to.equal(true);
    } finally {
      rmSync(root, { recursive: true, force: true });
      rmSync(alive, { recursive: true, force: true });
    }
  });

  it("un chef zombie dont des threads tournent encore : vivant", () => {
    const root = fakeProc({ self, "14": "14 (node) Z 1 14" });
    mkdirSync(path.join(root, "14", "task", "14"), { recursive: true });
    mkdirSync(path.join(root, "14", "task", "15"));
    try {
      expect(procGroupHasLiveMember(14, root)).to.equal(true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("pas de /proc lisible : la capacité manque, null — jamais un verdict deviné", () => {
    const root = fakeProc({ "14": "14 (node) Z 1 14" });
    try {
      expect(procGroupHasLiveMember(14, path.join(root, "absent"))).to.equal(
        null,
      );
      expect(procGroupHasLiveMember(14, root), "sans self/stat").to.equal(null);
      // Un /proc d'un autre espace de noms de PID : `self` n'y est pas NOUS.
      const foreign = fakeProc({
        self: "1 (node) R 0 1",
        "14": "14 (node) Z 1 14",
      });
      try {
        expect(
          procGroupHasLiveMember(14, foreign),
          "autre espace de noms",
        ).to.equal(null);
      } finally {
        rmSync(foreign, { recursive: true, force: true });
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("parseTaskkillTree — l'arbre que taskkill DIT avoir terminé", () => {
  it("suit la filiation depuis la racine, sans la racine ni l'appelant", () => {
    const out =
      "SUCCESS: The process with PID 30 (child process of PID 20) has been terminated.\r\n" +
      "SUCCESS: The process with PID 20 (child process of PID 10) has been terminated.\r\n" +
      "SUCCESS: The process with PID 10 (child process of PID 7) has been terminated.\r\n";
    expect(parseTaskkillTree(out, 10, 7)).to.deep.equal([20, 30]);
  });

  it("le texte traduit ne compte pas : seuls les deux nombres et leur ordre", () => {
    const out =
      "Opération réussie : le processus avec PID 21 (processus enfant de PID 10) a été arrêté.\r\n" +
      "Der Prozess mit PID 22 (untergeordneter Prozess von PID 21) wurde beendet.\r\n";
    expect(parseTaskkillTree(out, 10, 7)).to.deep.equal([21, 22]);
  });

  it("ignore ce qui n'est pas une ligne à deux nombres, et ce qui n'est pas de l'arbre", () => {
    const out =
      "\r\n" +
      "SUCCESS: The process with PID 99 (child process of PID 98) has been terminated.\r\n" +
      "ligne parasite 1 2 3\r\n" +
      "SUCCESS: The process with PID 21 (child process of PID 10) has been terminated.\r\n";
    expect(parseTaskkillTree(out, 10, 7)).to.deep.equal([21]);
    expect(parseTaskkillTree("", 10, 7)).to.deep.equal([]);
  });

  it("un ordre inversé par une langue ne fait jamais attendre l'appelant", () => {
    // (parent, enfant) au lieu de (enfant, parent) : la racine passe pour
    // l'enfant de… l'appelant, exclu d'office.
    expect(parseTaskkillTree("PID 7 PID 10\r\n", 10, 7)).to.deep.equal([]);
  });
});

describe.skipIf(process.platform === "win32")(
  "isProcessGroupAlive — groupe réel (POSIX)",
  () => {
    it("le chef mort, le groupe VIT encore ; tué en groupe, il meurt", async () => {
      // Le chef lance un petit-enfant puis attend : tuer le chef seul laisse
      // le petit-enfant dans le groupe — le cas de `npm exec` devant turbo.
      const leader = spawn("sh", ["-c", "sleep 30 & echo prêt; wait"], {
        detached: true,
        stdio: ["ignore", "pipe", "ignore"],
      });
      const pgid = leader.pid as number;
      // « prêt » n'arrive qu'une fois le petit-enfant lancé — pas un délai deviné.
      await new Promise((resolve) => leader.stdout?.once("data", resolve));
      const exited = new Promise((resolve) => leader.once("exit", resolve));
      process.kill(pgid, "SIGKILL"); // le chef seul
      await exited;
      expect(isProcessGroupAlive(pgid)).to.equal(true);
      process.kill(-pgid, "SIGKILL"); // tout le groupe
      // Budget LARGE, assertion intacte : sans /proc lisible (macOS), l'orphelin
      // tué reste zombie — donc membre du groupe — jusqu'à ce qu'init le récolte
      // (sous linux, un zombie ne compte plus : `procGroupHasLiveMember`), et sous une passe
      // parallèle chargée cette récolte a dépassé 2 s (rouge isolé vert 3/3).
      // Un membre vivant ne meurt jamais, quel que soit le délai : 10 s ne
      // masquent aucun défaut, ils cessent seulement de mesurer la machine.
      expect(await waitGroupDead(pgid, 10_000)).to.equal(true);
    }, 15_000);
  },
);
