import MarkdownIt from "markdown-it";
import { describe, expect, it } from "vitest";
import {
  docImagesPlugin,
  inspectDocImages,
  MAX_IMAGE_BYTES,
  renderDocImage,
  rewriteImageTargets,
} from "./lib/doc-images.mjs";

/** Un en-tête WebP des trois formats, sans image derrière. */
function webp(width, height, format = "VP8X", length = 64) {
  const bytes = new Uint8Array(length);
  const view = new DataView(bytes.buffer);
  const tag = (at, s) => {
    for (let i = 0; i < 4; i++) bytes[at + i] = s.charCodeAt(i);
  };
  tag(0, "RIFF");
  tag(8, "WEBP");
  tag(12, format);
  if (format === "VP8 ") {
    view.setUint16(26, width, true);
    view.setUint16(28, height, true);
  } else if (format === "VP8L") {
    view.setUint32(21, (width - 1) | ((height - 1) << 14), true);
  } else {
    view.setUint32(24, width - 1, true);
    // La hauteur occupe les trois octets 27 à 29.
    bytes[27] = (height - 1) & 0xff;
    bytes[28] = ((height - 1) >> 8) & 0xff;
    bytes[29] = ((height - 1) >> 16) & 0xff;
  }
  return bytes;
}

const svg = (attributes, inside = "") =>
  new TextEncoder().encode(
    `<svg xmlns="http://www.w3.org/2000/svg" ${attributes}>${inside}</svg>`,
  );

const twoThemes = {
  "images/mixer-1600.light.webp": webp(1600, 900),
  "images/mixer-800.light.webp": webp(800, 450),
  "images/mixer-1600.dark.webp": webp(1600, 900),
  "images/mixer-800.dark.webp": webp(800, 450),
};
const inspect = (markdown, files) =>
  inspectDocImages(markdown, (target) => files[target] ?? null);
const LINE = '![La console](images/mixer-1600.light.webp "Quatre tranches")';

describe("inspectDocImages — ce qu'une page a le droit d'écrire", () => {
  it("deux thèmes : les quatre fichiers, et les dimensions de la grande", () => {
    const { images, defects } = inspect(
      `Texte.\n\n${LINE}\n\nSuite.`,
      twoThemes,
    );
    expect(defects).toEqual([]);
    expect(images.get("images/mixer-1600.light.webp")).toEqual({
      width: 1600,
      height: 900,
      vector: false,
      light: {
        large: "images/mixer-1600.light.webp",
        small: "images/mixer-800.light.webp",
      },
      dark: {
        large: "images/mixer-1600.dark.webp",
        small: "images/mixer-800.dark.webp",
      },
    });
  });

  it("un seul thème : le nom le dit, et rien d'autre n'est demandé", () => {
    const { images, defects } = inspect("![Salle](images/room-1600.webp)", {
      "images/room-1600.webp": webp(1600, 1000, "VP8 "),
      "images/room-800.webp": webp(800, 500, "VP8L"),
    });
    expect(defects).toEqual([]);
    expect(images.get("images/room-1600.webp")?.dark).toBeNull();
  });

  it("graphique : deux SVG, dimensions lues dans la racine ou le viewBox", () => {
    const { images, defects } = inspect("![Courbe](images/eq.light.svg)", {
      "images/eq.light.svg": svg('width="720" height="360"'),
      "images/eq.dark.svg": svg('viewBox="0 0 720 360"'),
    });
    expect(defects).toEqual([]);
    expect(images.get("images/eq.light.svg")).toMatchObject({
      width: 720,
      height: 360,
      vector: true,
    });
  });

  const without = (name) =>
    Object.fromEntries(Object.entries(twoThemes).filter(([k]) => k !== name));

  it.each([
    [
      "la version sombre manque",
      LINE,
      without("images/mixer-1600.dark.webp"),
      "images/mixer-1600.dark.webp manque",
    ],
    [
      "la petite manque",
      LINE,
      without("images/mixer-800.light.webp"),
      "images/mixer-800.light.webp manque",
    ],
    [
      "la description est vide",
      "![](images/mixer-1600.light.webp)",
      twoThemes,
      "description vide",
    ],
    [
      "le fichier pèse trop",
      LINE,
      {
        ...twoThemes,
        "images/mixer-1600.dark.webp": webp(
          1600,
          900,
          "VP8X",
          MAX_IMAGE_BYTES + 1,
        ),
      },
      "images/mixer-1600.dark.webp pèse 151 Ko",
    ],
    [
      "la largeur ment",
      LINE,
      { ...twoThemes, "images/mixer-800.light.webp": webp(640, 360) },
      "fait 640 px de large, pas 800",
    ],
    [
      "les proportions diffèrent d'un thème à l'autre",
      LINE,
      { ...twoThemes, "images/mixer-1600.dark.webp": webp(1600, 1000) },
      "n'a pas les proportions",
    ],
    [
      "le contenu n'est pas du WebP",
      LINE,
      { ...twoThemes, "images/mixer-1600.light.webp": new Uint8Array(64) },
      "illisible",
    ],
    [
      "le nom vise la version sombre",
      "![x](images/mixer-1600.dark.webp)",
      twoThemes,
      "écrire la claire",
    ],
    ["le format n'est pas prévu", "![x](images/a.png)", {}, "nom non reconnu"],
    [
      "l'image est ailleurs",
      "![x](https://exemple.test/a.webp)",
      {},
      "distante",
    ],
    [
      "la légende est entre apostrophes",
      "![x](a.svg 'non')",
      {},
      "non reconnue",
    ],
    ["l'image est une référence", "![x][ref]", {}, "non reconnue"],
    ["l'image est dans une phrase", `Voir ${LINE} ici.`, twoThemes, "seule"],
    ["le texte suit sans ligne vide", `${LINE}\nSuite.`, twoThemes, "seule"],
    [
      "le SVG porte du code",
      "![x](images/a.svg)",
      { "images/a.svg": svg('width="9" height="9"', "<script>1</script>") },
      "contient du code",
    ],
    [
      "le SVG appelle une ressource externe",
      "![x](images/a.svg)",
      {
        "images/a.svg": svg(
          'width="9" height="9"',
          '<image href="https://exemple.test/x.png"/>',
        ),
      },
      "ressource externe",
    ],
  ])("refuse : %s", (_, markdown, files, expected) => {
    const { images, defects } = inspect(markdown, files);
    expect(defects.join("\n")).toContain(expected);
    if (!/seule|vide/.test(expected)) expect(images.size).toBe(0);
  });

  it("une légende peut citer des guillemets échappés", () => {
    const { images, defects } = inspect(
      '![Le mot \\] seul](images/mixer-1600.light.webp "Dit \\"solo\\" ici")',
      twoThemes,
    );
    expect(defects).toEqual([]);
    expect(images.size).toBe(1);
  });

  it("une page qui ENSEIGNE la syntaxe n'est pas punie pour ses exemples", () => {
    const page = [
      "Écrire `![x](images/absente-1600.webp)`.",
      "",
      "```md",
      "![x](images/absente-1600.webp)",
      "```",
    ].join("\n");
    expect(inspect(page, {})).toEqual({ images: new Map(), defects: [] });
    expect(rewriteImageTargets(page, () => "ailleurs")).toBe(page);
  });
});

