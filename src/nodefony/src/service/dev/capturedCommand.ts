/**
 * Exécution d'une commande de build SOUS capture : la sortie n'est révélée que
 * sur échec (`runCapturedCommand`), une commande muette trop longtemps est
 * déclarée calée et son arbre tué (`BUILD_IDLE_TIMEOUT_MS`), et la sortie d'un
 * turbo en échec est réduite aux tâches fautives (`failedTaskOutput`).
 *
 * Un seul processus lancé, sans état partagé avec le superviseur : `DevSupervisor.ts`
 * l'importe et le RÉ-EXPORTE, donc tout consommateur existant garde son import.
 */

import { spawn, type ChildProcess } from "node:child_process";
import { portableSpawn } from "../../cli/execPortable";
import { signalProcessGroup, spawnsAsGroupLeader } from "./devProcess";
import {
  describeTurboFreeze,
  TurboFreezeWatch,
  type ITurboFreezeVerdict,
} from "./turboFreeze";

/**
 * Silence au-delà duquel un build lancé par le superviseur est déclaré CALÉ.
 *
 * Une borne d'INACTIVITÉ, pas de durée : un premier build complet dure
 * légitimement plusieurs minutes, mais il parle (turbo relaie la sortie de
 * chaque tâche). Vécu sous Windows + Node 26 : `turbo.exe` affiche son résumé
 * puis ne rend jamais la main — le démarrage restait figé sur « Vérification du
 * framework », sans fin et sans un mot.
 */
const BUILD_IDLE_TIMEOUT_MS = 120_000;

/**
 * Ne garde, d'une sortie turbo en échec, que les lignes des tâches qui ont
 * ÉCHOUÉ.
 *
 * turbo rejoue la sortie de CHAQUE paquet, cache compris : pour une erreur dans
 * un seul module, des centaines de lignes de bundles réussis l'enterraient. Une
 * sortie sans préfixe de tâche (rolldown seul) est rendue telle quelle ; si
 * aucune tâche n'est identifiée comme fautive, tout est rendu — mieux vaut un
 * mur qu'une erreur tue.
 *
 * @param output - sortie capturée du build.
 * @returns la sortie utile.
 */
export function failedTaskOutput(output: string): string {
  const lines = output.split("\n");
  const prefix = /^([^\s:]+:[^\s:]+): /;
  const failed = new Set<string>();
  for (const line of lines) {
    const task = prefix.exec(line)?.[1];
    if (task && /\bERROR\b|npm error|Build failed/u.test(line))
      failed.add(task);
  }
  if (failed.size === 0) return output;
  return lines
    .filter((line) => {
      const task = prefix.exec(line)?.[1];
      // Les lignes sans préfixe (résumé final de turbo) restent.
      return task === undefined || failed.has(task);
    })
    .join("\n");
}

/** Options de {@link runCapturedCommand}. */
export interface IRunCapturedOptions {
  /**
   * La commande devient chef de son propre groupe (POSIX ; ignoré sous
   * Windows, où l'arbre se suit par filiation). Elle ne reçoit alors plus le
   * Ctrl+C du terminal : seul un appelant qui tue lui-même l'arbre à l'arrêt
   * peut le demander.
   */
  readonly detached?: boolean;
  /** Reçoit le processus lancé, pour pouvoir tuer son arbre à l'arrêt. */
  readonly onSpawn?: (child: ChildProcess) => void;
  /**
   * La commande est un `turbo run` : son bilan est lu, et un turbo qui l'a
   * affiché puis se tait `turboGraceMs` est FIGÉ (#479) — arbre arrêté, verdict
   * pris sur le bilan, au lieu d'attendre la borne d'inactivité.
   */
  readonly turbo?: boolean;
  /** Silence toléré après le bilan de turbo (défaut `TURBO_FREEZE_GRACE_MS`, `turboFreeze.ts`). */
  readonly turboGraceMs?: number;
}

/**
 * Lance une commande en CAPTURANT sa sortie au lieu de l'hériter — le
 * spinner remplace le mur de logs turbo/rolldown. La sortie n'est révélée que sur
 * ÉCHEC (le dev doit voir l'erreur de build : fail-loud).
 *
 * Muette plus de `idleMs`, la commande est déclarée calée : son ARBRE est tué
 * (`signalProcessGroup`), et l'échec la NOMME dans la sortie — c'est cette
 * sortie que le verdict de build rejoue après le démarrage.
 *
 * @param cmd - l'exécutable.
 * @param args - ses arguments.
 * @param cwd - le répertoire de travail.
 * @param idleMs - silence toléré avant de déclarer la commande calée.
 * @param options - groupe de processus propre, et accès au processus lancé.
 * @returns `ok` (sortie 0 et jamais calée) et la sortie capturée.
 */
