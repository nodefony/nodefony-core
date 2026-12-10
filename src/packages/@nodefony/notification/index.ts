import { Kernel, Module, services } from "nodefony";
import { controllers } from "@nodefony/framework";
import config, {
  type INotificationConfigInput,
} from "./nodefony/config/config";
import {
  defineNotificationConfig,
  notificationConfigJsonSchema,
} from "./nodefony/config/defineModuleConfig";
import NotificationService from "./nodefony/service/NotificationService";
import NotificationSend from "./nodefony/command/notification-send";
import NotificationCheck from "./nodefony/command/notification-check";
import { mountUnsubscribeRoute } from "./nodefony/controller/UnsubscribeController";
import { mountPreviewRoutes } from "./nodefony/controller/PreviewController";
import type { INotificationService } from "./nodefony/interfaces/INotificationService";

/**
 * @nodefony/notification — Joindre un utilisateur — envoi direct par canal ou notification routée, rangée en base avant l'envoi
 *
 * Paquet publié du dépôt (`src/packages/@nodefony/notification/`), verrouillé à la
 * version de ses frères. Une application le charge par le manifeste `modules`
 * de `nodefony.config.ts` ; le Kernel l'importe PAR SON NOM (`@nodefony/notification`).
 */

/**
 * Rend la config du module typée à l'appel : `use("@nodefony/notification", { … })`
 * dans `nodefony.config.ts` propose les clés du schéma et refuse les fautes de
 * frappe, au lieu d'avaler un `Record<string, unknown>`.
 */
declare module "nodefony" {
  interface NodefonyModuleConfig {
    "@nodefony/notification": INotificationConfigInput;
  }
}

// `this.notifications` d'un contrôleur rend ce service, typé : le framework
// n'en dépend pas, c'est ce module qui se décrit à lui.
declare module "@nodefony/framework" {
  interface IControllerNotifications extends INotificationService {}
}

// Les controllers du module se déclarent ici — `nodefony create controller <nom>
// --module notification` les ajoute à cette liste (et à ce dossier) tout seul.
@controllers([])
@services([NotificationService])
class NotificationModule extends Module {
  constructor(kernel: Kernel) {
    super("notification", kernel, import.meta.url, config);
    this.addCommand(NotificationSend);
    this.addCommand(NotificationCheck);
  }

  /**
   * Valide la config au boot — défauts du schéma fusionnés avec ce que l'app
   * passe dans `use()`. Une clé inconnue ou mal typée plante ICI, avec le champ
   * fautif nommé, plutôt qu'en `undefined.x` au premier appel en production.
   */
  override async onKernelRegister(): Promise<this> {
    const options = defineNotificationConfig(this.options);
    this.options = options;
    // La route qui reçoit le clic n'existe que si un lien peut exister : sans
    // clé, aucun jeton ne s'ouvre et la route n'aurait rien à servir.
    if (options.enabled && options.unsubscribe.secret !== null) {
      mountUnsubscribeRoute(this, options.unsubscribe.path);
    }
    // Aperçu des gabarits : en développement seulement, refusé AU MONTAGE.
    mountPreviewRoutes(this, this.kernel?.environment);
    return this;
  }

  /**
   * Publie le schéma de la config au Kernel. C'est par lui que le Kernel
   * applique un nom court déclaré sur un champ (`.meta({ env: "NF_…" })`) :
   * sans cette méthode, la variable apparaît dans `nodefony env` et dans
   * `.env.example`, mais le démarrage ne la lit jamais. Studio en dérive aussi
   * son formulaire d'édition.
   */
  override configSchema(): unknown {
    return notificationConfigJsonSchema();
  }
}

export default NotificationModule;

// Type d'ENTRÉE de la config — c'est lui que le registre enregistre ci-dessus.
// Sans ce ré-export, `nodefony.config.ts` ne peut pas le nommer, donc pas faire
// entrer l'augmentation dans son programme : `use("@nodefony/notification", { … })`
// accepterait alors n'importe quelle clé, que Zod retirerait en silence au boot.
export type { INotificationConfigInput } from "./nodefony/config/config";

