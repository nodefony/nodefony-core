import { describe, expect, it } from "vitest";
import {
  ADMIN_DEFAULT_ROLE,
  ADMIN_SCOPE_READ,
  INSPECT_SUBJECTS,
  describeCommandInput,
  localOperatorCaller,
  type IAdminApi,
  type IMcpCaller,
  type IMcpTool,
} from "nodefony";
import { callMcpTool, collectMcpTools, publishMcpTools } from "@nodefony/ai";
import { MCP_ALL_COMMANDS, selectBuiltinMcpTools } from "../nodefony/mcp/tools";
import { frameworkCommands } from "./helpers/frameworkCommands";

/**
 * Les commandes de lecture du FRAMEWORK, telles que la porte de développement
 * les sert. La fabrique est éprouvée dans `@nodefony/ai` ; ici, ce sont les
 * vraies commandes : leur nom, leurs arguments, ce qu'elles refusent.
 */

const SECRET = "postgres://app:mot-de-passe-factice@base/app";

/** Un plan d'administration : une lecture qui répond, une qui lève. */
const broker = {
  list: (): readonly IAdminApi[] => [
    {
      adminNamespace: "framework",
      adminDescriptor: () => ({ label: "Framework" }),
      adminEndpoints: () => [
        {
          path: "routes",
          method: "GET",
          handler: () => [{ name: "accueil", path: "/" }],
        },
      ],
    },
    {
      adminNamespace: "kernel",
      adminDescriptor: () => ({ label: "Kernel" }),
      adminEndpoints: () => [
        {
          path: "modules",
          method: "GET",
          handler: () => {
            throw new Error(`connexion refusée : ${SECRET}`);
          },
        },
      ],
    },
  ],
};

const OPERATOR: IMcpCaller = {
  authenticated: false,
  scopes: [],
  roles: [ADMIN_DEFAULT_ROLE],
};
const NOBODY: IMcpCaller = { authenticated: false, scopes: [], roles: [] };
/** Le porteur d'un jeton : il a le scope qu'exigent les commandes. */
const BEARER: IMcpCaller = {
  authenticated: true,
  scopes: [ADMIN_SCOPE_READ],
  roles: [ADMIN_DEFAULT_ROLE],
};

/** Les outils servis pour une allowlist donnée. */
function served(
  allowlist: readonly string[],
  caller: IMcpCaller = OPERATOR,
  servesTraffic?: () => boolean,
): IMcpTool[] {
  return collectMcpTools({
    modules: {
      devkit: {
        getModuleName: () => "@nodefony/devkit",
        getMcpTools: () =>
          selectBuiltinMcpTools(allowlist, {
            broker,
            commands: () => frameworkCommands({ broker }),
            projectRoot: process.cwd(),
            getProfiler: () => undefined,
            servesTraffic,
          }),
      },
    },
    caller,
  });
}

/** Tout le texte d'une réponse. */
async function reply(
  name: string,
  args: Record<string, unknown>,
  caller: IMcpCaller = OPERATOR,
): Promise<{ text: string; isError: boolean }> {
  const result = await callMcpTool(
    name,
    args,
    served([MCP_ALL_COMMANDS], caller),
    caller,
  );
  return {
    text: JSON.stringify(result?.content ?? []),
    isError: result?.isError === true,
  };
}

