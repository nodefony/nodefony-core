/**
 * Les outils WebMCP du site, exécutés TELS QU'ILS SONT SERVIS : la chaîne
 * `WEBMCP_TOOLS_JS` tourne dans un faux document (node:vm), avec le moteur de
 * recherche sérialisé comme le fait le générateur (`searchDocs.toString()`).
 * Aucun navigateur n'implémente encore WebMCP hors d'un essai de Chrome : c'est
 * ce banc qui dit que les deux outils répondent juste.
 */
import vm from "node:vm";
import { describe, expect, it } from "vitest";
import { searchDocs } from "../../src/packages/@nodefony/documentation/nodefony/src/search.ts";
import { READ_MAX_CHARS, WEBMCP_TOOLS_JS } from "./lib/webmcp-tools.mjs";

const ORIGIN = "https://nodefony.net";
const PAGE = `${ORIGIN}/docs/guides/kubernetes/`;

const DOCS = [
  {
    slug: "realtime",
    path: "modules/realtime/",
    lang: "fr",
    title: "@nodefony/realtime — la socket Nodefony",
    navTitle: "realtime",
    sectionLabel: "Temps réel",
    body: "# realtime\n\nUne seule connexion WebSocket, et N canaux logiques.",
  },
  {
    slug: "mcp",
    path: "modules/ai/mcp/",
    lang: "fr",
    title: "Portes MCP",
    navTitle: "MCP",
    sectionLabel: "IA",
    body: "# MCP\n\nUne porte MCP se déclare par defineMcpGate.",
  },
];

/** Une réponse `fetch` minimale. */
const reply = (status, body) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => JSON.parse(body),
  text: async () => body,
});

/**
 * Exécute le script servi dans un faux document.
 *
 * @param opts.modelContext - faux `document.modelContext`, absent par défaut
 * @param opts.files - adresse absolue → contenu servi
 * @param opts.register - réponse de `registerTool` : `resolve`, `reject` (promesse
 *   rejetée) ou `throw` (exception synchrone)
 * @param opts.navRes - le menu de recherche est-il dans la page ?
 * @param opts.network - `down` : chaque `fetch` échoue comme un réseau coupé
 * @returns les outils inscrits et les adresses demandées
 */
function serve({
  modelContext = true,
  files = {},
  register = "resolve",
  navRes = true,
  network = "up",
} = {}) {
  const tools = [];
  const fetched = [];
  const menu = {
    getAttribute: (name) =>
      ({ "data-index": "../../search-index.json", "data-base": "../../" })[
        name
      ],
  };
  const context = vm.createContext({
    URL,
    Promise,
    Math,
    JSON,
    String,
    parseInt,
    location: new URL(PAGE),
    window: {},
    document: {
      modelContext: modelContext
        ? {
            registerTool: (tool) => {
              tools.push(tool);
              if (register === "throw")
                throw new TypeError("unknown member: annotations");
              return register === "reject"
                ? Promise.reject(new Error("NotAllowedError"))
                : Promise.resolve();
            },
          }
        : undefined,
      getElementById: (id) => (id === "nav-res" && navRes ? menu : null),
    },
    fetch: async (url) => {
      fetched.push(url);
      if (network === "down") throw new TypeError("Failed to fetch");
      return url in files ? reply(200, files[url]) : reply(404, "");
    },
  });
  // Découpage exact de l'enveloppe connue, sans expression régulière : le
  // gabarit est une constante, et un écart doit faire échouer le banc.
  const OPEN = "<script>";
  const CLOSE = "</script>";
  if (!WEBMCP_TOOLS_JS.startsWith(OPEN) || !WEBMCP_TOOLS_JS.endsWith(CLOSE))
    throw new Error(
      "WEBMCP_TOOLS_JS n'est plus enveloppé dans <script>…</script>",
    );
  const body = WEBMCP_TOOLS_JS.slice(OPEN.length, -CLOSE.length);
  // Le moteur SÉRIALISÉ, injecté comme le fait le générateur (`SEARCH_ENGINE_JS`) :
  // sous sa forme importée, une dépendance ajoutée passerait ici et casserait la
  // page du lecteur.
  vm.runInContext(`window.__nfSearch=${searchDocs.toString()};`, context);
  vm.runInContext(body, context);
  const byName = Object.fromEntries(tools.map((t) => [t.name, t]));
  return { tools, byName, fetched };
}

const INDEX = {
  [`${ORIGIN}/docs/search-index.json`]: JSON.stringify({ docs: DOCS }),
};
const textOf = (result) => result.content[0].text;

