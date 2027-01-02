import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  ADMIN_DEFAULT_ROLE,
  ADMIN_SCOPE_READ,
  CliKernel,
  Command,
  type Module,
  type ICommandResult,
  type ILiveCommand,
  type IMcpCaller,
  type IMcpTool,
  type IReadStateContext,
  type OptionsCommandInterface,
} from "nodefony";
import { commandMcpTools } from "../nodefony/mcp/commandTools";
import { callMcpTool, collectMcpTools, mcpText } from "../nodefony/mcp/tools";
import { moduleNamed } from "./helpers/moduleNamed";

/** Une commande d'application, et ce que son `readState` doit rendre. */
interface ISample {
  name: string;
  options?: OptionsCommandInterface;
  build?: (command: Command) => void;
  result?: ICommandResult | null;
}

const OK: ICommandResult = { code: 0, parts: [{ text: "rien à dire" }] };
const CALLER: IMcpCaller = {
  authenticated: true,
  scopes: [ADMIN_SCOPE_READ],
  roles: ["ROLE_VENDEUR"],
  subject: "alice",
};

/** Un module d'application n'a PAS droit au préfixe du framework. */
const APP = moduleNamed("boutique");

/** Construit la commande comme une application : une classe, un `readState`. */
function sample({ name, options, build, result = OK }: ISample) {
  const calls: { args: readonly string[]; ctx: IReadStateContext }[] = [];
  class Sample extends Command {
    constructor(cli: CliKernel) {
      super(name, "le stock de la boutique", cli, options);
      build?.(this);
    }
    override async readState(
      args: readonly string[],
      ctx: IReadStateContext,
    ): Promise<ICommandResult | null> {
      calls.push({ args, ctx });
      return result;
    }
  }
  const command = new Sample(new CliKernel("development"));
  const entry: ILiveCommand = { command, module: APP };
  return { entry, calls };
}

// Un `CliKernel` par commande pose ses écouteurs de process : au-delà de dix,
// Node déverse un avertissement par instance — ici un décor, pas une fuite.
const listeners = process.getMaxListeners();
beforeAll(() => void process.setMaxListeners(0));
afterAll(() => void process.setMaxListeners(listeners));

/** L'unique outil rendu. */
function only(entry: ILiveCommand, servesTraffic?: () => boolean): IMcpTool {
  const tools = commandMcpTools({ commands: [entry], servesTraffic });
  expect(tools).toHaveLength(1);
  const [tool] = tools;
  if (!tool) throw new Error("aucun outil");
  return tool;
}

