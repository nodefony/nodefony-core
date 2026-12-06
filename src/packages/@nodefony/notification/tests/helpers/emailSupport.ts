import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Ce que le HTML d'un courriel emploie et qu'au moins une messagerie IGNORE,
 * selon les données de caniemail.com : titre de l'entrée → raison pour
 * laquelle l'ignorer ne casse rien. Titres = ceux qu'affiche le contrôle HTML
 * de Mailpit (même source) : une seule table pour le banc hors Docker
 * (`emailComponents.test.ts`, extrait figé) et le banc Mailpit réel. Le 100 %
 * « supporté » n'existe pas — mais chaque propriété IGNORÉE quelque part se
 * déclare ici, ou les deux bancs tombent.
 */
export const DEGRADES_GRACEFULLY: Readonly<Record<string, string>> = {
  "<body> element":
    "le gabarit @layout repose sur la table centrale, pas sur <body>",
  "<style> element":
    "les styles sont recopiés en ligne ; <style> ne porte que le thème sombre et l'écran étroit",
  "@media":
    "thème sombre et repli étroit : un bonus, la version claire reste lisible",
  "@media (prefers-color-scheme)":
    "le thème clair, recopié en ligne, est lisible seul (contrastes WCAG mesurés)",
  "color-scheme CSS property":
    "indication au client ; sans elle, la version claire s'affiche telle quelle",
  "!important keyword":
    "ne sert que la surcouche sombre ; Orange ne refuse que le !important COLLÉ, toujours précédé d'une espace ici",
  "border-radius": "les coins restent carrés, rien ne disparaît",
  "max-width":
    "Outlook Windows reçoit la largeur par la table de son commentaire conditionnel",
  "height property":
    "barres, pastilles et avatars : Yahoo la lit en min-height, même rendu pour un bloc sans contenu",
  "white-space":
    "un montant long peut passer à la ligne dans Outlook Windows et Samsung, il reste lisible",
  "text-decoration":
    "SFR et ProtonMail sur iOS retirent le soulignement : le lien garde sa couleur, le bouton n'en portait pas",
  "word-break":
    "un lien long déborde dans Yahoo ; il reste cliquable et copiable",
};

/** L'extrait figé de caniemail.com (`tests/fixtures/caniemail/support.json`). */
export interface ISupportExtract {
  readonly source: string;
  readonly license: string;
  readonly lastUpdate: string;
  readonly clients: readonly string[];
  readonly features: Readonly<
    Record<string, { readonly title: string; readonly verdicts: string }>
  >;
}

function isSupportExtract(value: unknown): value is ISupportExtract {
  if (typeof value !== "object" || value === null) return false;
  const clients: unknown = Reflect.get(value, "clients");
  const features: unknown = Reflect.get(value, "features");
  return (
    Array.isArray(clients) &&
    clients.every((client) => typeof client === "string") &&
    typeof features === "object" &&
    features !== null &&
    Object.values(features).every(
      (feature: unknown) =>
        typeof feature === "object" &&
        feature !== null &&
        typeof Reflect.get(feature, "title") === "string" &&
        typeof Reflect.get(feature, "verdicts") === "string" &&
        String(Reflect.get(feature, "verdicts")).length === clients.length,
    )
  );
}

const SUPPORT_FILE = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "fixtures",
  "caniemail",
  "support.json",
);

/** Lit l'extrait figé ; lève s'il ne respecte pas sa forme. */
export function readSupport(): ISupportExtract {
  const parsed: unknown = JSON.parse(readFileSync(SUPPORT_FILE, "utf8"));
  if (!isSupportExtract(parsed)) {
    throw new Error(
      `${SUPPORT_FILE} n'a pas la forme attendue : régénérer par extract.mjs`,
    );
  }
  return parsed;
}

/** Propriétés sans entrée caniemail : prises par toutes les messageries. */
const NO_ENTRY = new Set(["color", "font-family"]);

/** Entrée caniemail d'une propriété : la sienne, sinon celle de sa famille. */
function propertySlug(
  property: string,
  support: ISupportExtract,
): string | null {
  if (NO_ENTRY.has(property)) return null;
  if (Object.hasOwn(support.features, `css-${property}`)) {
    return `css-${property}`;
  }
  for (const family of ["border", "padding", "margin"]) {
    if (property.startsWith(`${family}-`)) return `css-${family}`;
  }
  return `inconnue:${property}`;
}

/**
 * Les entrées caniemail qu'une feuille emploie : propriétés, unités, `!important`,
 * fonctions de couleur et règles `@media`. Une propriété sans entrée ni famille
 * revient en `inconnue:<nom>` — le banc la refuse : on ne déclare pas ce qu'on
 * n'a pas vérifié.
 */
export function cssFeatures(
  css: string,
  support: ISupportExtract,
): Set<string> {
  const found = new Set<string>();
  if (css.includes("@media")) found.add("css-at-media");
  if (css.includes("prefers-color-scheme")) {
    found.add("css-at-media-prefers-color-scheme");
  }
  const body = css.replace(/@media[^{]*\{/g, "");
  for (const [, property = "", value = ""] of body.matchAll(
    /([a-z-]+)\s*:\s*([^;{}]+)/g,
  )) {
    const slug = propertySlug(property, support);
    if (slug !== null) found.add(slug);
    if (/!\s*important/.test(value)) found.add("css-important");
    if (/\d(?:\.\d+)?em\b/.test(value)) found.add("css-unit-em");
    if (/\drem\b/.test(value)) found.add("css-unit-rem");
    if (/\dpx\b/.test(value)) found.add("css-unit-px");
    if (/\d%/.test(value)) found.add("css-unit-percent");
    if (/\brgba\(/.test(value)) found.add("css-rgba");
    if (/\brgb\(/.test(value)) found.add("css-rgb");
    if (value.includes("gradient(")) found.add("css-linear-gradient");
    if (/\bvar\(/.test(value)) found.add("css-variables");
  }
  return found;
}

/** Les messageries qui IGNORENT une entrée, selon l'extrait. */
export function ignoredBy(slug: string, support: ISupportExtract): string[] {
  const verdicts = support.features[slug]?.verdicts ?? "";
  return support.clients.filter((_, index) => verdicts.charAt(index) === "n");
}

/** Toute la CSS d'un courriel rendu : attributs `style` et blocs `<style>`. */
export function cssOfHtml(html: string): string {
  const inline = [...html.matchAll(/\sstyle="([^"]*)"/g)].map((m) => m[1]);
  const blocks = [...html.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)].map(
    (m) => m[1],
  );
  return [...inline, ...blocks].join(";\n");
}

/** Le contenu des blocs `<style>` d'un courriel rendu. */
export function styleBlocks(html: string): string {
  return [...html.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)]
    .map((m) => m[1] ?? "")
    .join("\n");
}
