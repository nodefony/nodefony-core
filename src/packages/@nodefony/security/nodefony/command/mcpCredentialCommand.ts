import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import {
  ADMIN_SCOPE_APIKEYS_WRITE,
  ADMIN_SCOPE_LOGS_WRITE,
  ADMIN_SCOPE_READ,
  ADMIN_SCOPE_SESSIONS_WRITE,
  ADMIN_SCOPE_USERS_WRITE,
  ADMIN_SCOPE_WEBHOOKS_WRITE,
  ADMIN_SCOPE_WRITE,
  isAdminWriteScope,
  AGENT_TARGETS,
  MCP_ENDPOINT_PATH,
  MCP_TOKEN_ENV,
  agentRoot,
  agentsPresents,
  alreadyHasKey,
  collectProtectedResources,
  isCleartextResource,
  poseVariable,
  requestedAgents,
  stripTrailingSlashes,
  type IAgentTarget,
  type IProtectedResourceInput,
} from "nodefony";
import {
  messageNonRestreint,
  modeNonRestreint,
  readIfPresentSync,
  writeSecretSync,
} from "../src/token/secretFile";
import {
  CredentialCommand,
  TONE,
  type ICredentialOptions,
} from "./credentialCommand";

/** Le compte par défaut d'un secret MCP, hors terminal. */
export const DEFAULT_ACCOUNT = "admin";

/** Ce que les deux commandes reçoivent en options. */
export interface IMcpCredentialOptions extends ICredentialOptions {
  scope?: string;
  resource?: string;
  agent?: string;
  write?: boolean;
}

/** Ce qu'il faut savoir pour proposer des droits. */
export interface IScopeChoice {
  /** Le compte porteur. */
  identifier: string;
  /** Les droits que la porte publie : ceux que ses outils exigent toujours. */
  published: readonly string[];
  /** Les droits d'écriture que ses outils exigent et qu'elle ne publie pas. */
  onDemand: readonly string[];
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
  [
    ADMIN_SCOPE_USERS_WRITE,
    "ÉCRIRE : activer, désactiver, verrouiller, déverrouiller un compte",
  ],
  [
    ADMIN_SCOPE_SESSIONS_WRITE,
    "ÉCRIRE : déconnecter une session, ou toutes celles d'un compte",
  ],
  [ADMIN_SCOPE_APIKEYS_WRITE, "ÉCRIRE : révoquer une clé d'API (définitif)"],
  [ADMIN_SCOPE_WEBHOOKS_WRITE, "ÉCRIRE : activer ou couper un webhook"],
  [
    ADMIN_SCOPE_LOGS_WRITE,
    "ÉCRIRE : changer le niveau du journal d'un module, une heure au plus",
  ],
]);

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
 */
export abstract class McpCredentialCommand extends CredentialCommand {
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
   * argument, et un droit d'écriture par domaine qu'elle n'annonce pas : sans cet
   * ajout, rien ne dirait que ces droits existent.
   */
  protected scopeCandidates(choice: IScopeChoice): string[] {
    const { published, tooling, onDemand } = choice;
    const wanted = new Set(published);
    if (tooling && published.length > 0) wanted.add(ADMIN_SCOPE_WRITE);
    for (const scope of onDemand) wanted.add(scope);
    return choice.obtainable([...wanted]);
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
        (candidates.some(isAdminWriteScope)
          ? `  Un droit « ÉCRIRE » laisse l'agent AGIR sans vous : ne cochez que le nécessaire.\n`
          : "") +
        `  Pour qu'un agent modifie VOS données, écrivez un outil avec son propre droit\n` +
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
