import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { Eta, type TemplateFunction } from "eta";
import { canonicalLocale, createLocaleLookup } from "nodefony";
import type {
  IComposedMessage,
  IComposeOptions,
} from "../../interfaces/IComposedMessage";
import { NotificationError } from "../errors/NotificationError";
import { DEFAULT_HTML_LAYOUT, LAYOUT_PALETTE } from "./defaultLayout";

/** Les parties d'un gabarit, une par fichier `<langue>.<partie>.eta`. */
const PARTS = ["subject", "text", "html"] as const;
type Part = (typeof PARTS)[number];

/** Noms que le composeur fournit lui-même au gabarit : refusés dans `data`. */
const RESERVED = ["locale", "dir", "link", "theme", "subject", "body"] as const;

const TEMPLATE_NAME = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;
const FILE_NAME = /^(.+)\.(subject|text|html)\.eta$/;
const LAYOUT_NAME = "@layout";

/** Une langue d'un gabarit : ses parties compilées, toutes d'un même dossier. */
type LocaleParts = Partial<Record<Part, TemplateFunction>>;

/** Un gabarit chargé : ses langues et le choix de la langue, bâti une fois. */
interface ITemplateSet {
  readonly locales: ReadonlyMap<string, LocaleParts>;
  readonly pick: (requested: IComposeOptions["locale"]) => string;
}

/** Ce que le composeur doit savoir de l'application, injecté par le service. */
export interface ITemplateComposerOptions {
  /** Langue de l'application : le repli de tout gabarit. */
  readonly defaultLocale: string;
  /** Base des liens (`notification.publicUrl`), déjà validée ; `null` = aucun lien. */
  readonly publicUrl: string | null;
  /** Garder les gabarits compilés (production) ou les relire à chaque envoi. */
  readonly cache: boolean;
  /** `<app>/nodefony/notifications`, ou `null` hors application. */
  readonly appDir: string | null;
  /** `<module>/nodefony/notifications` d'un module chargé, sinon `null`. */
  readonly moduleDir: (module: string) => string | null;
}

function isPart(value: string | undefined): value is Part {
  return value === "subject" || value === "text" || value === "html";
}

/** Sens d'écriture d'une langue (`rtl` pour l'arabe, l'hébreu…). */
function textDirection(locale: string): "ltr" | "rtl" {
  try {
    // `getTextInfo` (Intl Locale Info, ES2024) manque aux `lib` antérieures
    // d'un tsconfig consommateur : lu comme une capacité, pas comme un type.
    const intl: object = new Intl.Locale(locale);
    const read: unknown = Reflect.get(intl, "getTextInfo");
    if (typeof read !== "function") return "ltr";
    const info: unknown = Reflect.apply(read, intl, []);
    return typeof info === "object" &&
      info !== null &&
      Reflect.get(info, "direction") === "rtl"
      ? "rtl"
      : "ltr";
  } catch {
    return "ltr";
  }
}

function isMissing(error: unknown): boolean {
  return (
    error instanceof Error &&
    "code" in error &&
    (error.code === "ENOENT" || error.code === "ENOTDIR")
  );
}

/**
 * Construit la fonction `link(chemin)` offerte aux gabarits : un lien ABSOLU
 * sur l'adresse publique configurée, jamais sur l'hôte de la requête.
 *
 * @param publicUrl - `notification.publicUrl`, ou `null`
 * @returns la fonction ; elle lève si l'adresse manque ou si le chemin sort
 *   de l'origine configurée (`//autre.org`, `https://…`, `\`).
 */
export function createLinkBuilder(
  publicUrl: string | null,
): (pathname: string) => string {
  if (publicUrl === null) {
    return () => {
      throw new NotificationError(
        "un gabarit construit un lien, mais notification.publicUrl n'est pas configurée (NF_NOTIFICATION_PUBLIC_URL) — l'hôte de la requête n'est jamais pris à sa place",
        "NOTIFICATION_PUBLIC_URL_MISSING",
      );
    };
  }
  const base = new URL(publicUrl);
  const prefix = base.pathname.replace(/\/+$/, "");
  return (pathname: string) => {
    if (
      typeof pathname !== "string" ||
      !pathname.startsWith("/") ||
      pathname.startsWith("//") ||
      pathname.includes("\\")
    ) {
      throw new NotificationError(
        `link() attend un chemin de l'application commençant par un seul « / » : ${JSON.stringify(pathname)}`,
        "NOTIFICATION_LINK_INVALID",
      );
    }
    const url = new URL(prefix + pathname, base.origin);
    if (url.origin !== base.origin) {
      throw new NotificationError(
        `link() sortirait de ${base.origin} : ${JSON.stringify(pathname)}`,
        "NOTIFICATION_LINK_INVALID",
      );
    }
    return url.href;
  };
}

