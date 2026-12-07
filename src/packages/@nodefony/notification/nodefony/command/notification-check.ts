import { CliKernel, Command, OptionsCommandInterface } from "nodefony";
import type { ITemplateCheck } from "../src/templates/checkTemplates";
import type NotificationService from "../service/NotificationService";

const options: OptionsCommandInterface = {
  // Aucune base, aucun port : les gabarits se lisent sur disque. Une
  // application sans base doit pouvoir contrôler ses courriels en CI.
  helpGroup: "AGENTS ET OUTILLAGE",
  showBanner: false,
  // `--json` va vers un script : le journal de démarrage n'y a pas sa place.
  quietBoot: true,
  // Après tous les écouteurs de `onReady` : les modules ont posé leurs dossiers.
  kernelEvent: "onPostReady",
};

const GREEN = "\x1b[32m";
const RED = "\x1b[31m";
const DIM = "\x1b[2m";
const BOLD = "\x1b[1m";
const RESET = "\x1b[0m";

/** Options telles que commander les rend. */
export interface ICheckCommandOptions {
  readonly locale?: string;
  readonly json?: boolean;
}

/** Forme `--json` d'un résultat : l'erreur réduite à son code et son message. */
export interface ITemplateCheckReport {
  readonly ref: string;
  readonly locale: string | null;
  readonly verdicts: ITemplateCheck["verdicts"];
  readonly error: { readonly code: string; readonly message: string } | null;
}

/**
 * Ce que la commande affiche, et son code de sortie — PUR.
 *
 * Sortie non nulle dès qu'un verdict tombe ou qu'un gabarit ne se rend pas :
 * c'est ce qui fait de la commande une barrière de CI. Aucun gabarit trouvé
 * n'est pas un succès silencieux : la sortie le dit (et reste 0, il n'y a rien
 * de faux).
 *
 * @param results - les résultats du contrôle.
 * @param json - flux JSON pour un script, sinon texte pour un humain.
 * @returns le texte à écrire sur la sortie standard et le code de sortie.
 */
export function describeChecks(
  results: readonly ITemplateCheck[],
  json: boolean,
): { readonly out: string; readonly exitCode: number } {
  const failing = results.filter(
    (result) => result.error !== null || result.verdicts.length > 0,
  ).length;
  const exitCode = failing === 0 ? 0 : 1;
  if (json) {
    const report: ITemplateCheckReport[] = results.map((result) => ({
      ref: result.ref,
      locale: result.locale,
      verdicts: result.verdicts,
      error:
        result.error === null
          ? null
          : { code: result.error.code, message: result.error.message },
    }));
    return {
      out: `${JSON.stringify({ ok: exitCode === 0, results: report }, null, 2)}\n`,
      exitCode,
    };
  }
  if (results.length === 0) {
    return {
      out:
        "Aucun gabarit de courriel trouvé — un gabarit se range dans " +
        "nodefony/notifications/<nom>/<langue>.{subject,text,html}.eta\n",
      exitCode,
    };
  }
  const lines: string[] = [];
  for (const result of results) {
    const name = `${BOLD}${result.ref}${RESET}${result.locale === null ? "" : ` (${result.locale})`}`;
    if (result.error !== null) {
      lines.push(
        `${RED}✗${RESET} ${name} — ne se rend pas : ${result.error.code}`,
      );
      for (const line of result.error.message.split("\n")) {
        lines.push(`    ${DIM}${line}${RESET}`);
      }
      continue;
    }
    if (result.verdicts.length === 0) {
      lines.push(`${GREEN}✓${RESET} ${name}`);
      continue;
    }
    lines.push(`${RED}✗${RESET} ${name} — ${result.verdicts.length} défaut(s)`);
    for (const verdict of result.verdicts) {
      lines.push(`    ${verdict.code} — ${verdict.message}`);
      if (verdict.excerpt !== "")
        lines.push(`      ${DIM}${verdict.excerpt}${RESET}`);
    }
  }
  lines.push(
    "",
    failing === 0
      ? `${GREEN}${results.length} courriel(s) contrôlé(s), rien à redire${RESET}`
      : `${RED}${failing} courriel(s) sur ${results.length} à reprendre${RESET} — ` +
          "une fonction ignorée mais sans conséquence se déclare dans notification.check.degradations",
  );
  return { out: `${lines.join("\n")}\n`, exitCode };
}

/**
 * `nodefony notification:check` — contrôle les gabarits de courriel HORS
 * LIGNE, sans Docker ni envoi : chacun dans chacune de ses langues, rendu avec
 * ses données d'exemple (`preview.json`), confronté à ce que les messageries
 * prennent en charge (48 plateformes, données caniemail.com) et aux règles qui
 * font qu'un courriel s'affiche. Sortie non nulle au premier défaut : une
 * barrière de CI.
 */
class NotificationCheck extends Command {
  constructor(cli: CliKernel) {
    super(
      "notification:check",
      "contrôle les gabarits de courriel hors ligne, contre les messageries",
      cli,
      {
        ...options,
        examples: [
          "nodefony notification:check",
          "nodefony notification:check welcome --locale fr",
          "nodefony notification:check --json",
        ],
      },
    );
    this.addArgument(
      "[template]",
      "gabarit (welcome, security:…) ; absent = tous",
    );
    this.addOption("--locale <tag>", "une seule langue (fr, en-GB…)");
    this.addOption("--json", "sortie JSON, pour un script");
  }

  override async generate(
    template: string | undefined,
    opts: ICheckCommandOptions = {},
  ): Promise<this> {
    const service =
      this.kernel?.container?.get<NotificationService>("notification");
    if (service === undefined || service === null) {
      this.log(
        'module notification absent — ajoute use("@nodefony/notification") aux modules de l\'application',
        "ERROR",
      );
      process.exitCode = 1;
      return this;
    }
    const results = await service.checkTemplates({
      template: template ?? null,
      locale: opts.locale ?? null,
    });
    const { out, exitCode } = describeChecks(results, opts.json === true);
    process.stdout.write(out);
    if (exitCode !== 0) process.exitCode = exitCode;
    return this;
  }
}

export default NotificationCheck;
