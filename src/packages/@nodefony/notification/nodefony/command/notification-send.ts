import {
  CONSOLE_DATA_RUN_PROFILE,
  CliKernel,
  Command,
  OptionsCommandInterface,
} from "nodefony";
import type { IComposedMessage } from "../interfaces/IComposedMessage";
import type { IMailMessage } from "../interfaces/IMailMessage";
import type {
  IWaitedMessage,
  WaitOutcome,
} from "../interfaces/INotificationChannel";
import type { ISmsMessage } from "../interfaces/ISmsMessage";
import { NotificationError } from "../src/errors/NotificationError";
import type NotificationService from "../service/NotificationService";

const options: OptionsCommandInterface = {
  // Le message est RANGÉ avant l'envoi quand l'application a une base : la
  // commande écrit donc des données, et les gardes du module (désinscriptions
  // comprises) ne se lisent qu'avec elle.
  runProfile: CONSOLE_DATA_RUN_PROFILE,
  helpGroup: "AGENTS ET OUTILLAGE",
  showBanner: false,
  // Après TOUS les écouteurs de `onReady` : la file est ouverte depuis
  // `onBoot`, et une application peut inscrire ses canaux jusqu'à `onReady`.
  kernelEvent: "onPostReady",
};

const GREEN = "\x1b[32m";
const YELLOW = "\x1b[33m";
const DIM = "\x1b[2m";
const BOLD = "\x1b[1m";
const RESET = "\x1b[0m";

/** Canal courriel — le défaut de la commande. */
const MAIL = "mail";

/** Canal SMS — remis par le fournisseur qu'un module de l'application inscrit. */
const SMS = "sms";

/** Canaux dont la commande sait écrire le message. */
export type SendChannel = typeof MAIL | typeof SMS;

/** Attente par défaut, en secondes. */
const DEFAULT_TIMEOUT_S = 30;

/** Options telles que commander les rend. */
export interface ISendCommandOptions {
  readonly channel?: string;
  readonly to?: string;
  readonly subject?: string;
  readonly text?: string;
  readonly html?: string;
  readonly template?: string;
  readonly locale?: string;
  readonly data?: string;
  readonly timeout?: string;
}

/** Ce que la commande enverra, une fois ses options lues. */
export type SendRequest =
  | {
      readonly kind: "message";
      readonly to: string;
      readonly message: IMailMessage;
      readonly timeoutMs: number;
    }
  | {
      readonly kind: "sms";
      readonly to: string;
      readonly message: ISmsMessage;
      readonly timeoutMs: number;
    }
  | {
      readonly kind: "template";
      /** Canal du message composé : le courriel prend tout, le SMS le texte. */
      readonly channel: SendChannel;
      readonly template: string;
      readonly to: string;
      readonly locale: string | undefined;
      /**
       * Données passées au gabarit ; `null` = pas de `--data` : celles de
       * son `preview.json`, les valeurs d'exemple que l'aperçu montre.
       */
      readonly data: Readonly<Record<string, unknown>> | null;
      readonly timeoutMs: number;
    };

/**
 * Lit les options de `notification:send` — PUR, sans service ni terminal.
 *
 * Un message s'écrit de deux façons, exclusives : à la main (sujet et texte ou
 * HTML pour un courriel, texte seul pour un SMS), ou un gabarit (`--template`,
 * `--locale`, `--data`) qui fournit les parties — un SMS n'en prend que le
 * texte. Mélanger les deux est refusé plutôt que d'en ignorer une moitié.
 * Sans `--data`, le gabarit part avec les données de son `preview.json` :
 * c'est le courriel que l'aperçu montre, et le recopier à la main en JSON sur
 * la ligne de commande n'apprenait rien.
 *
 * @param opts - options de la ligne de commande.
 * @returns la demande, ou le refus à afficher, qui nomme l'option fautive.
 */
