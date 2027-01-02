import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import {
  ADMIN_SCOPE_READ,
  ADMIN_SCOPE_WRITE,
  AGENT_TARGETS,
  Command,
  CONSOLE_DATA_RUN_PROFILE,
  MCP_ENDPOINT_PATH,
  MCP_TOKEN_ENV,
  agentRoot,
  agentsPresents,
  alreadyHasKey,
  canAsk,
  collectProtectedResources,
  isCleartextResource,
  poseVariable,
  requestedAgents,
  stripTrailingSlashes,
  type IAgentTarget,
  type IProtectedResourceInput,
  type OptionsCommandInterface,
} from "nodefony";
import type { UserService } from "@nodefony/user";
import {
  messageNonRestreint,
  modeNonRestreint,
  readIfPresentSync,
  writeSecretSync,
} from "../src/token/secretFile";

/** Couleurs de la sortie des deux commandes. */
export const TONE = {
  green: "\x1b[32m",
  yellow: "\x1b[33m",
  dim: "\x1b[2m",
  bold: "\x1b[1m",
  reset: "\x1b[0m",
} as const;

/** Options de démarrage communes aux commandes qui émettent un secret MCP. */
export const MCP_CREDENTIAL_OPTIONS: OptionsCommandInterface = {
  // Ces commandes LISENT des comptes, et l'une écrit une clé : il leur faut la base.
  runProfile: CONSOLE_DATA_RUN_PROFILE,
  helpGroup: "COMPTES ET SECRETS",
  showBanner: false,
  // Services prêts, AUCUN serveur en écoute : l'application émet elle-même, elle
  // ne demande rien à une porte HTTP — ni serveur, ni mot de passe, ni réseau.
  kernelEvent: "onReady",
  // Le journal de cycle de vie n'est pas la sortie : ici la sortie est un secret
  // qu'on copie ou qu'on exporte.
  quietBoot: true,
};

/** Comptes proposés dans la liste ; au-delà, l'identifiant se passe en argument. */
const ACCOUNT_LIST_LIMIT = 50;

/** Un compte en choix de liste : ses rôles en regard, grisé s'il est désactivé. */
function accountChoice(user: {
  readonly identifier: string;
  readonly roles: readonly string[];
  isActive(): boolean;
}): { value: string; label: string; hint?: string; disabled?: string } {
  const choice: {
    value: string;
    label: string;
    hint?: string;
    disabled?: string;
  } = { value: user.identifier, label: user.identifier };
  if (user.roles.length > 0) choice.hint = user.roles.join(", ");
  if (!user.isActive()) choice.disabled = "compte désactivé";
  return choice;
}

/** Le compte par défaut, hors terminal. */
const DEFAULT_ACCOUNT = "admin";

/** Ce que les deux commandes reçoivent en options. */
export interface IMcpCredentialOptions {
  scope?: string;
  resource?: string;
  agent?: string;
  write?: boolean;
  json?: boolean;
}

/** Ce qu'il faut savoir pour proposer des droits. */
export interface IScopeChoice {
  /** Le compte porteur. */
  identifier: string;
  /** Les droits que la porte publie : ceux que ses outils exigent toujours. */
  published: readonly string[];
  /** La porte visée est-elle celle de l'outillage ? */
  tooling: boolean;
  /** Ne garde que ce que ce compte peut obtenir. */
  obtainable: (scopes: readonly string[]) => string[];
}

/**
 * Ce qu'ouvrent les droits du framework. Ceux d'une application n'ont pas de
 * ligne ici : leur nom est le sien, et l'outil qui les exige les explique.
 */
const SCOPE_HINTS: ReadonlyMap<string, string> = new Map([
  [
    ADMIN_SCOPE_READ,
    "lire l'application : état, réglages, comptes (secrets masqués)",
  ],
  [
    ADMIN_SCOPE_WRITE,
    "agir au nom d'un AUTRE compte, pour mesurer ses pages (nodefony_profile_route)",
  ],
]);

/** Ce qui distingue le secret d'une commande de celui de l'autre, à l'écran. */
export interface ICredentialWording {
  /** « jeton », « clé ». */
  noun: string;
  /** « ce jeton », « cette clé ». */
  demonstrative: string;
}

/** Une URI de ressource sous une forme comparable : sans barre finale. */
function comparableResource(uri: string): string {
  try {
    const url = new URL(uri);
    return `${url.origin}${stripTrailingSlashes(url.pathname)}`;
  } catch {
    return stripTrailingSlashes(uri.trim());
  }
}

