import { readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import {
  NOTIFICATION_KIND_CHOICES,
  NOTIFICATION_PROMOTIONAL_KINDS,
} from "nodefony";
import {
  TemplateComposer,
  type ITemplatePreview,
} from "../nodefony/src/templates/TemplateComposer";
import { checkEmail } from "../nodefony/src/templates/checkEmail";

/**
 * Les gabarits que `nodefony create notification` pose, composés et contrôlés
 * ICI, dans le module qui les lira — le générateur les copie tels quels depuis
 * le paquet `nodefony` (`templates/notification/emails/<famille>/`).
 *
 * Ce banc est la raison pour laquelle ils ne sont pas des `.tpl` : un fichier
 * que le générateur rendrait ne serait vu par aucun composeur avant d'arriver
 * chez l'utilisateur.
 */
const EMAILS = fileURLToPath(
  new URL(
    "../../../../nodefony/templates/notification/emails",
    import.meta.url,
  ),
);

/** Les langues que chaque famille porte — la promesse du générateur. */
const LOCALES = ["en", "fr"] as const;

const composer = new TemplateComposer({
  defaultLocale: "en",
  publicUrl: "https://app.example.org",
  cache: false,
  appDir: EMAILS,
  moduleDir: () => null,
});

describe("gabarits de create notification — l'inventaire", () => {
  it("chaque famille de la spec a son dossier, et chaque dossier est une famille", () => {
    const dirs = readdirSync(EMAILS, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort();
    expect(dirs).toEqual([...NOTIFICATION_KIND_CHOICES].sort());
  });

  it.each(NOTIFICATION_KIND_CHOICES)(
    "%s : sujet, texte et HTML dans chaque langue, et ses données d'aperçu",
    (kind) => {
      const files = readdirSync(path.join(EMAILS, kind)).sort();
      const expected = [
        "preview.json",
        ...LOCALES.flatMap((locale) =>
          ["subject", "text", "html"].map((part) => `${locale}.${part}.eta`),
        ),
      ].sort();
      expect(files).toEqual(expected);
    },
  );
});

describe.each(NOTIFICATION_KIND_CHOICES)(
  "gabarit de create notification « %s »",
  (kind) => {
    const previews = new Map<string, ITemplatePreview>();
    beforeAll(async () => {
      for (const locale of LOCALES) {
        previews.set(locale, await composer.preview(kind, locale));
      }
    });
    const preview = (locale: string): ITemplatePreview => {
      const found = previews.get(locale);
      if (found === undefined) throw new Error(`aperçu ${locale} absent`);
      return found;
    };

    it.each(LOCALES)(
      "%s : se compose avec preview.json, sans valeur manquante",
      (locale) => {
        const { error, message, locale: chosen } = preview(locale);
        expect(error).toBeNull();
        expect(chosen).toBe(locale);
        for (const part of [message?.subject, message?.text, message?.html]) {
          expect(part?.trim()).toBeTruthy();
          // Une donnée absente de preview.json mais tolérée par le gabarit
          // (`it.x`, accès optionnel) sortirait en clair chez le destinataire.
          expect(part).not.toMatch(/\b(?:undefined|null|NaN)\b|\[object /u);
        }
        expect(message?.html).toContain(`lang="${locale}"`);
      },
    );

    it.each(LOCALES)(
      "%s : passe le contrôle hors ligne des messageries",
      (locale) => {
        expect(checkEmail(preview(locale).message ?? {})).toEqual([]);
      },
    );

    if (kind === "reset-password") {
      // La branche que preview.json ne montre pas : une demande pour une
      // adresse SANS compte reçoit quand même un courriel — sinon la page
      // « mot de passe oublié » dit quelles adresses ont un compte.
      it.each(LOCALES)(
        "%s : sans compte à l'adresse, le courriel part sans lien de réinitialisation",
        async (locale) => {
          const message = await composer.compose(kind, {
            locale,
            data: { ...preview(locale).data, accountExists: false },
          });
          expect(checkEmail(message)).toEqual([]);
          expect(message.text).not.toContain("/reset-password");
          expect(message.html).not.toContain("/reset-password");
        },
      );
    }

    if (NOTIFICATION_PROMOTIONAL_KINDS.has(kind)) {
      it.each(LOCALES)(
        "%s : publicité — le lien de désinscription est dans le texte ET le HTML",
        (locale) => {
          const { data, message } = preview(locale);
          const url = data["unsubscribeUrl"];
          expect(typeof url).toBe("string");
          expect(message?.text).toContain(String(url));
          expect(message?.html).toContain(String(url).replaceAll("&", "&amp;"));
        },
      );
    }
  },
);