export function readSendRequest(
  opts: ISendCommandOptions,
): SendRequest | { readonly kind: "error"; readonly reason: string } {
  const channel = opts.channel ?? MAIL;
  if (channel !== MAIL && channel !== SMS) {
    return {
      kind: "error",
      reason:
        `canal « ${channel} » : la commande envoie un courriel (--channel ${MAIL}) ou un SMS ` +
        `(--channel ${SMS}). Un autre canal s'emploie depuis le code (notifications.send).`,
    };
  }
  const to = opts.to?.trim() ?? "";
  if (to === "") {
    return {
      kind: "error",
      reason:
        channel === SMS
          ? "destinataire manquant : --to <numéro E.164, +33612345678>"
          : "destinataire manquant : --to <adresse>",
    };
  }
  const timeout = Number(opts.timeout ?? DEFAULT_TIMEOUT_S);
  if (!Number.isFinite(timeout) || timeout <= 0) {
    return {
      kind: "error",
      reason: `--timeout ${String(opts.timeout)} : un nombre de secondes > 0`,
    };
  }
  const timeoutMs = Math.round(timeout * 1000);
  if (opts.template !== undefined) {
    if (
      opts.subject !== undefined ||
      opts.text !== undefined ||
      opts.html !== undefined
    ) {
      return {
        kind: "error",
        reason:
          channel === SMS
            ? "--template fournit le texte du SMS : retire --subject, --text et --html"
            : "--template fournit le sujet, le texte et le HTML : retire --subject, --text et --html",
      };
    }
    let data: Readonly<Record<string, unknown>> | null = null;
    if (opts.data !== undefined) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(opts.data);
      } catch {
        return { kind: "error", reason: "--data : JSON illisible" };
      }
      if (
        typeof parsed !== "object" ||
        parsed === null ||
        Array.isArray(parsed)
      ) {
        return {
          kind: "error",
          reason: '--data : un objet JSON, par exemple \'{"name":"Ada"}\'',
        };
      }
      data = Object.fromEntries(Object.entries(parsed));
    }
    return {
      kind: "template",
      channel,
      template: opts.template,
      to,
      locale: opts.locale,
      data,
      timeoutMs,
    };
  }
  if (opts.locale !== undefined || opts.data !== undefined) {
    return {
      kind: "error",
      reason: "--locale et --data ne servent qu'avec --template",
    };
  }
  if (channel === SMS) {
    if (opts.subject !== undefined || opts.html !== undefined) {
      return {
        kind: "error",
        reason:
          "un SMS n'a ni sujet ni HTML : retire --subject et --html (--text seul)",
      };
    }
    if (opts.text === undefined) {
      return {
        kind: "error",
        reason: "texte manquant : --text <texte> (ou --template <nom>)",
      };
    }
    return { kind: "sms", to, message: { to, text: opts.text }, timeoutMs };
  }
  if (opts.subject === undefined) {
    return {
      kind: "error",
      reason: "sujet manquant : --subject <texte> (ou --template <nom>)",
    };
  }
  if (opts.text === undefined && opts.html === undefined) {
    return {
      kind: "error",
      reason: "corps manquant : --text <texte> et/ou --html <html>",
    };
  }
  return {
    kind: "message",
    to,
    message: {
      to,
      subject: opts.subject,
      ...(opts.text === undefined ? {} : { text: opts.text }),
      ...(opts.html === undefined ? {} : { html: opts.html }),
    },
    timeoutMs,
  };
}

/**
 * Le courriel qu'un gabarit composé donne pour un destinataire — PUR.
 *
 * @param to - destinataire.
 * @param template - nom du gabarit, pour nommer un refus.
 * @param composed - parties rendues par `compose`.
 * @returns le message du canal courriel.
 * @throws NotificationError `NOTIFICATION_TEMPLATE_INVALID` si le gabarit n'a
 *   pas de sujet : un courriel en exige un.
 */
export function mailFromTemplate(
  to: string,
  template: string,
  composed: IComposedMessage,
): IMailMessage {
  if (composed.subject === undefined) {
    throw new NotificationError(
      `le gabarit « ${template} » n'a pas de sujet (<langue>.subject.eta) — un courriel en exige un`,
      "NOTIFICATION_TEMPLATE_INVALID",
      { template },
    );
  }
  return {
    to,
    subject: composed.subject,
    ...(composed.text === undefined ? {} : { text: composed.text }),
    ...(composed.html === undefined ? {} : { html: composed.html }),
  };
}

/**
 * Le SMS qu'un gabarit composé donne pour un destinataire — PUR : sa partie
 * texte, seule ; sujet et HTML n'ont pas de sens sur un téléphone.
 *
 * @param to - numéro du destinataire.
 * @param template - nom du gabarit, pour nommer un refus.
 * @param composed - parties rendues par `compose`.
 * @returns le message du canal SMS.
 * @throws NotificationError `NOTIFICATION_TEMPLATE_INVALID` si le gabarit n'a
 *   pas de texte : un SMS en exige un.
 */
export function smsFromTemplate(
  to: string,
  template: string,
  composed: IComposedMessage,
): ISmsMessage {
  if (composed.text === undefined) {
    throw new NotificationError(
      `le gabarit « ${template} » n'a pas de texte (<langue>.text.eta) — un SMS en exige un`,
      "NOTIFICATION_TEMPLATE_INVALID",
      { template },
    );
  }
  return { to, text: composed.text };
}