/**
 * Le secret vise-t-il une AUTRE porte que celle de l'outillage ?
 *
 * `NF_MCP_TOKEN` et `--write` servent la porte par défaut, et elle seule : un
 * secret d'une autre audience (RFC 8707) y prendrait sa place, et cette porte le
 * refuserait — ses outils réservés disparaîtraient sans un mot.
 *
 * @param resource - la porte visée, ou rien
 * @param defaultResource - la porte par défaut de l'application
 * @returns `true` quand une autre porte est visée
 */
export function targetsOtherGate(
  resource: string | undefined,
  defaultResource: string,
): boolean {
  if (resource === undefined) return false;
  return comparableResource(resource) !== comparableResource(defaultResource);
}

/** Un nombre entier strictement positif tapé en option, ou `null`. */
export function positiveInteger(raw: string): number | null {
  const text = raw.trim();
  if (!/^\d+$/u.test(text)) return null;
  const value = Number(text);
  return Number.isSafeInteger(value) && value > 0 ? value : null;
}

/** Les scopes d'une option, séparés par des espaces. */
export function splitScopes(raw: string | undefined): string[] {
  return (raw ?? "").split(/\s+/u).filter(Boolean);
}

/** Un mot de la ligne de commande, entre guillemets s'il le faut. */
function quoted(word: string): string {
  return /^[\w:/.@=,-]+$/u.test(word)
    ? word
    : `"${word.replace(/["\\$`]/gu, (c) => `\\${c}`)}"`;
}

/**
 * La ligne de commande COMPLÈTE qui refait le même geste sans rien demander.
 *
 * @param name - nom de la commande
 * @param args - argument puis options ; `undefined` ou `false` = omis, `true` = drapeau nu
 * @returns la ligne, prête à coller dans un script
 */
export function scriptLine(
  name: string,
  args: readonly (readonly [string | null, string | boolean | undefined])[],
): string {
  const words = ["npx", "nodefony", name];
  for (const [flag, value] of args) {
    if (value === undefined || value === false) continue;
    if (flag !== null) words.push(flag);
    if (value !== true) words.push(quoted(value));
  }
  return words.join(" ");
}

/** Lit une valeur imbriquée sans rien supposer de sa forme. */
export function readPath(value: unknown, ...keys: readonly string[]): unknown {
  let current = value;
  for (const key of keys) {
    if (typeof current !== "object" || current === null) return undefined;
    current = Reflect.get(current, key);
  }
  return current;
}

/**
 * Le secret se pose-t-il chez cet agent ?
 *
 * Non pour Copilot et Cursor : le seul fichier qu'on leur écrit déclare la porte
 * et vit dans le dépôt. Ils résolvent la variable depuis l'environnement ; une
 * valeur posée là serait ignorée par eux et emportée par un « git add ».
 */
function storesSecret(target: IAgentTarget): boolean {
  return target.declaration !== "fichier-agent";
}

/**
 * Ce que partagent `security:mcp:token` et `security:mcp:key` : choisir un
 * compte, une porte et des scopes dans ce que l'application connaît VRAIMENT,
 * puis poser le secret chez les agents.
 *
 * **Quand la commande questionne-t-elle ?** Quand une valeur manque ET qu'un
 * terminal est là. Tout fourni en options : aucune question, même devant un
 * terminal. Sans terminal (script, CI, tube) ou sous `--json` : jamais de
 * question — un défaut sûr s'il existe, sinon un refus qui nomme l'option.
 *
 * Tout se choisit AVANT d'émettre : une question annulée ne laisse derrière elle
 * ni jeton signé, ni clé orpheline au registre.
 */
export abstract class McpCredentialCommand extends Command {
  /** Le vocabulaire du secret de cette commande. */
  protected abstract readonly wording: ICredentialWording;

  /** Une question a été posée — la commande complète sera donc rappelée. */
  protected asked = false;

  /** Écrit sur la sortie standard. */
  protected write(text: string): void {
    process.stdout.write(text);
  }

  /** Dit l'erreur et pose le code de sortie. */
  protected refuse(message: string): this {
    this.log(message, "ERROR");
    process.exitCode = 1;
    return this;
  }

  /** Peut-on demander ce qui manque ? Jamais sous `--json`. */
  protected mayAsk(opts: IMcpCredentialOptions): boolean {
    return opts.json !== true && canAsk();
  }

