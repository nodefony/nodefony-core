import { CliKernel } from "nodefony";
import type { UserService } from "@nodefony/user";
import type { IFirewall } from "../contracts/IFirewall";
import type { ApiKeyService } from "../service/apiKeys";
import { ApiKeyError } from "../errors/ApiKeyError";
import {
  CREDENTIAL_OPTIONS,
  CredentialCommand,
  TONE,
  positiveInteger,
  scriptLine,
  splitScopes,
  type ICredentialOptions,
} from "./credentialCommand";

/** Nom proposé pour une clé qu'on ne nomme pas. */
const DEFAULT_KEY_NAME = "robot";

/** L'authentificateur de zone qui reconnaît une clé d'API. */
const API_KEY_AUTHENTICATOR = "apikey";

/**
 * Le catalogue des droits exigés par les routes, tel que `@nodefony/framework`
 * le pose au conteneur (contrat STRUCTUREL, lu par nom).
 */
interface IApiScopeCatalog {
  collect(): readonly { readonly scopes: readonly string[] }[];
}

interface IApiKeyOptions extends ICredentialOptions {
  name?: string;
  scope?: string;
  days?: string;
}

/**
 * `nodefony security:api:key` — crée une clé d'API pour un programme qui
 * appelle les routes de l'application.
 *
 * **Clé d'API ou clé MCP ?** Celle-ci ouvre les zones du pare-feu dont les
 * `authenticators` contiennent `apikey`, et aucune porte MCP.
 * `security:mcp:key` fait l'inverse.
 *
 * **Le compte se nomme.** Dans une zone, la clé agit avec les RÔLES de son
 * compte ; ses droits ne bornent que les routes `@RequireScope`. Un repli sur
 * `admin` donnerait en silence une clé d'administration : en script, l'absence
 * de compte est un refus.
 *
 * La clé n'est montrée qu'une fois : l'application n'en garde que l'empreinte.
 */
class SecurityApiKey extends CredentialCommand {
  protected readonly wording = { noun: "clé", demonstrative: "cette clé" };

  constructor(cli: CliKernel) {
    super("security:api:key", "crée une clé d'API pour un programme", cli, {
      ...CREDENTIAL_OPTIONS,
      examples: [
        "nodefony security:api:key",
        'nodefony security:api:key ci-bot --name "CI deploy" --scope orders:read --days 30',
        "nodefony security:api:key ci-bot --scope orders:read --json",
      ],
    });
    this.addArgument(
      "[identifier]",
      "compte porteur : la clé agit avec ses rôles (requis en script)",
    );
    this.addOption(
      "-n, --name <nom>",
      `nom de la clé dans la console (défaut : « ${DEFAULT_KEY_NAME} »)`,
    );
    this.addOption(
      "-s, --scope <scopes>",
      "droits accordés, séparés par des espaces (défaut : aucun)",
    );
    this.addOption(
      "--days <jours>",
      "durée de validité, en jours (défaut : celle de la configuration, 90)",
    );
    this.addOption("-j, --json", "sortie JSON (scripts/CI)");
  }

