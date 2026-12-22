/**
 * La négociation de la surface du superviseur de développement : plein écran
 * ou affichage en ligne, souris captée ou laissée au terminal, nom du projet
 * dans la barre.
 *
 * Tout ce qui dépend de la machine — arguments, environnement, plateforme,
 * version de Node, clavier et écran — arrive en PARAMÈTRE
 * (`ITerminalEnvironment`) : un repli propre à Windows ou à une version de
 * Node se prouve ainsi sous linux et macOS. Le superviseur lit le process
 * réel une fois (`processTerminalEnvironment`) et applique le résultat ; rien
 * ici n'écrit de séquence terminal.
 */
import path from "node:path";
import { isTerminal } from "../../runtime/isTerminal";
import {
  chooseClipboardRoutes,
  copyToClipboard,
  describeCopy,
} from "./clipboard";
import { readProjectName as readDeclaredProjectName } from "./devProjects";
import {
  probeTerminal,
  type IDevFullscreenOptions,
  type IDevTerminalInput,
} from "./DevTerminal";
import {
  mouseCaptureBlocker,
  readDevMouseRequest,
  readDevPaint,
  readDevUiRequest,
} from "./outputMode";
import { tabPalette } from "./tabPalette";

/** La machine vue par la négociation : ce que le process réel fournirait. */
export interface ITerminalEnvironment {
  /** Arguments de la ligne de commande (`process.argv`). */
  readonly argv: readonly string[];
  /** Variables d'environnement (`process.env`). */
  readonly env: Readonly<Record<string, string | undefined>>;
  /** Plateforme (`process.platform`). */
  readonly platform: string;
  /** Version de Node, sans le `v` (`process.versions.node`). */
  readonly nodeVersion: string;
  /** Le clavier (`process.stdin`) — lu seulement quand le plein écran est voulu. */
  readonly stdin: IDevTerminalInput & { readonly isTTY?: boolean };
  /** L'écran (`process.stdout`). */
  readonly stdout: {
    readonly isTTY?: boolean;
    write(chunk: string): unknown;
    getColorDepth(): number;
  };
}

/** Ce que la négociation demande au superviseur. */
export interface ITerminalSetupHost {
  /** Une ligne de diagnostic sur la sortie du superviseur. */
  readonly write: (text: string) => void;
  /** Arrêter le superviseur (touche de sortie du plein écran). */
  readonly quit: () => void;
  /** Écrire une séquence brute sur le terminal possédé, s'il existe. */
  readonly writeTerminal: (sequence: string) => boolean;
}

/**
 * L'environnement du process réel. `stdin` et `stdout` sont des GETTERS :
 * `process.stdin` crée son flux au premier accès, et ne doit pas naître
 * avant que le plein écran soit voulu.
 *
 * @returns l'environnement du process courant.
 */
export function processTerminalEnvironment(): ITerminalEnvironment {
  return {
    argv: process.argv,
    env: process.env,
    platform: process.platform,
    nodeVersion: process.versions.node,
    get stdin() {
      return process.stdin;
    },
    get stdout() {
      return process.stdout;
    },
  };
}

/**
 * Le nom du projet tel que le donne son `package.json` — repli : le nom du
 * dossier. Sert la barre du plein écran avant le premier bilan du serveur.
 *
 * @param cwd - la racine du projet.
 * @returns le nom.
 */
export function readProjectName(cwd: string): string {
  return readDeclaredProjectName(cwd) ?? path.basename(cwd);
}

/**
 * Le plein écran, s'il est demandé (`--ui`, `NF_DEV_UI=1`) et CONSTATÉ :
 * un clavier qui est un terminal, et une réponse à la sonde. Sinon la
 * surface `inline`, en le disant — jamais une déduction de la plateforme.
 *
 * @param environment - la machine.
 * @param host - la sortie et les actions du superviseur.
 * @returns les options du plein écran, ou `null` pour l'affichage en ligne.
 */
export async function fullscreenOptions(
  environment: ITerminalEnvironment,
  host: ITerminalSetupHost,
): Promise<IDevFullscreenOptions | null> {
  const mouse = readDevMouseRequest(
    environment.argv,
    environment.env,
    environment.platform,
  );
  if (mouse.invalid !== null) {
    host.write(
      `[dev] NF_DEV_MOUSE=${mouse.invalid} ignorée : 1 demande la capture de la souris, 0 l'interdit\n`,
    );
  }
  const options = await negotiateFullscreen(environment, host);
  if (options === null) {
    if (mouse.capture && !mouse.byDefault) {
      host.write(
        "[dev] souris non captée : elle ne se capte qu'en plein écran (--ui)\n",
      );
    }
    return null;
  }
  return {
    ...options,
    mouse: mouse.capture && mouseAllowed(environment, host),
  };
}

/**
 * Le terminal traduit-il Option+touche par la POSITION de la touche sur un
 * clavier américain ? C'est ce que fait celui de VS Code (xterm.js, et ses
 * dérivés qui se déclarent `vscode`) — le terminal le DÉCLARE par
 * `TERM_PROGRAM`, rien n'est déduit de la plateforme.
 *
 * @param env - l'environnement du superviseur.
 * @returns `true` sous un terminal qui se déclare `vscode`.
 */
