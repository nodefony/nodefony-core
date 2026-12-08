/**
 * @nodefony/frontend — module builder Vite multi-framework.
 *
 * Approche hybride découplée (POC `poc/frontend-child`) :
 *   - Vite tourne en process système isolé (`child_process.spawn`).
 *   - Nodefony rend l'index.html (templating natif), injecte les `<script>`
 *     Vite via le helper `FrontendService.renderTags(entryName)`.
 *   - Le navigateur tape DIRECT le port Vite pour les assets / HMR.
 *
 * Voir `nodefony/CLAUDE.md` du module pour les décisions d'archi figées.
 */
import type { IAdminRegistry } from "nodefony";
import { Kernel, Module, services } from "nodefony";
import config from "./nodefony/config/config";
import {
  defineFrontendConfig,
  frontendConfigJsonSchema,
  type IFrontendConfigInput,
} from "./nodefony/config/defineModuleConfig";
import type { IFrontendConfig } from "./nodefony/config/config";
import FrontendService from "./nodefony/service/FrontendService";
import { createFrontendAdminApi } from "./nodefony/src/FrontendAdminApi";
import FrontendBuild from "./nodefony/command/frontend-build";
import FrontendDev from "./nodefony/command/frontend-dev";
import FrontendStatus from "./nodefony/command/frontend-status";

// Augmente le registre du core (declaration merging) → `use("@nodefony/frontend", …)` typé.
declare module "nodefony" {
  interface NodefonyModuleConfig {
    "@nodefony/frontend": IFrontendConfigInput;
  }
}

@services([FrontendService])
class Frontend extends Module<IFrontendConfig> {
  constructor(kernel: Kernel) {
    super("frontend", kernel, import.meta.url, config);
    this.addCommand(FrontendBuild);
    this.addCommand(FrontendDev);
    this.addCommand(FrontendStatus);
  }

  /** JSON Schema de la config frontend → data plane admin (config riche Studio). */
  override configSchema(): unknown {
    return frontendConfigJsonSchema();
  }

  /**
   * Phase `onRegister` : valide la config (défauts + override `module-frontend`)
   * via `defineFrontendConfig`, puis la ré-assigne à `this.options` AVANT
   * l'instanciation du `@services` (`FrontendService` lit `module.options` à sa
   * construction). Plante propre avec messages clairs si la config est invalide
   * (convention Zod figée 2026-05-28).
   */
  override async onKernelRegister(): Promise<this> {
    // Aucun `try`/`catch` : `parseModuleConfig` (cœur) lève déjà une
    // `BootConfigurationError` nommant le module et la clé fautive. Le bloc qui
    // se trouvait ici la RE-EMBALLAIT en `Error` ordinaire, que le kernel absorbe
    // en développement (fail-soft) — le refus disparaissait précisément là où la
    // faute vient d'être écrite.
    this.options = defineFrontendConfig(this.options as IFrontendConfigInput);
    return this;
  }

  /**
   * Phase `onBoot` : enregistre le producteur admin (`/nodefony/frontend/api/*`)
   * auprès du broker, AVANT que framework ne monte le data plane à `onReady`.
   * Handler lazy → le statut Vite est lu à la requête (superviseur démarré à
   * `onServersReady`, bien après ce hook).
   */
  override async onKernelBoot(): Promise<this> {
    const registry = this.kernel?.container?.get("adminBroker") as
      IAdminRegistry | undefined;
    const svc = this.kernel?.container?.get("frontend") as
      FrontendService | undefined;
    if (registry && svc && !registry.has("frontend")) {
      registry.register(createFrontendAdminApi(svc));
    }
    return this;
  }

  override async onKernelReady(): Promise<this> {
    return this;
  }
}

export default Frontend;
export { Frontend };

// Service injectable.
export { FrontendService };

// Producteur admin (data plane `/nodefony/frontend/api/*`).
export {
  createFrontendAdminApi,
  buildFrontendStatus,
} from "./nodefony/src/FrontendAdminApi";
export type {
  IFrontendStatusView,
  IViteInstanceView,
} from "./nodefony/src/FrontendAdminApi";

// Builders / Supervisors / Presets — exposés pour extension par d'autres modules.
export { default as ViteBuilder } from "./nodefony/src/builders/ViteBuilder";
// Greffon de build : liste des fichiers empreints (cache figé au service) et
// variantes .br/.gz. Exporté pour l'interface PRÉ-BÂTIE d'un module
// distribué, bâtie par sa propre config Vite et non par ce service.
export { nodefonyAssetsPlugin } from "./nodefony/src/builders/assetsPlugin";
export type {
  INodefonyAssetsPlugin,
  INodefonyAssetsPluginOptions,
} from "./nodefony/src/builders/assetsPlugin";
export { default as ViteProcessSupervisor } from "./nodefony/service/ViteProcessSupervisor";
export { default as ViteConfigGenerator } from "./nodefony/service/ViteConfigGenerator";
export { default as TemplateHelper } from "./nodefony/src/template/TemplateHelper";
export { default as react19Preset } from "./nodefony/src/presets/react19-vite";
export { default as vue3Preset } from "./nodefony/src/presets/vue3-vite";
export { default as angularPreset } from "./nodefony/src/presets/angular-vite";
export { default as vanillaPreset } from "./nodefony/src/presets/vanilla-vite";
export { default as svelte5Preset } from "./nodefony/src/presets/svelte5-vite";

// Erreurs.
export {
  FrontendError,
  FrontendPresetUnknownError,
  FrontendPresetNotDescribedError,
  FrontendPluginExportError,
  FrontendSupervisorStartError,
  FrontendNoEntriesError,
  FrontendSvelteConfigConflictError,
} from "./nodefony/src/errors/FrontendError";

// Interfaces publiques.
export type {
  IFrontPreset,
  FrontPresetType,
  IVitePluginSpec,
  VitePluginOption,
} from "./nodefony/interfaces/IFrontPreset";
export type {
  IFrontBuilder,
  IFrontendModuleDeclaration,
  IResolvedFrontendEntry,
  IViteBuildOptions,
} from "./nodefony/interfaces/IFrontBuilder";
export type {
  IViteSupervisor,
  IViteSupervisorStatus,
  ViteSupervisorState,
} from "./nodefony/interfaces/IViteSupervisor";
export type { IFrontendService } from "./nodefony/interfaces/IFrontendService";

// Config — schéma Zod (source de vérité) + builder + JSON Schema (config Studio).
export {
  defineFrontendConfig,
  frontendConfigJsonSchema,
  type IFrontendConfigInput,
} from "./nodefony/config/defineModuleConfig";
export {
  frontendConfigSchema,
  type IFrontendConfig,
} from "./nodefony/config/config";
