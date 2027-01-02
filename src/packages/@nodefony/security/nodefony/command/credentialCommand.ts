import {
  Command,
  CONSOLE_DATA_RUN_PROFILE,
  canAsk,
  type OptionsCommandInterface,
} from "nodefony";
import type { UserService } from "@nodefony/user";

/** Couleurs de la sortie de ces commandes. */
export const TONE = {
  green: "\x1b[32m",
  yellow: "\x1b[33m",
  dim: "\x1b[2m",
  bold: "\x1b[1m",
  reset: "\x1b[0m",
} as const;

/** Options de démarrage communes aux commandes qui émettent un secret. */
export const CREDENTIAL_OPTIONS: OptionsCommandInterface = {
  // Ces commandes LISENT des comptes, et certaines écrivent une clé : il leur faut la base.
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

/** Durées proposées, en jours — celle de la configuration s'y ajoute. */
const DURATION_CHOICES: readonly number[] = [7, 30, 90, 365];

/** Ce que toutes ces commandes reçoivent en options. */
export interface ICredentialOptions {
  json?: boolean;
}

/** Ce qui distingue le secret d'une commande de celui de l'autre, à l'écran. */
export interface ICredentialWording {
  /** « jeton », « clé ». */
  noun: string;
  /** « ce jeton », « cette clé ». */
  demonstrative: string;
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

/**
 * Ce que partagent les commandes qui émettent un secret au nom d'un compte —
 * `security:mcp:token`, `security:mcp:key`, `security:api:key`.
 *
 * **Quand la commande questionne-t-elle ?** Quand une valeur manque ET qu'un
 * terminal est là. Tout fourni en options : aucune question, même devant un
 * terminal. Sans terminal (script, CI, tube) ou sous `--json` : jamais de
 * question — un défaut sûr s'il existe, sinon un refus qui nomme l'option.
 *
 * Tout se choisit AVANT d'émettre : une question annulée ne laisse derrière elle
 * ni jeton signé, ni clé orpheline au registre.
 */
export abstract class CredentialCommand extends Command {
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
  protected mayAsk(opts: ICredentialOptions): boolean {
    return opts.json !== true && canAsk();
  }

  /**
   * Le compte porteur : l'argument, sinon une liste des comptes en terminal,
   * sinon le repli de la commande (`null` : elle n'en a pas, et refusera).
   */
  protected async pickAccount<F extends string | null>(
    given: string | undefined,
    users: UserService,
    opts: ICredentialOptions,
    fallback: F,
  ): Promise<string | F> {
    const identifier = given?.trim() ?? "";
    if (identifier) return identifier;
    // Sans terminal, rien n'est listé : le repli, sans requête.
    if (!this.mayAsk(opts)) return fallback;
    const page = await users.listPage({ limit: ACCOUNT_LIST_LIMIT });
    if (page.items.length === 0) return fallback;
    this.asked = true;
    return this.ask({
      kind: "select",
      key: "identifier",
      message: `Compte porteur — ${this.wording.noun} à son nom`,
      ...(fallback === null ? {} : { default: fallback }),
      // Une liste coupée sans un mot ferait croire que le compte n'existe pas.
      ...(page.hasNext
        ? {
            note: `${ACCOUNT_LIST_LIMIT} premiers comptes — pour un autre, passe son identifiant en argument`,
          }
        : {}),
      choices: page.items.map(accountChoice),
    });
  }

  /** Le nom d'une clé : l'option, sinon une question, sinon le nom proposé. */
  protected async pickKeyName(
    given: string | undefined,
    opts: ICredentialOptions,
    fallback: string,
  ): Promise<string> {
    const name = given?.trim();
    if (name) return name;
    if (!this.mayAsk(opts)) return fallback;
    this.asked = true;
    return this.ask({
      kind: "input",
      key: "name",
      message: "Nom de la clé, tel que la console l'affichera",
      default: fallback,
      required: true,
    });
  }

  /** La durée d'une clé, en jours, choisie dans une liste. */
  protected async pickDays(configured: number | null): Promise<number> {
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

  /** Rappelle la commande complète, quand un dialogue vient de la composer. */
  protected showScriptLine(line: string): void {
    if (!this.asked) return;
    this.write(
      `${TONE.dim}  La même chose sans question, pour un script :${TONE.reset}\n  ${line}\n\n`,
    );
  }
}