/**
 * Compose un message depuis un gabarit traduit (ADR-0031 N11) : choisit la
 * langue du destinataire parmi celles du gabarit (RFC 4647 §3.4, par
 * `createLocaleLookup` du cœur), puis rend sujet, texte et HTML avec Eta.
 *
 * Deux moteurs, une configuration : le HTML échappe toute valeur (`<%= %>`),
 * le sujet et le texte non — échapper du texte brut y écrirait `&#39;` à la
 * place d'une apostrophe. Eta lit l'échappement sur l'instance, pas à l'appel.
 *
 * Rangement : `<dossier>/<nom>/<langue>.<subject|text|html>.eta`. Pour un
 * gabarit de module (`module:nom`), le dossier de l'application
 * (`notifications/<module>/<nom>/`) passe AVANT celui du module, langue par
 * langue : l'application traduit ou remplace une langue sans recopier les autres.
 */
export class TemplateComposer {
  readonly #options: ITemplateComposerOptions;
  readonly #html: Eta;
  readonly #plain: Eta;
  readonly #link: (pathname: string) => string;
  // Gabarits en cours de chargement ou chargés ; un échec est oublié.
  readonly #sets = new Map<string, Promise<ITemplateSet>>();
  #layouts: Promise<void> | null = null;

  constructor(options: ITemplateComposerOptions) {
    this.#options = options;
    const common = { useWith: true, cache: false } as const;
    this.#html = new Eta({ ...common, autoEscape: true });
    this.#plain = new Eta({ ...common, autoEscape: false });
    this.#link = createLinkBuilder(options.publicUrl);
  }

  /**
   * Compose le message du gabarit `ref` dans la langue du destinataire.
   *
   * @param ref - `nom` (gabarit de l'application) ou `module:nom`
   * @param options - langue(s) du destinataire et valeurs du gabarit
   * @returns les parties rendues
   * @throws NotificationError voir {@link INotificationService.compose}
   */
  async compose(
    ref: string,
    options: IComposeOptions = {},
  ): Promise<IComposedMessage> {
    const data = options.data ?? {};
    for (const key of RESERVED) {
      if (Object.hasOwn(data, key)) {
        throw new NotificationError(
          `data.${key} est réservé : le composeur le fournit au gabarit`,
          "NOTIFICATION_TEMPLATE_INVALID",
          { template: ref, key },
        );
      }
    }
    const [set] = await Promise.all([this.#load(ref), this.#loadLayouts()]);
    const locale = set.pick(options.locale);
    const parts = set.locales.get(locale) ?? {};
    const locals: Record<string, unknown> = {
      ...data,
      locale,
      dir: textDirection(locale),
      link: this.#link,
      // Couleurs claires du layout, pour les styles en ligne d’un gabarit : la
      // classe `nf-*` posée à côté porte la surcharge sombre.
      theme: LAYOUT_PALETTE.light,
    };
    const out: { subject?: string; text?: string; html?: string } = {};
    if (parts.subject !== undefined) {
      const subject = this.#plain.render(parts.subject, locals).trim();
      if (subject === "" || /[\r\n]/.test(subject)) {
        throw new NotificationError(
          `gabarit « ${ref} » (${locale}) : le sujet doit tenir sur une ligne non vide`,
          "NOTIFICATION_TEMPLATE_INVALID",
          { template: ref, locale },
        );
      }
      out.subject = subject;
    }
    locals.subject = out.subject ?? "";
    if (parts.text !== undefined) {
      out.text = `${this.#plain
        .render(parts.text, locals)
        .replace(/\r\n?/g, "\n")
        .trimEnd()}\n`;
    }
    if (parts.html !== undefined) {
      out.html = this.#html.render(parts.html, locals);
    }
    return out;
  }

  /** Gabarit chargé et compilé — mémoïsé en production, relu sinon. */
  #load(ref: string): Promise<ITemplateSet> {
    if (!this.#options.cache) return this.#read(ref);
    let pending = this.#sets.get(ref);
    if (pending === undefined) {
      pending = this.#read(ref).catch((error: unknown) => {
        this.#sets.delete(ref);
        throw error;
      });
      this.#sets.set(ref, pending);
    }
    return pending;
  }