  // ── Ce que l'application connaît ───────────────────────────────────────────

  /** Les portes protégées que l'application déclare. */
  protected gates(): readonly IProtectedResourceInput[] {
    const container = this.kernel?.container;
    return container ? collectProtectedResources(container) : [];
  }

  /**
   * La porte par défaut : celle de l'outillage de CETTE application.
   *
   * Lue de la configuration quand elle y est écrite — et elle doit l'être :
   * dérivée d'un en-tête `Host`, un `Host` forgé obtiendrait une audience
   * arbitraire. À défaut, l'adresse locale, celle du développement.
   */
  protected defaultResource(): string {
    const declared = readPath(
      this.kernel?.modules,
      "devkit",
      "options",
      "mcp",
      "authorization",
      "resource",
    );
    if (typeof declared === "string" && declared.length > 0) return declared;
    const port = process.env.NF_PORT ?? "5151";
    return `http://localhost:${port}${MCP_ENDPOINT_PATH}`;
  }

  // ── Questions ──────────────────────────────────────────────────────────────

  /**
   * Le compte porteur : l'argument, sinon une liste des comptes en terminal,
   * sinon `admin`.
   */
  protected async pickAccount(
    given: string | undefined,
    users: UserService,
    opts: IMcpCredentialOptions,
  ): Promise<string> {
    const identifier = given?.trim() ?? "";
    if (identifier) return identifier;
    // Sans terminal, rien n'est listé : le compte par défaut, sans requête.
    if (!this.mayAsk(opts)) return DEFAULT_ACCOUNT;
    const page = await users.listPage({ limit: ACCOUNT_LIST_LIMIT });
    if (page.items.length === 0) return DEFAULT_ACCOUNT;
    this.asked = true;
    return this.ask({
      kind: "select",
      key: "identifier",
      message: `Compte porteur — ${this.wording.noun} à son nom`,
      default: DEFAULT_ACCOUNT,
      // Une liste coupée sans un mot ferait croire que le compte n'existe pas.
      ...(page.hasNext
        ? {
            note: `${ACCOUNT_LIST_LIMIT} premiers comptes — pour un autre, passe son identifiant en argument`,
          }
        : {}),
      choices: page.items.map(accountChoice),
    });
  }

  /** La porte visée, choisie parmi celles que l'application déclare. */
  protected async pickGate(
    gates: readonly IProtectedResourceInput[],
    preferred: string,
  ): Promise<string> {
    const standard = gates.find(
      (gate) => !targetsOtherGate(gate.resource, preferred),
    );
    this.asked = true;
    return this.ask({
      kind: "select",
      key: "resource",
      message: `Porte à ouvrir — ${this.wording.demonstrative} n'ouvrira qu'elle`,
      ...(standard ? { default: standard.resource } : {}),
      choices: gates.map((gate) => ({
        value: gate.resource,
        label: gate.resourceName ?? gate.resource,
        ...(gate.resourceName ? { hint: gate.resource } : {}),
      })),
    });
  }

  /**
   * Les droits que la question peut proposer, `[]` si aucun.
   *
   * La porte ne publie que ce que ses outils exigent TOUJOURS (RFC 9728, liste
   * minimale). Celle de l'outillage demande en plus `admin:write` pour un seul
   * argument : sans cet ajout, rien ne dirait que ce droit existe.
   */
  protected scopeCandidates(choice: IScopeChoice): string[] {
    const { published, tooling } = choice;
    const wanted =
      tooling && published.length > 0 && !published.includes(ADMIN_SCOPE_WRITE)
        ? [...published, ADMIN_SCOPE_WRITE]
        : published;
    return choice.obtainable(wanted);
  }

