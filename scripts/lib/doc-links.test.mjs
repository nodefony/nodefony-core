// Éprouve la traduction des liens d’une page vers la disposition d’installation
// npm, et le contrôle qui juge l’archive reçue (#1260).
import { describe, expect, it } from "vitest";
import {
  deadInstalledLinks,
  mapRelativeLinks,
  resolveRepoTarget,
  rewriteForInstall,
} from "./doc-links.mjs";

// Décor : deux paquets publiés, rangés comme dans le dépôt.
const packages = [
  { name: "nodefony", location: "src/nodefony" },
  { name: "@nodefony/realtime", location: "src/packages/@nodefony/realtime" },
];
// Ce que portent leurs ARCHIVES.
const shipped = {
  nodefony: new Set(["docs", "docs/client.md", "docs/cli.md", "docs/guide"]),
  "@nodefony/realtime": new Set(["", "docs", "docs/index.md"]),
};
// Ce que le dépôt VERSIONNE, hors archives.
const tracked = {
  "docs/index.md": "blob",
  "docs/adr": "tree",
  "src/nodefony/src/kernel/Kernel.ts": "blob",
};
const ctxOf = (pageRepoPath) => ({
  pageRepoPath,
  packages,
  shippedIn: (name, rel) => shipped[name]?.has(rel) ?? false,
  repoKind: (p) => tracked[p] ?? null,
  repoUrl: "https://github.com/nodefony/nodefony-core",
  ref: "v10.1.0",
});
const exists = (name, rel) => shipped[name]?.has(rel) ?? false;

describe("mapRelativeLinks — un seul parcours pour le site et l'archive", () => {
  it("visite les liens markdown et les href de cards, ancre séparée", () => {
    const seen = [];
    mapRelativeLinks(
      '[a](x.md#s) ![i](img.png) [w](https://e.org) [h](#top)\n"href": "y.md#t"',
      (t, h) => {
        seen.push(`${t}|${h}`);
        return null;
      },
    );
    expect(seen).toEqual(["x.md|#s", "img.png|", "y.md|#t"]);
  });

  it("laisse le code inline intact, même quand la cible serait réécrite", () => {
    const md = 'Écrire `[a](x.md)` ou `"href": "x.md"` ; vrai lien [a](x.md).';
    expect(mapRelativeLinks(md, () => "Z")).toBe(
      'Écrire `[a](x.md)` ou `"href": "x.md"` ; vrai lien [a](Z).',
    );
  });

  it("rend la page à l'identique quand rien ne change", () => {
    const md = '[a](x.md) "href": "y.md"';
    expect(mapRelativeLinks(md, () => null)).toBe(md);
  });
});

describe("resolveRepoTarget", () => {
  it("normalise en `/`, sans barre de tête ni de fin", () => {
    expect(resolveRepoTarget("src/nodefony/docs", "../../../docs/adr/")).toBe(
      "docs/adr",
    );
    expect(resolveRepoTarget("docs", "../../x.md")).toBe("../x.md");
  });
});