describe("commandMcpTools — une commande qui lit devient un outil", () => {
  it("nom, description, annotations et scope se DÉDUISENT de la commande", () => {
    const tool = only(sample({ name: "boutique:stock" }).entry);
    expect(tool.name).toBe("boutique_stock");
    expect(tool.description).toContain("le stock de la boutique");
    expect(tool.annotations).toEqual({
      readOnlyHint: true,
      openWorldHint: false,
    });
    expect(tool.scopes).toEqual([ADMIN_SCOPE_READ]);
  });

  it("le préfixe « nodefony_ » n'est qu'aux commandes du framework", () => {
    const { entry } = sample({ name: "security:user:list" });
    const named = (module: Module | null) => only({ ...entry, module }).name;
    expect(named(null)).toBe("nodefony_security_user_list");
    expect(named(moduleNamed("@nodefony/security"))).toBe(
      "nodefony_security_user_list",
    );
    expect(named(APP)).toBe("security_user_list");
  });

  it("le schéma dit les arguments et les options ; --json est passé d'office", async () => {
    const { entry, calls } = sample({
      name: "boutique:stock",
      build: (command) => {
        command.addArgument("<rayon>", "le rayon").choices(["jeux", "livres"]);
        command.addOption("-l, --limit <n>", "combien");
        command.addOption("-v, --vides", "les ruptures");
        command.addOption("-j, --json", "sortie JSON");
      },
    });
    const tool = only(entry);
    expect(tool.inputSchema).toEqual({
      type: "object",
      properties: {
        rayon: {
          type: "string",
          description: "le rayon",
          enum: ["jeux", "livres"],
        },
        limit: { type: "string", description: "combien" },
        vides: { type: "boolean", description: "les ruptures" },
      },
      required: ["rayon"],
    });
    await tool.handler({ rayon: "jeux", limit: 5, vides: true }, CALLER);
    expect(calls[0]?.args).toEqual([
      "jeux",
      "--limit",
      "5",
      "--vides",
      "--json",
    ]);
  });

  it("une option à valeur facultative s'écrit en UN type, « true » pour le drapeau seul", async () => {
    // Un `type` en tableau est refusé par des clients qui traduisent le schéma.
    const { entry, calls } = sample({
      name: "boutique:stock",
      build: (command) => {
        command.addOption("-t, --tri [champ]", "trier");
      },
    });
    const tool = only(entry);
    expect(tool.inputSchema).toMatchObject({
      properties: { tri: { type: "string" } },
    });
    for (const tri of ["prix", "true", true, false]) {
      await tool.handler({ tri }, CALLER);
    }
    expect(calls.map((call) => call.args)).toEqual([
      ["--tri", "prix"],
      ["--tri"],
      ["--tri"],
      [],
    ]);
  });

  it("🔴 une commande qui sort de l'application l'ANNONCE, toujours en lecture seule", () => {
    const { entry } = sample({
      name: "meteo:lire",
      options: { agentTool: { openWorld: true } },
    });
    expect(only(entry).annotations).toEqual({
      readOnlyHint: true,
      openWorldHint: true,
    });
  });

  it("🔴 la commande reçoit l'identité du porteur, jamais l'opérateur local", async () => {
    const { entry, calls } = sample({ name: "boutique:stock" });
    await only(entry).handler({}, CALLER);
    expect(calls[0]?.ctx.caller.label).toContain("alice");
    expect(calls[0]?.ctx.caller.roles).toContain("ROLE_VENDEUR");
    expect(calls[0]?.ctx.caller.local).not.toBe(true);
  });

  it("🔴 une valeur ne devient jamais une option, un argument mal typé est refusé", async () => {
    const { entry, calls } = sample({
      name: "boutique:stock",
      build: (command) => {
        command.addArgument("[rayon]", "le rayon");
        command.addArgument("[tri]", "le tri");
        command.addOption("-v, --vides", "les ruptures");
      },
    });
    for (const args of [
      { rayon: "--force" },
      { rayon: { a: 1 } },
      // Sans `rayon`, `tri` en prendrait la place.
      { tri: "prix" },
      { vides: "oui" },
    ]) {
      const reply = await only(entry).handler(args, CALLER);
      expect(reply.isError, JSON.stringify(args)).toBe(true);
    }
    expect(calls).toHaveLength(0);
  });

  it("la donnée d'abord, le contexte ensuite, sans couleur", async () => {
    const { entry } = sample({
      name: "boutique:stock",
      result: {
        code: 0,
        parts: [
          { text: "\x1b[2menvironnement : test\x1b[0m\n" },
          { text: '{ "total": 3 }\n', mediaType: "application/json" },
        ],
      },
    });
    expect(await only(entry).handler({}, CALLER)).toEqual({
      content: [
        { type: "text", text: '{"total":3}' },
        { type: "text", text: "environnement : test" },
      ],
    });
  });

  it("un échec est une erreur BORNÉE ; s'il porte une donnée, il la garde", async () => {
    const failing = (parts: ICommandResult["parts"]) =>
      only(sample({ name: "a:b", result: { code: 78, parts } }).entry).handler(
        {},
        CALLER,
      );
    const long = await failing([{ text: "x".repeat(50_000) }]);
    expect(long.isError).toBe(true);
    expect(JSON.stringify(long).length).toBeLessThan(5_000);
    expect(JSON.stringify(long)).toContain("tronqué");
    const report = await failing([
      { text: '{"missing":["NF_X"]}', mediaType: "application/json" },
    ]);
    expect(report.isError).toBe(true);
    expect(JSON.stringify(report)).toContain("NF_X");
    expect(JSON.stringify(report)).toContain("code de sortie : 78");
  });

  it("« je ne lis pas en direct » rend la commande à taper", async () => {
    const { entry } = sample({ name: "boutique:stock", result: null });
    const reply = await only(entry).handler({}, CALLER);
    expect(reply.isError).toBe(true);
    expect(JSON.stringify(reply)).toContain("npx nodefony boutique:stock");
  });

  it("🔴 sans serveur, une commande qui n'a rien déclaré refuse au lieu de rendre du vide", async () => {
    const silent = sample({ name: "boutique:stock" });
    const refused = await only(silent.entry, () => false).handler({}, CALLER);
    expect(refused.isError).toBe(true);
    expect(JSON.stringify(refused)).toContain("application démarrée");
    expect(silent.calls).toHaveLength(0);
    const declared = sample({
      name: "boutique:stock",
      options: { agentTool: { withoutServer: true } },
    });
    const answered = await only(declared.entry, () => false).handler(
      {},
      CALLER,
    );
    expect(answered.isError).toBeUndefined();
  });

  it("signal et progression de l'appel atteignent la commande", async () => {
    const { entry, calls } = sample({ name: "boutique:stock" });
    const abort = new AbortController();
    const steps: unknown[] = [];
    await only(entry).handler({}, CALLER, {
      signal: abort.signal,
      progress: (...step) => void steps.push(step),
    });
    expect(calls[0]?.ctx.signal).toBe(abort.signal);
    expect(calls[0]?.ctx.progress({ message: "lecture" })).toBe(true);
    expect(steps).toEqual([[1, undefined, "lecture"]]);
  });
});