  override async generate(
    identifierArg: string | undefined,
    opts: IApiKeyOptions,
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

    const identifier = await this.pickAccount(identifierArg, users, opts, null);
    if (identifier === null) {
      return this.refuse(
        "compte requis : la clé agit avec ses rôles.\n\n" +
          "  nodefony security:api:key <compte> …\n\n" +
          "  → voir les comptes : nodefony security:user:list\n" +
          "  → en créer un pour ce programme : nodefony security:user:add <compte>",
      );
    }
    const user = await users.findByIdentifier(identifier);
    if (!user) {
      return this.refuse(
        `compte « ${identifier} » introuvable — crée-le : nodefony security:user:add ${identifier}`,
      );
    }

    const scopes =
      opts.scope === undefined && this.mayAsk(opts)
        ? await this.#askScopes(identifier, user.roles, keys)
        : splitScopes(opts.scope);
    const name = await this.pickKeyName(opts.name, opts, DEFAULT_KEY_NAME);
    if (days === undefined && this.mayAsk(opts)) {
      days = await this.pickDays(keys.describeCapabilities().defaultExpiryDays);
    }

    // ── Tout est choisi : la clé peut naître. ────────────────────────────────
    let created;
    try {
      created = await keys.createForSubject(
        identifier,
        "user",
        {
          name,
          scopes,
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

    const zones = this.#openZones();
    const expiresAt =
      created.expiresAt === null ? null : new Date(created.expiresAt);
    if (opts.json) {
      this.write(
        `${JSON.stringify({ id: created.id, key: created.token, name, account: identifier, scopes, expires_at: expiresAt?.toISOString() ?? null, zones: zones.map((z) => z.name) }, null, 2)}\n`,
      );
      // Le flux reste du JSON ; un script qui ne lit pas `zones` le voit quand même.
      if (zones.length === 0) process.stderr.write(this.#noZoneWarning());
      return this;
    }

    const { bold, dim, yellow, reset } = TONE;
    this.write(
      `\n${bold}🔑 Clé d'API « ${name} »${reset} ${dim}— compte ${identifier}${user.roles.length > 0 ? ` (${user.roles.join(", ")})` : ""}${reset}\n` +
        `${dim}   ${expiresAt ? `expire le ${expiresAt.toLocaleString()}` : "sans expiration"}, ${scopes.length > 0 ? `droits : ${scopes.join(" ")}` : "aucun droit : les routes @RequireScope la refuseront"}${reset}\n` +
        `${yellow}   Montrée UNE fois : l'application n'en garde que l'empreinte.${reset}\n\n` +
        `  ${created.token}\n\n` +
        `${dim}  Le programme l'envoie dans l'en-tête de chaque appel, en https :${reset}\n` +
        `  Authorization: Bearer <la clé>\n\n`,
    );
    this.write(
      zones.length === 0
        ? this.#noZoneWarning()
        : `${dim}  Elle ouvre : ${zones.map((z) => `${z.name} (${z.pattern})`).join(", ")} — et aucune porte MCP.${reset}\n\n`,
    );
    this.write(
      `${dim}  La révoquer : console d'administration, page « Clés d'API ».${reset}\n\n`,
    );
    this.showScriptLine(
      scriptLine(this.name, [
        [null, identifier],
        ["--name", name],
        ["--scope", scopes.length > 0 ? scopes.join(" ") : undefined],
        ["--days", days === undefined ? undefined : String(days)],
      ]),
    );
    return this;
  }

  /**
   * Les droits, parmi ceux que les routes exigent et que le compte peut OBTENIR.
   * Aucun n'est coché : un pouvoir se coche, il ne s'hérite pas.
   */
  async #askScopes(
    identifier: string,
    roles: readonly string[],
    keys: ApiKeyService,
  ): Promise<string[]> {
    const catalog =
      this.kernel?.container?.get<IApiScopeCatalog>("apiScopeCatalog");
    // La liste de la configuration complète celle des routes : elle peut nommer
    // un droit qu'aucun décorateur n'exige.
    const declared = [
      ...new Set([
        ...(catalog?.collect() ?? []).flatMap((group) => group.scopes),
        ...(keys.describeCapabilities().allowedScopes ?? []),
      ]),
    ];
    const candidates = keys.obtainableScopes(declared, roles);
    const missing = declared.filter((scope) => !candidates.includes(scope));
    const { dim, reset } = TONE;
    this.write(
      `\n${dim}  ` +
        (declared.length === 0
          ? "Aucune route n'exige de droit (@RequireScope) : la clé vaut les rôles du compte."
          : "Ces droits viennent des routes de l'application (@RequireScope).") +
        (missing.length > 0
          ? `\n  Le compte « ${identifier} » ne peut pas obtenir : ${missing.join(", ")}.`
          : "") +
        `${reset}\n\n`,
    );
    if (candidates.length === 0) return [];
    this.asked = true;
    return this.ask({
      kind: "checkbox",
      key: "scope",
      message:
        "Droits accordés (aucun = les routes qui en exigent un refusent)",
      choices: candidates.map((scope) => ({ value: scope, label: scope })),
    });
  }

  /** Les zones du pare-feu qu'une clé d'API ouvre. */
  #openZones(): { name: string; pattern: string }[] {
    const firewall = this.kernel?.container?.get<IFirewall>("firewall");
    return (firewall?.describe().zones ?? []).filter((zone) =>
      zone.authenticators.includes(API_KEY_AUTHENTICATOR),
    );
  }

  /** Ce qu'il faut écrire quand aucune zone n'accepte les clés. */
  #noZoneWarning(): string {
    const { yellow, dim, reset } = TONE;
    return (
      `${yellow}⚠ Aucune zone n'accepte les clés d'API : celle-ci n'ouvre rien.${reset}\n` +
      `${dim}  Dans la configuration de security, sur la zone de ton API :${reset}\n` +
      `      authenticators: ["${API_KEY_AUTHENTICATOR}"]\n\n`
    );
  }
}

export default SecurityApiKey;
