import { parseArgs, inspect as formatValue } from "node:util";
import Command, { OptionsCommandInterface } from "../../command/Command";
import type {
  ICommandResult,
  IReadStateContext,
} from "../../command/readState";
import CliKernel from "../CliKernel";
import { SysExit } from "../../cli/sysexits";
import {
  INSPECT_SUBJECTS,
  readAdminSubject,
  type IAdminBrokerLike,
  type InspectFailure,
} from "../inspect/adminSubjects";
import {
  localOperatorCaller,
  type IAdminCaller,
} from "../adminPlane/adminCaller";
import { renderTable, type TableRow } from "../../cli/tableReport";
import { shouldColorize, usableWidth } from "../checks/report";
import {
  isMemoryFootprint,
  renderMemoryFootprint,
} from "../../service/memoryFootprint";

/**
 * `kernelEvent: "onPostReady"` — et pas `onReady`, malgré les apparences.
 *
 * Le plan d'administration est monté PAR un écouteur de `onReady`
 * (`Framework.onKernelReady`). Or l'action d'une commande intégrée est branchée
 * avant que le moindre module n'existe : à `onReady`, elle passerait donc AVANT
 * celui qui peuple le registre, et ne trouverait rien à inspecter. La phase
 * suivante est la première où le registre est garanti complet.
 *
 * Aucun serveur n'écoute pour autant : le profil console (`servers: false`, le
 * défaut) est respecté par `Kernel.initServers`.
 */
const options: OptionsCommandInterface = {
  helpGroup: "COMPRENDRE",
  examples: [
    "nodefony inspect routes",
    "nodefony inspect module http",
    "nodefony inspect config --json",
  ],
  // Le journal de cycle de vie n'est pas la sortie de cette commande : elle LIT
  // un état et le rend. Appliqué par le CLI à la commande demandée SEULE.
  quietBoot: true,
  showBanner: false,
  kernelEvent: "onPostReady",
  // Son sous-processus boote l'application : sur un serveur en crash, l'invite
  // répond au lieu de rejouer un boot qui échouerait pareil.
  prompt: "requires-app",
  agentTool: {
    description: agentDescription,
    // Structure de l'application (routes, services, clés) : ouverte à qui
    // atteint la porte. Le rôle, lui, est jugé par le plan d'administration.
    scopes: [],
    required: ["subject"],
    withoutServer: true,
  },
};

/**
 * Ce qu'un agent lit pour décider d'appeler `inspect`. Les sujets sont DÉRIVÉS
 * du registre : un sujet ajouté s'annonce sans rien réécrire.
 */
function agentDescription(): string {
  const subjects = Object.entries(INSPECT_SUBJECTS)
    .map(([key, spec]) => `- \`${key}\` : ${spec.summary}`)
    .join("\n");
  return (
    "Lit l'état RÉEL de cette application Nodefony : les routes réellement " +
    "montées, les modules chargés, les services enregistrés, la " +
    "configuration effective et la provenance de chaque valeur, les stores " +
    "de données, les entités de l'ORM. À utiliser avant d'écrire du code " +
    "qui suppose une route, un service ou une clé de configuration — la " +
    "réponse vient de l'application qui tourne, pas d'une lecture des " +
    "sources, donc elle ne peut pas se tromper sur ce qui est chargé.\n\n" +
    `Sujets disponibles :\n${subjects}`
  );
}

/**
 * Les sujets qui portent un trait donné, DÉRIVÉS du registre.
 *
 * L'aide de la commande nomme les sujets qui prennent un argument. La dériver
 * est la seule façon qu'elle ne mente pas : une liste recopiée serait juste le
 * jour où on l'écrit, et fausse au premier sujet qui gagne ou perd sa cible —
 * exactement la faute que ce ticket répare, une aide qui promet ce que le code
 * ne fait pas.
 *
 * @param trait - `param` (argument exigé) ou `filter` (argument facultatif).
 * @returns les noms de sujets concernés, dans l'ordre du registre.
 */
const subjectsWith = (trait: "param" | "filter"): string[] =>
  Object.entries(INSPECT_SUBJECTS)
    .filter(([, spec]) => spec[trait] !== undefined)
    .map(([name]) => name);

/**
 * Traduit un échec de lecture en code de sortie POSIX.
 *
 * La lecture (`readAdminSubject`) dit POURQUOI ; c'est à chaque porte de le
 * dire dans son vocabulaire — un code `sysexits` ici, un code JSON-RPC pour le
 * serveur MCP. La table des sujets, elle, n'est écrite qu'une fois.
 */
