import {
  ADMIN_SCOPE_READ,
  ADMIN_SCOPE_WRITE,
  CliKernel,
  MCP_TOKEN_ENV,
  isCleartextResource,
} from "nodefony";
import type { UserService } from "@nodefony/user";
import type TokenService from "../service/tokenService";
import {
  CREDENTIAL_OPTIONS,
  TONE,
  positiveInteger,
  scriptLine,
  splitScopes,
} from "./credentialCommand";
import {
  DEFAULT_ACCOUNT,
  McpCredentialCommand,
  readPath,
  targetsOtherGate,
  type IMcpCredentialOptions,
  type IScopeChoice,
} from "./mcpCredentialCommand";

// Le nom public historique de cette règle, désormais partagée.
export { targetsOtherGate } from "./mcpCredentialCommand";

/** Plafond d'une durée demandée en ligne de commande : 30 jours. */
const TTL_MAX_MINUTES = 30 * 24 * 60;

/**
 * Traduit `--ttl` en secondes, ou rend l'erreur à afficher.
 *
 * Exportée pour être ÉPROUVÉE : c'est une fonction pure dont chaque verdict est
 * binaire, et dont l'échec — une durée acceptée alors qu'elle est aberrante —
 * ne se verrait qu'au moment où un jeton refuse de mourir.
 *
 * @param raw - la valeur telle que tapée, ou rien
 * @returns les secondes, `undefined` si rien n'est demandé, une `Error` sinon
 */
export function ttlSeconds(
  raw: string | undefined,
): number | undefined | Error {
  if (raw === undefined) return undefined;
  const minutes = positiveInteger(raw);
  if (minutes === null) {
    return new Error(
      `--ttl attend un nombre de MINUTES supérieur à zéro (reçu « ${raw} »)`,
    );
  }
  if (minutes > TTL_MAX_MINUTES) {
    return new Error(
      `--ttl est borné à ${TTL_MAX_MINUTES} minutes (30 jours) — un jeton posé ` +
        `dans un fichier est une clé, et une clé se remplace`,
    );
  }
  return minutes * 60;
}

/**
 * Durée d'un jeton POSÉ dans un agent : 8 h, une journée de travail.
 *
 * L'en-tête d'un agent est figé, rien ne le rafraîchit : le défaut de la
 * configuration (15 min, taillé pour un client d'API qui renouvelle son jeton)
 * y produisait un 401 au bout d'un quart d'heure, qui n'accusait pas
 * l'expiration. Huit heures évitent la relance dans la journée et bornent une
 * fuite à quelques heures. Le défaut global (`jwt.accessTtlS`) ne bouge pas :
 * le relever allongerait TOUS les jetons de l'application.
 */
const AGENT_TTL_MINUTES = 8 * 60;

/**
 * Durée demandée à l'émetteur : `--ttl` explicite, sinon 8 h quand le jeton
 * part chez les agents, sinon rien — la configuration décide.
 *
 * @param raw - la valeur de `--ttl` telle que tapée, ou rien
 * @param write - le jeton sera posé dans la configuration des agents
 * @returns les secondes, `undefined` pour le défaut de configuration, une `Error` sinon
 */
export function tokenTtlSeconds(
  raw: string | undefined,
  write: boolean,
): number | undefined | Error {
  if (raw !== undefined) return ttlSeconds(raw);
  return write ? AGENT_TTL_MINUTES * 60 : undefined;
}

