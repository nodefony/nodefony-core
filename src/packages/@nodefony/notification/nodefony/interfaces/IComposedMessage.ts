import type {
  INotificationChannelRegistry,
  ISendOptions,
  NotificationChannelName,
} from "./INotificationChannel";

/**
 * Ce qu'on demande en composant un message depuis un gabarit.
 *
 * @example
 * ```ts
 * const mail = await notifications.compose("welcome", {
 *   locale: chosen ?? profile.locale,
 *   data: { name: user.name },
 * });
 * await notifications.send("mail", { to: user.email, ...mail });
 * ```
 */
export interface IComposeOptions {
  /**
   * Langue(s) du DESTINATAIRE, par ordre de préférence — jamais celle de la
   * requête qui déclenche l'envoi (ADR-0031 N11). Ordre attendu : la langue que
   * l'application choisit explicitement, sinon `IUserProfile.locale`. Absente,
   * invalide ou sans version du gabarit : la langue de l'application (`locale`).
   */
  readonly locale?:
    string | readonly (string | null | undefined)[] | null | undefined;
  /**
   * Valeurs offertes au gabarit (`<%= name %>`). Sept noms sont réservés et
   * refusés ici : `locale` (la langue retenue), `dir` (`ltr` ou `rtl`), `link`
   * (construit un lien absolu sur `notification.publicUrl`), et ceux que lit la
   * mise en page — `subject`, `body`, `css`, `width`. Pour un `sendTemplate` promotionnel, le module y
   * ajoute `unsubscribeUrl` (lien de désinscription à afficher), qu'on ne pose
   * donc pas soi-même.
   */
  readonly data?: Readonly<Record<string, unknown>>;
}

/**
 * Options de `sendTemplate` : celles de la composition (langue, valeurs) et
 * celles du dépôt (transaction, délai), en un seul objet.
 */
export interface ISendTemplateOptions extends IComposeOptions, ISendOptions {}

/**
 * Le message d'un canal SANS ce que le gabarit fournit (sujet, texte, HTML) :
 * pour un courriel, les destinataires, l'expéditeur, la réponse.
 */
export type TemplateMessage<K extends NotificationChannelName> = Omit<
  INotificationChannelRegistry[K],
  keyof IComposedMessage
>;

/**
 * Un message composé : les parties que le gabarit déclare, rendues dans la
 * langue retenue. Se répand tel quel dans le message d'un canal
 * (`{ to, ...composed }` pour un courriel).
 */
export interface IComposedMessage {
  /** Sujet, sur une seule ligne. Absent si le gabarit n'en a pas. */
  readonly subject?: string;
  /** Corps en texte brut, fins de ligne `\n`. Toujours présent avec `html`. */
  readonly text?: string;
  /** Corps HTML, valeurs échappées. */
  readonly html?: string;
}
