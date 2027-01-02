/**
 * L'état des jetons MCP déclarés chez les agents, et l'origine attendue du
 * serveur de développement.
 *
 * Séparé de `aiMcp.ts` (la commande `ai:mcp`) parce que `doctor` juge ces
 * jetons à chaque lancement du CLI, et que la commande tire le générateur
 * (#1290). `aiMcp.ts` réexporte ces noms.
 */
import { type IAgentTarget, agentRoot, litVariable } from "./agentTargets";
import { MCP_TOKEN_ENV } from "./aiMcpReport";
import { appEnvironment } from "../kernel/checks/projectScope";
import { defaultDevPorts } from "../service/dev/devProcess";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { stripTrailingSlashes } from "../Tools";

/**
 * Déduit l'origine du serveur de développement.
 *
 * ⚠️ **Le port en clair est préféré au port TLS**, et ce n'est pas une
 * négligence : en développement le certificat est auto-signé, et un client MCP
 * qui le refuse ne dit pas pourquoi — il rend « serveur injoignable ». L'appel
 * est purement local ; `--url` reste là pour qui veut le TLS.
 *
 * Le port se lit dans l'environnement de l'APPLICATION (`appEnvironment`) :
 * avec `--cwd`, `process.env` porte le `.env` du dossier où la commande a été
 * tapée, et l'URL écrite dans `.mcp.json` aurait visé le serveur d'un voisin.
 *
 * @param cwd - racine du projet
 */
export function guessOrigin(cwd: string): string {
  const ports = defaultDevPorts(cwd, appEnvironment(cwd));
  return `http://localhost:${ports[0] ?? 5151}`;
}

/**
 * Décide s'il faut enchaîner sur `security:mcp:token`, et avec quoi.
 *
 * PURE — le `spawn` est de la plomberie, la DÉCISION est ce qui peut être faux.
 * Trois choses ne « suivent » pas toutes seules d'un process à l'autre, et
 * chacune a sa raison d'être ici :
 *
 *  - **l'environnement** : un sous-process ne reçoit que ce qu'on lui donne.
 *    `NODE_ENV=development` est POSÉ, parce que la porte MCP est servie par un
 *    module de développement — sans lui, l'émission échoue sur une audience que
 *    l'application ne sert pas, ce qui est exactement l'erreur qu'on veut
 *    éviter à l'utilisateur ;
 *  - **le répertoire** : le jeton s'écrit dans le `.env` du PROJET, pas
 *    dans celui d'où la commande a été tapée ;
 *  - **le terminal** : sans lui, l'enfant ne pourrait poser aucune question et
 *    échouerait en « aucun terminal pour le demander » — d'où le refus
 *    d'enchaîner hors TTY plutôt qu'un échec en cascade.
 *
 * @param demande - ce que la ligne de commande a demandé
 * @param contexte - racine du projet, présence d'un terminal, environnement
 * @returns le plan d'exécution, ou `null` si l'on n'enchaîne pas
 */
/**
 * Ce qu'on peut dire d'un jeton DÉJÀ posé, sans jamais le montrer.
 *
 * ⚠️ Le jeton part dans un en-tête STATIQUE que rien ne rafraîchit : quand il
 * expire, le symptôme est un `401` sur la porte MCP — un refus qui accuse la
 * configuration, l'audience ou le serveur, jamais l'échéance. Constater
 * l'échéance AVANT de proposer d'en émettre un nouveau transforme une enquête
 * en une ligne de texte.
 *
 * Lecture PURE de la charge utile (elle n'est pas chiffrée, seulement signée) :
 * on ne vérifie pas la signature ici — ce n'est pas une décision d'accès, c'est
 * un renseignement. La porte, elle, vérifie tout.
 */
export interface ITokenState {
  /** Secondes restantes ; négatif s'il est expiré, `null` si sans échéance. */
  remainingSeconds: number | null;
  /** Scopes que le jeton porte, tels qu'il les déclare. */
  scopes: string[];
  /**
   * Audience(s) déclarée(s) (`aud`, RFC 7519 §4.1.3), ou `null` s'il n'en
   * porte pas. Un jeton d'une autre porte n'est pas « valide » ici.
   */
  audience: string[] | null;
}

/**
 * Lit l'échéance et les scopes d'un JWT, sans le valider ni le divulguer.
 *
 * @param token - le jeton compact (`en-tête.charge.signature`).
 * @param nowSeconds - l'instant de référence, INJECTÉ pour que le banc
 *   n'ait pas à attendre le temps qui passe.
 * @returns l'état lisible, ou `null` si ce n'est pas un JWT exploitable.
 */
