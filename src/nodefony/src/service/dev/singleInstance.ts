/**
 * Le verrou d'instance unique du superviseur de développement, par projet
 * (`SingleInstanceLock`) : au démarrage, balayer les process dev résiduels de
 * CE projet, refuser de démarrer sur un runtime d'un autre mode, épargner les
 * autres projets, puis poser le pidfile ; à l'arrêt, le retirer s'il est
 * encore à nous.
 *
 * Seul à lire et écrire le pidfile. Le superviseur (`DevSupervisor.ts`) le
 * détient et l'appelle APRÈS avoir pris le terminal : le refus fatal
 * (`process.exit`) restaure ainsi l'écran par le gardien de sortie.
 */
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { SysExit } from "../../cli/sysexits";
import {
  devSupervisorPidFile,
  discoverDevProcesses,
  findRuntimeConflict,
  formatForeignRuntimes,
  identifyProcess,
  isPidAlive,
  probePorts,
  readCwdsOf,
  signalProcessGroup,
  splitByProject,
  terminateDevProcesses,
} from "./devProcess";
import type { ServerPortWatch } from "./serverPorts";

/** Ce que le verrou demande au superviseur : sa sortie, et rien d'autre. */
export interface ISingleInstanceHost {
  /** Une ligne `[dev]` du superviseur. */
  readonly log: (msg: string, color: "red" | "yellow") => void;
  /** Un texte brut sur la sortie du superviseur. */
  readonly write: (chunk: string) => void;
}

/** Le verrou d'instance unique d'un projet : le pidfile et le balayage qui le précède. */
export class SingleInstanceLock {
  readonly #cwd: string;
  readonly #portWatch: ServerPortWatch;
  readonly #log: ISingleInstanceHost["log"];
  readonly #write: ISingleInstanceHost["write"];

  /** Fichier verrou single-instance (PID du superviseur courant). */
  readonly #pidFile: string;

  /**
   * @param cwd - racine du projet (le verrou et le balayage sont par projet).
   * @param portWatch - les ports du superviseur, lus et marqués par le balayage.
   * @param host - la sortie du superviseur.
   */
  constructor(
    cwd: string,
    portWatch: ServerPortWatch,
    host: ISingleInstanceHost,
  ) {
    this.#cwd = cwd;
    this.#pidFile = devSupervisorPidFile(cwd);
    this.#portWatch = portWatch;
    this.#log = host.log;
    this.#write = host.write;
  }