/** « 8 h », « 1 h 30 », « 15 min » — la durée telle qu'on la dit. */
function humanDuration(seconds: number): string {
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min`;
  const rest = minutes % 60;
  return rest === 0
    ? `${minutes / 60} h`
    : `${Math.floor(minutes / 60)} h ${rest}`;
}

interface IMcpTokenOptions extends IMcpCredentialOptions {
  ttl?: string;
}

/**
 * `nodefony security:mcp:token` — émet un jeton d'accès pour une porte de cette
 * application (la porte MCP par défaut).
 *
 * **Pourquoi une commande, et pas un `curl`.** Le jeton s'obtenait par un appel
 * au grant : trouver l'URL, composer un JSON, y mettre un mot de passe en clair
 * dans l'historique du shell, et surtout AVOIR un serveur en marche. Personne ne
 * fait ça deux fois. Ici l'application SIGNE elle-même — elle possède la clé —
 * donc : pas de serveur, pas de mot de passe, pas de réseau.
 *
 * **L'audience est celle de la porte, et ce n'est pas un détail** (RFC 8707) :
 * un jeton d'audience différente est refusé, à juste titre — c'est toute la
 * raison d'être de la liaison d'audience. La commande la vise d'elle-même,
 * `--resource` ne sert qu'à en viser une autre.
 *
 * `--write` pose la valeur là où l'AGENT la lit (gitignoré), jamais dans le
 * `.env` de l'application. Relancée, elle REMPLACE le jeton chez les agents qui
 * le portent déjà — la rotation est le geste le plus fréquent — et n'en câble
 * aucun nouveau sans le proposer.
 *
 * Pour un agent qui tourne sans personne, une clé d'API vit plus longtemps et se
 * révoque : `nodefony security:mcp:key`.
 */
class SecurityMcpToken extends McpCredentialCommand {
  protected readonly wording = { noun: "jeton", demonstrative: "ce jeton" };

  constructor(cli: CliKernel) {
    super(
      "security:mcp:token",
      `émet un jeton d'accès pour la porte MCP`,
      cli,
      {
        ...CREDENTIAL_OPTIONS,
        examples: [
          "nodefony security:mcp:token",
          "nodefony security:mcp:token --write",
          "nodefony security:mcp:token alice --scope admin:read --ttl 60",
        ],
      },
    );
    this.addArgument(
      "[identifier]",
      "compte porteur du jeton (défaut : admin)",
    );
    this.addOption(
      "-s, --scope <scopes>",
      `scopes demandés, séparés par des espaces (défaut : « ${ADMIN_SCOPE_READ} » ; ajouter « ${ADMIN_SCOPE_WRITE} » pour agir au nom d'un autre compte)`,
    );
    this.addOption(
      "-r, --resource <uri>",
      "audience visée (défaut : la porte MCP de cette application)",
    );
    this.addOption(
      "-a, --agent <noms>",
      "agents à servir, séparés par des virgules (défaut : ceux détectés ; « none » pour aucun)",
    );
    this.addOption(
      "-t, --ttl <minutes>",
      "durée de validité, en minutes (défaut : 8 h avec --write, sinon celle de la config, 15 min)",
    );
    this.addOption(
      "-w, --write",
      `pose ${MCP_TOKEN_ENV} dans la configuration des agents présents`,
    );
    this.addOption("-j, --json", "sortie JSON (scripts/CI)");
  }

  /**
   * `true` si l'application signe avec une clé ÉPHÉMÈRE (ni `keySetJson` ni
   * `dir` déclarés dans `security.jwt.keystore`).
   *
   * 🔴 C'est le piège que cette commande doit annoncer : le jeton produit est
   * parfaitement valide et n'est vérifiable par PERSONNE d'autre que le process
   * qui vient de le signer — celui-ci. Le serveur en marche a généré la sienne
   * au démarrage, et refusera ce jeton en « autorisation requise ». Mesuré :
   * deux `kid` distincts pour la même application, et un troisième après un
   * redémarrage.
   */
  #ephemeralKey(): boolean {
    const keystore = readPath(
      this.kernel?.modules,
      "security",
      "options",
      "jwt",
      "keystore",
    );
    return !readPath(keystore, "keySetJson") && !readPath(keystore, "dir");
  }

  override async generate(
    identifierArg: string | undefined,
    opts: IMcpTokenOptions,
  ): Promise<this> {
    this.asked = false;
    const container = this.kernel?.container;
    const tokens = container?.get<TokenService>("tokenService");
    const users = container?.get<UserService>("users");
    if (!tokens || !users) {
      return this.refuse(
        `service « ${!tokens ? "tokenService" : "users"} » absent — cette ` +
          `application ne provisionne pas d'émetteur de jetons.`,
      );
    }

    const identifier = await this.pickAccount(
      identifierArg,
      users,
      opts,
      DEFAULT_ACCOUNT,
    );
    const user = await users.findByIdentifier(identifier);
    if (!user) {
      return this.refuse(
        `compte « ${identifier} » introuvable — crée-le : ` +
          `nodefony security:user:add ${identifier}`,
      );
    }

    // 🔴 `--write` pose `NF_MCP_TOKEN`, la variable de la porte de l'outillage :
    // elle choisit donc la porte, et refuse d'en viser une autre AVANT d'émettre.
    const defaultResource = this.defaultResource();
    const gates = this.gates();
    const mayChoose = opts.write !== true && this.mayAsk(opts);
    const resource =
      opts.resource ??
      (mayChoose && gates.length > 1
        ? await this.pickGate(gates, defaultResource)
        : defaultResource);
    const otherGate = targetsOtherGate(resource, defaultResource);
    if (otherGate && opts.write === true) {
      return this.refuse(this.writeRefusal(resource));
    }

    // 🔴 Défaut UTILE, pas défaut vide : un jeton sans scope passerait la
    // vérification d'audience puis serait refusé à la première lecture, sans que
    // rien ne fasse soupçonner le scope. LECTURE seule : muter s'ÉCRIT
    // (`--scope "admin:read admin:write"`). Ce défaut n'accorde rien de plus —
    // `TokenService` retire ce que le porteur ne peut pas obtenir, et la sortie
    // affiche ce qui a été RÉELLEMENT accordé.
    let scopes = splitScopes(opts.scope);
    if (scopes.length === 0) {
      const gate = gates.find((g) => !targetsOtherGate(resource, g.resource));
      const choice: IScopeChoice = {
        identifier,
        published: gate?.scopesSupported ?? [],
        onDemand: gate?.onDemandScopes ?? [],
        tooling: !otherGate,
        obtainable: (wanted) => tokens.obtainableScopes(wanted, user.roles),
      };
      scopes =
        mayChoose && this.scopeCandidates(choice).length > 0
          ? await this.pickScopes(choice)
          : [ADMIN_SCOPE_READ];
    }
    // « Poser chez les agents ? » vient AVANT l'émission : la réponse décide de
    // la durée, et un jeton posé vivrait sinon 15 min.
    const targets = await this.pickAgents(opts, otherGate);
    if (targets instanceof Error) return this.refuse(targets.message);
    const ttlS = tokenTtlSeconds(opts.ttl, targets !== null);
    if (ttlS instanceof Error) return this.refuse(ttlS.message);
    let issued;
    try {
      issued = await tokens.issueTokens(user, scopes, resource, ttlS);
    } catch (e) {
      // `invalid_target` en clair. L'émetteur refuse une audience qu'il ne sert
      // pas, et il a RAISON de ne rien dire de plus (énumérer les audiences
      // acceptées donnerait la carte des ressources protégées à qui possède un
      // simple identifiant). Mais l'utilisateur, lui, mérite la cause la plus
      // fréquente : la porte MCP est servie par un module `policy: "dev"`, donc
      // elle N'EXISTE PAS en production — et le CLI boote en production quand
      // le terminal n'a pas posé `NODE_ENV`.
      const oauth =
        typeof e === "object" && e !== null && "oauthError" in e
          ? e.oauthError
          : undefined;
      if (oauth === "invalid_target") {
        // Le message dit d'abord ce que ce N'EST PAS : le premier réflexe est
        // de chercher un serveur éteint — vécu — alors que cette commande n'en
        // utilise aucun. Écarter la fausse piste coûte une ligne et fait gagner
        // le quart d'heure qu'on passerait à relancer un serveur pour rien.
        // 🔴 Le diagnostic se CONSTATE, il ne se suppose pas. Ce message a
        // longtemps accusé une seule cause — « ce terminal n'a pas posé
        // NODE_ENV » — pour TOUTES les demandes refusées, et il se contredisait
        // dans sa propre phrase : il affichait « démarré en development » juste
        // après avoir dit que l'environnement n'était pas posé. En development,
        // la cause est ailleurs, et elle est même la plus fréquente dans une
        // application NEUVE : l'audience n'est pas déclarée à l'émetteur.
        const env = this.kernel?.environment ?? "?";
        const enDev = env === "development";
        return this.refuse(
          `impossible d'émettre un jeton pour cette porte ici.\n` +
            `\n` +
            `  Ce n'est PAS un problème de serveur : cette commande n'en a pas\n` +
            `  besoin, elle signe le jeton elle-même.\n` +
            `\n` +
            `  La porte visée : ${resource}\n` +
            `  Environnement CONSTATÉ : ${env}\n` +
            `\n` +
            (enDev
              ? `  Cette application n'accepte pas cette audience. Une audience se\n` +
                `  DÉCLARE — c'est une liste blanche (RFC 8707), sans quoi tout\n` +
                `  porteur obtiendrait un jeton pour la ressource de son choix :\n` +
                `\n` +
                `      use("@nodefony/security", {\n` +
                `        jwt: { audiences: ["${resource}"] },\n` +
                `      })\n` +
                `\n` +
                `  → puis npm run build (le runtime lit le dist)\n`
              : `  La porte est servie par un module de DÉVELOPPEMENT, absent en\n` +
                `  « ${env} » : un jeton pour une porte absente n'aurait personne\n` +
                `  pour l'accepter.\n` +
                `\n` +
                `  → NODE_ENV=development nodefony security:mcp:token${opts.write ? " --write" : ""}\n`) +
            `  → ou vise une autre porte : --resource <uri>`,
        );
      }
      throw e;
    }
    const token = issued.access_token;
    // 🔴 Ce qui est RENDU, ce sont les scopes ACCORDÉS, jamais ceux demandés :
    // l'émetteur retire ceux que ce porteur ne peut pas obtenir (RFC 6749 §3.3
    // l'y autorise à condition de le dire). Afficher la demande ferait croire à
    // un pouvoir que le jeton n'a pas, et le refus arriverait plus tard, ailleurs.
    const accordes = issued.scope.split(/\s+/u).filter(Boolean);
    const nonAccordes = scopes.filter((s) => !accordes.includes(s));

    // L'heure d'EXPIRATION, à la pose comme en JSON : c'est elle qui rend le
    // futur 401 compréhensible.
    const expiresAt = new Date(Date.now() + issued.expires_in * 1000);
    if (opts.json) {
      const agents =
        targets === null ? [] : this.writeForAgents(token, targets, opts);
      this.write(
        `${JSON.stringify({ access_token: token, resource, scopes: accordes, requested: scopes, expires_in: issued.expires_in, expires_at: expiresAt.toISOString(), cleartext: isCleartextResource(resource), agents }, null, 2)}\n`,
      );
      return this;
    }

    const { yellow: YELLOW, dim: DIM, bold: BOLD, reset: RESET } = TONE;
    const w = (s: string): void => this.write(s);
    if (this.#ephemeralKey()) {
      // Avant le jeton, pas après : on ne laisse pas copier une valeur dont on
      // sait qu'elle sera refusée.
      w(
        `\n${YELLOW}⚠ Clé de signature ÉPHÉMÈRE — ce jeton sera REFUSÉ.${RESET}\n` +
          `${DIM}  Cette application n'a pas de clé persistante : chaque process en génère\n` +
          `  une au démarrage. Le jeton ci-dessous n'est vérifiable que par le process\n` +
          `  qui vient de le signer — pas par le serveur en marche, qui a la sienne.\n` +
          `  → déclare une source de clés dans nodefony.config.ts :\n` +
          `      use("@nodefony/security", { jwt: { keystore: { dir: "var/keys" } } })\n` +
          `    ou, en production, keySetJson depuis l'environnement (NF_JWT_KEYSET —\n` +
          `    npx nodefony security:secrets --jwt-keyset).${RESET}\n`,
      );
    }
    w(
      `\n${BOLD}🔑 Jeton d'accès${RESET} ${DIM}— compte ${identifier}, audience ${resource}${RESET}\n` +
        `${DIM}   valable ${humanDuration(issued.expires_in)}, expire le ${expiresAt.toLocaleString()}${accordes.length ? `, scopes : ${accordes.join(" ")}` : ", aucun scope"}${RESET}\n\n`,
    );
    if (nonAccordes.length > 0) {
      // Le silence ici produirait un 403 inexplicable à la première lecture.
      w(
        `${DIM}   ⚠️  non accordé(s) : ${nonAccordes.join(" ")} — réservé(s) au ` +
          `rôle d'administration, que le compte « ${identifier} » ne porte pas.${RESET}\n\n`,
      );
    }

    // 🔴 Le jeton ne va PAS dans le `.env` de l'application : elle est le serveur
    // de RESSOURCE, elle vérifie les jetons qu'on lui présente et n'en porte
    // aucun. Le seul lecteur est un agent, qui le cherche ailleurs.
    this.deliver(token, resource, targets, opts);
    this.showScriptLine(
      scriptLine(this.name, [
        [null, identifier],
        ["--scope", scopes.join(" ")],
        ["--resource", otherGate ? resource : undefined],
        ["--ttl", opts.ttl],
        ["--write", targets !== null],
        [
          "--agent",
          targets === null
            ? undefined
            : targets.map((t) => t.key).join(",") || "none",
        ],
      ]),
    );
    return this;
  }
}

export default SecurityMcpToken;