  /** Dossiers où chercher `ref`, du MOINS au PLUS prioritaire. */
  #directories(ref: string): { name: string; dirs: string[] } {
    const cut = ref.indexOf(":");
    const owner = cut < 0 ? null : ref.slice(0, cut);
    const name = cut < 0 ? ref : ref.slice(cut + 1);
    if (
      !TEMPLATE_NAME.test(name) ||
      (owner !== null && !TEMPLATE_NAME.test(owner))
    ) {
      throw new NotificationError(
        `nom de gabarit invalide : ${JSON.stringify(ref)} (attendu « nom » ou « module:nom »)`,
        "NOTIFICATION_TEMPLATE_INVALID",
        { template: ref },
      );
    }
    const { appDir, moduleDir } = this.#options;
    const dirs: string[] = [];
    if (owner === null) {
      if (appDir !== null) dirs.push(path.join(appDir, name));
    } else {
      const own = moduleDir(owner);
      if (own === null) {
        throw new NotificationError(
          `gabarit « ${ref} » : aucun module « ${owner} » n'est chargé`,
          "NOTIFICATION_TEMPLATE_NOT_FOUND",
          { template: ref },
        );
      }
      dirs.push(path.join(own, name));
      if (appDir !== null) dirs.push(path.join(appDir, owner, name));
    }
    return { name, dirs };
  }

  async #read(ref: string): Promise<ITemplateSet> {
    const { dirs } = this.#directories(ref);
    // Langue → fichiers de SON dossier ; un dossier plus prioritaire remplace
    // la langue entière, jamais une partie isolée.
    const files = new Map<string, Map<Part, string>>();
    for (const dir of dirs) {
      let entries: string[];
      try {
        entries = await readdir(dir);
      } catch (error) {
        if (isMissing(error)) continue;
        throw error;
      }
      const found = new Map<string, Map<Part, string>>();
      for (const entry of entries) {
        if (!entry.endsWith(".eta")) continue;
        const match = FILE_NAME.exec(entry);
        const locale = match === null ? null : canonicalLocale(match[1]);
        const part = match?.[2];
        if (locale === null || !isPart(part)) {
          throw new NotificationError(
            `gabarit « ${ref} » : fichier mal nommé ${path.join(dir, entry)} (attendu <langue>.<subject|text|html>.eta, langue BCP 47)`,
            "NOTIFICATION_TEMPLATE_INVALID",
            { template: ref, file: entry },
          );
        }
        let parts = found.get(locale);
        if (parts === undefined) {
          parts = new Map<Part, string>();
          found.set(locale, parts);
        }
        parts.set(part, path.join(dir, entry));
      }
      for (const [locale, parts] of found) files.set(locale, parts);
    }
    const locales = new Map<string, LocaleParts>();
    await Promise.all(
      [...files].map(async ([locale, parts]) => {
        if (parts.has("html") && !parts.has("text")) {
          // RFC 2046 §5.1.4 + SpamAssassin MIME_HTML_ONLY : un HTML voyage avec
          // sa version texte, que tout lecteur sait afficher.
          throw new NotificationError(
            `gabarit « ${ref} » (${locale}) : ${locale}.html.eta exige ${locale}.text.eta — un courriel HTML voyage avec sa version texte`,
            "NOTIFICATION_TEMPLATE_INVALID",
            { template: ref, locale },
          );
        }
        const compiled: LocaleParts = {};
        await Promise.all(
          [...parts].map(async ([part, file]) => {
            const source = await readFile(file, "utf8");
            compiled[part] = (
              part === "html" ? this.#html : this.#plain
            ).compile(source);
          }),
        );
        locales.set(locale, compiled);
      }),
    );
    if (locales.size === 0) {
      throw new NotificationError(
        `gabarit « ${ref} » introuvable (cherché dans : ${dirs.join(", ") || "aucun dossier"})`,
        "NOTIFICATION_TEMPLATE_NOT_FOUND",
        { template: ref },
      );
    }
    const available = [...locales.keys()];
    const lookup = createLocaleLookup(available, "");
    const { defaultLocale } = this.#options;
    const fallback = lookup(defaultLocale);
    return {
      locales,
      pick: (requested) => {
        const chosen = lookup(requested);
        if (chosen !== "") return chosen;
        if (fallback !== "") return fallback;
        throw new NotificationError(
          `gabarit « ${ref} » : aucune version pour ${JSON.stringify(requested ?? null)} ni pour la langue de l'application « ${defaultLocale} » (disponibles : ${available.join(", ")})`,
          "NOTIFICATION_TEMPLATE_NOT_FOUND",
          { template: ref, available },
        );
      },
    };
  }

  /**
   * Gabarits de mise en page `@layout` : celui de l'application
   * (`_layout.html.eta`, `_layout.text.eta`) s'il existe, sinon celui du module.
   */
  #loadLayouts(): Promise<void> {
    if (this.#options.cache && this.#layouts !== null) return this.#layouts;
    this.#layouts = this.#registerLayouts().catch((error: unknown) => {
      this.#layouts = null;
      throw error;
    });
    return this.#layouts;
  }

  async #registerLayouts(): Promise<void> {
    const [html, text] = await Promise.all([
      this.#readLayout("html", DEFAULT_HTML_LAYOUT),
      this.#readLayout("text", "<%~ body %>"),
    ]);
    this.#html.loadTemplate(LAYOUT_NAME, this.#html.compile(html));
    this.#plain.loadTemplate(LAYOUT_NAME, this.#plain.compile(text));
  }

  async #readLayout(part: "html" | "text", fallback: string): Promise<string> {
    const { appDir } = this.#options;
    if (appDir === null) return fallback;
    try {
      return await readFile(path.join(appDir, `_layout.${part}.eta`), "utf8");
    } catch (error) {
      if (isMissing(error)) return fallback;
      throw error;
    }
  }
}
