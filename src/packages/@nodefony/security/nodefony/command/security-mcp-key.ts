import {
  ADMIN_SCOPE_READ,
  CliKernel,
  isCleartextResource,
  type IProtectedResourceInput,
} from "nodefony";
import type { UserService } from "@nodefony/user";
import type { ApiKeyService } from "../service/apiKeys";
import { ApiKeyError } from "../errors/ApiKeyError";
import {
  MCP_CREDENTIAL_OPTIONS,
  McpCredentialCommand,
  TONE,
  positiveInteger,
  scriptLine,
  splitScopes,
  targetsOtherGate,
  type IMcpCredentialOptions,
} from "./mcpCredentialCommand";

/** Nom proposé pour une clé qu'on ne nomme pas. */
const DEFAULT_KEY_NAME = "agent MCP";

/** Durées proposées, en jours — celle de la configuration s'y ajoute. */
const DURATION_CHOICES: readonly number[] = [7, 30, 90, 365];

interface IMcpKeyOptions extends IMcpCredentialOptions {
  name?: string;
  days?: string;
}

/**
 * `nodefony security:mcp:key` — émet une clé d'API qui ouvre UNE porte MCP.
 *
 * **Une clé ou un jeton ?** Le jeton (`security:mcp:token`) vit quelques
 * heures : c'est celui d'une personne devant son agent. La clé vit des semaines
 * et se révoque à l'instant : c'est celle d'un agent qui tourne sans personne.
 * La porte doit l'avoir écrit — `authorization: { apiKeys: true }`.
 *
 * La clé n'est montrée qu'une fois : l'application n'en garde que l'empreinte.
 */
class SecurityMcpKey extends McpCredentialCommand {
  protected readonly wording = { noun: "clé", demonstrative: "cette clé" };

  constructor(cli: CliKernel) {
    super(
      "security:mcp:key",
      "émet une clé d'API pour un agent sans personne",
      cli,
      {
        ...MCP_CREDENTIAL_OPTIONS,
        examples: [
          "nodefony security:mcp:key",
          "nodefony security:mcp:key admin --scope admin:read --write",
          'nodefony security:mcp:key admin --name "robot de nuit" --scope admin:read --days 30 --json',
        ],
      },
    );
    this.addArgument(
      "[identifier]",
      "compte porteur de la clé (défaut : admin)",
    );
    this.addOption(
      "-n, --name <nom>",
      `nom de la clé dans la console (défaut : « ${DEFAULT_KEY_NAME} »)`,
    );
    this.addOption(
      "-s, --scope <scopes>",
      `droits accordés, séparés par des espaces (défaut : « ${ADMIN_SCOPE_READ} » si la porte le demande)`,
    );
    this.addOption(
      "-r, --resource <uri>",
      "porte à ouvrir, et elle seule (défaut : celle de l'outillage, ou la seule qui accepte les clés)",
    );
    this.addOption(
      "--days <jours>",
      "durée de validité, en jours (défaut : celle de la configuration, 90)",
    );
    this.addOption(
      "-a, --agent <noms>",
      "agents à servir, séparés par des virgules (défaut : ceux détectés ; « none » pour aucun)",
    );
    this.addOption(
      "-w, --write",
      "pose la clé dans la configuration des agents présents",
    );
    this.addOption("-j, --json", "sortie JSON (scripts/CI)");
  }