export function runCapturedCommand(
  cmd: string,
  args: readonly string[],
  cwd: string,
  idleMs = BUILD_IDLE_TIMEOUT_MS,
  options: IRunCapturedOptions = {},
): Promise<{ ok: boolean; output: string }> {
  return new Promise((resolve) => {
    let output = "";
    let stalled = false;
    let frozen: ITurboFreezeVerdict | null = null;
    let idle: ReturnType<typeof setTimeout> | null = null;
    let confirm: ReturnType<typeof setImmediate> | null = null;
    let lastOutputAt = Date.now();
    const turboWatch = options.turbo
      ? new TurboFreezeWatch(lastOutputAt, options.turboGraceMs)
      : null;
    // `portableSpawn` : sous Windows le gestionnaire est un `.cmd`, et
    // `shell: true` concaténerait les arguments sans les échapper (DEP0190).
    const run = portableSpawn(cmd, args);
    const p = spawn(run.file, run.args, {
      cwd,
      stdio: ["ignore", "pipe", "pipe"],
      detached: options.detached === true && spawnsAsGroupLeader(),
      windowsVerbatimArguments: run.windowsVerbatimArguments,
    });
    options.onSpawn?.(p);
    const kill = (): void => {
      if (p.pid !== undefined) signalProcessGroup(p.pid, "SIGKILL");
    };
    // Échéance du minuteur : une sortie qui arrive ne le réarme pas (`check`
    // recalcule le silence au réveil) — sauf si elle RAPPROCHE l'échéance, ce que
    // fait seul le bilan de turbo (borne de gel plus courte que l'inactivité).
    let dueAt = 0;
    const schedule = (ms: number, now: number): void => {
      if (idle) clearTimeout(idle);
      dueAt = now + ms;
      idle = setTimeout(check, ms);
      idle.unref();
    };
    // Une seule horloge pour les deux bornes : le gel (bilan + silence court)
    // et l'inactivité (silence long, sans bilan).
    function check(confirmed = false): void {
      const now = Date.now();
      const verdict = turboWatch?.verdict(now) ?? null;
      // Un silence se CONSTATE : au réveil d'un superviseur bloqué, les minuteurs
      // passent avant la lecture du tube — ce qui y attend est lu d'abord
      // (`setImmediate` suit la phase d'entrées-sorties), puis on retranche.
      if (!confirmed && (verdict || now - lastOutputAt >= idleMs)) {
        confirm = setImmediate(() => {
          confirm = null;
          check(true);
        });
        return;
      }
      if (verdict) {
        frozen = verdict;
        output += describeTurboFreeze(verdict, turboWatch?.logTail ?? []);
        kill();
        return;
      }
      const silent = now - lastOutputAt;
      if (silent >= idleMs) {
        stalled = true;
        output +=
          `\n${[cmd, ...args].join(" ")} : aucune sortie depuis ` +
          `${Math.round(idleMs / 1000)} s — déclaré calé, arbre tué (pid ${p.pid})\n`;
        kill();
        return;
      }
      schedule(
        Math.max(
          1,
          Math.min(idleMs - silent, turboWatch?.remaining(now) ?? idleMs),
        ),
        now,
      );
    }
    const heard = (now: number): void => {
      lastOutputAt = now;
      if (turboWatch === null) return;
      const remaining = turboWatch.remaining(now);
      if (now + remaining < dueAt) schedule(Math.max(1, remaining), now);
    };
    const settle = (ok: boolean): void => {
      if (idle) clearTimeout(idle);
      if (confirm) clearImmediate(confirm);
      if (turboWatch) {
        output += turboWatch.flush();
        // Turbo en échec sous `CI` : la fin de son journal détaillé dit où.
        if (!frozen && !ok && turboWatch.logTail.length > 0) {
          output += `\n[turbo] fin du journal détaillé :\n${turboWatch.logTail.slice(-20).join("\n")}\n`;
        }
      }
      // Figé : le BILAN dit le verdict — un échec annoncé ne devient jamais un vert.
      if (frozen) resolve({ ok: frozen.code === 0, output });
      else resolve({ ok: ok && !stalled, output });
    };
    schedule(idleMs, lastOutputAt);
    // Décodage par flux : un caractère multi-octets (`✓`, `─` de rolldown) coupé
    // entre deux morceaux se recolle, au lieu de devenir U+FFFD.
    p.stdout.setEncoding("utf8");
    p.stderr.setEncoding("utf8");
    p.stdout.on("data", (text: string) => {
      const now = Date.now();
      output += text;
      turboWatch?.stdout(text, now);
      heard(now);
    });
    p.stderr.on("data", (text: string) => {
      const now = Date.now();
      // Le journal détaillé de turbo est gardé à part, jamais mêlé à la sortie.
      output += turboWatch ? turboWatch.stderr(text, now) : text;
      heard(now);
    });
    p.once("exit", (code) => settle(code === 0));
    p.once("error", () => settle(false));
  });
}