/**
 * Pourquoi un canal manque, et le geste qui l'inscrit — PUR.
 *
 * @param channel - canal demandé et absent du service.
 * @returns la ligne d'erreur à afficher.
 */
export function describeMissingChannel(channel: SendChannel): string {
  return channel === SMS
    ? "canal SMS non inscrit — aucun fournisseur au démarrage : un module de l'application " +
        "l'inscrit à onKernelBoot (registerChannel(new SmsChannel(fournisseur))), voir la " +
        "page « Fournisseurs » du module notification"
    : "canal courriel non configuré — pose NF_NOTIFICATION_MAIL_URL (smtp:// ou smtps://) " +
        "et NF_NOTIFICATION_MAIL_FROM";
}

/**
 * Code de sortie d'un message encore en route mais RANGÉ : `EX_TEMPFAIL` de
 * sysexits(3) — échec passager, à ne pas relancer à l'aveugle (le message
 * partira), distinct d'un échec (1) pour un script qui veut trancher.
 */
export const EXIT_PENDING = 75;

/** Le geste qui montre la cause de chaque essai : la console tait les WARNING. */
const DEBUG_HINT =
  "la cause de chaque essai s'affiche avec -d (nodefony -d notification:send …)";

/**
 * Ce que l'issue d'un envoi dit à l'exploitant, et le code de sortie qui va
 * avec — PUR.
 *
 * Un message encore en route n'est JAMAIS un succès : la commande sert d'abord
 * à vérifier un fournisseur, et un `&&` ne doit pas conclure « configuré »
 * quand rien n'est parti. Rangé en base, il sort en {@link EXIT_PENDING} (une
 * instance de l'application le remettra) ; en mémoire, il meurt avec la
 * commande — échec.
 *
 * @param messageId - identifiant du message.
 * @param outcome - issue constatée à la fin de l'attente.
 * @param durable - le message est-il rangé en base ?
 * @param timeoutMs - attente accordée.
 * @returns la ligne à afficher et le code de sortie.
 */
export function describeOutcome(
  messageId: string,
  outcome: WaitOutcome,
  durable: boolean,
  timeoutMs: number,
): { readonly line: string; readonly exitCode: number } {
  switch (outcome) {
    case "sent":
      return {
        line: `${GREEN}✓ message remis${RESET} — ${BOLD}${messageId}${RESET}`,
        exitCode: 0,
      };
    case "failed":
      return {
        line: `✗ message ${messageId} : échec définitif — la cause est au journal ci-dessus`,
        exitCode: 1,
      };
    case "dropped":
      return {
        line: `✗ message ${messageId} : perdu, file pleine (notification.maxQueue)`,
        exitCode: 1,
      };
    case "cancelled":
      return {
        line: `✗ message ${messageId} : annulé avant la remise`,
        exitCode: 1,
      };
    case "pending":
      return durable
        ? {
            line:
              `${YELLOW}⏳ message ${messageId} pas encore remis après ${timeoutMs / 1000} s${RESET}\n` +
              `  ${DIM}rangé en base : une instance de l'application le remettra — ne pas le renvoyer${RESET}\n` +
              `  ${DIM}${DEBUG_HINT}${RESET}`,
            exitCode: EXIT_PENDING,
          }
        : {
            line:
              `✗ message ${messageId} pas encore remis après ${timeoutMs / 1000} s — ` +
              "sans base, il est perdu à l'arrêt de la commande (allonger --timeout)\n" +
              `  ${DIM}${DEBUG_HINT}${RESET}`,
            exitCode: 1,
          };
  }
}

/**
 * `nodefony notification:send` — envoie un courriel ou un SMS depuis la ligne
 * de commande : vérifier qu'un fournisseur est bien configuré, ou envoyer un
 * message ponctuel, sans écrire de code.
 *
 * Le message passe par l'envoi direct du module (`sendAndWait`) : même file,
 * mêmes gardes, mêmes réessais qu'un envoi depuis l'application. La commande
 * attend son issue (`--timeout`, 30 s par défaut), puis dit l'identifiant du
 * message et le résultat — code de sortie non nul en cas d'échec.
 */