  override async generate(
    identifierArg: string | undefined,
    opts: IMcpKeyOptions,
  ): Promise<this> {
    this.asked = false;
    const container = this.kernel?.container;
    const keys = container?.get<ApiKeyService>("apiKeys");
    const users = container?.get<UserService>("users");
    if (!keys?.isEnabled() || !users) {
      return this.refuse(
        users
          ? "les clés d'API sont désactivées — security.apiKeys.enabled"
          : "service « users » absent — cette application n'a pas de comptes.",
      );
    }
    let days = opts.days === undefined ? undefined : positiveInteger(opts.days);
    if (days === null) {
      return this.refuse(
        `--days attend un nombre de JOURS supérieur à zéro (reçu « ${opts.days} »)`,
      );
    }

    // ── La porte d'abord : sans porte qui accepte les clés, rien à demander. ──
    const declared = this.gates();
    const accepting = declared.filter((g) => g.acceptsAccessKeys === true);
    const given = opts.resource;
    if (given === undefined && accepting.length === 0) {
      return this.refuse(
        "aucune porte MCP de cette application n'accepte les clés d'API.\n\n" +
          "  Une porte le décide, dans sa définition :\n\n" +
          "      authorization: { …, apiKeys: true }\n\n" +
          "  → puis npm run build (le runtime lit le dist)\n" +
          "  → ou un jeton, que toutes acceptent : nodefony security:mcp:token",
      );
    }
    const closed = declared.find(
      (g) =>
        given !== undefined &&
        !targetsOtherGate(given, g.resource) &&
        g.acceptsAccessKeys !== true,
    );
    if (closed) {
      return this.refuse(
        `la porte ${closed.resource} n'accepte pas les clés d'API — ` +
          `écris authorization: { apiKeys: true } dans sa définition.`,
      );
    }
    const defaultResource = this.defaultResource();
    if (
      given !== undefined &&
      opts.write === true &&
      targetsOtherGate(given, defaultResource)
    ) {
      return this.refuse(this.writeRefusal(given));
    }

    const identifier = await this.pickAccount(identifierArg, users, opts);
    const user = await users.findByIdentifier(identifier);
    if (!user) {
      return this.refuse(
        `compte « ${identifier} » introuvable — crée-le : nodefony security:user:add ${identifier}`,
      );
    }

    const resource = given ?? (await this.#chooseGate(accepting, opts));
    if (resource === null) {
      return this.refuse(
        "plusieurs portes acceptent les clés — passe --resource :\n" +
          accepting.map((g) => `    ${g.resource}`).join("\n"),
      );
    }
    const otherGate = targetsOtherGate(resource, defaultResource);
    if (otherGate && opts.write === true) {
      return this.refuse(this.writeRefusal(resource));
    }

    const gate = accepting.find((g) => !targetsOtherGate(resource, g.resource));
    const scopes = await this.#chooseScopes(
      gate,
      identifier,
      user.roles,
      keys,
      opts,
    );
    if (scopes instanceof Error) return this.refuse(scopes.message);

    let name = opts.name?.trim();
    if (!name) {
      name = DEFAULT_KEY_NAME;
      if (this.mayAsk(opts)) {
        this.asked = true;
        name = await this.ask({
          kind: "input",
          key: "name",
          message: "Nom de la clé, tel que la console l'affichera",
          default: DEFAULT_KEY_NAME,
          required: true,
        });
      }
    }
    if (days === undefined && this.mayAsk(opts)) {
      days = await this.#chooseDays(
        keys.describeCapabilities().defaultExpiryDays,
      );
    }
    const targets = await this.pickAgents(opts, otherGate);
    if (targets instanceof Error) return this.refuse(targets.message);

    // ── Tout est choisi : la clé peut naître. ────────────────────────────────
    let created;
    try {
      created = await keys.createForSubject(
        identifier,
        "user",
        {
          name,
          scopes,
          audience: resource,
          ...(days === undefined ? {} : { expiresInDays: days }),
        },
        user.roles,
      );
    } catch (error) {
      if (error instanceof ApiKeyError) {
        return this.refuse(`clé refusée — ${error.message}`);
      }
      throw error;
    }

    const expiresAt =
      created.expiresAt === null ? null : new Date(created.expiresAt);
    if (opts.json) {
      const agents =
        targets === null
          ? []
          : this.writeForAgents(created.token, targets, opts);
      this.write(
        `${JSON.stringify({ id: created.id, key: created.token, name, resource, scopes, expires_at: expiresAt?.toISOString() ?? null, cleartext: isCleartextResource(resource), agents }, null, 2)}\n`,
      );
      return this;
    }