describe("rendu — une figure, et le bon fichier pour chaque lecteur", () => {
  const image = {
    width: 1600,
    height: 900,
    vector: false,
    light: { large: "a.light.webp", small: "b.light.webp" },
    dark: { large: "a.dark.webp", small: "b.dark.webp" },
  };

  it("réécrit la cible, titre et texte voisins intacts", () => {
    expect(
      rewriteImageTargets(`é\n\n${LINE}\n\n[lien](x.md)`, () => "../f.webp"),
    ).toBe('é\n\n![La console](../f.webp "Quatre tranches")\n\n[lien](x.md)');
  });

  it("chaque thème a son image, chargée seulement si elle est vue", () => {
    const html = renderDocImage(image, 'Un "titre" <b>', "Légende");
    expect(html).toContain('class="shot-zoom d-light" href="a.light.webp"');
    expect(html).toContain('class="shot-zoom d-dark" href="a.dark.webp"');
    expect(html.match(/loading="lazy"/g)).toHaveLength(2);
    expect(html).toContain('srcset="b.light.webp 800w, a.light.webp 1600w"');
    expect(html).toContain('width="800" height="450"');
    expect(html).toContain('alt="Un &quot;titre&quot; &lt;b&gt;"');
    expect(html).toContain("<figcaption>Légende</figcaption>");
  });

  it("le greffon rend la figure hors de tout paragraphe, et laisse le reste", () => {
    const md = new MarkdownIt().use(docImagesPlugin);
    const docImages = new Map([["a.light.webp", image]]);
    const page =
      'Avant.\n\n![La console](a.light.webp "Vue")\n\n![x](autre.webp)';
    const html = md.render(page, { docImages });
    expect(html).toContain('<p>Avant.</p>\n<figure class="shot">');
    expect(html).not.toContain("<p><figure");
    expect(html).toContain('<p><img src="autre.webp" alt="x"></p>');
    expect(md.render(page)).not.toContain("<figure");
  });
});