class NotificationSend extends Command {
  constructor(cli: CliKernel) {
    super(
      "notification:send",
      "envoie un courriel ou un SMS et dit s'il est parti",
      cli,
      {
        ...options,
        examples: [
          'nodefony notification:send --to ada@example.org --subject "Essai" --text "Le fournisseur répond."',
          "nodefony notification:send --to ada@example.org --template welcome --locale fr",
          'nodefony notification:send --to ada@example.org --template welcome --data \'{"name":"Ada"}\'',
          'nodefony notification:send --channel sms --to +33612345678 --text "Sauvegarde échouée"',
        ],
      },
    );
    this.addOption("-c, --channel <name>", `canal (défaut ${MAIL})`, [
      MAIL,
      SMS,
    ]);
    this.addOption(
      "-t, --to <address>",
      "destinataire (adresse ; numéro E.164 pour un SMS)",
    );
    this.addOption("-s, --subject <text>", "sujet");
    this.addOption("--text <text>", "corps en texte");
    this.addOption("--html <html>", "corps en HTML");
    this.addOption("--template <name>", "gabarit (welcome, security:…)");
    this.addOption("--locale <tag>", "langue du gabarit (fr, en-GB…)");
    this.addOption(
      "--data <json>",
      "données du gabarit, objet JSON (défaut : son preview.json)",
    );
    this.addOption(
      "--timeout <seconds>",
      `attente maximale de l'issue (défaut ${DEFAULT_TIMEOUT_S})`,
    );
  }

  override async generate(opts: ISendCommandOptions): Promise<this> {
    const request = readSendRequest(opts);
    if (request.kind === "error") {
      this.log(request.reason, "ERROR");
      process.exitCode = 1;
      return this;
    }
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
    const channel: SendChannel =
      request.kind === "message"
        ? MAIL
        : request.kind === "sms"
          ? SMS
          : request.channel;
    const status = service.status();
    if (!status.channels.includes(channel)) {
      this.log(describeMissingChannel(channel), "ERROR");
      process.exitCode = 1;
      return this;
    }
    let result: IWaitedMessage;
    try {
      result = await this.#deliver(service, request);
    } catch (e) {
      // Un refus du module (adresse, gabarit, fournisseur) est une DÉCISION,
      // pas une panne : le message et son code, jamais une pile d'appels.
      if (e instanceof NotificationError) {
        this.log(`${e.message} (${e.code})`, "ERROR");
        process.exitCode = 1;
        return this;
      }
      throw e;
    }
    const { line, exitCode } = describeOutcome(
      result.messageId,
      result.outcome,
      status.durable,
      request.timeoutMs,
    );
    process.stdout.write(
      `\n${line}\n  ${DIM}${channel} → ${request.to}${RESET}\n`,
    );
    if (exitCode !== 0) process.exitCode = exitCode;
    return this;
  }

  /**
   * Dépose le message de la demande sur son canal et attend son issue — la
   * même file, les mêmes gardes et les mêmes réessais qu'un envoi du code.
   *
   * @throws NotificationError refus du module (destinataire, gabarit, garde du
   *   fournisseur).
   */
  async #deliver(
    service: NotificationService,
    request: SendRequest,
  ): Promise<IWaitedMessage> {
    const wait = { timeoutMs: request.timeoutMs };
    switch (request.kind) {
      case "message":
        return service.sendAndWait(MAIL, request.message, wait);
      case "sms":
        return service.sendAndWait(SMS, request.message, wait);
      case "template": {
        const composed = await this.#composeTemplate(service, request);
        return request.channel === SMS
          ? service.sendAndWait(
              SMS,
              smsFromTemplate(request.to, request.template, composed),
              wait,
            )
          : service.sendAndWait(
              MAIL,
              mailFromTemplate(request.to, request.template, composed),
              wait,
            );
      }
    }
  }

  /**
   * Compose le gabarit de la demande : avec `--data` si elle en porte, sinon
   * par l'aperçu, qui lit `preview.json` et compose par le même chemin que
   * `compose`. La source des données est dite, pour qu'un courriel parti avec
   * des valeurs d'exemple ne passe pas pour un vrai.
   *
   * @throws NotificationError gabarit introuvable, `preview.json` invalide, ou
   *   erreur de rendu (variable absente des données d'exemple).
   */
  async #composeTemplate(
    service: NotificationService,
    request: Extract<SendRequest, { kind: "template" }>,
  ): Promise<IComposedMessage> {
    if (request.data !== null) {
      return service.compose(request.template, {
        ...(request.locale === undefined ? {} : { locale: request.locale }),
        data: request.data,
      });
    }
    const preview = await service.previewTemplate(
      request.template,
      request.locale,
    );
    if (preview.error !== null) throw preview.error;
    if (preview.message === null) {
      throw new NotificationError(
        `le gabarit « ${request.template} » ne se compose pas avec ses données d'exemple`,
        "NOTIFICATION_TEMPLATE_INVALID",
        { template: request.template },
      );
    }
    process.stdout.write(
      `${DIM}données : ${preview.dataFile ?? "aucune (pas de preview.json)"} — ${preview.locale}${RESET}\n`,
    );
    return preview.message;
  }
}

export default NotificationSend;