export function translatesByUsKeyPosition(
  env: Readonly<Record<string, string | undefined>>,
): boolean {
  return env.TERM_PROGRAM === "vscode";
}

/**
 * Le plein écran sans la souris : voulu (demandé, ou défaut de la
 * plateforme), clavier en terminal, sonde répondue — ou `null`. Le repli
 * n'est DIT que s'il contredit une demande : par défaut, l'affichage en
 * ligne est la conduite normale d'un terminal qui ne répond pas.
 *
 * @param environment - la machine.
 * @param host - la sortie et les actions du superviseur.
 * @returns les options du plein écran sans la souris, ou `null`.
 */
export async function negotiateFullscreen(
  environment: ITerminalEnvironment,
  host: ITerminalSetupHost,
): Promise<IDevFullscreenOptions | null> {
  const request = readDevUiRequest(
    environment.argv,
    environment.env,
    environment.platform,
  );
  if (request.invalid !== null) {
    host.write(
      `[dev] NF_DEV_UI=${request.invalid} ignorée : 1 demande le plein écran, 0 l'interdit\n`,
    );
  }
  if (!request.fullscreen) return null;
  const stdin = environment.stdin;
  if (!isTerminal(stdin) || typeof stdin.setRawMode !== "function") {
    if (!request.byDefault) {
      host.write(
        "[dev] plein écran demandé, mais le clavier n'est pas un terminal — affichage en ligne\n",
      );
    }
    return null;
  }
  const probe = await probeTerminal(stdin, environment.stdout);
  if (!probe.fullscreen) {
    if (!request.byDefault) {
      host.write(
        "[dev] plein écran demandé, mais le terminal n'a pas répondu à la sonde — affichage en ligne\n",
      );
    }
    return null;
  }
  const paint = readDevPaint(environment.env, environment.platform);
  if (paint.invalid !== null) {
    host.write(
      `[dev] NF_DEV_PAINT=${paint.invalid} ignorée : scroll, diff ou full\n`,
    );
  }
  if (paint.reason !== null) host.write(`[dev] ${paint.reason}\n`);
  return {
    input: stdin,
    synchronized: probe.synchronized,
    tabPalette: tabPalette(
      probe.background,
      environment.stdout.getColorDepth(),
    ),
    paint: paint.paint,
    usKeyPositions: translatesByUsKeyPosition(environment.env),
    onQuit: () => host.quit(),
    // La séquence OSC 52 part sur NOTRE terminal, par `DevTerminal` : une
    // copie qui finit après la sortie du plein écran n'écrit plus rien.
    copy: async (text) =>
      describeCopy(
        await copyToClipboard(
          text,
          chooseClipboardRoutes(environment.env, environment.platform),
          {
            writeTerminal: (sequence) => host.writeTerminal(sequence),
          },
        ),
      ),
  };
}

/**
 * La plateforme permet-elle la capture de la souris ? Un refus est dit,
 * jamais tu.
 *
 * @param environment - la machine.
 * @param host - la sortie du superviseur.
 * @returns `true` si la souris peut être captée.
 */
export function mouseAllowed(
  environment: ITerminalEnvironment,
  host: Pick<ITerminalSetupHost, "write">,
): boolean {
  const blocker = mouseCaptureBlocker(
    environment.platform,
    environment.nodeVersion,
  );
  if (blocker === null) return true;
  host.write(
    `[dev] souris laissée au terminal : ${blocker} — molette et PgUp défilent\n`,
  );
  return false;
}

/** Ce que {@link followTerminalSize} écoute : la sortie et les signaux du process. */
export interface ITerminalSizeSource {
  /** La sortie du terminal : `resize` quand la taille lue a CHANGÉ. */
  readonly stdout: {
    readonly columns: number;
    readonly rows: number;
    on(event: "resize", listener: () => void): unknown;
  };
  /** Le process : `SIGWINCH` à chaque changement, taille finale identique ou non. */
  readonly signals: {
    on(event: "SIGWINCH", listener: () => void): unknown;
  };
}

/**
 * Suit la taille du terminal pour la vie du superviseur.
 *
 * Deux sources, parce qu'une ne suffit pas : Node n'émet `resize` que si la
 * taille lue DIFFÈRE de la précédente. Un aller-retour rapide rend la même
 * taille, et le terminal a pourtant pu rogner l'écran entre les deux —
 * `SIGWINCH` le dit toujours.
 *
 * @param source - la sortie et les signaux.
 * @param terminal - le terminal à redessiner.
 * @param relay - reçoit la nouvelle taille, quand elle a changé et se connaît.
 */
export function followTerminalSize(
  source: ITerminalSizeSource,
  terminal: { resize(): void; repaint(): void },
  relay: (columns: number, rows: number) => void,
): void {
  source.stdout.on("resize", () => {
    terminal.resize();
    const { columns, rows } = source.stdout;
    if (columns > 0 && rows > 0) relay(columns, rows);
  });
  source.signals.on("SIGWINCH", () => terminal.repaint());
}