    const { bold, dim, yellow, reset } = TONE;
    this.write(
      `\n${bold}🔑 Clé d'API « ${name} »${reset} ${dim}— compte ${identifier}, porte ${resource}${reset}\n` +
        `${dim}   ${expiresAt ? `expire le ${expiresAt.toLocaleString()}` : "sans expiration"}, ${scopes.length > 0 ? `droits : ${scopes.join(" ")}` : "aucun droit réservé"}${reset}\n` +
        `${yellow}   Montrée UNE fois : l'application n'en garde que l'empreinte.${reset}\n\n`,
    );
    if (!gate) {
      this.write(
        `${yellow}⚠ Cette application ne publie pas la porte ${resource}.${reset}\n` +
          `${dim}  La clé ne servira que si une porte à cette adresse lit le même registre.${reset}\n\n`,
      );
    }
    this.deliver(created.token, resource, targets, opts);
    this.write(
      `${dim}  La révoquer : console d'administration, page « Clés d'API ». Une clé remplacée\n` +
        `  reste valable tant qu'on ne la révoque pas.${reset}\n\n`,
    );
    this.showScriptLine(
      scriptLine(this.name, [
        [null, identifier],
        ["--name", name],
        ["--scope", scopes.length > 0 ? scopes.join(" ") : undefined],
        ["--resource", resource],
        ["--days", days === undefined ? undefined : String(days)],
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

  /** La porte : la seule, celle qu'on choisit, celle de l'outillage — ou `null`. */
  async #chooseGate(
    accepting: readonly IProtectedResourceInput[],
    opts: IMcpKeyOptions,
  ): Promise<string | null> {
    const defaultResource = this.defaultResource();
    const [only] = accepting;
    if (only && accepting.length === 1) return only.resource;
    // `--write` ne sert que la porte de l'outillage : elle est déjà choisie.
    const tooling = accepting.find(
      (g) => !targetsOtherGate(g.resource, defaultResource),
    );
    if (tooling && (opts.write === true || !this.mayAsk(opts))) {
      return tooling.resource;
    }
    return this.mayAsk(opts) ? this.pickGate(accepting, defaultResource) : null;
  }

  /** Les droits : fournis, choisis parmi ceux que le compte peut obtenir, ou le défaut. */
  async #chooseScopes(
    gate: IProtectedResourceInput | undefined,
    identifier: string,
    roles: readonly string[],
    keys: ApiKeyService,
    opts: IMcpKeyOptions,
  ): Promise<string[] | Error> {
    const given = splitScopes(opts.scope);
    if (given.length > 0) return given;
    const wanted = gate?.scopesSupported ?? [];
    if (gate && wanted.length === 0) return [];
    const obtainable = keys.obtainableScopes(wanted, roles);
    if (gate && obtainable.length === 0) {
      return new Error(
        `le compte « ${identifier} » ne peut obtenir aucun des droits de cette porte (${wanted.join(", ")}) — choisis un autre compte.`,
      );
    }
    if (gate && this.mayAsk(opts)) {
      return this.pickScopes({
        identifier,
        published: wanted,
        tooling: !targetsOtherGate(gate.resource, this.defaultResource()),
        obtainable: (scopes) => keys.obtainableScopes(scopes, roles),
      });
    }
    if (obtainable.includes(ADMIN_SCOPE_READ)) return [ADMIN_SCOPE_READ];
    return new Error(
      `--scope est requis pour cette porte${obtainable.length > 0 ? ` — droits possibles : ${obtainable.join(" ")}` : ""}`,
    );
  }

  /** La durée, choisie dans une liste ; `undefined` = celle de la configuration. */
  async #chooseDays(configured: number | null): Promise<number | undefined> {
    this.asked = true;
    const choices = [
      ...new Set(
        configured === null
          ? DURATION_CHOICES
          : [...DURATION_CHOICES, configured],
      ),
    ].sort((a, b) => a - b);
    const answer = await this.ask({
      kind: "select",
      key: "days",
      message: "Durée de validité",
      default: String(configured ?? 90),
      choices: choices.map((d) => {
        const choice = { value: String(d), label: `${d} jours` };
        return d === configured
          ? Object.assign(choice, { hint: "défaut de la configuration" })
          : choice;
      }),
    });
    return Number(answer);
  }
}

export default SecurityMcpKey;
