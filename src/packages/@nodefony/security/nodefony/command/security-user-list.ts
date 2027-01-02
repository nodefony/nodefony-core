import { Console } from "node:console";
import { Writable } from "node:stream";
import { parseArgs } from "node:util";
import {
  CONSOLE_DATA_RUN_PROFILE,
  OptionsCommandInterface,
  CliKernel,
  Command,
  type ICommandResult,
} from "nodefony";
import type { UserService } from "@nodefony/user";

const options: OptionsCommandInterface = {
  // Cette commande LIT ou ÉCRIT des comptes : il lui faut la base.
  runProfile: CONSOLE_DATA_RUN_PROFILE,
  helpGroup: "COMPTES ET SECRETS",
  showBanner: false,
  kernelEvent: "onReady",
  // Le journal de cycle de vie n'est pas la sortie : ici la sortie est la liste.
  quietBoot: true,
};

const DIM = "\x1b[2m";
const BOLD = "\x1b[1m";
const RESET = "\x1b[0m";

/** Défaut volontairement BORNÉ — une liste se borne, toujours. */
const DEFAULT_LIMIT = 50;

/** Plafond d'une lecture servie par le SERVEUR (invite, agent) : sa mémoire est partagée. */
const LIVE_MAX_LIMIT = 500;

/** Les filtres de la liste, tels que les options les portent. */
interface IUserListOptions {
  query?: string;
  role?: string;
  limit?: string;
  json?: boolean;
}

/**
 * `console.table` rendu dans une chaîne : la CLI et l'invite écrivent le MÊME
 * tableau. La console écrit en synchrone dans son flux, qui ne fait que garder.
 */
function tableText(rows: readonly object[]): string {
  const chunks: string[] = [];
  const sink = new Writable({
    write(chunk: Buffer | string, _encoding, done) {
      chunks.push(String(chunk));
      done();
    },
  });
  new Console({ stdout: sink, stderr: sink, colorMode: false }).table(rows);
  return chunks.join("");
}

/**
 * `nodefony security:user:list` — qui a un compte dans cette application.
 *
 * **Lister n'est pas une fuite, et c'était la question.** Cette commande
 * s'exécute sur la machine qui possède déjà la base : elle ne divulgue rien que
 * son utilisateur ne puisse lire avec un client SQL. Ce qui serait dangereux est
 * ailleurs, et gardé ici : **jamais le hachage du mot de passe**, jamais les
 * secrets de second facteur, jamais les jetons d'un fournisseur social. La
 * sortie est composée champ par champ — un `console.table(user)` livrerait le
 * credential, parce que le repository, lui, le voit.
 *
 * Le contraire — ne pas pouvoir lister — a un coût réel : on crée un compte, on
 * ne voit pas ce qu'on a créé, et on recommence en doublon.
 *
 * La pagination est NATIVE (`users.listPage`) : jamais un `find()` complet
 * ramené en mémoire, indolore sur trois comptes et fatal sur cent mille.
 */
class SecurityUserList extends Command {
  constructor(cli: CliKernel) {
    super(
      "security:user:list",
      "liste les comptes : identifiant, rôles, état",
      cli,
      {
        ...options,
        examples: [
          "nodefony security:user:list",
          "nodefony security:user:list --role ROLE_ADMIN --json",
        ],
      },
    );
    this.addOption(
      "-q, --query <texte>",
      "filtre sur l'identifiant (sous-chaîne, insensible à la casse)",
    );
    this.addOption("-r, --role <role>", "n'affiche que les porteurs d'un rôle");
    this.addOption(
      "-l, --limit <n>",
      `nombre maximum de comptes (défaut ${DEFAULT_LIMIT})`,
    );
    this.addOption("-j, --json", "sortie JSON (scripts/CI)");
  }

  override async generate(opts: IUserListOptions): Promise<this> {
    const text = await this.#produce(opts);
    if (text === null) {
      this.log(
        `service « users » absent — l'application ne provisionne pas son ` +
          `annuaire utilisateurs.`,
        "ERROR",
      );
      process.exitCode = 1;
      return this;
    }
    process.stdout.write(text);
    return this;
  }

  /**
   * Servie EN DIRECT à l'invite du superviseur : la base que le serveur a
   * déjà ouverte, lue par le même producteur que la CLI. Lecture bornée
   * (`listPage`). `null` — la commande part en sous-processus — pour l'aide,
   * une option inconnue, un argument, ou sans service `users`.
   */
  override async readState(
    args: readonly string[],
  ): Promise<ICommandResult | null> {
    let opts: IUserListOptions;
    try {
      const { values, positionals } = parseArgs({
        args: [...args],
        options: {
          query: { type: "string", short: "q" },
          role: { type: "string", short: "r" },
          limit: { type: "string", short: "l" },
          json: { type: "boolean", short: "j" },
        },
        allowPositionals: true,
        strict: true,
      });
      if (positionals.length > 0) return null;
      opts = values;
      if (Number.parseInt(opts.limit ?? "", 10) > LIVE_MAX_LIMIT) {
        opts.limit = String(LIVE_MAX_LIMIT);
      }
    } catch {
      return null;
    }
    const text = await this.#produce(opts);
    if (text === null) return null;
    return {
      code: 0,
      parts: [opts.json ? { text, mediaType: "application/json" } : { text }],
    };
  }

  /**
   * Le producteur UNIQUE de la liste : la CLI l'écrit, l'invite le rend en
   * part `text`.
   *
   * @returns le texte, ou `null` sans service `users`.
   */
  async #produce(opts: IUserListOptions): Promise<string | null> {
    const users = this.kernel?.container?.get("users") as
      UserService | undefined;
    if (!users) return null;

    const limit = Number.parseInt(opts.limit ?? "", 10);
    const page = await users.listPage({
      limit: Number.isInteger(limit) && limit > 0 ? limit : DEFAULT_LIMIT,
      ...(opts.query ? { q: opts.query } : {}),
      ...(opts.role ? { role: opts.role } : {}),
    });

    // 🔴 Projection EXPLICITE, champ par champ. Le repository est la frontière
    // du credential : il voit `password`. Rendre l'entité telle quelle — ou la
    // passer à `console.table` — publierait le hachage dans un terminal, un
    // journal de CI ou un copier-coller.
    const rows = page.items.map((u) => ({
      identifiant: u.identifier,
      rôles: u.roles.join(", ") || "—",
      // `isActive()`/`isLocked()` sont des MÉTHODES du contrat `IUser` — pas
      // des colonnes. Lire `u.enabled` compilait chez d'autres ORM et rendait
      // `undefined` ici : un compte désactivé se serait affiché « actif ».
      actif: u.isActive() ? "oui" : "non",
      verrouillé: u.isLocked() ? "OUI" : "—",
      id: u.id,
    }));

    if (opts.json) {
      return `${JSON.stringify({ items: rows, hasNext: page.hasNext }, null, 2)}\n`;
    }

    if (rows.length === 0) {
      return (
        `aucun compte${opts.query || opts.role ? " pour ce filtre" : ""} — ` +
        `nodefony security:user:add <identifiant>\n`
      );
    }

    return (
      `\n${BOLD}👤 Comptes${RESET}\n` +
      tableText(rows) +
      `${rows.length} compte(s)` +
      (page.hasNext
        ? `${DIM} — page bornée, il y en a d'autres (--limit)${RESET}`
        : "") +
      `\n\n`
    );
  }
}

export default SecurityUserList;
