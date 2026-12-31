import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Container, type Module } from "nodefony";
import DocumentationService from "../../service/DocumentationService";

let root = "";

const write = (rel: string, meta: string): Promise<void> =>
  writeFile(join(root, "docs", "guides", rel), `---\n${meta}\n---\n\nTexte.\n`);

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "nf-doc-tree-"));
  await mkdir(join(root, "docs", "guides", "en"), { recursive: true });
  await write("a.md", "title: A\norder: 20");
  await write("b.md", "title: B\norder: 10");
  await write("index.md", "title: Accueil");
  await write("c.md", "title: English\nlang: en\ntranslationOf: a.md");
});

afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("getTree — le menu du portail", () => {
  it("suit order:, l'accueil devant, et ne montre pas les traductions", async () => {
    const container = new Container();
    container.set("kernel", { path: root, getModules: () => ({}) });
    const module = {
      container,
      options: {
        scan: {
          rootDir: "docs",
          exclude: [],
          includeModules: false,
          includeInstalled: false,
        },
        cache: { ttlMs: 0 },
      },
    } as unknown as Module;
    const tree = await new DocumentationService(module).getTree();
    const guides = tree.sections.find((s) => s.id === "root-guides");
    expect(guides?.pages.map((p) => p.title)).toEqual(["Accueil", "B", "A"]);
    expect(guides?.pages[0]?.isHub).toBe(true);
  });
});
