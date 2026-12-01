import { describe, it, expect } from "vitest";
import { defineLangchainConfig } from "../nodefony/config/defineModuleConfig";
import defaults from "../nodefony/config/config";
import LangchainModule from "../index";

/**
 * Ce que ce test prouve (et pourquoi il existe dès la naissance du module) :
 *  1. le module s'IMPORTE sans kernel — donc il reste testable hors serveur
 *     (un module qui déréférence le kernel au chargement est intestable) ;
 *  2. sa config a des défauts sûrs et REFUSE ce qui est invalide — la panne
 *     arrive au boot, nommée, pas en production sur un `undefined`.
 */
describe("langchain", () => {
  it("s'importe sans kernel", () => {
    expect(LangchainModule).toBeTypeOf("function");
  });

  it("applique ses défauts", () => {
    const config = defineLangchainConfig({});
    expect(config.enabled).toBe(true);
    expect(config.model).toBe(defaults.model);
    expect(config.ollamaUrl).toBe("http://127.0.0.1:11434");
  });

  it("refuse une config invalide", () => {
    expect(() => defineLangchainConfig({ ollamaUrl: "pas une url" })).toThrow(
      /ollamaUrl/u,
    );
  });

  // Une faute de frappe n'est pas une valeur invalide : Zod retire par défaut
  // les clés qu'il ne connaît PAS, si bien que l'application démarrerait en
  // ignorant ce qui a été écrit. Le schéma est `strictObject` pour cette raison,
  // et ce cas est ce qui l'empêche de redevenir un `object` au premier refactor.
  it("pose sa zone : la socket lit la session, la porte MCP reste hors zone", () => {
    // Sans zone, `this.user` vaut null même connecté : l'agent servait
    // l'administrateur comme un anonyme.
    const zone = defaults["module-security"].areas.langchain;
    const covers = (path: string) => new RegExp(zone.pattern).test(path);
    expect(zone.authenticators).toEqual(["session", "anonymous"]);
    expect(covers("/api/langchain/realtime")).toBe(true);
    expect(covers("/langchain/mcp")).toBe(false);
    expect(covers("/langchain")).toBe(false);
  });

  it("refuse une clé INCONNUE plutôt que de l'ignorer", () => {
    expect(() =>
      defineLangchainConfig({ gretting: "faute de frappe" }),
    ).toThrow(/gretting/u);
  });
});
