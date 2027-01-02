/**
 * Les outils montrés à l'agent : ceux de son module, plus ceux d'autres modules
 * NOMMÉS dans la config `tools` — sous la règle d'accès de la porte MCP.
 */
import { describe, expect, it } from "vitest";
import { ADMIN_DEFAULT_ROLE, ADMIN_WRITE_SCOPES } from "nodefony";
import type { IMcpCaller, IMcpTool } from "nodefony";
import {
  selectAgentTools,
  undeclaredAgentTools,
} from "../nodefony/src/agentTools";
import { weatherTool } from "../nodefony/mcp/mcp-tools";

const anonymous: IMcpCaller = { authenticated: false, scopes: [], roles: [] };
const admin: IMcpCaller = {
  authenticated: true,
  scopes: ["admin:read"],
  roles: [],
};

const inspect: IMcpTool = {
  ...weatherTool,
  name: "nodefony_inspect",
  description: "Inspecte l'application.",
};
const card: IMcpTool = {
  ...weatherTool,
  name: "nodefony_card",
  description: "La carte de visite de l'application.",
};
const adminList: IMcpTool = {
  ...weatherTool,
  name: "nodefony_admin_list",
  description: "Liste les données d'administration.",
  scopes: ["admin:read"],
};

// Un module du framework : seul un `@nodefony/*` a droit au préfixe `nodefony_`.
const devkit = {
  getModuleName: () => "@nodefony/devkit",
  getMcpTools: () => [inspect, card, adminList],
};
const own = {
  getModuleName: () => "langchain",
  getMcpTools: () => [weatherTool],
};
const modules = { langchain: own, devkit };

const names = (tools: IMcpTool[]) => tools.map((tool) => tool.name);
const select = (named: string[], caller: IMcpCaller = anonymous) =>
  names(
    selectAgentTools({ ownName: "langchain", own, modules, named, caller }),
  );

describe("outils de l'agent", () => {
  it("sans config : les outils de son module SEULEMENT", () => {
    expect(select([])).toEqual(["weather"]);
  });

  it("un outil nommé d'un autre module s'ajoute, les autres restent cachés", () => {
    expect(select(["nodefony_inspect"])).toEqual([
      "weather",
      "nodefony_inspect",
    ]);
  });

  it("un outil nommé qui exige un scope reste invisible à qui ne l'a pas", () => {
    expect(select(["nodefony_admin_list"])).toEqual(["weather"]);
    expect(select(["nodefony_admin_list"], admin)).toEqual([
      "weather",
      "nodefony_admin_list",
    ]);
  });

  it("🔴 une écriture d'administration NOMMÉE reste cachée, même pour un administrateur connecté", () => {
    const writes = ADMIN_WRITE_SCOPES.map((scope, i): IMcpTool => ({
      name: `nodefony_write_${i}`,
      description: "Écrit dans l'administration.",
      inputSchema: weatherTool.inputSchema,
      handler: weatherTool.handler,
      requiresAuth: true,
      scopes: [scope],
    }));
    const served = selectAgentTools({
      ownName: "langchain",
      own,
      modules: {
        langchain: own,
        devkit: { ...devkit, getMcpTools: () => writes },
      },
      named: writes.map((tool) => tool.name),
      // L'identité d'une session : des rôles, aucun droit donné nommément.
      caller: { authenticated: true, scopes: [], roles: [ADMIN_DEFAULT_ROLE] },
    });
    expect(names(served)).toEqual(["weather"]);
  });

  it("un nom introuvable est signalé, un outil retenu faute de droits ne l'est pas", () => {
    expect(
      undeclaredAgentTools(
        ["nodefony_inspect", "nodefony_admin_list", "nodefony_typo"],
        modules,
      ),
    ).toEqual(["nodefony_typo"]);
    expect(undeclaredAgentTools([], modules)).toEqual([]);
  });

  it("le devkit absent (production) : l'agent garde ses outils, sans erreur", () => {
    expect(
      names(
        selectAgentTools({
          ownName: "langchain",
          own,
          modules: { langchain: own },
          named: ["nodefony_inspect"],
          caller: anonymous,
        }),
      ),
    ).toEqual(["weather"]);
  });
});