  /**
   * Les droits, parmi ceux que le compte peut OBTENIR, avec ce qu'ils ouvrent.
   * La lecture est cochée, jamais l'écriture : un pouvoir se coche, il ne
   * s'hérite pas.
   */
  protected async pickScopes(choice: IScopeChoice): Promise<string[]> {
    this.asked = true;
    const candidates = this.scopeCandidates(choice);
    const missing = choice.published.filter((s) => !candidates.includes(s));
    const { dim, reset } = TONE;
    this.write(
      `\n${dim}  Cette liste vient des outils de la porte : chacun dit le droit qu'il exige.\n` +
        (missing.length > 0
          ? `  Le compte « ${choice.identifier} » ne peut pas obtenir : ${missing.join(", ")}.\n`
          : "") +
        `  Pour qu'un agent MODIFIE vos données, écrivez un outil avec son propre droit\n` +
        `  (nodefony create controller mcp --kind mcp) : ce droit apparaîtra ici.\n` +
        `  Un droit absent de la liste se demande par --scope "<droits>".${reset}\n\n`,
    );
    return this.ask({
      kind: "checkbox",
      key: "scope",
      message: "Droits accordés",
      required: true,
      choices: candidates.map((scope) => {
        const hint = SCOPE_HINTS.get(scope);
        const checked = scope === ADMIN_SCOPE_READ;
        return hint === undefined
          ? { value: scope, label: scope, checked }
          : { value: scope, label: scope, checked, hint };
      }),
    });
  }

  // ── Pose chez les agents ───────────────────────────────────────────────────

  /**
   * Les agents à servir, décidés AVANT l'émission — ou `null` si le secret
   * s'affiche seulement.
   *
   * ROTATION : un agent qui PORTE déjà la variable a été câblé un jour. Il est
   * mis à jour sans question — c'est le geste le plus fréquent — et aucun nouveau
   * n'est câblé sans qu'on le propose.
   *
   * @param opts - options reçues
   * @param otherGate - la porte n'est pas celle que la variable dessert
   * @returns les cibles, `null`, ou une `Error` à afficher
   */
  protected async pickAgents(
    opts: IMcpCredentialOptions,
    otherGate: boolean,
  ): Promise<readonly IAgentTarget[] | null | Error> {
    const requested = requestedAgents(opts.agent);
    if (requested instanceof Error) return requested;
    let write = opts.write === true;
    if (!write && !otherGate && this.asked) {
      // Proposé dans un dialogue déjà ouvert, jamais ajouté à un appel complet.
      write = await this.ask(
        {
          kind: "confirm",
          key: "write",
          message: `Poser ${MCP_TOKEN_ENV} dans la configuration des agents présents ?`,
          default: true,
        },
        { fallback: false },
      );
    }
    if (!write) return null;
    if (requested !== undefined) return requested;
    const projectRoot = this.#root();
    const present = agentsPresents({ projectRoot, exists: existsSync }).filter(
      storesSecret,
    );
    const carriers = present.filter((agent) =>
      alreadyHasKey(agent.forme, this.#contentOf(agent), MCP_TOKEN_ENV),
    );
    const added = present.filter((agent) => !carriers.includes(agent));
    if (added.length === 0) return carriers;
    if (carriers.length > 0) {
      // Là mais jamais câblés : le DIRE, sans élargir le périmètre à leur place.
      const many = added.length > 1;
      this.#say(
        opts,
        `${TONE.dim}  ${added.map((a) => a.name).join(", ")} ${many ? "sont présents mais ne portent" : "est présent mais ne porte"} ` +
          `pas encore ${MCP_TOKEN_ENV} — ajoute --agent ${added.map((a) => a.key).join(",")}.${TONE.reset}\n\n`,
      );
      return carriers;
    }
    // PREMIÈRE fois : écrire chez un autre outil se voit et se refuse. Hors
    // terminal, servir ce qui est détecté — sinon un script ne poserait rien.
    const chosen = await this.ask(
      {
        kind: "checkbox",
        key: "agent",
        message: `Poser ${this.wording.demonstrative} chez quels agents ?`,
        choices: added.map((agent) => ({
          value: agent.key,
          label: agent.name,
          hint: this.#placeOf(agent),
          checked: true,
        })),
      },
      {
        prompt: opts.json !== true,
        fallback: added.map((agent) => agent.key),
      },
    );
    return added.filter((agent) => chosen.includes(agent.key));
  }

