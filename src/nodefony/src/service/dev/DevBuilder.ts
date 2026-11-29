/**
 * Les builds du superviseur de développement : le build de démarrage
 * (`ensureBuilt`), le rebuild ciblé d'un cycle (`build`), l'indicateur
 * d'étape qui les accompagne, et l'arrêt de l'arbre d'un build en cours.
 *
 * Seul propriétaire de leur état — build vivant, gestionnaire de paquets,
 * caches de résolution, verdict du démarrage à rejouer. Le terminal, la
 * sortie et l'arrêt restent au superviseur, qui les prête par
 * {@link IBuildHost}.
 */
import type { ChildProcess } from "node:child_process";
import { existsSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import type { PackageManagerName } from "../../Cli";
import {
  packageManagerExecArgs,
  resolvePackageManager,
} from "../../cli/packageManager";
import { isTerminal } from "../../runtime/isTerminal";
import { ANSI } from "./ansi";
import { failedTaskOutput, runCapturedCommand } from "./capturedCommand";
import {
  APP_DEV_BUILD_ARGS,
  directBuildPlan,
  isRootDistStale,
  PACKAGE_DECLARATIONS_ARGS,
  PACKAGE_DEV_BUILD_ARGS,
  planBinInvocation,
  readWorkspaceInfo,
  resolveLocalBin,
  type IWorkspaceInfo,
} from "./devBuildPlan";
import { missingWorkspaceDists, waitGroupDead } from "./devProcess";
import type { DevTerminal } from "./DevTerminal";
import {
  APP_MODULES_DIR,
  hasWatchedSourceNewerThan,
  planStandaloneRebuild,
} from "./devWatch";
import { ERASE_LINE } from "./statusLine";

/** Ce que les builds disent sur le terminal possédé : la phase et l'étape. */
export type IBuildTerminal = Pick<DevTerminal, "setActivity" | "setPhase">;

/** Ce que les builds demandent au superviseur. */
export interface IBuildHost {
  /** Le terminal possédé, ou `null` hors rendu humain — lu à chaque usage. */
  readonly terminal: () => IBuildTerminal | null;
  /** Écrire sur la sortie du superviseur. */
  readonly write: (text: string) => void;
  /** Une ligne `[dev]` colorée. */
  readonly log: (msg: string, color: keyof typeof ANSI) => void;
  /** Un arrêt est-il demandé ? Relu après chaque `await`. */
  readonly isStopping: () => boolean;
  /** Signaler l'ARBRE d'un process — l'implémentation unique du superviseur. */
  readonly signalGroup: (child: ChildProcess, signal: NodeJS.Signals) => void;
}

/** Frames braille du spinner de build (mêmes que le BootReporter enfant). */
const SPIN = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"] as const;

/**
 * Les builds du superviseur de développement : le build de démarrage, le
 * rebuild ciblé d'un cycle, l'indicateur d'étape et l'arrêt de l'arbre d'un
 * build en cours — seul propriétaire de leur état, composé par
 * `DevSupervisor` au travers d'{@link IBuildHost}.
 */
export class DevBuilder {
  /** Gestionnaire de paquets du projet, résolu au premier build. */
  #packageManager: PackageManagerName | null = null;
  /**
   * App STANDALONE (générée par `create app`) vs monorepo du framework — signal :
   * `turbo.json` (l'orchestrateur multi-workspace n'existe que dans le repo).
   * En standalone, TOUT passage turbo serait un échec bruyant hors sujet
   * (« Could not resolve workspace », vécu dans une app générée) : le seul
   * build est celui de l'app (`rolldown -c`, le même que `npm run build`).
   */
  readonly #standalone: boolean;
  /**
   * Problèmes du build INITIAL (verdict + tail de sortie), rejoués APRÈS le
   * boot de l'enfant : le splash ASCII + les logs de boot noient le verdict
   * émis AVANT le spawn — en scrollant, le dev ne le retrouvait plus (vécu).
   * `null` = build initial sain, rien à rejouer.
   */
  #bootBuildIssues: { verdict: string; tail: string[] } | null = null;
  // Spinner de la phase de build initial (`ensureBuilt`) — anime une ligne
  // unique sur stdout en TTY (sinon logs statiques). `null` = inactif.
  #spinTimer: ReturnType<typeof setInterval> | null = null;
  #spinFrame = 0;
  #spinLabel = "";
  /** Signaux d'arrêt branchés : le superviseur tue lui-même l'arbre du build. */
  #supervising = false;
  /** Le build en cours (turbo, rolldown), tant qu'il vit. */
  #buildChild: ChildProcess | null = null;
  /** Cache dossier → workspace qui le contient (`null` = app racine). */
  readonly #pkgCache = new Map<string, IWorkspaceInfo | null>();
  /** Binaires locaux résolus, par dossier d'exécution (`null` = introuvable). */
  #localBins: Map<string, string | null> | null = null;

  readonly #cwd: string;
  /** La sortie des lignes `[dev]` du superviseur : animée seulement si c'est un terminal. */
  readonly #out: { readonly isTTY?: boolean };
  readonly #host: IBuildHost;

  /**
   * @param cwd - racine du projet.
   * @param out - la sortie des lignes `[dev]` du superviseur.
   * @param host - ce que les builds demandent au superviseur.
   */
  constructor(
    cwd: string,
    out: { readonly isTTY?: boolean },
    host: IBuildHost,
  ) {
    this.#cwd = cwd;
    this.#out = out;
    this.#host = host;
    this.#standalone = !existsSync(path.resolve(this.#cwd, "turbo.json"));
  }

  get #terminal(): IBuildTerminal | null {
    return this.#host.terminal();
  }

  #isStopping(): boolean {
    return this.#host.isStopping();
  }

  #write(text: string): void {
    this.#host.write(text);
  }

  #log(msg: string, color: keyof typeof ANSI): void {
    this.#host.log(msg, color);
  }

  #signalGroup(c: ChildProcess, signal: NodeJS.Signals): void {
    this.#host.signalGroup(c, signal);
  }

  /**
   * Les signaux d'arrêt sont branchés : chaque build devient chef de son
   * groupe et retenu, pour que l'arrêt l'emporte (cf {@link DevBuilder.killBuild}).
   */
  supervise(): void {
    this.#supervising = true;
  }

  /** Le verdict du build de démarrage en échec, ou `undefined` s'il était sain. */
  get bootBuildVerdict(): string | undefined {
    return this.#bootBuildIssues?.verdict;
  }

  /** Arrêt forcé : SIGKILL à l'arbre du build en cours, sans l'attendre. */
  forceKill(): void {
    if (this.#buildChild !== null) {
      this.#signalGroup(this.#buildChild, "SIGKILL");
    }
  }

  // ── Spinner de build (TTY) ─────────────────────────────────────────────────

  /** Démarre le spinner `[dev] ⠋ <label>…` (TTY) ou une ligne statique (non-TTY). */
  #startSpin(label: string): void {
    this.#spinLabel = label;
    // La barre d'état dit la même étape que l'indicateur du journal.
    this.#terminal?.setActivity(label);
    if (!isTerminal(this.#out)) {
      this.#log(`⚙ ${label}…`, "yellow");
      return;
    }
    this.#renderSpin();
    this.#spinTimer = setInterval(() => this.#renderSpin(), 80);
    this.#spinTimer.unref();
  }

  /** Réécrit la ligne du spinner avec la frame suivante (TTY animé). */
  #renderSpin(): void {
    this.#spinFrame = (this.#spinFrame + 1) % SPIN.length;
    // `\r` + effacement de ligne, en UNE écriture : la ligne se réécrit,
    // l'historique n'en garde que la dernière image.
    this.#write(
      `${ERASE_LINE}${ANSI.dim}[dev]${ANSI.reset} ${ANSI.cyan}${SPIN[this.#spinFrame]}${ANSI.reset} ` +
        `${this.#spinLabel}${ANSI.dim}…${ANSI.reset}`,
    );
  }

  /** Efface le spinner sans rien laisser — l'étape a réussi, le verdict suit. */
  #clearSpin(): void {
    if (this.#spinTimer) {
      clearInterval(this.#spinTimer);
      this.#spinTimer = null;
    }
    if (isTerminal(this.#out)) this.#write(ERASE_LINE);
  }

  /** Fige le spinner sur `[dev] <mark> <msg>` (verdict de la phase de build). */
  #stopSpin(mark: string, msg: string, color: keyof typeof ANSI): void {
    if (this.#spinTimer) {
      clearInterval(this.#spinTimer);
      this.#spinTimer = null;
    }
    this.#write(
      `${isTerminal(this.#out) ? ERASE_LINE : ""}${ANSI.dim}[dev]${ANSI.reset} ${mark} ${ANSI[color]}${msg}${ANSI.reset}\n`,
    );
  }

  /**
   * {@link runCapturedCommand} dans le répertoire de l'application.
   *
   * Superviseur en marche : le build est chef de son groupe et retenu, pour
   * que l'arrêt l'emporte (`killBuild`) — en plein écran, Ctrl+C est une
   * touche, et un SIGTERM (second démarrage, `nodefony stop`) n'atteint que
   * le superviseur. Sans superviseur (`--no-watch`), le build reste dans le
   * groupe du terminal : c'est le Ctrl+C du terminal qui l'atteint.
   */
  #runCaptured(
    cmd: string,
    args: readonly string[],
    idleMs?: number,
    cwd: string = this.#cwd,
    turbo = false,
  ): Promise<{ ok: boolean; output: string }> {
    if (!this.#supervising) {
      return runCapturedCommand(cmd, args, cwd, idleMs, { turbo });
    }
    // L'étape suivante d'un build tué par l'arrêt ne part pas : lancée après
    // `killBuild`, personne ne la tuerait plus.
    if (this.#isStopping()) return Promise.resolve({ ok: false, output: "" });
    return runCapturedCommand(cmd, args, cwd, idleMs, {
      turbo,
      detached: true,
      onSpawn: (child) => {
        this.#buildChild = child;
        child.once("exit", () => {
          if (this.#buildChild === child) this.#buildChild = null;
        });
      },
    });
  }

  /**
   * Commande qui lance un BINAIRE du projet (`turbo`, `rolldown`) par son
   * gestionnaire de paquets, résolu une fois : `npx` n'existe pas chez bun,
   * et sous pnpm il irait chercher hors de l'arbre que le verrou décrit.
   */
  #binCommand(
    bin: string,
    args: readonly string[],
  ): [cmd: string, args: string[]] {
    this.#packageManager ??= resolvePackageManager({ dir: this.#cwd }).name;
    return [
      this.#packageManager,
      packageManagerExecArgs(this.#packageManager, bin, args),
    ];
  }

  /** {@link resolveLocalBin}, résolu une fois par dossier d'exécution. */
  #localBin(dir: string, pkg: string, bin: string): string | null {
    this.#localBins ??= new Map();
    const key = `${dir}\0${bin}`;
    let cli = this.#localBins.get(key);
    if (cli === undefined) {
      cli = resolveLocalBin(dir, pkg, bin);
      this.#localBins.set(key, cli);
    }
    return cli;
  }

  /**
   * {@link #runCaptured} sur un binaire du projet (cf {@link #binCommand}).
   *
   * @param cwd - dossier d'exécution : la racine de l'application par défaut,
   *   celui d'un module local pour bâtir ce module avec SA config.
   */
  #runBin(
    bin: string,
    args: readonly string[],
    idleMs?: number,
    cwd?: string,
  ): Promise<{ ok: boolean; output: string }> {
    // Par son fichier, sans le lanceur du gestionnaire (~0,5 à 0,9 s par
    // appel) : même résolution, même version. Introuvable → le lanceur.
    const plan = planBinInvocation(
      bin,
      args,
      (pkg, name) => this.#localBin(cwd ?? this.#cwd, pkg, name),
      process.env.CI,
    );
    if (plan.file !== null) {
      return this.#runCaptured(
        process.execPath,
        [plan.file, ...plan.args],
        idleMs,
        cwd,
        plan.turbo,
      );
    }
    return this.#runCaptured(
      ...this.#binCommand(bin, plan.args),
      idleMs,
      cwd,
      plan.turbo,
    );
  }

  /** Déverse la sortie d'un build qui a échoué (après avoir figé le spinner). */
  #dumpBuild(output: string): void {
    const txt = failedTaskOutput(output).trim();
    if (txt) this.#write(`${txt}\n`);
  }

  /** Mémorise le verdict + les dernières lignes utiles pour le rejeu post-boot. */
  #rememberBuildIssues(verdict: string, outputs: readonly string[]): void {
    const tail = outputs
      .join("\n")
      .split("\n")
      .map((l) => l.trimEnd())
      .filter((l) => l.trim().length > 0)
      .slice(-15);
    this.#bootBuildIssues = { verdict, tail };
  }

  /**
   * Rejoue le verdict de build APRÈS le boot (appelé par `DevSupervisor.#reportReady`) —
   * le splash ASCII et les logs de boot de l'enfant ont défilé depuis : sans ce
   * rappel, un build en échec au démarrage disparaissait dans le scroll.
   */
  replayBuildIssues(): void {
    if (!this.#bootBuildIssues) return;
    const { verdict, tail } = this.#bootBuildIssues;
    this.#bootBuildIssues = null;
    this.#log("── rappel : le BUILD de démarrage avait un problème ──", "red");
    this.#log(verdict, "red");
    for (const line of tail) this.#write(`${line}\n`);
    this.#log("── fin du rappel build (corrige puis sauvegarde) ──", "red");
  }

  /**
   * Garantit un `dist/` à jour AVANT le premier `spawn` — `turbo` (cache par
   * hash de contenu) décide ce qui doit réellement être reconstruit, l'app racine
   * (`rolldown`, sans cache) n'est rebuildée que si ses sources sont plus récentes
   * que son `dist`.
   *
   * Pourquoi : `start()` spawnait l'enfant sur le `dist/` existant **sans le
   * vérifier**. Si une source avait changé hors d'une session du superviseur
   * (`git pull`, `npm run clean` partiel, build oublié), le serveur bootait sur
   * du vieux code → routes/providers manquants en **404 silencieux** (« vert mais
   * cassé »). On corrige + on **annonce** (fail-loud sur la dégradation) ; un échec
   * d'outillage ne BLOQUE pas le boot (fail-soft sur la disponibilité) mais est
   * signalé bruyamment.
   */
  async ensureBuilt(): Promise<void> {
    if (this.#standalone) {
      return this.#ensureBuiltStandalone();
    }
    const t0 = Date.now();
    const errors: string[] = [];
    // Info que le dev veut voir : ce qui MANQUE avant le build (le label le dit).
    const missingBefore = missingWorkspaceDists(this.#cwd);
    // Le build de démarrage EST une construction : la barre le dit, au lieu
    // de « démarrage… » pendant toute sa durée.
    this.#terminal?.setPhase("building");
    this.#startSpin(
      missingBefore.length
        ? `Build du framework — ${missingBefore.length} dist manquant(s) : ${missingBefore.join(", ")}`
        : "Vérification du framework (turbo)",
    );

    const ws = await this.#runBin("turbo", ["run", "build"]);
    if (!ws.ok) errors.push(ws.output);

    let rootOk = true;
    if (this.#rootDistStale()) {
      this.#spinLabel = "Build de l'app (rolldown)";
      const root = await this.#runBin("rolldown", APP_DEV_BUILD_ARGS);
      rootOk = root.ok;
      if (!root.ok) errors.push(root.output);
    }

    // POST-CONDITION (la confiance n'exclut pas le contrôle) : `turbo run build` peut
    // renvoyer 0 en « cache hit » SANS restaurer un dist supprimé (gitignored, clean
    // partiel, checkout de branche). On vérifie sur le DISQUE que chaque workspace à
    // build a bien son dist — sinon il tombe en fail-soft au boot et cascade en
    // silence (« vert mais cassé », vécu : security absent → test → 404 OAuth).
    let missing = missingWorkspaceDists(this.#cwd);
    if (missing.length > 0) {
      this.#spinLabel = `Rebuild forcé : ${missing.join(", ")}`;
      const filters = missing.flatMap((n) => ["--filter", n]);
      const forced = await this.#runBin("turbo", [
        "run",
        "build",
        "--force",
        ...filters,
      ]);
      if (!forced.ok) errors.push(forced.output);
      missing = missingWorkspaceDists(this.#cwd);
    }

    // Arrêt demandé pendant le build : il a été tué exprès, rien à annoncer.
    if (this.#isStopping()) return;
    const ms = Date.now() - t0;
    if (missing.length > 0) {
      // fail-LOUD : ces modules NE se chargeront PAS → app DÉGRADÉE. On le CRIE
      // (jamais « vert mais cassé » en silence) ; le boot continue (fail-soft dispo).
      const verdict =
        `dist TOUJOURS absent : ${missing.join(", ")} — ces modules ne se ` +
        "chargeront pas (app DÉGRADÉE). Corrige puis `npm run build`.";
      this.#stopSpin(`${ANSI.red}✗${ANSI.reset}`, verdict, "red");
      this.#rememberBuildIssues(verdict, errors);
    } else if (ws.ok && rootOk) {
      const built = missingBefore.length
        ? ` — (re)construits : ${missingBefore.join(", ")}`
        : "";
      this.#stopSpin(
        `${ANSI.green}✓${ANSI.reset}`,
        `Framework prêt${built} (${ms}ms)`,
        "green",
      );
    } else {
      const verdict =
        "build INCOMPLET — démarrage sur le dist EXISTANT (possiblement périmé)";
      this.#stopSpin(`${ANSI.yellow}⚠${ANSI.reset}`, verdict, "red");
      this.#rememberBuildIssues(verdict, errors);
    }
    // Sur ÉCHEC seulement : déverser la sortie capturée APRÈS le verdict (spinner
    // figé) → le dev voit l'erreur de build sans le mur de logs en cas de succès.
    for (const e of errors) this.#dumpBuild(e);
  }

  /**
   * Variante STANDALONE de {@link DevBuilder.ensureBuilt} — même contrat de résilience :
   * fail-soft sur la DISPONIBILITÉ (un dist existant démarre quand même),
   * fail-loud sur la DÉGRADATION (échec de build ANNONCÉ avec sa sortie et la
   * marche à suivre — le dev ne doit jamais rester devant un « qu'est-ce que
   * je fais ? »).
   */
  async #ensureBuiltStandalone(): Promise<void> {
    // Les modules locaux d'abord : l'application les importe par leur `dist/`.
    for (const dir of this.#staleLocalModules()) {
      const t0 = Date.now();
      this.#startSpin(`Build du module ${dir} (rolldown)`);
      const res = await this.#runBin(
        "rolldown",
        APP_DEV_BUILD_ARGS,
        undefined,
        path.join(this.#cwd, dir),
      );
      // Arrêt demandé pendant le build : il a été tué exprès, rien à annoncer.
      if (this.#isStopping()) return;
      if (res.ok) {
        this.#stopSpin(
          `${ANSI.green}✓${ANSI.reset}`,
          `${dir} construit (${Date.now() - t0}ms)`,
          "green",
        );
        continue;
      }
      const verdict =
        `build de ${dir} en ÉCHEC — le serveur chargera son dist EXISTANT, s'il y en a un. ` +
        "Corrige l'erreur ci-dessous puis sauvegarde (rebuild automatique).";
      this.#stopSpin(`${ANSI.red}✗${ANSI.reset}`, verdict, "red");
      this.#rememberBuildIssues(verdict, [res.output]);
      this.#dumpBuild(res.output);
    }
    const dist = path.join(this.#cwd, "dist", "index.js");
    if (!this.#rootDistStale()) {
      this.#log("app déjà construite (dist à jour)", "green");
      return;
    }
    const t0 = Date.now();
    this.#startSpin(
      existsSync(dist)
        ? "Rebuild de l'app (rolldown)"
        : "Premier build de l'app (rolldown)",
    );
    const res = await this.#runBin("rolldown", APP_DEV_BUILD_ARGS);
    if (this.#isStopping()) return;
    if (res.ok) {
      this.#stopSpin(
        `${ANSI.green}✓${ANSI.reset}`,
        `app construite (${Date.now() - t0}ms)`,
        "green",
      );
      return;
    }
    const verdict = existsSync(dist)
      ? "build en ÉCHEC — démarrage sur le dist EXISTANT (possiblement périmé). " +
        "Corrige l'erreur ci-dessous puis sauvegarde (rebuild automatique)."
      : "build en ÉCHEC et AUCUN dist — le serveur ne peut pas démarrer. " +
        "Corrige l'erreur ci-dessous puis sauvegarde (rebuild automatique).";
    this.#stopSpin(
      existsSync(dist)
        ? `${ANSI.yellow}⚠${ANSI.reset}`
        : `${ANSI.red}✗${ANSI.reset}`,
      verdict,
      "red",
    );
    this.#rememberBuildIssues(verdict, [res.output]);
    this.#dumpBuild(res.output);
  }

  /** `true` si le `dist/` de l'app racine doit être rebâti (cf {@link isRootDistStale}). */
  #rootDistStale(): boolean {
    return isRootDistStale(this.#cwd);
  }

  /**
   * Modules locaux (`modules/<nom>`, dotés d'un `package.json`) dont le
   * `dist/index.js` est absent, sans sourcemaps (bâti pour la production), ou
   * plus ancien qu'une de leurs sources serveur — mêmes exclusions que la
   * surveillance (`frontend/`, `tests/`…, cf `devWatch.ts#shouldIgnoreWatchEntry`).
   */
  #staleLocalModules(): string[] {
    const root = path.join(this.#cwd, APP_MODULES_DIR);
    if (!existsSync(root)) return [];
    const stale: string[] = [];
    let names: string[];
    try {
      names = readdirSync(root).sort();
    } catch {
      return [];
    }
    for (const name of names) {
      const dir = path.join(root, name);
      if (!existsSync(path.join(dir, "package.json"))) continue;
      const rel = `${APP_MODULES_DIR}/${name}`;
      const dist = path.join(dir, "dist", "index.js");
      if (!existsSync(dist) || !existsSync(`${dist}.map`)) {
        stale.push(rel);
        continue;
      }
      try {
        if (hasWatchedSourceNewerThan(this.#cwd, dir, statSync(dist).mtimeMs))
          stale.push(rel);
      } catch {
        // dossier illisible → ne bloque pas le démarrage
      }
    }
    return stale;
  }

  /**
   * Rebuild **ciblé** : ne reconstruit que les workspaces touchés (turbo
   * `--filter=pkg...` = le paquet ET ses DÉPENDANCES, jamais ses dépendants —
   * ceux-ci laissent `@nodefony/*` hors de leur bundle et lisent le nouveau
   * `dist/` au redémarrage) et l'app racine (`rolldown -c`) si un fichier
   * racine a changé. Évite de rebuilder les 17 workspaces pour un seul
   * fichier (le `npm run build` complet coûtait > 80 s).
   */
  async build(dirty: readonly string[]): Promise<boolean> {
    const steps: Array<[label: string, bin: string, args: readonly string[]]> =
      [];
    // Standalone : jamais turbo (pas d'orchestrateur). Un module local
    // (`modules/<x>`) est un workspace que l'app charge par son `dist/` et
    // laisse HORS de son bundle : il se bâtit avec SA config, dans SON dossier
    // — rebâtir l'app seule relançait le serveur sur l'ancien module.
    const moduleSteps: Array<
      [label: string, cwd: string, bin: string, args: readonly string[]]
    > = [];
    if (this.#standalone) {
      const plan = planStandaloneRebuild(dirty);
      for (const dir of plan.modules) {
        moduleSteps.push([
          `rebuild ${dir} (rolldown)`,
          dir,
          "rolldown",
          APP_DEV_BUILD_ARGS,
        ]);
      }
      if (plan.app) {
        steps.push(["rebuild app (rolldown)", "rolldown", APP_DEV_BUILD_ARGS]);
      }
    } else {
      const touched = new Map<string, IWorkspaceInfo>();
      let rootTouched = false;
      for (const f of dirty) {
        const workspace = this.#resolvePackage(f);
        if (workspace === null) rootTouched = true;
        else touched.set(workspace.name, workspace);
      }
      // 1. Workspaces hors gabarit standard : turbo (avec leurs dépendances).
      //    Cache turbo → no-op si inchangé.
      const viaTurbo = [...touched.values()].filter(
        (w) => directBuildPlan(w.buildScript) === null,
      );
      if (viaTurbo.length > 0) {
        steps.push([
          `rebuild ${viaTurbo.map((w) => w.name).join(", ")}`,
          "turbo",
          [
            "run",
            "build",
            ...viaTurbo.flatMap((w) => ["--filter", `${w.name}...`]),
          ],
        ]);
      }
      // 2. Workspaces au gabarit standard : leur script, étape par étape, sans
      //    turbo ni lanceur — rolldown PUIS tsgo, dans leur dossier, aux mêmes
      //    arguments. Même sortie, même verdict : une erreur de types garde
      //    l'ancien serveur, comme sous turbo. Ils laissent `@nodefony/*` hors
      //    de leur bundle : l'ordre entre eux est indifférent.
      for (const w of touched.values()) {
        const plan = directBuildPlan(w.buildScript);
        if (plan === null) continue;
        moduleSteps.push([
          `rebuild ${w.name} (rolldown)`,
          w.dir,
          "rolldown",
          PACKAGE_DEV_BUILD_ARGS,
        ]);
        if (plan.declarations) {
          moduleSteps.push([
            `rebuild ${w.name} (types)`,
            w.dir,
            "tsgo",
            PACKAGE_DECLARATIONS_ARGS,
          ]);
        }
      }
      // 3. App racine (l'app dépend des workspaces → après eux).
      if (rootTouched || touched.size === 0) {
        steps.push([
          "rebuild app racine (rolldown)",
          "rolldown",
          APP_DEV_BUILD_ARGS,
        ]);
      }
    }
    // Sortie CAPTURÉE, comme au premier démarrage : un spinner pendant le
    // build, sa sortie seulement s'il échoue. Héritée, elle déversait des
    // centaines de lignes turbo/rolldown à chaque sauvegarde, par-dessus la
    // ligne « ↻ rechargé » qui est tout ce que le développeur veut lire.
    // Les modules d'abord : l'application les importe.
    const all: Array<
      [label: string, bin: string, args: readonly string[], cwd?: string]
    > = [
      ...moduleSteps.map(
        ([label, dir, bin, args]): [
          string,
          string,
          readonly string[],
          string,
        ] => [
          label,
          bin,
          args,
          // `resolve`, pas `join` : un workspace du dépôt arrive en ABSOLU.
          path.resolve(this.#cwd, dir),
        ],
      ),
      ...steps,
    ];
    for (const [label, bin, args, cwd] of all) {
      this.#startSpin(label);
      const result = await this.#runBin(bin, args, undefined, cwd);
      if (this.#isStopping()) return false;
      if (!result.ok) {
        this.#stopSpin(`${ANSI.red}✗${ANSI.reset}`, `${label} en échec`, "red");
        this.#dumpBuild(result.output);
        return false;
      }
      this.#clearSpin();
    }
    return true;
  }

  /**
   * Remonte de `file` jusqu'au `package.json` le plus proche et renvoie son
   * workspace (nom, dossier, script `build`), ou `null` si c'est le
   * `package.json` racine (= app, buildée par `rolldown -c`). Résultat caché
   * par dossier.
   */
  #resolvePackage(file: string): IWorkspaceInfo | null {
    const root = path.resolve(this.#cwd);
    let dir = path.dirname(path.resolve(this.#cwd, file));
    // Dossiers traversés sans `package.json` : ils reçoivent le même verdict,
    // sinon chaque fichier d'un dossier profond refait un `stat` par niveau.
    let crossed: string[] | null = null;
    let workspace: IWorkspaceInfo | null = null;
    for (;;) {
      const cached = this.#pkgCache.get(dir);
      if (cached !== undefined) {
        workspace = cached;
        break;
      }
      const pj = path.join(dir, "package.json");
      if (existsSync(pj)) {
        workspace = dir === root ? null : readWorkspaceInfo(pj, dir);
        this.#pkgCache.set(dir, workspace);
        break;
      }
      if (dir === root) break;
      const parent = path.dirname(dir);
      if (parent === dir) break;
      (crossed ??= []).push(dir);
      dir = parent;
    }
    if (crossed !== null)
      for (const d of crossed) this.#pkgCache.set(d, workspace);
    return workspace;
  }

  /**
   * Tue l'arbre du build en cours (SIGTERM, SIGKILL après 2 s) et attend sa
   * fin : laissé vivant, turbo/rolldown écrirait `dist/` pendant que le
   * développeur relance. L'indicateur de build s'efface aussitôt : sa
   * minuterie n'attend pas la mort du build.
   */
  async killBuild(): Promise<void> {
    // L'indicateur se tait dès l'arrêt demandé, pas à la mort du build : un
    // build sourd à SIGTERM le laisserait réécrire la ligne jusqu'au SIGKILL.
    if (this.#spinTimer !== null) this.#clearSpin();
    const b = this.#buildChild;
    if (b === null) return;
    // Pas de raccourci sur la sortie du CHEF : l'enveloppe `npm exec` meurt
    // au SIGTERM en premier, turbo et rolldown quelques millisecondes après —
    // c'est la mort de tout le GROUPE qu'on attend (axiome 7), sinon l'arrêt
    // rend la main pendant qu'ils écrivent encore `dist/`.
    this.#signalGroup(b, "SIGTERM");
    if (typeof b.pid !== "number") return;
    if (await waitGroupDead(b.pid, 2000)) return;
    this.#signalGroup(b, "SIGKILL");
    await waitGroupDead(b.pid, 1000);
  }
}