  /**
   * Garde **single-instance** : empêche l'empilement de superviseurs.
   *
   * Le superviseur est de type CONSOLE — il ne bind **aucun** port serveur, donc
   * rien (pas d'`EADDRINUSE`) n'empêche d'en lancer plusieurs. Lancé `detached`,
   * il survit à la fermeture du terminal. Sans ce verrou, chaque
   * `nodefony development` ajoutait un superviseur orphelin de plus, et **tous**
   * rebuildaient (turbo + rolldown) au moindre changement → machine saturée.
   *
   * Deux gardes complémentaires :
   *
   * 1. **Balayage `ps` (vérité terrain)** : single-instance ⇒ au démarrage AUCUN autre
   *    process dev ne doit subsister (notre enfant n'est pas encore spawné). On découvre
   *    et on tue tout résiduel — superviseur empilé MAIS aussi **orphelins** (serveur/Vite
   *    sans superviseur parent, laissés par un `kill -9` brutal que le pidfile périmé ne
   *    référence plus → cause de l'empilement). `discoverDevProcesses` s'auto-exclut, on
   *    ne se tue donc pas (notre `process.title` est déjà posé).
   * 2. **Fallback pidfile** : si `ps` est indisponible (Windows, sandbox) le balayage rend
   *    une liste vide → on retombe sur la garde historique par PID lu dans le pidfile.
   *
   * Puis on écrit notre propre PID.
   */
  async claim(): Promise<void> {
    // 1. Vérité terrain (`ps`) : séparer les RÉSIDUELS DEV (jetables → kill auto) d'un
    //    runtime d'un AUTRE mode (prod/cluster) occupant les mêmes ports.
    try {
      const all = discoverDevProcesses(); // s'auto-exclut (notre pid)

      // MULTI-PROJET : plusieurs apps Nodefony sur le même poste = normal. Le
      // balayage `ps` est GLOBAL — sans scoping par cwd, l'app 2 « nettoyait »
      // le runtime de l'app 1 (destructeur). Règle : on ne touche JAMAIS un
      // process d'un autre dossier ; seule la collision de PORTS le concerne.
      // UN relevé des répertoires courants pour les trois rattachements qui suivent.
      const getCwd = readCwdsOf(all);
      const conflict = findRuntimeConflict(all, "dev");
      const conflictHere = splitByProject(conflict, this.#cwd, getCwd);
      const devHere = splitByProject(
        all.filter((p) => p.mode === "dev"),
        this.#cwd,
        getCwd,
      );

      // 1a. Conflit cross-mode de CE projet → REFUS fail-loud. On ne tue JAMAIS
      //     un prod/cluster automatiquement (il est intentionnel — bench, démo).
      const first = conflictHere.mine[0];
      if (first !== undefined) {
        const otherMode = first.mode === "cluster" ? "cluster" : "production";
        const pids = conflictHere.mine.map((p) => p.pid).join(", ");
        this.#log(
          `⛔ un runtime Nodefony ${otherMode} de CE projet tourne déjà (pid ${pids}) ` +
            `sur les ports ${this.#portWatch.ports.join("/")} — le mode dev ne peut pas démarrer par-dessus`,
          "red",
        );
        this.#log("arrête-le d'abord : `nodefony stop`", "red");
        process.exit(SysExit.UNAVAILABLE);
      }
      // 1a-bis. Runtime d'un AUTRE projet : non touché. S'il tient NOS ports, on
      //     refuse en NOMMANT l'occupant (le dev sait immédiatement quoi faire :
      //     l'arrêter depuis SON dossier, ou changer les ports de cette app) —
      //     jamais d'attente muette ni de kill trans-projet.
      const others = [...conflictHere.foreign, ...devHere.foreign];
      if (others.length > 0) {
        const busy = await probePorts(this.#portWatch.ports);
        const taken = busy.filter((p) => p.listening).map((p) => p.port);
        const who = others
          .map((p) => `pid ${p.pid} (${p.cwd ?? "dossier inconnu"})`)
          .join(", ");
        if (taken.length > 0) {
          // Un AUTRE projet tient nos ports. Ce n'était un refus que tant que le
          // port était une fatalité : l'enfant sait maintenant glisser sur le
          // premier port libre (`servers.portPolicy: "auto"`, défaut en dev) et
          // publie ce qu'il a pris. On informe donc, on ne barre plus la route.
          // (En `portPolicy: "strict"`, c'est l'enfant qui refusera — bruyamment,
          // au bind : le seul endroit qui SAIT vraiment.)
          for (const p of taken) this.#portWatch.markForeign(p);
          this.#log(
            `ports ${taken.join(", ")} occupés par un AUTRE projet Nodefony ` +
              `(${who}) — non touchés ; cette app prendra les premiers ports libres`,
            "yellow",
          );
          for (const line of formatForeignRuntimes(others)) {
            this.#write(`${line}\n`);
          }
          this.#log(
            "figer les ports de CETTE app : nodefony.config.ts servers.*.port · " +
              'échouer plutôt que glisser : servers.portPolicy = "strict"',
            "yellow",
          );
        } else {
          this.#log(
            `${others.length} runtime(s) Nodefony d'un autre projet détecté(s) (${who}) — non touchés`,
            "yellow",
          );
        }
      }

