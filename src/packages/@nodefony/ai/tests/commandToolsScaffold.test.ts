/**
 * Une commande GÉNÉRÉE par `nodefony create command --read-state` devient un
 * outil MCP sans autre geste : ni fichier d'outil, ni déclaration. Le code
 * éprouvé est celui que le moteur écrit dans une application, importé tel quel.
 */
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CliKernel, Command, type IMcpCaller } from "nodefony";
import { commandMcpTools } from "../nodefony/mcp/commandTools";
import { callMcpTool } from "../nodefony/mcp/tools";
import { moduleNamed } from "./helpers/moduleNamed";
import { runScaffold } from "../../../../nodefony/src/cli/scaffold/engine";

const CORE = path.resolve(import.meta.dirname, "../../../../nodefony");
const CALLER: IMcpCaller = {
  authenticated: true,
  scopes: ["admin:read"],
  roles: [],
};

let app = "";

/** Génère la commande, puis l'instancie comme le ferait le module qui la porte. */
async function generated(name: string, readState: boolean): Promise<Command> {
  const { files } = runScaffold(
    { type: "command", answers: { name, readState }, dir: app, force: false },
    "10.0.0",
  );
  const source = files.find((f) => f.endsWith("Command.ts"));
  if (source === undefined)
    throw new Error(`aucune commande : ${files.join()}`);
  const loaded: unknown = await import(
    /* @vite-ignore */ pathToFileURL(path.join(app, source)).href
  );
  const Generated: unknown =
    typeof loaded === "object" && loaded !== null && "default" in loaded
      ? loaded.default
      : undefined;
  if (typeof Generated !== "function") throw new Error("aucun export défaut");
  const command: unknown = Reflect.construct(Generated, [
    new CliKernel("development"),
  ]);
  if (!(command instanceof Command)) throw new Error("pas une commande");
  return command;
}

describe("create command --read-state → un outil MCP", () => {
  beforeAll(() => {
    app = mkdtempSync(path.join(tmpdir(), "nf-command-tool-"));
    runScaffold(
      { type: "app", answers: { name: "boutique" }, dir: app, force: false },
      "10.0.0",
    );
    mkdirSync(path.join(app, "node_modules"), { recursive: true });
    // `junction` : un lien de dossier exige un privilège sous Windows.
    symlinkSync(CORE, path.join(app, "node_modules", "nodefony"), "junction");
  }, 60_000);

  afterAll(() => {
    if (app !== "" && existsSync(app)) {
      rmSync(app, { recursive: true, force: true });
    }
  });

  it("🔴 elle est câblée, listée en lecture, et répond comme la commande tapée", async () => {
    const command = await generated("stock", true);
    expect(readFileSync(path.join(app, "index.ts"), "utf8")).toContain(
      "addCommand(StockCommand)",
    );
    const served = commandMcpTools({
      commands: [{ command, module: moduleNamed("boutique") }],
    });
    expect(served.map((t) => [t.name, t.annotations?.readOnlyHint])).toEqual([
      [command.name.replaceAll(":", "_"), true],
    ]);
    const [tool] = served;
    const reply = await callMcpTool(
      tool?.name ?? "",
      { who: "Alice" },
      served,
      CALLER,
    );
    const typed = await command.readState?.(["Alice", "--json"], {
      columns: 80,
      caller: { user: null, roles: [], label: "test" },
      signal: new AbortController().signal,
      progress: () => false,
    });
    const part = typed?.parts[0];
    if (part === undefined || !("text" in part)) throw new Error("sans texte");
    const block = reply?.content[0];
    if (block?.type !== "text") throw new Error("sans bloc texte");
    expect(JSON.parse(block.text)).toEqual(JSON.parse(part.text));
    expect(block.text).toContain("Alice");
  });

  it("sans --read-state, rien n'en fait un outil", async () => {
    const command = await generated("publier", false);
    expect(command.readState).toBeUndefined();
  });
});