describe("commandMcpTools — ce qui n'est PAS servi, et pourquoi", () => {
  /** Les noms servis et les raisons dites. */
  const outcome = (entries: ILiveCommand[], allow?: (n: string) => boolean) => {
    const reasons: string[] = [];
    const names = commandMcpTools({
      commands: entries,
      allow,
      onSkip: (reason) => reasons.push(reason),
    }).map((tool) => tool.name);
    return { names, reasons };
  };

  it("🔴 `agentTool: false` et l'allowlist écartent, sans bruit", () => {
    const refused = sample({
      name: "cle:emettre",
      options: { agentTool: false },
    }).entry;
    expect(outcome([refused])).toEqual({ names: [], reasons: [] });
    const { entry } = sample({ name: "boutique:stock" });
    expect(outcome([entry], () => false)).toEqual({ names: [], reasons: [] });
  });

  it("nom trop long, réservé ou déjà pris : écarté en le DISANT", () => {
    const entries = [
      "a:b",
      "a_b",
      "nodefony:faux",
      `boutique:${"x".repeat(64)}`,
    ].map((name) => sample({ name }).entry);
    const { names, reasons } = outcome(entries);
    expect(names).toEqual(["a_b"]);
    expect(reasons).toHaveLength(3);
    expect(reasons[0]).toMatch(/« a_b » est déjà le nom d'outil de « a:b »/u);
    expect(reasons[1]).toMatch(/réservé/u);
    expect(reasons[2]).toMatch(/64 caractères/u);
  });

  it("🔴 une description qui lève n'emporte que SA commande, et le dit", () => {
    // Sans garde, le module qui projette perdait TOUS ses outils d'un coup.
    const broken = sample({
      name: "boutique:casse",
      options: {
        agentTool: {
          description: () => {
            throw new Error("catalogue absent");
          },
        },
      },
    }).entry;
    const { names, reasons } = outcome([
      broken,
      sample({ name: "boutique:stock" }).entry,
    ]);
    expect(names).toEqual(["boutique_stock"]);
    expect(reasons).toHaveLength(1);
    expect(reasons[0]).toContain("catalogue absent");
  });

  it("🔴 omettre un positionnel AVANT un autre : écarté, il en prendrait le rang", () => {
    const shifted = sample({
      name: "a:b",
      build: (c) => {
        c.addArgument("[dossier]", "où");
        c.addArgument("[sujet]", "quoi");
      },
      options: { agentTool: { omit: ["dossier"] } },
    }).entry;
    const { names, reasons } = outcome([shifted]);
    expect(names).toEqual([]);
    expect(reasons[0]).toContain("dossier");
  });

  it("des arguments qui ne se traduisent pas : écarté en le DISANT, sauf omis", () => {
    const shapes: [string, (command: Command) => void][] = [
      ["répétable", (c) => void c.addArgument("[noms...]", "des noms")],
      ["répétable", (c) => void c.addOption("--tags <t...>", "des tags")],
      ["négation", (c) => void c.addOption("--no-couleur", "sans couleur")],
    ];
    for (const [why, build] of shapes) {
      const { names, reasons } = outcome([
        sample({ name: "a:b", build }).entry,
      ]);
      expect(names, why).toEqual([]);
      expect(reasons[0]).toContain(why);
    }
    const omitted = sample({
      name: "a:b",
      build: (c) => void c.addArgument("[noms...]", "des noms"),
      options: { agentTool: { omit: ["noms"] } },
    });
    expect(outcome([omitted.entry]).names).toEqual(["a_b"]);
  });

  it("🔴 l'opérateur sans jeton APPELLE ce qu'on lui a listé", async () => {
    // Transport stdio, porte locale : aucun jeton, donc aucun scope. La liste
    // le laissait passer sur son rôle, l'appel lui réclamait le scope.
    const { entry, calls } = sample({ name: "boutique:stock" });
    const modules = {
      porte: { getMcpTools: () => commandMcpTools({ commands: [entry] }) },
    };
    const operator: IMcpCaller = {
      authenticated: false,
      scopes: [],
      roles: [ADMIN_DEFAULT_ROLE],
    };
    const nobody: IMcpCaller = { ...operator, roles: [] };
    const tools = collectMcpTools({ modules, caller: operator });
    const served = await callMcpTool("boutique_stock", {}, tools, operator);
    expect(served?.isError).toBeUndefined();
    expect(calls).toHaveLength(1);
    // Le même outil, tendu à un anonyme par une liste non filtrée : refusé.
    const refused = await callMcpTool("boutique_stock", {}, tools, nobody);
    expect(refused?.isError).toBe(true);
    expect(calls).toHaveLength(1);
    expect(collectMcpTools({ modules, caller: nobody })).toEqual([]);
  });

  it("🔴 un outil écrit à la main l'emporte sur la commande du même nom", async () => {
    // Le module qui projette est chargé AVANT celui qui écrit son outil : sans
    // la marque, c'est la commande qui répondrait.
    const { entry } = sample({ name: "boutique:stock" });
    const tools = collectMcpTools({
      modules: {
        porte: { getMcpTools: () => commandMcpTools({ commands: [entry] }) },
        boutique: {
          getMcpTools: () => [
            {
              name: "boutique_stock",
              description: "écrit à la main",
              inputSchema: { type: "object", properties: {} },
              handler: () => mcpText("à la main"),
            },
          ],
        },
      },
      caller: CALLER,
    });
    expect(tools.map((tool) => tool.description)).toEqual(["écrit à la main"]);
    const reply = await callMcpTool("boutique_stock", {}, tools, CALLER);
    expect(JSON.stringify(reply)).toContain("à la main");
  });
});