describe("WebMCP — les outils que déclare chaque page du site", () => {
  it("un navigateur sans WebMCP n'inscrit rien et ne lève rien", () => {
    expect(serve({ modelContext: false }).tools).toEqual([]);
  });

  it("inscrit deux outils, en lecture seule, avec leur schéma", () => {
    const { tools } = serve();
    expect(tools.map((t) => t.name)).toEqual([
      "search_nodefony_docs",
      "read_nodefony_doc_page",
    ]);
    for (const t of tools) {
      expect(t.annotations).toEqual({ readOnlyHint: true });
      expect(t.inputSchema.type).toBe("object");
      expect(t.description.length).toBeGreaterThan(40);
    }
  });

  it("la recherche appelle le moteur du site et rend des adresses ABSOLUES", async () => {
    const { byName, fetched } = serve({ files: INDEX });
    const text = textOf(
      await byName.search_nodefony_docs.execute({ query: "websocket" }),
    );
    expect(fetched).toEqual([`${ORIGIN}/docs/search-index.json`]);
    expect(text).toContain("1 page(s) match, 1 shown.");
    expect(text).toContain(`page: ${ORIGIN}/docs/modules/realtime/`);
    expect(text).toContain(
      `markdown: ${ORIGIN}/docs/modules/realtime/index.md`,
    );
    expect(text).not.toContain("Portes MCP");
  });

  it("l'index ne se charge qu'une fois ; une recherche vide le dit", async () => {
    const { byName, fetched } = serve({ files: INDEX });
    await byName.search_nodefony_docs.execute({ query: "websocket" });
    const text = textOf(
      await byName.search_nodefony_docs.execute({ query: "kafka" }),
    );
    expect(fetched).toHaveLength(1);
    expect(text).toBe('No page matches "kafka".');
  });

  it("la lecture complète une adresse de page en son markdown, du même site", async () => {
    const md = `${ORIGIN}/docs/modules/ai/mcp/index.md`;
    const { byName } = serve({ files: { [md]: "# Portes MCP" } });
    expect(
      textOf(
        await byName.read_nodefony_doc_page.execute({
          url: `${ORIGIN}/docs/modules/ai/mcp/#autorisation`,
        }),
      ),
    ).toBe("# Portes MCP");
    // Une adresse relative se résout depuis la page courante.
    expect(
      textOf(
        await byName.read_nodefony_doc_page.execute({
          url: "../../modules/ai/mcp/",
        }),
      ),
    ).toBe("# Portes MCP");
  });

  it("refuse un autre site, sans rien demander au réseau", async () => {
    const { byName, fetched } = serve();
    const text = textOf(
      await byName.read_nodefony_doc_page.execute({
        url: "https://ailleurs.example/secret/",
      }),
    );
    expect(text).toBe(`Only pages of ${ORIGIN} can be read.`);
    expect(fetched).toEqual([]);
  });

  describe("WebMCP — jamais une erreur de la PAGE", () => {
    it("une inscription qui lève ne remonte pas à la page", () => {
      expect(() => serve({ register: "throw" })).not.toThrow();
    });

    it("une inscription rejetée est rattrapée (aucune promesse orpheline)", async () => {
      const orphans = [];
      const onOrphan = (reason) => orphans.push(reason);
      process.on("unhandledRejection", onOrphan);
      try {
        serve({ register: "reject" });
        await new Promise((r) => setTimeout(r, 20));
      } finally {
        process.off("unhandledRejection", onOrphan);
      }
      expect(orphans).toEqual([]);
    });

    it("une page sans menu de recherche n'inscrit rien", () => {
      expect(serve({ navRes: false }).tools).toEqual([]);
    });

    it("un index injoignable RÉPOND à l'agent, et le prochain appel retente", async () => {
      const { byName, fetched } = serve();
      const text = textOf(
        await byName.search_nodefony_docs.execute({ query: "websocket" }),
      );
      expect(text).toMatch(/^The documentation search is unavailable/);
      await byName.search_nodefony_docs.execute({ query: "websocket" });
      expect(fetched).toHaveLength(2);
    });

    it("un réseau coupé à la lecture RÉPOND à l'agent", async () => {
      const { byName } = serve({ network: "down" });
      const text = textOf(
        await byName.read_nodefony_doc_page.execute({ url: `${ORIGIN}/docs/` }),
      );
      expect(text).toBe(
        `The page could not be read (network error): ${ORIGIN}/docs/index.md`,
      );
    });
  });

  describe("WebMCP — les limites de la lecture", () => {
    it("une page trop longue est coupée, et le dit", async () => {
      const md = `${ORIGIN}/docs/x/index.md`;
      const { byName } = serve({
        files: { [md]: "a".repeat(READ_MAX_CHARS + 10) },
      });
      const text = textOf(
        await byName.read_nodefony_doc_page.execute({ url: md }),
      );
      expect(text).toContain(
        `[truncated: first ${READ_MAX_CHARS} of ${READ_MAX_CHARS + 10} characters]`,
      );
    });
  });
});
