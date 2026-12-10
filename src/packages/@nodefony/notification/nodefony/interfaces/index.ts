export type { INotificationService } from "./INotificationService";
export type { INotificationUnsubscribes } from "./INotificationUnsubscribes";
export type {
  IComposedMessage,
  IComposeOptions,
  ISendTemplateOptions,
  TemplateMessage,
} from "./IComposedMessage";
export type {
  IMailAttachment,
  IMailEnvelope,
  IMailEnvelopeAttachment,
  IMailInlineAttachment,
  IMailMessage,
  IMailSourceAttachment,
  IMailTransport,
  IStoredMailAttachment,
  IStoredMailMessage,
} from "./IMailMessage";
export type { IInAppMessage } from "./IInAppMessage";
export type { IChatMessage } from "./IChatMessage";
export type { ISmsMessage, ISmsProvider } from "./ISmsMessage";
export type {
  IMobilePushMessage,
  IMobilePushProvider,
} from "./IMobilePushMessage";
export type {
  IWebPushExpiry,
  IWebPushMessage,
  IWebPushSubscription,
  WebPushUrgency,
} from "./IWebPushMessage";
export type {
  AttachmentSourceName,
  IAttachmentReadOptions,
  IAttachmentSource,
  IAttachmentSourceRegistry,
} from "./IAttachmentSource";
export type {
  IChannelDelivery,
  IDepositContext,
  INotificationChannel,
  INotificationChannelRegistry,
  INotificationTransaction,
  ISendOptions,
  IUnsubscribeLink,
  IWaitedMessage,
  IWaitOptions,
  NotificationChannelName,
  NotificationPurpose,
  RoutedMessageIds,
  RoutedNotification,
  WaitOutcome,
} from "./INotificationChannel";