const EXIT_BY_FAILURE: Record<InspectFailure, number> = {
  "unknown-subject": SysExit.USAGE,
  "missing-target": SysExit.USAGE,
  // Un argument de trop est une faute d'usage, au même titre qu'un argument
  // manquant : la commande est mal FORMÉE, l'application n'y est pour rien.
  "target-not-supported": SysExit.USAGE,
  "producer-missing": SysExit.UNAVAILABLE,
  "endpoint-missing": SysExit.UNAVAILABLE,
  "handler-failed": SysExit.SOFTWARE,
  "not-found": SysExit.NOINPUT,
  // Ne devrait pas arriver depuis une commande locale (l'opérateur porte le
  // rôle) ; s'il arrive, c'est une faute de configuration du plan, pas une
  // faute d'usage — donc `NOPERM`, qui se distingue d'un mauvais argument.
  forbidden: SysExit.NOPERM,
};

/**
 * `nodefony inspect <sujet> [--json]` — lit l'état RÉEL de l'application, sans
 * serveur ni session.
 *
 * Pourquoi cette commande existe : l'état d'une application (ses routes, ses
 * services, sa configuration effective) est déjà exposé par le plan
 * d'administration — mais derrière HTTP, un rôle d'administrateur et un serveur
 * qui tourne. Trois obstacles pour qui travaille dans un terminal, et zéro pour
 * qui lit le code : on répond donc en devinant à partir des sources, alors que
 * la vérité est calculable en une seconde.
 *
 * Le contrôle d'accès du plan d'administration protège le RÉSEAU. Ici, il n'y a
 * pas de réseau : celui qui lance la commande a déjà le disque et la
 * configuration. La redaction, elle, s'applique quand même — elle vit DANS les
 * producteurs, pas dans le transport, donc un secret n'est pas plus lisible par
 * cette porte que par l'autre.
 *
 * 🔴 **La réponse dépend du MODE, et c'est pour cela qu'elle l'annonce.** Les
 * modules `policy:"dev"` ne sont pas chargés en production : la MÊME application
 * rend 136 routes en production et 354 en développement. Un nombre lu sans son
 * mode ne veut rien dire — mesuré, un agent a rapporté le compte d'une app en
 * marche pendant qu'un contrôle mesurait la même app bootée à froid dans l'autre
 * mode, et les deux avaient raison. L'environnement est donc écrit à côté du
 * total en rendu humain, et sur la sortie d'ERREUR en `--json` — jamais dans le
 * flux, qui doit rester parsable tel quel.
 *
 * @example
 * ```bash
 * nodefony inspect routes --json | jq '.[] | select(.methods[] == "POST")'
 * nodefony inspect module http --json
 * ```
 */
class Inspect extends Command {
  constructor(cli: CliKernel) {
    super(
      "inspect",
      "l'état réel de l'app : routes, services, config",
      cli,
      options,
    );
    // OPTIONNEL : déclaré `<sujet>`, commander refusait la commande avant
    // qu'elle existe (« missing required argument 'subject' »). Réclamé en TTY par
    // `askArgument`, qui propose la LISTE des sujets — on ne demande pas de
    // deviner un mot dans une énumération qu'on connaît.
    // `.choices(...)` DÉRIVÉ du registre, jamais recopié : il sert deux fois —
    // l'aide rend les sujets en sous-ligne sous la commande, et la complétion
    // shell les propose au TAB. Une liste écrite à la main divergerait au
    // premier sujet ajouté.
    this.addArgument(
      "[subject]",
      `sujet : ${Object.keys(INSPECT_SUBJECTS).join(" | ")}`,
    ).choices(Object.keys(INSPECT_SUBJECTS));
    // La cible sert DEUX sujets qui ne l'emploient pas pareil : un paramètre
    // exigé (`module <nom>`) ou un filtre facultatif (`routes auth`,
    // `schema http`). L'aide le dit, sinon le lecteur croit l'argument réservé
    // au premier cas — et il DÉRIVE du registre : une liste écrite à la main
    // mentirait au premier sujet qui gagne ou perd sa cible.
    this.addArgument(
      "[target]",
      `argument du sujet — exigé par : ${subjectsWith("param").join(", ")} ; ` +
        `restreint : ${subjectsWith("filter").join(", ")}`,
    );
    this.addOption("-j, --json", "sortie JSON (scriptable)");

    // ⚠️ POSÉ DANS LE CONSTRUCTEUR, ET PAS AILLEURS : le syslog est branché au
    // tout début de `Kernel.start()`, donc avant le moindre hook de cycle de
    // vie. Un silence demandé depuis `generate()` arriverait trop tard, et le
    // boot aurait déjà écrit sur la sortie standard — un `| jq` casserait sur
    // la première ligne de log. Les erreurs (sévérité ≤ 3) partent sur la
    // sortie d'erreur : elles restent visibles sans polluer le flux JSON.
    // Le constructeur tourne pour TOUTES les commandes, d'où la garde sur argv.
  }

