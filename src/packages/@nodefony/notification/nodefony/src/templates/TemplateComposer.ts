import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { Eta, type TemplateFunction } from "eta";
import { canonicalLocale, createLocaleLookup } from "nodefony";
import type {
  IComposedMessage,
  IComposeOptions,
} from "../../interfaces/IComposedMessage";
import { NotificationError } from "../errors/NotificationError";
import { DEFAULT_HTML_LAYOUT } from "./defaultLayout";
import { inlineStyles, stripCssComments } from "./inlineStyles";

/**
 * Une erreur qui PEUT porter un `code` (système : `ENOENT`, `ENOTDIR`), lu à travers ce type et non
 * par le champ déprécié que le cœur ajoute au type global `Error` (retiré en
 * 11.0.0). Une `Error` s'y affecte sans conversion.
 */
interface ICodedError extends Error {
  code?: unknown;
}

/** Les parties d'un gabarit, une par fichier `<langue>.<partie>.eta`. */
const PARTS = ["subject", "text", "html"] as const;
type Part = (typeof PARTS)[number];

/**
 * Noms que le composeur fournit lui-même au gabarit, ou que le layout lit :
 * refusés dans `data` — Eta passe au layout les données du gabarit, une clé
 * `width` de l'appelant changerait la largeur du courriel.
 */
const RESERVED = [
  "locale",
  "dir",
  "link",
  "css",
  "width",
  "subject",
  "body",
] as const;

/** Feuille d'un gabarit, partagée par ses langues. */
const TEMPLATE_STYLESHEET = "style.css";

const TEMPLATE_NAME = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;
const FILE_NAME = /^(.+)\.(subject|text|html)\.eta$/;
const LAYOUT_NAME = "@layout";

/** Données d'exemple de l'aperçu, posées à côté des fichiers du gabarit. */
const PREVIEW_DATA = "preview.json";

/** Une partie compilée et le fichier d'où elle vient, nommé par ses erreurs. */
interface ICompiledPart {
  readonly render: TemplateFunction;
  readonly file: string;
}

/** Une langue d'un gabarit : ses parties compilées, toutes d'un même dossier. */
type LocaleParts = Partial<Record<Part, ICompiledPart>>;

/** Un gabarit chargé : ses langues et le choix de la langue, bâti une fois. */
interface ITemplateSet {
  readonly locales: ReadonlyMap<string, LocaleParts>;
  /** Dossiers cherchés, du MOINS au PLUS prioritaire. */
  readonly dirs: readonly string[];
  /** `style.css` du dossier le plus prioritaire qui en porte une, sinon `""`. */
  readonly css: string;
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
  /**
   * Modules chargés, l'application exclue : ceux dont {@link TemplateComposer.list}
   * parcourt les gabarits. Absent = seuls ceux de l'application sont listés.
   */
  readonly modules?: () => Iterable<string>;
}

/** Un gabarit trouvé par {@link TemplateComposer.list}. */
export interface ITemplateSummary {
  /** `nom` (application) ou `module:nom`, tel que `compose` le reçoit. */
  readonly ref: string;
  /** Langues disponibles, triées ; vide si le gabarit ne se charge pas. */
  readonly locales: readonly string[];
  /** Pourquoi le gabarit ne se charge pas, sinon `null`. */
  readonly error: NotificationError | null;
}