export function tokenState(
  token: string,
  nowSeconds: number,
): ITokenState | null {
  const parts = token.split(".");
  if (parts.length !== 3 || !parts[1]) return null;
  try {
    const charge = JSON.parse(
      Buffer.from(parts[1], "base64url").toString("utf8"),
    ) as { exp?: unknown; scope?: unknown; aud?: unknown };
    const scope = typeof charge.scope === "string" ? charge.scope : "";
    // `aud` est une chaîne ou un tableau ; absent, on ne conclut rien — c'est
    // la porte qui tranche, ceci n'est qu'un renseignement.
    const audience =
      typeof charge.aud === "string"
        ? [charge.aud]
        : Array.isArray(charge.aud)
          ? charge.aud.filter((a): a is string => typeof a === "string")
          : null;
    return {
      remainingSeconds:
        typeof charge.exp === "number" ? charge.exp - nowSeconds : null,
      scopes: scope.split(/\s+/u).filter((s) => s !== ""),
      audience,
    };
  } catch {
    // Un contenu illisible n'est pas une panne : c'est un jeton qu'on ne sait
    // pas décrire, et on se tait plutôt que d'affirmer quoi que ce soit.
    return null;
  }
}

/**
 * Ce qui empêche le jeton posé chez un agent de servir à la porte d'ici.
 *
 * - `missing` — aucun jeton posé ;
 * - `foreignAudience` — émis pour une AUTRE porte (RFC 8707) : refusé ici ;
 * - `expired` — échéance passée.
 */
export type AgentTokenProblem = "missing" | "foreignAudience" | "expired";

/**
 * Le défaut d'un jeton LISIBLE, ou `null` s'il servira à la porte d'ici.
 *
 * SEULE implémentation du jugement : la phrase de {@link renderTokenState},
 * la décision « réémettre ? » d'`ai:mcp` et le constat de `doctor` en
 * dérivent. L'audience passe AVANT l'échéance — un jeton d'une autre porte
 * est refusé, même valide trois semaines.
 *
 * @param state - ce que {@link tokenState} a lu.
 * @param expectedAudience - audience de la porte d'ici, si elle est connue.
 * @returns le défaut, ou `null`.
 */
export function tokenProblem(
  state: ITokenState,
  expectedAudience?: string,
): Exclude<AgentTokenProblem, "missing"> | null {
  if (
    expectedAudience !== undefined &&
    state.audience !== null &&
    !state.audience.some((a) => sameAudience(a, expectedAudience))
  ) {
    return "foreignAudience";
  }
  if (state.remainingSeconds !== null && state.remainingSeconds <= 0) {
    return "expired";
  }
  return null;
}

/**
 * Phrase d'état d'un jeton, pour un humain devant une question.
 *
 * @param state - ce que {@link tokenState} a lu, ou `null` s'il n'y en a pas.
 * @returns la ligne à afficher.
 */
export function renderTokenState(
  state: ITokenState | null,
  expectedAudience?: string,
): string {
  if (state === null) return "aucun jeton lisible n'est posé chez tes agents";
  // 🔴 L'AUDIENCE avant l'échéance. Le jeton du foyer de l'utilisateur, émis
  // par une AUTRE application (autre port, donc autre porte), était annoncé
  // « valide encore 22 jours » : la porte d'ici le refuse (RFC 8707), et
  // l'écran disait l'inverse de la vérité.
  const problem = tokenProblem(state, expectedAudience);
  if (problem === "foreignAudience" && state.audience !== null) {
    return (
      `jeton émis pour une autre audience (${state.audience.join(", ")}) — ` +
      `la porte déclarée ici est ${expectedAudience ?? "?"} ; il y sera refusé`
    );
  }
  const scopes =
    state.scopes.length > 0 ? state.scopes.join(" ") : "aucun scope déclaré";
  if (state.remainingSeconds === null) return `jeton sans échéance (${scopes})`;
  if (problem === "expired") {
    const since = Math.round(-state.remainingSeconds / 60);
    return `jeton EXPIRÉ depuis ${since} min (${scopes}) — c'est lui qui provoque les 401`;
  }
  const hours = state.remainingSeconds / 3600;
  const remainder =
    hours >= 48
      ? `${Math.round(hours / 24)} jours`
      : hours >= 2
        ? `${Math.round(hours)} heures`
        : `${Math.round(state.remainingSeconds / 60)} min`;
  return `jeton valide encore ${remainder} (${scopes})`;
}

/** Deux audiences sont les mêmes à une barre oblique finale près. */
function sameAudience(a: string, b: string): boolean {
  return stripTrailingSlashes(a) === stripTrailingSlashes(b);
}

