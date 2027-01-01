import { Kernel, Module, services } from "nodefony";
import type { IFirewallGate } from "@nodefony/http";
import config, { type IMediaConfigInput } from "./nodefony/config/config";
import {
  defineMediaConfig,
  mediaConfigJsonSchema,
} from "./nodefony/config/defineModuleConfig";

import { MediaLiveService, MediaRecordingsService } from "./nodefony/index";

/**
 * @nodefony/media — le média du navigateur (console audio, sources, lecteur,
 * enregistrement) et la moitié serveur dont il a besoin.
 *
 * Paquet publié du dépôt (`src/packages/@nodefony/media/`), verrouillé à la
 * version de ses frères. Une application le charge par le manifeste `modules`
 * de `nodefony.config.ts` ; le Kernel l'importe PAR SON NOM (`@nodefony/media`).
 */

/**
 * Rend la config du module typée à l'appel : `use("@nodefony/media", { … })`
 * dans `nodefony.config.ts` propose les clés du schéma et refuse les fautes de
 * frappe, au lieu d'avaler un `Record<string, unknown>`.
 */
declare module "nodefony" {
  interface NodefonyModuleConfig {
    "@nodefony/media": IMediaConfigInput;
  }
}

/** Nom sous lequel ce module contribue à la politique de contenu. */
const CSP_CONTRIBUTOR = "media";

/**
 * Module `@nodefony/media` : la moitié SERVEUR du média du navigateur.
 *
 * L'entrée `"."` ne tire jamais de code navigateur : celui-ci arrive par ses
 * propres sous-chemins, bâtis à part.
 *
 * @experimental Paquet EXPÉRIMENTAL : sa surface vient d'une application
 * témoin et n'a pas encore servi à d'autres. Son API peut donc changer dans une
 * version mineure de la série 10, toujours annoncé au changelog — politique de
 * compatibilité, § « Surfaces expérimentales ».
 */
@services([MediaLiveService, MediaRecordingsService])
class MediaModule extends Module {
  constructor(kernel: Kernel) {
    super("media", kernel, import.meta.url, config);
  }

  /**
   * Valide la config au boot — défauts du schéma fusionnés avec ce que l'app
   * passe dans `use()`. Une clé inconnue ou mal typée plante ICI, avec le champ
   * fautif nommé, plutôt qu'en `undefined.x` au premier appel en production.
   */
  override async onKernelRegister(): Promise<this> {
    const options = defineMediaConfig(this.options);
    this.options = options;
    this.#declareCsp(options.blobMedia, options.wasm);
    return this;
  }

  /**
   * Déclare au pare-feu ce que le média demande à la politique de contenu.
   *
   * - `blob:` pour `<audio>` et `<video>` (Media Source Extensions,
   *   enregistrement relu dans la page) : sans `media-src`, c'est
   *   `default-src 'self'` qui s'applique, et l'écran reste noir ;
   * - `'wasm-unsafe-eval'` pour compiler du WebAssembly.
   *
   * Différé à `onReady` : le pare-feu peut naître après ce module. Sans
   * `@nodefony/security`, aucune politique n'est posée : rien à déclarer.
   */
  #declareCsp(blobMedia: boolean, wasm: boolean): void {
    if (!blobMedia && !wasm) return;
    this.kernel?.once("onReady", () => {
      this.get<IFirewallGate>("firewall")?.registerCspOrigins?.(
        CSP_CONTRIBUTOR,
        {
          ...(blobMedia ? { "media-src": ["'self'", "blob:"] } : {}),
          ...(wasm ? { "script-src": ["'wasm-unsafe-eval'"] } : {}),
        },
      );
    });
  }

  /**
   * Publie le schéma de la config au Kernel. C'est par lui que le Kernel
   * applique un nom court déclaré sur un champ (`.meta({ env: "NF_…" })`) :
   * sans cette méthode, la variable apparaît dans `nodefony env` et dans
   * `.env.example`, mais le démarrage ne la lit jamais. Studio en dérive aussi
   * son formulaire d'édition.
   */
  override configSchema(): unknown {
    return mediaConfigJsonSchema();
  }
}

export default MediaModule;

// Type d'ENTRÉE de la config — c'est lui que le registre enregistre ci-dessus.
// Sans ce ré-export, `nodefony.config.ts` ne peut pas le nommer, donc pas faire
// entrer l'augmentation dans son programme : `use("@nodefony/media", { … })`
// accepterait alors n'importe quelle clé, que Zod retirerait en silence au boot.
export type { IMediaConfigInput } from "./nodefony/config/config";

// Les deux services et leurs contrats, un par un.
export {
  MediaLiveService,
  MediaRecordingsService,
  mediaLiveConfigSchema,
  mediaRecordingsConfigSchema,
} from "./nodefony/index";
export type {
  IMediaClock,
  IMediaLive,
  IMediaLiveConfig,
  IMediaLiveEnd,
  IMediaLiveGroup,
  IMediaLiveOpenOptions,
  IMediaLiveOpening,
  IMediaLiveProcess,
  IMediaLiveProducer,
  IMediaLiveProgress,
  IMediaLiveRun,
  IMediaLiveStatus,
  IMediaRecordings,
  IMediaRecordingsConfig,
  MediaLiveClosing,
  MediaLiveEvent,
} from "./nodefony/index";