      // 1b. Résiduels DEV de CE projet (empilés OU orphelins) → nettoyage auto.
      const stale = devHere.mine;
      if (stale.length > 0) {
        this.#log(
          `${stale.length} process dev résiduel(s) de ce projet — nettoyage avant démarrage`,
          "yellow",
        );
        const survivors = await terminateDevProcesses(stale, {
          termWaitMs: 1500,
        });
        if (survivors.length > 0)
          this.#log(
            `⚠ ${survivors.length} process résiduel(s) survivent (pid ${survivors.join(", ")}) — ` +
              "lance `nodefony stop` si le démarrage échoue",
            "red",
          );
      }
    } catch {
      /* best-effort : le fallback pidfile + l'attente des ports prennent le relais */
    }

    // 2. Fallback pidfile (ps indisponible → liste vide ci-dessus).
    try {
      if (existsSync(this.#pidFile)) {
        const prev = Number.parseInt(
          readFileSync(this.#pidFile, "utf8").trim(),
          10,
        );
        if (Number.isInteger(prev) && prev > 0 && prev !== process.pid) {
          if (this.#isNodefonySupervisor(prev)) {
            this.#log(
              `superviseur précédent encore actif (pid ${prev}) — arrêt avant démarrage`,
              "yellow",
            );
            await this.#killSupervisor(prev);
          } else if (isPidAlive(prev)) {
            // Vivant, mais rien ne le rattache à Nodefony : on ÉPARGNE (même
            // doctrine que `scopeAllToNodefonyProjects`) et on le dit, sinon le
            // superviseur d'à côté continue de rebuilder sans que personne
            // comprenne pourquoi la machine chauffe.
            this.#log(
              `pid ${prev} du pidfile encore vivant mais non confirmé Nodefony — épargné ; ` +
                "s'il s'agit d'un superviseur résiduel : `nodefony stop`",
              "yellow",
            );
          }
        }
      }
    } catch {
      /* pidfile illisible / périmé → on l'écrase */
    }
    try {
      mkdirSync(path.dirname(this.#pidFile), { recursive: true });
      writeFileSync(this.#pidFile, String(process.pid), "utf8");
    } catch {
      /* best-effort : pas de verrou possible, on démarre quand même */
    }
  }

  /**
   * `true` si `pid` est vivant ET qu'on a la PREUVE qu'il s'agit d'un superviseur
   * Nodefony — sinon on n'y touche pas.
   *
   * Ce prédicat autorise un `kill`, il doit donc se taire quand il ne sait pas. Il
   * répondait `true` sur toute absence d'observation (Windows, `ps` introuvable),
   * c'est-à-dire qu'il tuait un PID **recyclé** par un process tiers dès que le
   * moyen de regarder manquait — alors que `scopeAllToNodefonyProjects` épargne, à
   * dix fichiers d'ici, tout process dont l'appartenance n'est pas prouvée. Deux
   * doctrines opposées pour la même question ; celle qui épargne l'emporte.
   *
   * Trois faits concordants sont exigés, et le troisième existe partout
   * ({@link identifyProcess}) :
   *
   * 1. le pidfile qui nomme ce PID vit dans **ce** projet (acquis par construction) ;
   * 2. le process est vivant ;
   * 3. l'observation le rattache à Nodefony — la ligne de commande porte le titre
   *    (POSIX), ou l'image est un runtime Node (Windows, où `tasklist` ne donne pas
   *    mieux : plus faible seule, décisive corroborée par (1)).
   *
   * Sans observation possible, le superviseur résiduel survit — c'est le prix, et il
   * est ANNONCÉ par l'appelant, avec la commande qui le règle.
   */
  #isNodefonySupervisor(pid: number): boolean {
    try {
      process.kill(pid, 0); // throw si le process n'existe plus
    } catch {
      return false;
    }
    const { observed, command } = identifyProcess(pid);
    if (!observed || command === null) return false; // rien vu → on ne tue pas
    const c = command.toLowerCase();
    return (
      c.includes("nodefony") ||
      (process.platform === "win32" && c.startsWith("node"))
    );
  }

  /**
   * Tue le superviseur précédent et **son arbre** (enfant serveur + Vite) : SIGTERM
   * (arrêt propre là où il existe), puis SIGKILL si toujours vivant après 1,5 s.
   */
  async #killSupervisor(pid: number): Promise<void> {
    // Un seul « tuer un arbre de process dev » dans le dépôt : `signalProcessGroup`
    // (groupe POSIX / `taskkill /T` Windows). La copie locale qui vivait ici ne
    // connaissait que les groupes POSIX — sous Windows elle laissait tout l'arbre.
    signalProcessGroup(pid, "SIGTERM");
    const deadline = Date.now() + 1500;
    while (Date.now() < deadline) {
      await delay(100);
      try {
        process.kill(pid, 0);
      } catch {
        return; // mort proprement
      }
    }
    signalProcessGroup(pid, "SIGKILL");
    await delay(200);
  }

  /** Supprime le pidfile s'il nous appartient encore (idempotent, best-effort). */
  release(): void {
    try {
      if (
        existsSync(this.#pidFile) &&
        readFileSync(this.#pidFile, "utf8").trim() === String(process.pid)
      ) {
        rmSync(this.#pidFile, { force: true });
      }
    } catch {
      /* best-effort */
    }
  }
}