  /**
   * Pose le secret chez les agents choisis.
   *
   * Jamais dans un fichier SUIVI par git : un secret commité est un secret
   * publié, la seule faute irrattrapable de ces commandes.
   *
   * @param value - le secret à poser
   * @param targets - agents choisis
   * @param opts - options (sous `--json`, le compte rendu va sur la sortie d'erreur)
   * @returns les clés des agents effectivement servis
   */
  protected writeForAgents(
    value: string,
    targets: readonly IAgentTarget[],
    opts: IMcpCredentialOptions,
  ): string[] {
    const served: string[] = [];
    const say = (text: string): void => this.#say(opts, text);
    const { green, yellow, dim, reset } = TONE;
    for (const target of targets) {
      if (!storesSecret(target)) {
        say(
          `${yellow}⚠ ${target.name} : rien n'est écrit dans ${target.file}${reset}\n` +
            `${dim}  Ce fichier vit dans le dépôt, et l'agent n'y lit pas de secret :\n` +
            `  il prend ${MCP_TOKEN_ENV} dans le shell d'où tu le lances.${reset}\n\n`,
        );
        continue;
      }
      const file = path.resolve(this.#rootOf(target), target.file);
      // La garde git vaut pour tout ce qui tombe DANS le projet — y compris un
      // foyer redirigé (`VIBE_HOME=<projet>/.vibe`), pas la seule portée déclarée.
      const relative = path.relative(this.#root(), file);
      const inProject =
        !relative.startsWith("..") && !path.isAbsolute(relative);
      const shown = inProject ? relative : file;
      const exposure = inProject ? this.#gitExposure(relative) : null;
      if (exposure !== null) {
        say(
          `${yellow}⚠ ${shown} ${exposure} — rien n'est écrit.${reset}\n` +
            `${dim}  Un secret commité est un secret publié.${reset}\n\n`,
        );
        continue;
      }
      try {
        // Lire d'abord, traiter l'absence ensuite : `existsSync` puis lire
        // teste un état qui peut changer avant l'usage.
        const content = poseVariable(
          target.forme,
          readIfPresentSync(file) ?? "",
          MCP_TOKEN_ENV,
          value,
        );
        if (content instanceof Error) throw content;
        // Même écriture que la clé privée du keystore : 0600, atomique.
        writeSecretSync(file, content);
      } catch (error) {
        say(
          `${yellow}⚠ ${target.file} : ${error instanceof Error ? error.message : String(error)} — rien n'est écrit.${reset}\n\n`,
        );
        continue;
      }
      // Le mode demandé est une intention (NTFS, FAT, NFS l'ignorent) : on le
      // CONSTATE, et on le dit tant que la personne peut encore agir.
      const mode = modeNonRestreint(file);
      if (typeof mode === "number") {
        say(`${yellow}⚠ ${messageNonRestreint(file, mode)}${reset}\n`);
      }
      say(
        `${green}✓ ${MCP_TOKEN_ENV} posé pour ${target.name}${reset} ` +
          `${dim}(${shown})${reset}\n` +
          `${dim}  RELANCE-le : il lit sa configuration au démarrage.${reset}\n`,
      );
      say("\n");
      served.push(target.key);
    }
    return served;
  }

  /**
   * Rend le secret à la personne : posé chez ses agents, ou affiché avec le
   * geste qui convient à la porte visée. À ne pas appeler sous `--json`.
   */
  protected deliver(
    value: string,
    resource: string,
    targets: readonly IAgentTarget[] | null,
    opts: IMcpCredentialOptions,
  ): void {
    const { yellow, dim, bold, reset } = TONE;
    const defaultResource = this.defaultResource();
    if (isCleartextResource(resource)) {
      this.write(
        `${yellow}⚠ ${resource} est en http, hors de ce poste.${reset}\n` +
          `${dim}  À chaque appel de l'agent, ${this.wording.demonstrative} traverse le réseau en clair :\n` +
          `  qui écoute peut s'en servir. Publie la porte en https (authorization.resource).${reset}\n\n`,
      );
    }
    if (targetsOtherGate(resource, defaultResource)) {
      // Ni `export NF_MCP_TOKEN=` ni `--write` : les proposer ici ferait coller
      // ce secret à la place de celui de l'outillage.
      this.write(
        `  ${value}\n\n` +
          `${dim}  Il n'ouvre que ${resource} : pose-le dans l'en-tête\n` +
          `  de l'agent qui parle à cette porte, par exemple :\n` +
          `    claude mcp add --transport http <nom> ${resource} \\\n` +
          `      --header "Authorization: Bearer <${this.wording.demonstrative}>"\n` +
          `  Pas dans ${MCP_TOKEN_ENV} : elle sert la porte ${defaultResource}.${reset}\n\n`,
      );
      return;
    }
    if (targets === null) {
      this.write(
        `  export ${MCP_TOKEN_ENV}=${value}\n\n` +
          `${dim}  --write pose la valeur chez les agents présents · nodefony ai:mcp --auth câble .mcp.json${reset}\n\n`,
      );
      return;
    }
    const served = this.writeForAgents(value, targets, opts);
    if (served.length === 0) {
      this.write(
        `${yellow}⚠ aucun agent servi — rien n'est écrit.${reset}\n` +
          `${dim}  Les agents connus rangent leur configuration ici :${reset}\n` +
          AGENT_TARGETS.filter(storesSecret)
            .map(
              (agent) =>
                `${dim}    ${agent.name} : ${this.#placeOf(agent)}${reset}\n`,
            )
            .join("") +
          `\n  Le geste qui vaut pour TOUS — dans le shell d'où tu lances l'agent :\n\n` +
          `  ${bold}export ${MCP_TOKEN_ENV}=${value}${reset}\n\n`,
      );
    } else if (served.length < targets.length) {
      // Servi chez l'un, à exporter pour l'autre : le secret ne se relit nulle part.
      this.write(`  ${bold}export ${MCP_TOKEN_ENV}=${value}${reset}\n\n`);
    }
    this.write(
      `${dim}  Vibe et Codex prennent le NOM de la variable, pas le secret — ` +
        `déclare la porte une fois :\n\n` +
        `  vibe mcp add nodefony --transport streamable-http \\\n` +
        `    --url ${resource} --api-key-env ${MCP_TOKEN_ENV}\n` +
        `  codex mcp add nodefony --url ${resource} \\\n` +
        `    --bearer-token-env-var ${MCP_TOKEN_ENV}${reset}\n\n`,
    );
  }

  /** Rappelle la commande complète, quand un dialogue vient de la composer. */
  protected showScriptLine(line: string): void {
    if (!this.asked) return;
    this.write(
      `${TONE.dim}  La même chose sans question, pour un script :${TONE.reset}\n  ${line}\n\n`,
    );
  }

  /** Le refus de `--write` vers une porte que la variable ne dessert pas. */
  protected writeRefusal(resource: string): string {
    return (
      `--write refusé pour cette porte.\n\n` +
      `  --write pose ${MCP_TOKEN_ENV}, qui sert la porte de l'outillage\n` +
      `  (${this.defaultResource()}). La porte visée est ${resource} :\n` +
      `  le secret y prendrait la place du bon, et les outils réservés de\n` +
      `  l'outillage disparaîtraient sans un mot.\n\n` +
      `  → relance sans --write, puis pose le secret dans l'en-tête de\n` +
      `    l'agent qui parle à ${resource}.`
    );
  }

  // ── Internes ───────────────────────────────────────────────────────────────

  /** Un compte rendu : sur la sortie d'erreur quand la sortie standard est du JSON. */
  #say(opts: IMcpCredentialOptions, text: string): void {
    if (opts.json === true) process.stderr.write(text);
    else this.write(text);
  }

  /** Racine du projet (le kernel la connaît ; repli sur le dossier courant). */
  #root(): string {
    return this.kernel?.path ?? process.cwd();
  }

