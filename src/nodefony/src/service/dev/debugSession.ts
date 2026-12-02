/**
 * Le mode débogage du Deck (verbe `/debug`, ADR-0013 §7) : le serveur relancé
 * avec son débogueur et le journal au niveau DEBUG, sans quitter le terminal.
 *
 * Distinct de `--debug` tapé au shell, la porte de secours qui ne passe pas
 * par le terminal (ADR-0013 §10).
 *
 * @module
 */
import { hasInspectArg } from "./devInspector";
import { isDebugRequested } from "./outputMode";

/**
 * Les arguments d'un serveur relancé en DÉBOGAGE depuis le Deck : ceux du
 * lancement, plus `--debug` (journal au niveau DEBUG) et `--inspect`
 * (débogueur sur `127.0.0.1:9229`, rouvert à chaque rechargement) quand ils
 * n'y sont pas déjà.
 *
 * Un lancement qui ouvre déjà un débogueur — `nodefony debug`, ou une option
 * `--inspect…` — garde le sien : en ajouter un second demanderait un port déjà
 * promis. Fonction PURE : elle s'éprouve sans process.
 *
 * @param args - arguments du serveur sans l'exécutable `node` :
 *   `[bin, commande, …options]` (`process.argv.slice(1)`).
 * @returns une copie, complétée.
 */
export function debugSessionArgs(args: readonly string[]): string[] {
  const out = [...args];
  if (!isDebugRequested(args)) out.push("--debug");
  const command = args.slice(1).find((a) => !a.startsWith("-"));
  if (command !== "debug" && !hasInspectArg(args)) out.push("--inspect");
  return out;
}

/**
 * L'état du mode débogage d'UN superviseur : actif ou non, et ce que la
 * bascule fait au serveur. Une instance par superviseur, hors de tout chemin
 * chaud.
 */
export class DebugSession {
  #active = false;

  /** Le mode débogage est-il actif ? */
  get active(): boolean {
    return this.#active;
  }

  /**
   * Les arguments du PROCHAIN serveur lancé — relance demandée, rechargement
   * sur modification ou reprise après un crash : le mode survit à tous.
   *
   * @param args - arguments du lancement (`process.argv.slice(1)`).
   * @returns `args` tels quels hors débogage, complétés sinon.
   */
  args(args: readonly string[]): readonly string[] {
    return this.#active ? debugSessionArgs(args) : args;
  }

  /**
   * Bascule le mode, puis relance le serveur. Une relance refusée (un
   * rechargement est en vol) défait la bascule : le mode annoncé est toujours
   * celui du serveur qui tourne.
   *
   * @param restart - la relance du superviseur ; `false` si refusée.
   * @returns le mode atteint, ou `null` si rien n'a été relancé.
   */
  async toggle(restart: () => Promise<boolean>): Promise<"on" | "off" | null> {
    this.#active = !this.#active;
    if (await restart()) return this.#active ? "on" : "off";
    this.#active = !this.#active;
    return null;
  }
}
