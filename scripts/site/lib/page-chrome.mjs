/**
 * L'habillage d'une page de documentation, dans SA langue : menu, recherche,
 * sommaire, encarts, bandeau, pied de page — et le bouton qui mène aux autres
 * versions de la page.
 *
 * Le bouton se DÉDUIT des traductions publiées (`translations.mjs#translationGroups`) :
 * une page sans traduction n'en porte aucun, et une traduction ajoutée le fait
 * apparaître des deux côtés sans réglage à tenir.
 *
 * @usage import { chromeOf, languageSwitch } from "./lib/page-chrome.mjs"
 * @module
 */
import { DEFAULT_LANGUAGE } from "./translations.mjs";

/**
 * Les textes, par langue. `{q}`, `{c}`, `{n}`, `{t}`, `{s}` sont remplacés dans le
 * navigateur : requête, requête corrigée, pages trouvées, pages cherchées, affichées.
 */
export const CHROME = {
  fr: {
    /** Absent : la marque garde le sien. */
    tagline: undefined,
    siteHome: "Accueil Nodefony",
    sourceDocs: "Toute la documentation (en français)",
    theme: "Changer de thème",
    toLight: "Passer au thème clair",
    toDark: "Passer au thème sombre",
    nav: "Navigation de la documentation",
    toc: "Sommaire de la page",
    tocTitle: "Sur cette page",
    updated: "mis à jour",
    readIn: "Lire cette page en",
    searchPlaceholder: "Rechercher dans la doc…",
    searchLabel: "Rechercher dans la documentation",
    results: "Résultats de recherche",
    menuEmpty: "Aucune page ne correspond.",
    performance: "Performance",
    quality: "Qualité",
    others: "Autres",
    /** Rubriques du menu : absentes ici, elles gardent leur libellé d'origine. */
    sections: {},
    families: {},
    admonitions: {},
    search: {
      none: "Aucune page ne contient « {q} ».",
      corrected: "Résultats pour « {c} » — aucun pour « {q} ». ",
      one: "{n} page sur {t}",
      many: "{n} pages sur {t}",
      shown: " — {s} affichées",
      loading: "Chargement de l'index…",
      down: "Recherche indisponible — le filtre du menu reste actif.",
    },
    next: ({ commit, version, publishedHref }) =>
      `<strong>En développement — pas encore publié.</strong> ` +
      `Cette page décrit la branche <code>dev</code> (${commit}) : ` +
      `ce qu'elle annonce n'est pas encore dans <code>nodefony@${version}</code>. ` +
      `<a href="${publishedHref}">Lire la documentation de la version publiée</a>.`,
    footer: ({ version, source, commit, date }) =>
      `Documentation de <strong>Nodefony ${version}</strong> — page générée depuis ` +
      `${source ?? "les déclarations de types publiées"} (<code>${commit}</code>, ${date}).`,
    versionNext: (published) => `en développement, après ${published}`,
  },
  en: {
    tagline: "Full-stack Node.js framework — HTTP & WebSocket, one context",
    siteHome: "Nodefony home",
    sourceDocs: "Full documentation (in French)",
    theme: "Switch theme",
    toLight: "Switch to light theme",
    toDark: "Switch to dark theme",
    nav: "Documentation menu",
    toc: "Page contents",
    tocTitle: "On this page",
    updated: "updated",
    readIn: "Read this page in",
    searchPlaceholder: "Search the docs…",
    searchLabel: "Search the documentation",
    results: "Search results",
    menuEmpty: "No matching page.",
    performance: "Performance (in French)",
    quality: "Quality (in French)",
    others: "Other modules",
    sections: { architecture: "Architecture", guides: "Guides" },
    families: {
      coeur: "Core",
      web: "Web & routing",
      donnees: "Data",
      securite: "Security & identity",
      "temps-reel": "Real-time",
      media: "Media",
      outils: "Tools",
    },
    admonitions: {
      TIP: "💡 Tip",
      WARNING: "⚠️ Warning",
      CAUTION: "🛑 Caution",
    },
    search: {
      none: "No English page contains “{q}”.",
      corrected: "Results for “{c}” — none for “{q}”. ",
      one: "{n} page out of {t}",
      many: "{n} pages out of {t}",
      shown: " — {s} shown",
      loading: "Loading the index…",
      down: "Search unavailable — the menu filter still works.",
    },
    next: ({ commit, version, publishedHref }) =>
      `<strong>In development — not released yet.</strong> ` +
      `This page describes the <code>dev</code> branch (${commit}): ` +
      `what it announces is not in <code>nodefony@${version}</code> yet. ` +
      `<a href="${publishedHref}">Read the documentation of the released version</a>.`,
    footer: ({ version, source, commit, date }) =>
      `Documentation of <strong>Nodefony ${version}</strong> — page generated from ` +
      `${source ?? "the published type declarations"} (<code>${commit}</code>, ${date}).`,
    versionNext: (published) => `in development, after ${published}`,
  },
};

/**
 * Les textes d'une langue ; `fr-CA` prend ceux de `fr`, une langue sans textes
 * ceux de la langue par défaut.
 *
 * @param {string} lang - code BCP 47 de la page.
 * @returns {typeof CHROME.fr} les textes.
 */
export function chromeOf(lang) {
  return CHROME[lang] ?? CHROME[lang.split("-")[0]] ?? CHROME[DEFAULT_LANGUAGE];
}

/**
 * Le nom d'une langue. Par défaut écrit DANS cette langue (« Français »,
 * « English ») : c'est celui que reconnaît le lecteur qui la cherche.
 *
 * @param {string} lang - code BCP 47.
 * @param {string} [inLang] - langue dans laquelle l'écrire (« anglais », « French »).
 * @returns {string} le nom ; majuscule en tête quand il est dans sa propre langue.
 */
export function languageName(lang, inLang = lang) {
  const name = new Intl.DisplayNames([inLang], { type: "language" }).of(lang);
  if (inLang !== lang) return name ?? lang;
  return name === undefined
    ? lang
    : name.charAt(0).toLocaleUpperCase(lang) + name.slice(1);
}

/**
 * Le bouton de langue : un lien vers chaque AUTRE version de la page.
 *
 * @param {{ lang: string, url: string }[]} alternates - toutes les versions, page comprise.
 * @param {string} lang - langue de la page.
 * @param {(url: string) => string} hrefOf - l'adresse à écrire pour une version.
 * @returns {string} les liens, vide quand la page n'est pas traduite.
 */
export function languageSwitch(alternates, lang, hrefOf) {
  const t = chromeOf(lang);
  return alternates
    .filter((a) => a.lang !== lang)
    .map((a) => {
      const name = languageName(a.lang);
      return (
        `<a class="ghost lang-switch no-print" rel="alternate" hreflang="${a.lang}" ` +
        `href="${hrefOf(a.url)}" title="${t.readIn} ${languageName(a.lang, lang)}">` +
        `<span aria-hidden="true">🌐</span> <span lang="${a.lang}">${name}</span></a>`
      );
    })
    .join("");
}