describe("les commandes de lecture du framework, en outils MCP", () => {
  it("🔴 le contrat publié d'`inspect`, `card` et `env` est FIGÉ", () => {
    // Des agents les appellent déjà par ce nom et ces clés : les déduire d'une
    // commande ne doit rien leur changer, et renommer un argument se voit ici.
    const annotations = { readOnlyHint: true, openWorldHint: false };
    const published = publishMcpTools(served([MCP_ALL_COMMANDS])).toSorted(
      (a, b) => a.name.localeCompare(b.name),
    );
    expect(
      published.map(({ name, annotations: a, inputSchema }) => ({
        name,
        annotations: a,
        keys: Object.keys(Object(inputSchema["properties"])),
        required: inputSchema["required"],
      })),
    ).toEqual([
      { name: "nodefony_card", annotations, keys: [], required: undefined },
      {
        name: "nodefony_env",
        annotations,
        keys: ["name", "env"],
        required: undefined,
      },
      {
        name: "nodefony_inspect",
        annotations,
        keys: ["subject", "target"],
        required: ["subject"],
      },
    ]);
  });

  it("`inspect` énumère ses sujets, et sa description les explique", () => {
    const [inspect] = served(["inspect"]);
    expect(inspect?.inputSchema).toMatchObject({
      properties: { subject: { enum: Object.keys(INSPECT_SUBJECTS) } },
    });
    for (const subject of Object.keys(INSPECT_SUBJECTS)) {
      expect(inspect?.description).toContain(`\`${subject}\``);
    }
  });

  it("l'allowlist : « * » sert tout, un nom ne sert que lui", () => {
    const names = (allowlist: readonly string[]) =>
      served(allowlist).map((tool) => tool.name);
    expect(names([MCP_ALL_COMMANDS])).toHaveLength(3);
    expect(names(["inspect"])).toEqual(["nodefony_inspect"]);
    // Une liste écrite avant l'arrivée des commandes ne s'élargit pas seule.
    expect(names(["symbols"])).toEqual(["nodefony_symbols"]);
  });

  it("🔴 `env` exige le scope de lecture ; `inspect` et `card` non", () => {
    const names = (caller: IMcpCaller) =>
      served([MCP_ALL_COMMANDS], caller)
        .map((tool) => tool.name)
        .toSorted();
    expect(names(NOBODY)).toEqual(["nodefony_card", "nodefony_inspect"]);
    expect(names(BEARER)).toContain("nodefony_env");
  });

  it("🔴 l'identité du porteur va jusqu'au plan d'administration", async () => {
    // Servie sous l'identité de l'opérateur local, la commande rendrait ses
    // données d'administrateur à n'importe quel porteur.
    const args = { subject: "routes" };
    expect((await reply("nodefony_inspect", args)).text).toContain("accueil");
    const refused = await reply("nodefony_inspect", args, NOBODY);
    expect(refused.isError).toBe(true);
    expect(refused.text).not.toContain("accueil");
  });

  it("🔴 la cause d'une panne ne sort pas par la porte ; elle reste au terminal", async () => {
    const remote = await reply("nodefony_inspect", { subject: "modules" });
    expect(remote.isError).toBe(true);
    expect(remote.text).not.toContain(SECRET);
    // Contrôle positif : la même commande, devant l'opérateur local, la dit.
    const inspect = frameworkCommands({ broker }).find(
      ({ command }) => command.name === "inspect",
    );
    const local = await inspect?.command.readState?.(["modules"], {
      columns: 80,
      caller: localOperatorCaller(),
      signal: new AbortController().signal,
      progress: () => false,
    });
    expect(JSON.stringify(local)).toContain(SECRET);
  });

  it("🔴 une option ne s'injecte pas par une valeur", async () => {
    const refused = await reply("nodefony_env", { name: "--cwd=/" }, BEARER);
    expect(refused.isError).toBe(true);
    expect(refused.text).toContain("ne peut pas commencer par « - »");
  });

  it("🔴 chaque argument publié est ACCEPTÉ par la commande", async () => {
    // Un argument annoncé que `readState()` refuse rend un outil qui échoue
    // quand on l'emploie comme il se décrit : il se range dans `omit`.
    const values: Record<string, unknown> = {
      subject: "routes",
      env: "production",
      name: "NF_LOG_LEVEL",
      target: "x",
    };
    for (const { command } of frameworkCommands({ broker })) {
      const input = describeCommandInput(
        command.command,
        command.options.agentTool || {},
      );
      if (!input.ok) throw new Error(`${command.name} : ${input.reason}`);
      const required = Object.fromEntries(
        (input.schema.required ?? []).map((key) => [key, values[key]]),
      );
      for (const key of [null, ...Object.keys(input.schema.properties)]) {
        const argv = input.toArgv(
          key === null ? required : { ...required, [key]: values[key] },
        );
        if (!argv.ok) throw new Error(`${command.name} : ${argv.reason}`);
        const result = await command.readState?.(argv.argv, {
          columns: 80,
          caller: localOperatorCaller(),
          signal: new AbortController().signal,
          progress: () => false,
        });
        expect(result, `${command.name} ${argv.argv.join(" ")}`).not.toBeNull();
      }
    }
  });

  it("sans serveur (stdio), les intégrées répondent quand même", async () => {
    const tools = served([MCP_ALL_COMMANDS], OPERATOR, () => false);
    const result = await callMcpTool("nodefony_card", {}, tools, OPERATOR);
    expect(result?.isError).toBeUndefined();
  });
});