describe("rewriteForInstall — les liens dans la disposition de node_modules", () => {
  it("garde à l'octet près un lien juste dans le même paquet", () => {
    const md = "[cli](cli.md#options) [guide](guide/) [moi](./cli.md)";
    const r = rewriteForInstall(md, ctxOf("src/nodefony/docs/client.md"));
    expect(r).toEqual({ markdown: md, rewritten: 0, dead: [] });
  });

  it("traduit le lien vers la page d'un AUTRE paquet publié", () => {
    const r = rewriteForInstall(
      "[rt](../../packages/@nodefony/realtime/docs/index.md#canaux)",
      ctxOf("src/nodefony/docs/client.md"),
    );
    expect(r.markdown).toBe(
      "[rt](../../@nodefony/realtime/docs/index.md#canaux)",
    );
    expect(r.rewritten).toBe(1);
  });

  it("et dans l'autre sens, d'un paquet à portée vers le cœur", () => {
    const r = rewriteForInstall(
      "[c](../../../../nodefony/docs/client.md)",
      ctxOf("src/packages/@nodefony/realtime/docs/index.md"),
    );
    expect(r.markdown).toBe("[c](../../../nodefony/docs/client.md)");
  });

  it("envoie vers la forge, À LA VERSION, ce qu'aucune archive ne porte", () => {
    const r = rewriteForInstall(
      "[i](../../../docs/index.md#plan) [adr](../../../docs/adr/) [k](../src/kernel/Kernel.ts)",
      ctxOf("src/nodefony/docs/client.md"),
    );
    expect(r.markdown).toBe(
      "[i](https://github.com/nodefony/nodefony-core/blob/v10.1.0/docs/index.md#plan) " +
        "[adr](https://github.com/nodefony/nodefony-core/tree/v10.1.0/docs/adr) " +
        "[k](https://github.com/nodefony/nodefony-core/blob/v10.1.0/src/nodefony/src/kernel/Kernel.ts)",
    );
    expect(r.rewritten).toBe(3);
  });

  it("réécrit aussi les href des catalogues de cards", () => {
    const r = rewriteForInstall(
      '```nodefony-cards\n[{ "href": "../../../docs/index.md" }]\n```',
      ctxOf("src/nodefony/docs/client.md"),
    );
    expect(r.markdown).toContain(
      '"href": "https://github.com/nodefony/nodefony-core/blob/v10.1.0/docs/index.md"',
    );
  });

  it("ne touche pas au code inline", () => {
    const md = "Exemple : `[i](../../../docs/index.md)`.";
    expect(
      rewriteForInstall(md, ctxOf("src/nodefony/docs/client.md")).markdown,
    ).toBe(md);
  });

  it("signale sans réécrire une cible introuvable ou hors du dépôt", () => {
    const md = "[x](absent.md) [y](../../../../hors.md)";
    const r = rewriteForInstall(md, ctxOf("src/nodefony/docs/client.md"));
    expect(r).toEqual({
      markdown: md,
      rewritten: 0,
      dead: ["absent.md", "../../../../hors.md"],
    });
  });

  it("refuse une page qui n'appartient à aucun paquet publié", () => {
    expect(() => rewriteForInstall("", ctxOf("docs/index.md"))).toThrow(
      /hors de tout paquet publié/,
    );
  });
});

describe("deadInstalledLinks — le contrôle de l'archive reçue", () => {
  it("rend mort le lien du dépôt laissé tel quel", () => {
    expect(
      deadInstalledLinks(
        "[i](../../../docs/index.md) [rt](../../packages/@nodefony/realtime/docs/index.md)",
        {
          packageName: "nodefony",
          pageRel: "docs/client.md",
          exists,
        },
      ),
    ).toEqual([
      "../../../docs/index.md",
      "../../packages/@nodefony/realtime/docs/index.md",
    ]);
  });

  it("accepte les liens traduits, entre paquets et dans le même", () => {
    expect(
      deadInstalledLinks(
        "[rt](../../@nodefony/realtime/docs/index.md#a) [cli](cli.md) [r](../../@nodefony/realtime/) [u](https://x.org/a.md)",
        { packageName: "nodefony", pageRel: "docs/client.md", exists },
      ),
    ).toEqual([]);
  });

  it("résout les paquets à portée", () => {
    expect(
      deadInstalledLinks(
        "[c](../../../nodefony/docs/client.md) [z](../../../nodefony/docs/zz.md)",
        {
          packageName: "@nodefony/realtime",
          pageRel: "docs/index.md",
          exists,
        },
      ),
    ).toEqual(["../../../nodefony/docs/zz.md"]);
  });

  it("ce qu'il juge mort, la réécriture l'a réparé — la boucle se ferme", () => {
    const md =
      "[i](../../../docs/index.md) [rt](../../packages/@nodefony/realtime/docs/index.md) [cli](cli.md)";
    const ctx = { packageName: "nodefony", pageRel: "docs/client.md", exists };
    expect(deadInstalledLinks(md, ctx)).toHaveLength(2);
    const fixed = rewriteForInstall(
      md,
      ctxOf("src/nodefony/docs/client.md"),
    ).markdown;
    expect(deadInstalledLinks(fixed, ctx)).toEqual([]);
  });
});