/** État du jeton posé chez UN agent : ce qu'on en dit, et ce qui l'empêche de servir. */
export interface IAgentTokenState {
  /** La phrase affichée — échéance et portée, jamais le secret. */
  phrase: string;
  /** Le défaut qui le rend inutilisable ici, ou `null`. */
  problem: AgentTokenProblem | null;
  /** Le fichier lu (chemin natif, absolu). */
  file: string;
}

/**
 * État du jeton posé chez CHAQUE agent détecté — l'échéance et la portée, pas
 * le secret.
 *
 * ⭐ Par agent, et non « le » jeton : rien ne garantit qu'ils portent le même.
 * Un agent servi il y a trois semaines a le sien, périmé, pendant qu'un autre
 * vient d'être rafraîchi — et c'est précisément l'écart qu'on ne voit jamais,
 * parce qu'il se manifeste par un `401` chez un seul outil.
 *
 * @param targets - agents détectés sur ce poste.
 * @param projectRoot - racine du projet, pour résoudre leurs fichiers.
 * @param nowSeconds - instant de référence, injecté pour le banc.
 * @returns pour chaque agent, sa phrase d'état et son défaut.
 */
export function agentTokenStates(
  targets: readonly IAgentTarget[],
  projectRoot: string,
  nowSeconds: number,
  ctx: {
    /** Dossier de l'utilisateur, injecté pour le banc. */
    home?: string;
    /** Environnement (`CODEX_HOME`…), injecté pour le banc. */
    env?: Record<string, string | undefined>;
    /** Audience de la porte d'ICI : un jeton d'une autre porte n'est pas « valide ». */
    expectedAudience?: string;
    /**
     * Ne lire QUE les fichiers du projet. Le dossier de l'utilisateur est
     * partagé entre applications : un jeton émis pour une autre y est juste,
     * et le juger ici serait accuser du correct.
     */
    projectOnly?: boolean;
  } = {},
): Map<string, IAgentTokenState> {
  const states = new Map<string, IAgentTokenState>();
  for (const target of targets) {
    // 🔴 Lire LÀ où `declareToAgents` ÉCRIT. Pour les agents à dossier maison
    // (Vibe, Codex), la déclaration dans le projet vit sous
    // `<projet>/<marqueur>` ; le foyer ne parle que s'il n'y a rien là. Lu en
    // premier, le foyer annonçait le jeton d'une autre application.
    const inProject = target.home
      ? path.join(projectRoot, target.marker, target.file)
      : null;
    const projectDeclared = inProject !== null && existsSync(inProject);
    if (
      ctx.projectOnly === true &&
      target.scope !== "projet" &&
      !projectDeclared
    ) {
      continue;
    }
    const file =
      inProject !== null && projectDeclared
        ? inProject
        : path.resolve(
            agentRoot(target, { projectRoot, home: ctx.home, env: ctx.env }),
            target.file,
          );
    let content = "";
    try {
      content = readFileSync(file, "utf8");
    } catch (e) {
      // ABSENT et ILLISIBLE ne se disent pas pareil, et le test préalable les
      // confondait : `existsSync` puis `readFileSync` laisse la fenêtre où le
      // fichier disparaît, et un refus de droits y prenait le visage d'un
      // agent sans jeton. Seul `ENOENT` vaut absence.
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") {
        // Un fichier illisible n'est pas une panne de cette commande : on se tait
        // sur cet agent plutôt que d'affirmer qu'il n'a pas de jeton.
        states.set(target.key, {
          phrase: "état du jeton illisible",
          problem: null,
          file,
        });
        continue;
      }
    }
    const token = litVariable(target.forme, content, MCP_TOKEN_ENV);
    if (token === null) {
      states.set(target.key, {
        phrase: "pas de jeton posé",
        problem: "missing",
        file,
      });
      continue;
    }
    const state = tokenState(token, nowSeconds);
    states.set(target.key, {
      // Une valeur posée mais opaque n'est pas une absence : c'est le cas
      // d'une clé d'API, dont seul le registre connaît l'échéance.
      phrase:
        state === null
          ? "clé d'API ou jeton opaque posé — son échéance ne se lit pas ici"
          : renderTokenState(state, ctx.expectedAudience),
      // Un jeton qu'on ne sait pas lire n'est pas déclaré fautif : la porte
      // tranchera, ceci n'est qu'un renseignement.
      problem:
        state === null ? null : tokenProblem(state, ctx.expectedAudience),
      file,
    });
  }
  return states;
}