/** L'aperçu d'un gabarit : ce que rend `compose` avec ses données d'exemple. */
export interface ITemplatePreview {
  readonly ref: string;
  /** Langues disponibles, triées. */
  readonly locales: readonly string[];
  /** Langue retenue pour la demande, par la même règle que `compose`. */
  readonly locale: string;
  /** Fichier `preview.json` lu, ou `null` (données vides). */
  readonly dataFile: string | null;
  /** Données passées à `compose`. */
  readonly data: Readonly<Record<string, unknown>>;
  /** Le message composé, ou `null` si `compose` a levé. */
  readonly message: IComposedMessage | null;
  /** L'erreur de `compose` (variable absente, lien refusé…), sinon `null`. */
  readonly error: NotificationError | null;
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

/** Nom de dossier lisible comme un nom de gabarit ou de module. */
function isTemplateName(name: string): boolean {
  return TEMPLATE_NAME.test(name);
}

/** Objet JSON (ni tableau, ni valeur nue) : les valeurs d'un gabarit. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Sous-dossiers d'un dossier ; `[]` s'il n'existe pas. */
async function subdirectories(dir: string): Promise<string[]> {
  try {
    const entries = await readdir(dir, { withFileTypes: true });
    return entries
      .filter((entry) => entry.isDirectory() && isTemplateName(entry.name))
      .map((entry) => entry.name);
  } catch (error) {
    if (isMissing(error)) return [];
    throw error;
  }
}

/**
 * Rapporte une erreur levée en rendant ou en compilant un gabarit à la forme
 * du module : une `NotificationError` passe telle quelle (lien refusé), même
 * enveloppée par Eta ; toute autre (variable absente, syntaxe) devient
 * `NOTIFICATION_TEMPLATE_INVALID`, avec le fichier fautif et la ligne qu'Eta
 * désigne (option `debug`).
 */
function templateError(
  error: unknown,
  ref: string,
  context: { locale?: string; part?: Part; file: string },
): NotificationError {
  if (error instanceof NotificationError) return error;
  if (error instanceof Error && error.cause instanceof NotificationError) {
    return error.cause;
  }
  const detail = error instanceof Error ? error.message : String(error);
  return new NotificationError(
    `gabarit « ${ref} » : ${context.file}\n${detail}`,
    "NOTIFICATION_TEMPLATE_INVALID",
    { template: ref, ...context },
  );
}

function isMissing(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const failure: ICodedError = error;
  return failure.code === "ENOENT" || failure.code === "ENOTDIR";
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
 * Sauts de ligne du texte : le moteur texte ne retire RIEN de lui-même. Le
 * réglage d'Eta par défaut (`autoTrim: [false, "nl"]`) mange le saut de ligne
 * après CHAQUE balise, valeurs comprises : « Total : <%= total %> » se collait à
 * la ligne suivante. En texte brut, ce saut de ligne est du contenu. Une ligne
 * qui ne porte qu'une balise de contrôle s'efface par le modificateur d'Eta
 * `-%>` (`<% for (…) { -%>`) ; les sauts de ligne de tête sont retirés.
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
  // Feuille de l'application (`_layout.css`), lue avec les layouts.
  #layoutCss = "";

  constructor(options: ITemplateComposerOptions) {
    this.#options = options;
    // `debug` : une erreur d'exécution nomme sa ligne et en montre le
    // voisinage (« user is not defined » seul ne dit pas où). Coût : une
    // affectation par balise, sur un gabarit déjà compilé.
    const common = { useWith: true, cache: false, debug: true } as const;
    this.#html = new Eta({ ...common, autoEscape: true });
    this.#plain = new Eta({ ...common, autoEscape: false, autoTrim: false });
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
      // Après la feuille du layout : l'application, puis le gabarit.
      css: `${this.#layoutCss}\n${set.css}`,
    };
    const render = (engine: Eta, part: Part, compiled: ICompiledPart) => {
      try {
        return engine.render(compiled.render, locals);
      } catch (error) {
        throw templateError(error, ref, { locale, part, file: compiled.file });
      }
    };
    const out: { subject?: string; text?: string; html?: string } = {};
    if (parts.subject !== undefined) {
      const subject = render(this.#plain, "subject", parts.subject).trim();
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
      out.text = `${render(this.#plain, "text", parts.text)
        .replace(/\r\n?/g, "\n")
        .replace(/^\n+/, "")
        .trimEnd()}\n`;
    }
    if (parts.html !== undefined) {
      out.html = await inlineStyles(render(this.#html, "html", parts.html));
    }
    return out;
  }

  /**
   * Liste les gabarits trouvés : ceux de l'application, puis ceux des modules
   * (`module:nom`, y compris ceux que l'application seule traduit), chacun
   * avec ses langues — ou l'erreur qui l'empêche de se charger.
   *
   * @returns les gabarits, application d'abord, puis par ordre alphabétique.
   * @throws Error une lecture de dossier qui échoue pour une autre raison
   *   qu'une absence.
   */
  async list(): Promise<ITemplateSummary[]> {
    const { appDir, moduleDir } = this.#options;
    const app: string[] = [];
    const owned = new Set<string>();
    if (appDir !== null) {
      for (const name of await subdirectories(appDir)) {
        const dir = path.join(appDir, name);
        const entries = await readdir(dir);
        if (entries.some((entry) => entry.endsWith(".eta"))) {
          app.push(name);
        } else if (moduleDir(name) !== null) {
          // `notifications/<module>/<nom>/` : traduction d'un gabarit de module.
          for (const sub of await subdirectories(dir)) {
            owned.add(`${name}:${sub}`);
          }
        }
      }
    }
    for (const module of this.#options.modules?.() ?? []) {
      const dir = moduleDir(module);
      if (dir === null || !isTemplateName(module)) continue;
      for (const sub of await subdirectories(dir))
        owned.add(`${module}:${sub}`);
    }
    const refs = [...app.sort(), ...[...owned].sort()];
    return Promise.all(
      refs.map(async (ref): Promise<ITemplateSummary> => {
        try {
          const set = await this.#load(ref);
          return { ref, locales: [...set.locales.keys()].sort(), error: null };
        } catch (error) {
          if (!(error instanceof NotificationError)) throw error;
          return { ref, locales: [], error };
        }
      }),
    );
  }

  /**
   * Compose `ref` avec ses données d'exemple : `preview.json` posé à côté de
   * ses fichiers (dossier le plus prioritaire qui en porte un), sinon un objet
   * vide — une variable absente doit se VOIR. Passe par {@link compose} : ce
   * qui s'affiche est ce qui part.
   *
   * @param ref - `nom` ou `module:nom`
   * @param locale - langue demandée ; absente = langue de l'application
   * @returns l'aperçu ; une erreur de rendu y est rangée, jamais levée.
   * @throws NotificationError le gabarit ne se charge pas (introuvable, mal
   *   nommé) ou `preview.json` ne se lit pas.
   */
  async preview(
    ref: string,
    locale?: string | null,
  ): Promise<ITemplatePreview> {
    const set = await this.#load(ref);
    const chosen = set.pick(locale);
    const { file, data } = await this.#readPreviewData(ref, set.dirs);
    const base = {
      ref,
      locales: [...set.locales.keys()].sort(),
      locale: chosen,
      dataFile: file,
      data,
    };
    try {
      const message = await this.compose(ref, { locale: chosen, data });
      return { ...base, message, error: null };
    } catch (error) {
      if (!(error instanceof NotificationError)) throw error;
      return { ...base, message: null, error };
    }
  }

  /** `preview.json` du dossier le plus prioritaire qui en porte un. */
  async #readPreviewData(
    ref: string,
    dirs: readonly string[],
  ): Promise<{ file: string | null; data: Readonly<Record<string, unknown>> }> {
    for (const dir of [...dirs].reverse()) {
      const file = path.join(dir, PREVIEW_DATA);
      let source: string;
      try {
        source = await readFile(file, "utf8");
      } catch (error) {
        if (isMissing(error)) continue;
        throw error;
      }
      let data: unknown;
      try {
        data = JSON.parse(source);
      } catch (error) {
        throw templateError(error, ref, { file });
      }
      if (!isRecord(data)) {
        throw new NotificationError(
          `gabarit « ${ref} » : ${file} doit contenir un objet JSON (les valeurs du gabarit)`,
          "NOTIFICATION_TEMPLATE_INVALID",
          { template: ref, file },
        );
      }
      return { file, data };
    }
    return { file: null, data: {} };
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
    let stylesheet: string | null = null;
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
        if (entry === TEMPLATE_STYLESHEET) {
          stylesheet = path.join(dir, entry);
          continue;
        }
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
    const css =
      stylesheet === null
        ? ""
        : readFile(stylesheet, "utf8").then(stripCssComments);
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
            const engine = part === "html" ? this.#html : this.#plain;
            try {
              compiled[part] = { render: engine.compile(source), file };
            } catch (error) {
              throw templateError(error, ref, { locale, part, file });
            }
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
      dirs,
      css: await css,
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
   * (`_layout.html.eta`, `_layout.text.eta`) s'il existe, sinon celui du
   * module ; et la feuille de l'application (`_layout.css`), ajoutée après
   * celle du layout pour tous ses courriels.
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
    const [html, text, css] = await Promise.all([
      this.#readLayout("_layout.html.eta", DEFAULT_HTML_LAYOUT),
      this.#readLayout("_layout.text.eta", "<%~ body %>"),
      this.#readLayout("_layout.css", ""),
    ]);
    // Lue une fois par chargement (gardée en production), jamais par message.
    this.#layoutCss = stripCssComments(css);
    this.#html.loadTemplate(LAYOUT_NAME, this.#html.compile(html));
    this.#plain.loadTemplate(LAYOUT_NAME, this.#plain.compile(text));
  }

  async #readLayout(file: string, fallback: string): Promise<string> {
    const { appDir } = this.#options;
    if (appDir === null) return fallback;
    try {
      return await readFile(path.join(appDir, file), "utf8");
    } catch (error) {
      if (isMissing(error)) return fallback;
      throw error;
    }
  }
}