  /** Racine où vit la configuration d'une cible — la règle est au cœur. */
  #rootOf(target: IAgentTarget): string {
    return agentRoot(target, { projectRoot: this.#root() });
  }

  /** Où un agent range sa configuration, tel qu'on l'affiche. */
  #placeOf(target: IAgentTarget): string {
    return target.scope === "projet"
      ? target.file
      : `$${target.home ?? "HOME"}/${target.file}`;
  }

  /** Contenu du fichier d'une cible, vide s'il n'existe pas ou ne se lit pas. */
  #contentOf(target: IAgentTarget): string {
    try {
      return (
        readIfPresentSync(path.resolve(this.#rootOf(target), target.file)) ?? ""
      );
    } catch {
      return "";
    }
  }

  /**
   * Ce qui ferait partir ce fichier avec le prochain commit, ou `null`. Hors
   * d'un dépôt git (application pas encore initialisée), rien à garder.
   */
  #gitExposure(file: string): string | null {
    if (!this.#git("rev-parse", "--is-inside-work-tree")) return null;
    if (this.#git("ls-files", "--error-unmatch", file)) {
      return "est SUIVI par git";
    }
    return this.#git("check-ignore", "-q", file)
      ? null
      : "n'est pas ignoré par git : ajoute-le à .gitignore, puis relance";
  }

  /** Une question à git, répondue par son code de sortie. */
  #git(...args: readonly string[]): boolean {
    return (
      spawnSync("git", [...args], { cwd: this.#root(), stdio: "ignore" })
        .status === 0
    );
  }
}
