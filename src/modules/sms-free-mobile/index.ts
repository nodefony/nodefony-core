import { Kernel, Module } from "nodefony";
import type { INotificationService } from "@nodefony/notification";
import config, {
  type ISmsFreeMobileConfig,
  type ISmsFreeMobileConfigInput,
} from "./nodefony/config/config";
import {
  defineSmsFreeMobileConfig,
  smsFreeMobileConfigJsonSchema,
} from "./nodefony/config/defineModuleConfig";
import { createFreeMobileSmsChannel } from "./nodefony/src/FreeMobileSmsProvider";

/**
 * sms-free-mobile — fournisseur SMS de l'API « Notifications par
 * SMS » de Free Mobile, module LOCAL de l'application (privé, jamais publié).
 *
 * Il inscrit au canal `sms` de `@nodefony/notification` un fournisseur qui
 * n'écrit qu'à la ligne de l'abonné : une alerte à l'exploitant. C'est aussi le
 * modèle d'un fournisseur — un module qui lit sa config, bâtit le canal et
 * l'inscrit à `onKernelBoot`, AVANT `onReady` où la file reprend les messages
 * rangés en base.
 */

declare module "nodefony" {
  interface NodefonyModuleConfig {
    "sms-free-mobile": ISmsFreeMobileConfigInput;
  }
}

class SmsFreeMobileModule extends Module<ISmsFreeMobileConfig> {
  constructor(kernel: Kernel) {
    super("sms-free-mobile", kernel, import.meta.url, config);
  }

  /**
   * Valide la config au boot : un jeu d'identifiants incomplet ou une ligne
   * qui n'est pas un mobile français interrompt le démarrage, en nommant la
   * variable ; `0612345678` est ramené à `+33612345678`.
   */
  override async onKernelRegister(): Promise<this> {
    this.options = defineSmsFreeMobileConfig(this.options);
    return this;
  }

  /**
   * Inscrit le canal `sms` quand la config porte les trois identifiants ; sans
   * eux, le module reste inerte et le dit une fois.
   */
  override async onKernelBoot(): Promise<this> {
    const { enabled, user, key, owner, endpoint, timeoutMs } = this.config;
    if (!enabled) return this;
    if (user === undefined || key === undefined || owner === undefined) {
      this.log(
        "canal « sms » non inscrit : NF_SMS_FREE_MOBILE_USER, NF_SMS_FREE_MOBILE_KEY et NF_SMS_FREE_MOBILE_OWNER absentes",
        "INFO",
      );
      return this;
    }
    const notifications =
      this.kernel?.container?.get<INotificationService>("notification");
    if (!notifications) {
      this.log(
        "canal « sms » non inscrit : @nodefony/notification n'est pas déclaré dans nodefony.config.ts",
        "WARNING",
      );
      return this;
    }
    notifications.registerChannel(
      createFreeMobileSmsChannel(
        { user, key, owner, endpoint, timeoutMs },
        (message, severity) => void this.log(message, severity),
      ),
    );
    return this;
  }

  /** Publie le schéma de la config (noms courts `NF_SMS_FREE_MOBILE_*`). */
  override configSchema(): unknown {
    return smsFreeMobileConfigJsonSchema();
  }
}

export default SmsFreeMobileModule;

export type { ISmsFreeMobileConfigInput } from "./nodefony/config/config";
export {
  classifyFreeMobileStatus,
  createFreeMobileSmsChannel,
  FreeMobileSmsProvider,
  type FreeMobileLog,
  type IFreeMobileSettings,
} from "./nodefony/src/FreeMobileSmsProvider";