  override async generate(
    subjectArg?: string,
    target?: string,
    opts: { json?: boolean } = {},
  ): Promise<this> {
    let subject: string;
    try {
      subject = await this.askArgument(subjectArg, {
        name: "subject",
        message: "Que veux-tu inspecter ?",
        choices: Object.keys(INSPECT_SUBJECTS),
        // `--json` va vers un script : y poser une question romprait le flux
        // que l'appelant s'apprête à parser.
        ...(opts.json ? { isTTY: false } : {}),
      });
    } catch (e) {
      this.refuseMissingArgument(e);
      return this;
    }
    // Qui lance cette commande possède déjà le processus : l'identité est
    // ÉNONCÉE ici, plus fabriquée au fond de la lecture.
    const output = await this.produce(subject, target, localOperatorCaller(), {
      json: opts.json === true,
      columns: process.stdout.columns,
    });
    if (output.failed) {
      for (const line of output.err) this.log(line, "ERROR");
    } else {
      for (const line of output.err) process.stderr.write(`${line}\n`);
      process.stdout.write(output.out);
    }
    await this.terminate(output.code);
    return this;
  }

  /**
   * Servie EN DIRECT à l'invite du superviseur : le plan d'administration du
   * SERVEUR vivant, lu par le même producteur que la CLI ({@link Inspect.produce}).
   *
   * `null` — la commande part en sous-processus — sans sujet (la CLI le
   * demande), pour l'aide, une option inconnue ou un argument de trop.
   */
  override async readState(
    args: readonly string[],
    ctx: IReadStateContext,
  ): Promise<ICommandResult | null> {
    let parsed: { json: boolean; positionals: string[] };
    try {
      const { values, positionals } = parseArgs({
        args: [...args],
        options: { json: { type: "boolean", short: "j" } },
        allowPositionals: true,
        strict: true,
      });
      parsed = { json: values.json === true, positionals };
    } catch {
      return null;
    }
    const [subject, target, ...extra] = parsed.positionals;
    if (subject === undefined || extra.length > 0) return null;
    const output = await this.produce(subject, target, ctx.caller, {
      json: parsed.json,
      columns: ctx.columns,
    });
    // Le contexte d'abord, la donnée ensuite : une part JSON reste parsable.
    // Un échec n'a pas de donnée (`out` vide) : il ne sort jamais typé JSON.
    const parts: ICommandResult["parts"] = [
      ...(output.err.length > 0
        ? [{ text: `${output.err.join("\n")}\n` }]
        : []),
      ...(output.out === ""
        ? []
        : [
            parsed.json
              ? { text: output.out, mediaType: "application/json" }
              : { text: output.out },
          ]),
    ];
    return { code: output.code, parts };
  }

  /**
   * Le producteur UNIQUE de `inspect` : la CLI écrit ce qu'il rend
   * ({@link Inspect.generate}), le serveur vivant le rend en parts
   * ({@link Inspect.readState}). Ne touche ni à la sortie standard, ni au code
   * de sortie du processus.
   *
   * @returns la donnée (`out`), le contexte ou l'erreur (`err`, une ligne par
   *   entrée), le code de sortie POSIX, et `failed` quand la lecture a échoué.
   */
  private async produce(
    subject: string,
    target: string | undefined,
    caller: IAdminCaller,
    render: { json: boolean; columns: number | undefined },
  ): Promise<IInspectOutput> {
    const broker = this.kernel?.container?.get("adminBroker") as
      IAdminBrokerLike | undefined;
    const read = await readAdminSubject(broker, subject, caller, target);

    if (!read.ok) {
      // Le message de la lecture est déjà rédigé pour un humain ; on ajoute
      // seulement la forme d'appel, que seule cette porte connaît.
      const hint =
        caller.local === true && read.reason === "missing-target"
          ? ` : nodefony inspect ${subject} <${INSPECT_SUBJECTS[subject]?.param}>`
          : "";
      // La CAUSE d'une panne de handler ne se montre qu'à l'opérateur LOCAL,
      // qui possède déjà le processus et ses journaux. Une porte distante (MCP)
      // ne la publie pas — un message d'exception porte ce que le code avait
      // sous la main.
      const why = caller.local === true && read.cause ? ` — ${read.cause}` : "";
      const err = [`${read.message}${why}${hint}`];
      // Le producteur joint souvent DE QUOI corriger l'appel (les valeurs
      // acceptées, le plan d'une page). Le taire laisse deviner ; le rendre
      // coûte une ligne.
      if (read.body !== undefined && read.body !== null) {
        err.push(JSON.stringify(read.body, null, 2));
      }
      return { code: EXIT_BY_FAILURE[read.reason], out: "", err, failed: true };
    }

    if (render.json) {
      // Le CONTEXTE part sur la sortie d'erreur, jamais dans le flux : un
      // consommateur fait `| jq '.[]'`, envelopper la donnée le casserait.
      // Même doctrine que le journal — la sortie EST le résultat, le reste
      // RACONTE. Sans cette ligne, deux mesures du même sujet dans deux modes
      // se contredisent sans que rien ne dise pourquoi.
      return {
        code: SysExit.OK,
        out: `${JSON.stringify(read.data, null, 2)}\n`,
        err: [`environnement : ${this.currentEnvironment()}`],
        failed: false,
      };
    }
    return {
      code: SysExit.OK,
      out: this.renderHuman(subject, read.data, render.columns),
      err: [],
      failed: false,
    };
  }

