/**
 * Sommaire d'une page de doc : le texte et l'ancre d'un titre doivent être ceux du
 * titre RENDU. `MarkdownDoc` pose l'`id` d'un titre depuis son texte affiché ; un
 * sommaire qui garde la syntaxe markdown (lien `[x](y)`) affiche du markdown brut et
 * vise une ancre qui n'existe pas — le clic ne mène nulle part. Vécu sur les hubs, dont
 * chaque carte est un `### [\`nom\`](nom.md) — titre`.
 */
import { describe, expect, it } from "vitest";
import {
  extractHeadings,
  slugifyHeading,
} from "../../../frontend/src/components/ui/DocToc";

describe("extractHeadings — titres porteurs de liens", () => {
  it("rend le texte d'une carte de hub sans la syntaxe du lien", () => {
    const [h] = extractHeadings("### [`mail`](mail.md) — le courriel par SMTP");
    expect(h?.text).toBe("mail — le courriel par SMTP");
  });

  it("vise l'ancre que pose le titre rendu", () => {
    const [h] = extractHeadings(
      "### [`web-push`](web-push.md) — application fermée",
    );
    // Le titre rendu affiche « web-push — application fermée » : c'est son id.
    expect(h?.id).toBe(slugifyHeading("web-push — application fermée"));
  });

  it("garde le texte de plusieurs liens sur la même ligne", () => {
    const [h] = extractHeadings("## [A](a.md) et [B](https://example.org/b)");
    expect(h?.text).toBe("A et B");
  });

  it("laisse intact un titre sans lien", () => {
    const [h] = extractHeadings("## ⚠️ Pièges (symptôme → cause)");
    expect(h?.text).toBe("⚠️ Pièges (symptôme → cause)");
  });
});
