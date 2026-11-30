import {
  Kernel,
  Module,
  services,
  type IAdminBrokerLike,
  type IMcpTool,
} from "nodefony";
import { controllers } from "@nodefony/framework";
import config, { type ILangchainConfigInput } from "./nodefony/config/config";
import {
  defineLangchainConfig,
  langchainConfigJsonSchema,
} from "./nodefony/config/defineModuleConfig";
import LangchainService from "./nodefony/service/LangchainService";
import LangchainController from "./nodefony/controllers/LangchainController";
import LangchainPageController from "./nodefony/controllers/LangchainPageController";
import { registerLangchainPageEntry } from "./nodefony/frontend/registerLangchainPageEntry";
import { createUsersTool, mcpTools } from "./nodefony/mcp/mcp-tools";
import McpController from "./nodefony/controllers/McpController";

/**
 * @nodefony/langchain — Agent LangChain hébergé par Nodefony : il se sert des outils MCP de l'application
 *
 * Module applicatif : un workspace npm à part entière
 * (`src/modules/langchain/`), chargé par le manifeste `modules` de
 * `nodefony.config.ts`. Le Kernel l'importe PAR SON NOM (`@nodefony/langchain`) —
 * d'où le workspace, qui le rend résolvable.
 */

/**
 * Rend la config du module typée à l'appel : `use("@nodefony/langchain", { … })`
 * dans `nodefony.config.ts` propose les clés du schéma et refuse les fautes de
 * frappe, au lieu d'avaler un `Record<string, unknown>`.
 */
declare module "nodefony" {
  interface NodefonyModuleConfig {
    "@nodefony/langchain": ILangchainConfigInput;
  }
}

// Les controllers du module se déclarent ici — `nodefony create controller <nom>
// --module langchain` les ajoute à cette liste (et à ce dossier) tout seul.
@controllers([LangchainController, LangchainPageController, McpController])
@services([LangchainService])
class LangchainModule extends Module {
  constructor(kernel: Kernel) {
    super("langchain", kernel, import.meta.url, config);
  }

  /**
   * Valide la config au boot — défauts du schéma fusionnés avec ce que l'app
   * passe dans `use()`. Une clé inconnue ou mal typée plante ICI, avec le champ
   * fautif nommé, plutôt qu'en `undefined.x` au premier appel en production.
   */
  override async onKernelRegister(): Promise<this> {
    this.options = defineLangchainConfig(this.options);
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
    return langchainConfigJsonSchema();
  }

  /**
   * Les outils MCP du module — l'agent hébergé ici s'en sert, et tout agent
   * extérieur aussi par la porte MCP de l'application : un outil, deux
   * consommateurs.
   */
  override getMcpTools(): IMcpTool[] {
    // Construits une fois, au premier ramassage : ils sont relus à chaque
    // question de l'agent.
    this.#mcpTools ??= [
      ...mcpTools,
      createUsersTool(
        () => this.get<IAdminBrokerLike>("adminBroker") ?? undefined,
      ),
    ];
    return this.#mcpTools;
  }

  #mcpTools: IMcpTool[] | null = null;

  /**
   * Déclare l'entry frontend auprès du FrontendService — AVANT
   * onKernelReady pour que le superviseur Vite démarre avec elle.
   */
  override async onKernelBoot(): Promise<this> {
    registerLangchainPageEntry(this);
    return this;
  }
}

export default LangchainModule;

// Type d'ENTRÉE de la config — c'est lui que le registre enregistre ci-dessus.
// Sans ce ré-export, `nodefony.config.ts` ne peut pas le nommer, donc pas faire
// entrer l'augmentation dans son programme : `use("@nodefony/langchain", { … })`
// accepterait alors n'importe quelle clé, que Zod retirerait en silence au boot.
export type { ILangchainConfigInput } from "./nodefony/config/config";