  /**
   * Le mode MOTEUR sous lequel cette lecture a été faite.
   *
   * Sans kernel — cas qui ne devrait pas se produire ici, la commande booted —
   * on le DIT plutôt que de deviner : une valeur inventée serait pire que pas
   * de valeur, puisqu'elle serait crue.
   *
   * @returns le nom de l'environnement, ou `"inconnu"`
   */
  private currentEnvironment(): string {
    return this.kernel?.environment ?? "inconnu";
  }

  /**
   * Rendu lisible par défaut — un tableau de lignes devient un tableau.
   *
   * Volontairement sommaire : le format qui compte est `--json`, celui qu'on
   * enchaîne. Le rendu humain sert à répondre « qu'est-ce qu'il y a là-dedans »
   * sans ouvrir un autre outil, pas à remplacer la console d'administration.
   */
  private renderHuman(
    subject: string,
    payload: unknown,
    columns: number | undefined,
  ): string {
    const color = shouldColorize(process.env, Boolean(this.kernel?.isTTY));
    if (
      INSPECT_SUBJECTS[subject]?.render === "memory" &&
      isMemoryFootprint(payload)
    ) {
      return renderMemoryFootprint(payload);
    }
    if (Array.isArray(payload)) {
      if (payload.length === 0) {
        // 🔴 La SORTIE d'une commande ne passe pas par le journal.
        //
        // Ces deux lignes étaient des `this.log(…, "INFO")`. Tant que le boot
        // déversait son propre journal, la confusion ne se voyait pas ; le jour
        // où cette commande a boché en silence (`quietBoot`), INFO est tombé —
        // et la réponse avec. Un filtre de journal ne doit jamais pouvoir
        // effacer ce qu'on est venu chercher : le journal RACONTE l'exécution,
        // la sortie EST le résultat.
        // Le mode est ici PLUS important que partout ailleurs : « aucune
        // route » en production, alors qu'il y en a en développement, est la
        // réponse qui trompe le plus.
        return `${subject} : aucun (environnement : ${this.currentEnvironment()})\n`;
      }
      if (payload.every(isTableRow)) {
        // 🔴 PAS `console.table` : il rend toutes les colonnes à leur largeur
        // naturelle, avec un index et des guillemets — mesuré ici, des lignes
        // de 900 colonnes pour `inspect routes`. Un tableau plus large que
        // l'écran n'est plus un tableau : le terminal le replie, et
        // l'alignement qui justifiait la forme disparaît. Le rendu est donc
        // BORNÉ, et bascule en fiches quand même la compression ne suffit pas.
        const lines = renderTable(payload, {
          width: usableWidth(columns),
          color,
          // Le SUJET dit comment il se lit — la commande ne connaît aucun
          // sujet par son nom. Un catalogue dont la valeur utile est une
          // phrase se rend en fiches ; tout le reste compare des lignes.
          cards: INSPECT_SUBJECTS[subject]?.render === "cards",
        });
        return (
          `${lines.join("\n")}\n\n` +
          `${payload.length} ${subject} (environnement : ${this.currentEnvironment()})\n`
        );
      }
    }
    // La couleur suit le verdict du terminal : écrite dans un tube ou dans
    // l'onglet de l'invite, une séquence ANSI forcée devient du bruit.
    return `${formatValue(payload, { depth: 4, colors: color, breakLength: usableWidth(columns) })}\n`;
  }
}

/** Ce que rend le producteur de `inspect`, avant qu'une surface l'écrive. */
interface IInspectOutput {
  readonly code: number;
  /** La donnée — sortie standard de la CLI. */
  readonly out: string;
  /** Contexte ou erreur, une ligne par entrée — sortie d'erreur de la CLI. */
  readonly err: readonly string[];
  /** La lecture a échoué : `err` porte un message d'erreur, pas un contexte. */
  readonly failed: boolean;
}

/** Une ligne de tableau : un objet non nul, pas un tableau. */
function isTableRow(value: unknown): value is TableRow {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export default Inspect;