export { default as NotificationService } from "./nodefony/service/NotificationService";
export {
  Notifier,
  NOTIFICATION_FORMAT_VERSION,
  NOTIFICATION_QUEUE,
} from "./nodefony/src/Notifier";
export type {
  INotifierOptions,
  INotifierStatus,
  NotifierLogSeverity,
} from "./nodefony/src/Notifier";
export { MemoryChannel } from "./nodefony/src/channels/MemoryChannel";
export type { IMemoryDelivery } from "./nodefony/src/channels/MemoryChannel";
export { MailChannel, MAIL_CHANNEL } from "./nodefony/src/channels/MailChannel";
export type { IMailChannelOptions } from "./nodefony/src/channels/MailChannel";
export {
  IN_APP_CHANNEL,
  IN_APP_DATA_MAX_BYTES,
} from "./nodefony/src/channels/InAppChannel";
export type { IRealtimePublisher } from "./nodefony/src/channels/InAppChannel";
export {
  CHAT_CHANNEL,
  CHAT_BODY_MAX_BYTES,
} from "./nodefony/src/channels/ChatChannel";
export {
  WEB_PUSH_CHANNEL,
  WEB_PUSH_DEFAULT_TTL,
} from "./nodefony/src/channels/WebPushChannel";
export { WEB_PUSH_MAX_PLAINTEXT_BYTES } from "./nodefony/src/channels/webPushCrypto";
export {
  SmsChannel,
  MemorySmsProvider,
  SMS_CHANNEL,
  SMS_TEXT_MAX_LENGTH,
  checkSmsMessage,
  isE164,
} from "./nodefony/src/channels/SmsChannel";
export type {
  ISmsChannelOptions,
  IMemorySmsProviderOptions,
} from "./nodefony/src/channels/SmsChannel";
export {
  MobilePushChannel,
  MemoryMobilePushProvider,
  MOBILE_PUSH_CHANNEL,
  MOBILE_PUSH_PAYLOAD_MAX_BYTES,
  checkMobilePushMessage,
} from "./nodefony/src/channels/MobilePushChannel";
export type {
  IMobilePushChannelOptions,
  IMemoryMobilePushProviderOptions,
} from "./nodefony/src/channels/MobilePushChannel";
export type {
  AttachmentSourceLookup,
  IAttachmentLimits,
} from "./nodefony/src/channels/mailAttachments";
export {
  DiskAttachmentSource,
  DISK_ATTACHMENT_SOURCE,
} from "./nodefony/src/attachments/DiskAttachmentSource";
export { NotificationError } from "./nodefony/src/errors/NotificationError";
export {
  default as UnsubscribeController,
  UNSUBSCRIBE_ROUTE,
} from "./nodefony/controller/UnsubscribeController";
export type { IUnsubscribeClaim } from "./nodefony/src/unsubscribe/UnsubscribeLinks";
export type { IUnsubscribeRequest } from "./nodefony/src/unsubscribe/unsubscribeEndpoint";
export {
  TemplateComposer,
  createLinkBuilder,
} from "./nodefony/src/templates/TemplateComposer";
export type {
  ITemplateComposerOptions,
  ITemplatePreview,
  ITemplateSummary,
} from "./nodefony/src/templates/TemplateComposer";
export {
  default as PreviewController,
  PREVIEW_INDEX_ROUTE,
  PREVIEW_TEMPLATE_ROUTE,
} from "./nodefony/controller/PreviewController";
export {
  DEFAULT_HTML_LAYOUT,
  LAYOUT_PALETTE,
  LAYOUT_STYLESHEET,
} from "./nodefony/src/templates/defaultLayout";
export {
  checkEmail,
  EMAIL_DEGRADATIONS,
  EMAIL_MESSAGE_LIMIT_BYTES,
  EMAIL_STYLE_LIMIT_BYTES,
} from "./nodefony/src/templates/checkEmail";
export type {
  EmailCheckCode,
  IEmailCheckOptions,
  IEmailCheckVerdict,
  IEmailClientSupport,
} from "./nodefony/src/templates/checkEmail";
export type {
  ITemplateCheck,
  ITemplateCheckFilter,
} from "./nodefony/src/templates/checkTemplates";
export type * from "./nodefony/interfaces";
