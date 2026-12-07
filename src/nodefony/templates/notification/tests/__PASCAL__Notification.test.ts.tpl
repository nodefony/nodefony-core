import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { TemplateComposer, checkEmail } from "@nodefony/notification";

/**
 * Le courriel « <%= it.name %> », composé comme il partira — sans serveur, sans
 * base, sans envoi.
 *
 * Le composeur lit les fichiers de `nodefony/notifications/<%= it.name %>/` avec
 * les données d'aperçu (`preview.json`), exactement comme la page d'aperçu de
 * développement et comme `sendTemplate` — qui le désignent par
 * `"<%= it.ref %>"`. Puis le contrôle hors ligne juge le
 * résultat contre ce que lisent réellement les messageries (données
 * caniemail.com) : propriété CSS ignorée, image sans description, lien
 * relatif, partie texte absente.
 *
 * ⚠️ Le contrôle prend ici les dégradations acceptées PAR DÉFAUT. Si
 * l'application en déclare d'autres (`check.degradations` de
 * `@nodefony/notification`), passe-les en second argument de `checkEmail`.
 *
 * **Quand tu modifies le gabarit**, garde `preview.json` à jour : une variable
 * que le gabarit lit et que les données n'ont pas fait échouer la composition,
 * avec le fichier et la ligne fautifs.
 */
const composer = new TemplateComposer({
  defaultLocale: "<%= it.locales[0] %>",
  // Base des liens `link("/…")` : n'importe quelle adresse absolue convient ici.
  publicUrl: "https://app.example.org",
  cache: false,
  appDir: fileURLToPath(new URL("../nodefony/notifications", import.meta.url)),
  moduleDir: () => null,
});

describe("courriel <%= it.name %>", () => {
  for (const locale of [<%~ it.locales.map((l) => JSON.stringify(l)).join(", ") %>]) {
    describe(locale, () => {
      it("se compose avec ses données d'aperçu : sujet, texte et HTML", async () => {
        const preview = await composer.preview("<%= it.name %>", locale);
        expect(preview.error).toBeNull();
        expect(preview.locale).toBe(locale);
        expect(preview.message?.subject).toBeTruthy();
        // La version texte est OBLIGATOIRE : sans elle, les messageries en
        // texte seul n'affichent rien et les filtres écartent le message.
        expect(preview.message?.text?.trim()).toBeTruthy();
        expect(preview.message?.html).toContain(`lang="${locale}"`);
      });

      it("passe le contrôle hors ligne des messageries", async () => {
        const preview = await composer.preview("<%= it.name %>", locale);
        expect(checkEmail(preview.message ?? {})).toEqual([]);
      });
<% if (it.promotional) { %>
      it("porte le lien de désinscription dans le texte ET le HTML", async () => {
        // Un message publicitaire doit être refusable en un clic, et Google
        // exige le lien DANS le corps, pas seulement dans les en-têtes. Le
        // module le fournit au gabarit sous `unsubscribeUrl`.
        const preview = await composer.preview("<%= it.name %>", locale);
        const url = String(preview.data["unsubscribeUrl"]);
        expect(preview.message?.text).toContain(url);
        expect(preview.message?.html).toContain(url.replaceAll("&", "&amp;"));
      });
<% } %>
    });
  }
});
