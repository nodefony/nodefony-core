import path from "node:path";
import fs from "node:fs";
import { createRequire } from "node:module";
import {
  Nodefony,
  PLATFORM_EVENTS,
  RequestContext,
  cspNonceMetaTag,
  escapeRegExp,
  isPlainObject,
} from "nodefony";
import type {
  IViteSupervisor,
  IViteSupervisorStatus,
} from "../../interfaces/IViteSupervisor";
import type { IResolvedFrontendEntry } from "../../interfaces/IFrontBuilder";
import { viteDevRoot } from "../../service/ViteConfigGenerator";

/**
 * Chemin de base de l'instance, sans `/` final : `/_vite/default` pour
 * `/_vite/default/`, vide pour `/` (doubles de test sans `base`). C'est TOUT
 * le préfixe des URLs émises vers Vite : elles sont relatives à la page, que
 * Nodefony relaie (proxy inverse, #528).
 */
function basePathOf(status: IViteSupervisorStatus): string {
  const base = status.base ?? "/";
  return base.endsWith("/") ? base.slice(0, -1) : base;
}

/**
 * URL de développement d'une entrée, écrite comme Vite écrit celle de ses
 * imports — sinon un même module se charge sous deux URL, donc deux fois.
 *
 * Vite (`normalizeUrl`) sert un fichier SOUS sa racine en chemin relatif à
 * celle-ci (`/src/x.ts`), et un fichier HORS de sa racine en `/@fs/<absolu>`.
 * L'entrée injectée suit la même règle : sous la racine (le cas d'une
 * application à un seul front), relative ; hors de la racine (le second front
 * d'une famille, dont le `frontend/src/main.tsx` collisionnerait sinon avec
 * celui du premier), `/@fs`. Vécu : l'entrée posée en `/@fs` alors que ses
 * voisins arrivaient en `/src/…` — un module qui importait l'entrée en
 * recevait une seconde instance (deux singletons).
 *
 * @param baseUrl - préfixe de la famille, sans `/` final (`/_vite/default`)
 * @param viteRoot - racine du Vite de la famille (`viteDevRoot`)
 * @param entry - racine et fichier de l'entrée
 * @param pathApi - grammaire de chemin (injectée pour éprouver `win32`)
 * @returns l'URL à placer dans `<script src>`, toujours en `/`
 */
export function devEntryUrl(
  baseUrl: string,
  viteRoot: string,
  entry: Pick<IResolvedFrontendEntry, "root" | "entryFile">,
  pathApi: typeof path.posix = path,
): string {
  const abs = pathApi.resolve(entry.root, entry.entryFile).replace(/\\/g, "/");
  const root = pathApi.resolve(viteRoot).replace(/\\/g, "/");
  const prefix = root.endsWith("/") ? root : `${root}/`;
  if (abs.startsWith(prefix)) return `${baseUrl}/${abs.slice(prefix.length)}`;
  // `/abs/…` sous Unix, `C:/…` sous Windows : Vite accepte `/@fs/C:/…`.
  return abs.startsWith("/") ? `${baseUrl}/@fs${abs}` : `${baseUrl}/@fs/${abs}`;
}

/**
 * Chemin résolu (1×, caché) du build navigateur de la debug bar Nodefony
 * (`nodefony/debugbar`). `undefined` = pas encore tenté, `null` = irrésolu.
 */
let debugbarFile: string | null | undefined;

/** Une entrée du `manifest.json` de Vite (champs utiles seulement). */
interface ViteManifestChunk {
  file: string;
  isEntry?: boolean;
  css?: string[];
  imports?: string[];
}
// Indexé par un chemin de source : une entrée peut manquer du manifeste.
type ViteManifest = Partial<Record<string, ViteManifestChunk>>;

const isStringArray = (v: unknown): v is string[] =>
  Array.isArray(v) && v.every((x) => typeof x === "string");

/**
 * Lit la forme d'un `manifest.json` de Vite relu sur disque : un objet dont chaque
 * valeur porte au moins `file`.
 *
 * Une entrée mal formée est écartée — elle rendrait une balise sans fichier ; un
 * document qui n'est pas un objet rend `null`, traité comme un manifeste ABSENT
 * (jamais caché, donc relu au rendu suivant).
 *
 * @param value - le JSON parsé, de forme inconnue.
 * @returns le manifeste réduit aux champs lus par le rendu, ou `null`.
 */
function toViteManifest(value: unknown): ViteManifest | null {
  if (!isPlainObject(value)) return null;
  const manifest: ViteManifest = {};
  for (const [key, raw] of Object.entries(value)) {
    if (!isPlainObject(raw) || typeof raw.file !== "string") continue;
    const chunk: ViteManifestChunk = { file: raw.file };
    if (typeof raw.isEntry === "boolean") chunk.isEntry = raw.isEntry;
    if (isStringArray(raw.css)) chunk.css = raw.css;
    if (isStringArray(raw.imports)) chunk.imports = raw.imports;
    manifest[key] = chunk;
  }
  return manifest;
}

/** Marqueur optionnel dans l'`index.html` du module où injecter les tags. */
const FRONTEND_MARKER = "<!--nodefony:frontend-->";

/** Échappe une string pour usage littéral dans une RegExp. */
const escapeRe = escapeRegExp;

/**
 * Génère les balises HTML à injecter dans la page rendue côté serveur
 * pour brancher le frontend Vite.
 *
 * Dev : `<script type="module" src="http://host:port/@vite/client">` + entry.
 * Prod : lira `manifest.json` du build pour les chemins fingerprintés (TODO).
 */
export class TemplateHelper {
  /**
   * Manifests Vite parsés, cachés par `outDir` (lecture disque 1× par bundle).
   * `null` = lecture tentée mais manifest absent/illisible (build manquant).
   */
  private readonly manifestCache = new Map<string, ViteManifest | null>();

  /** `index.html` des modules, caché par `root` (prod only — dev re-lit). */
  private readonly indexCache = new Map<string, string | null>();

  /**
   * @param supervisor - superviseur Vite (dev) — `null` en prod (Vite ne tourne pas).
   * @param mode - bascule dev (URLs vers le dev server) / prod (manifest).
   * @param entries - entrées résolues — requises en prod pour `outDir`/`publicPath`.
   * @param assetBaseUrl - base CDN normalisée (sans slash final) préfixant les URLs
   *   prod émises ; `""` = origine Nodefony (chemins relatifs).
   */
  constructor(
    private readonly supervisor: IViteSupervisor | null,
    private readonly mode: "development" | "production",
    private readonly entries: ReadonlyArray<IResolvedFrontendEntry> = [],
    private readonly assetBaseUrl: string = "",
  ) {}

  /**
   * Origine LOCALE du serveur Vite — la cible du proxy inverse que Nodefony
   * monte sur `/_vite/<famille>/` (#528). Jamais annoncée au navigateur : la
   * page ne connaît que sa propre origine, Vite reste sur la boucle locale.
   *
   * 🔴 Seul un Vite qui SERT (`ready`, `compiling`) est une cible. Un port
   * retenu par une instance tombée ou en redémarrage peut avoir été repris
   * par le Vite d'une AUTRE application de la machine (même préfixe
   * `/_vite/<famille>/`) : relayer vers lui servirait les sources de l'autre
   * application à cette page. Le superviseur quitte `ready` dès l'`exit` de
   * son processus — avant qu'un autre ne puisse reprendre le port.
   *
   * @returns l'origine (`http://127.0.0.1:5173`), ou `undefined` sans
   *   superviseur, tant que Vite n'a pas résolu son port, ou quand il ne sert
   *   pas (amont pas prêt : le relais répond `503`, avant tout `101` pour la
   *   socket — le client Vite ne recharge la page qu'une fois Vite revenu)
   */
  devTarget(): string | undefined {
    if (!this.supervisor) return undefined;
    const status = this.supervisor.status();
    if (status.port === null) return undefined;
    if (status.state !== "ready" && status.state !== "compiling") {
      return undefined;
    }
    return (
      status.origin ??
      `${status.https ? "https" : "http"}://${status.host}:${status.port}`
    );
  }

  /**
   * Tags à injecter dans `<head>` (ou avant `</body>`) pour une entrée donnée.
   * En développement, toutes les URLs vers Vite sont relatives à la page
   * (`/_vite/<famille>/…`) : Nodefony les relaie, la page n'a qu'une origine.
   *
   * @param entryName - nom logique de l'entrée (matche `entryName` dans IResolvedFrontendEntry)
   * @param nonce - nonce CSP de la requête (`Context.cspNonce`) — posé sur les `<script>`
   *   pour satisfaire `script-src 'nonce-…'` (preamble inline dev + entrée prod).
   *   Les balises sont précédées de `<meta property="csp-nonce">` (ADR-0024 §C2) : le client de
   *   Vite y lit le nonce des `<style>` du rechargement à chaud, `readCspNonce`
   *   (`nodefony/client`) celui des styles créés à l'exécution.
   */
  renderTags(entryName: string, nonce?: string): string {
    const tags =
      this.mode === "development"
        ? this.renderDevTags(entryName, nonce)
        : this.renderProdTags(entryName, nonce);
    return nonce ? `${cspNonceMetaTag(nonce)}\n${tags}` : tags;
  }

  /**
   * Document HTML complet pour une entrée : lit l'`index.html` du module (le dev
   * y met SES meta/polices/scripts externes), retire le `<script type=module>`
   * de l'entrée source (Vite-native, non résolvable quand Nodefony sert la page)
   * et injecte les tags Nodefony — au marqueur `<!--nodefony:frontend-->` sinon
   * avant `</head>`. Pas d'`index.html` → coquille minimale générée.
   *
   * @param entryName - nom logique de l'entrée
   */
  renderDocument(entryName: string, nonce?: string): string {
    const tags = this.renderTags(entryName, nonce);
    const entry =
      this.entries.find((e) => e.entryName === entryName) ??
      this.supervisor?.status().entries.find((e) => e.entryName === entryName);
    const html = entry ? this.loadIndexHtml(entry.root) : null;
    if (!entry || !html) {
      return `<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width,initial-scale=1" />
${tags}
  </head>
  <body>
    <div id="root"></div>
  </body>
</html>`;
    }
    return this.injectIntoHtml(html, tags, entry.entryFile);
  }

  /** Injecte `tags` dans `html` (marqueur > `</head>` > `</body>` > append). */
  private injectIntoHtml(
    html: string,
    tags: string,
    entryFile: string,
  ): string {
    // Retire le <script type=module src=…entry…> source : en page servie par
    // Nodefony il pointe vers un chemin que seul le dev server Vite résout.
    const base = escapeRe(entryFile.replace(/\\/g, "/").split("/").pop() ?? "");
    const stripped = base
      ? html.replace(
          new RegExp(
            `<script\\b[^>]*type=["']module["'][^>]*src=["'][^"']*${base}["'][^>]*>\\s*</script>`,
            "i",
          ),
          "",
        )
      : html;
    if (stripped.includes(FRONTEND_MARKER)) {
      return stripped.replace(FRONTEND_MARKER, tags);
    }
    if (/<\/head>/i.test(stripped)) {
      return stripped.replace(/<\/head>/i, `${tags}\n</head>`);
    }
    if (/<\/body>/i.test(stripped)) {
      return stripped.replace(/<\/body>/i, `${tags}\n</body>`);
    }
    return stripped + tags;
  }

  /**
   * Lit `${root}/index.html`. Caché par root en **prod** (hot path) ; en dev,
   * re-lu à chaque appel pour refléter les éditions du shell. `null` si absent.
   */
  private loadIndexHtml(root: string): string | null {
    if (this.mode === "production") {
      const cached = this.indexCache.get(root);
      if (cached !== undefined) return cached;
    }
    let html: string | null;
    try {
      html = fs.readFileSync(path.join(root, "index.html"), "utf8");
    } catch {
      html = null;
    }
    if (this.mode === "production") this.indexCache.set(root, html);
    return html;
  }

  private renderDevTags(entryName: string, nonce?: string): string {
    if (!this.supervisor) {
      return `<!-- @nodefony/frontend: no vite supervisor (dev) -->`;
    }
    const status = this.supervisor.status();
    if (status.state !== "ready") {
      // Tag commentaire HTML — UX dev : indique que Vite n'est pas prêt.
      return `<!-- @nodefony/frontend: vite supervisor state=${status.state} -->`;
    }
    const entry = status.entries.find((e) => e.entryName === entryName);
    if (!entry) {
      return `<!-- @nodefony/frontend: unknown entry "${entryName}" -->`;
    }
    // Chemin de base de l'instance (`/_vite/<famille>`), SANS origine : la
    // page, ses scripts, ses images et le socket du rechargement à chaud
    // partagent l'origine de la page — un certificat, aucun contenu mixte.
    // Vite exige ce préfixe (`base`), Nodefony le relaie (#528).
    const baseUrl = basePathOf(status);
    // Relative à la racine Vite si l'entrée est dessous, `/@fs` sinon — la
    // règle de Vite lui-même (multi-bundle et doublon d'instance : devEntryUrl).
    const entryUrl = devEntryUrl(
      baseUrl,
      viteDevRoot(status.entries) ?? entry.root,
      entry,
    );
    const tags: string[] = [];
    // Nonce CSP (étape B) : posé sur le preamble INLINE (obligatoire — `script-src
    // 'nonce-…'` sans `'unsafe-inline'`) ET sur les `<script src>` Vite (cohérence +
    // ouvre `strict-dynamic`). Vide si nonce absent (security off) → inoffensif.
    const n = nonce ? ` nonce="${nonce}"` : "";
    // Preamble React Fast Refresh — requis par @vitejs/plugin-react. Sans ça,
    // l'app crash au boot avec : "@vitejs/plugin-react can't detect preamble".
    // Normalement injecté par Vite via `transformIndexHtml` — mais ici c'est
    // Nodefony qui rend le HTML, donc on doit l'inliner nous-mêmes AVANT
    // le `@vite/client` et l'entry.
    if (entry.type === "react19") {
      tags.push(
        `<script type="module"${n}>
import RefreshRuntime from "${baseUrl}/@react-refresh";
RefreshRuntime.injectIntoGlobalHook(window);
window.$RefreshReg$ = () => {};
window.$RefreshSig$ = () => (type) => type;
window.__vite_plugin_react_preamble_installed__ = true;
</script>`,
      );
    }
    tags.push(
      `<script type="module"${n} src="${baseUrl}/@vite/client"></script>`,
    );
    // Debug bar Nodefony (dev only, auto) — vitrine realtime + HMR fusionnés au
    // runtime. Le script est servi depuis le build navigateur du Core via Vite
    // (`/@fs/<abs>`) ; on lui injecte le framework + l'origine. AVANT l'entrée :
    // les modules s'exécutent dans l'ordre du document, et ce que l'application
    // ouvre en démarrant (sa socket, ses premiers `fetch`) échapperait sinon à
    // l'intercepteur. Le chargement, lui, reste parallèle.
    const dbg = this.debugBarTag(baseUrl, entry.type, entryName, n);
    if (dbg) tags.push(dbg);
    tags.push(`<script type="module"${n} src="${entryUrl}"></script>`);
    // Pont HMR : relaie les hot-updates Vite vers un CustomEvent `window` que la
    // debug bar observe. Branché sur `createHotContext` (réutilise le client
    // `@vite/client` DÉJÀ chargé) → AUCUNE connexion WebSocket supplémentaire
    // (≠ ancienne sonde qui ouvrait un 2ᵉ client `vite-hmr` en boucle).
    tags.push(this.hmrBridgeTag(baseUrl, n));
    return tags.join("\n");
  }

  /**
   * Pont HMR sans socket : relaie les événements globaux de Vite
   * (`vite:afterUpdate`, etc.) vers un `CustomEvent` `nodefony:hmr` sur `window`,
   * que la debug bar écoute. `createHotContext` réutilise le client HMR déjà
   * ouvert par `@vite/client` — zéro connexion ajoutée. Tolérant aux versions
   * (try/catch) : si l'export change, le compteur HMR reste à 0 sans casser la page.
   */
  private hmrBridgeTag(baseUrl: string, nonceAttr: string): string {
    return `<script type="module"${nonceAttr}>
try {
  const { createHotContext } = await import("${baseUrl}/@vite/client");
  const h = createHotContext("/@nodefony-debugbar-hmr");
  const fire = (kind, path) =>
    window.dispatchEvent(new CustomEvent("${PLATFORM_EVENTS.hmr}", { detail: { kind, path } }));
  fire("connected");
  h.on("vite:afterUpdate", (p) => {
    const ups = (p && p.updates) || [];
    if (ups.length) ups.forEach((u) => fire("update", u.acceptedPath || u.path));
    else fire("update");
  });
  h.on("vite:beforeFullReload", () => fire("full-reload"));
  h.on("vite:error", () => fire("error"));
} catch (e) {
  /* pont HMR indisponible — compteur debug bar à 0, page intacte */
}
</script>`;
  }

  /**
   * Tag d'injection de la debug bar (subpath `nodefony/debugbar`). Résout le
   * fichier dist navigateur côté serveur (1×, caché) et le sert via `/@fs`.
   * Renvoie un commentaire HTML (jamais d'erreur) si le subpath est irrésoluble.
   */
  private debugBarTag(
    baseUrl: string,
    framework: string,
    entryName: string,
    nonceAttr: string,
  ): string {
    if (debugbarFile === undefined) {
      try {
        debugbarFile = createRequire(import.meta.url).resolve(
          "nodefony/debugbar",
        );
      } catch {
        debugbarFile = null;
      }
    }
    if (!debugbarFile)
      return `<!-- @nodefony/frontend: debugbar unresolved -->`;
    const norm = debugbarFile.replace(/\\/g, "/");
    const fsUrl = `${baseUrl}${norm.startsWith("/") ? `/@fs${norm}` : `/@fs/${norm}`}`;
    // L'environnement est connu ICI, au rendu : la barre l'affiche tout de
    // suite, sans attendre une socket qui ne s'ouvre qu'avec son panneau. Et
    // la requête qui rend cette page aussi : sa navigation n'est ni `fetch` ni
    // XHR, la barre ne la verrait pas — avec son identifiant, elle la liste et
    // en ouvre le profil serveur.
    const requestId = RequestContext.getRequestId();
    const opts = JSON.stringify({
      frontend: { framework, name: entryName, viteOrigin: baseUrl },
      env: Nodefony.getKernel()?.environment ?? "",
      ...(requestId ? { page: { requestId } } : {}),
    });
    return `<script type="module"${nonceAttr}>
import { mountDebugBar } from ${JSON.stringify(fsUrl)};
mountDebugBar(${opts});
</script>`;
  }

  /**
   * Prod : lit le `manifest.json` du build Vite (caché par `outDir`) et injecte
   * les assets fingerprintés du chunk d'entrée — JS + CSS + preload des imports
   * partagés — préfixés par le `publicPath` de l'entrée (servi par `Statics`).
   */
  private renderProdTags(entryName: string, nonce?: string): string {
    const entry = this.entries.find((e) => e.entryName === entryName);
    if (!entry) {
      return `<!-- @nodefony/frontend: unknown entry "${entryName}" -->`;
    }
    const manifest = this.loadManifest(entry.outDir);
    if (!manifest) {
      return `<!-- @nodefony/frontend: prod manifest missing for "${entryName}" (run \`nodefony frontend:build\`) -->`;
    }
    // Clé manifest = chemin source relatif au root Vite (POSIX). `entryFile` est
    // déjà relatif au root (FrontendService) — normaliser les backslashes Windows.
    const key = entry.entryFile.replace(/\\/g, "/");
    const chunk =
      manifest[key] ??
      // Fallback : retrouver le chunk marqué `isEntry` si la clé ne matche pas.
      Object.values(manifest).find((c) => c?.isEntry);
    if (!chunk) {
      return `<!-- @nodefony/frontend: entry chunk "${key}" not in manifest -->`;
    }
    // publicPath finit par `/`, les `file` du manifest ne commencent pas par `/`.
    // `assetBaseUrl` (CDN, sans slash final) préfixe en prod si renseigné.
    const base = this.assetBaseUrl + entry.publicPath;
    const tags: string[] = [];
    // CSS d'abord (évite le FOUC) — récursif sur les imports pour le CSS partagé.
    for (const href of this.collectCss(manifest, key)) {
      tags.push(`<link rel="stylesheet" href="${base}${href}">`);
    }
    // Preload des chunks partagés (perf : parallélise le téléchargement).
    for (const imp of chunk.imports ?? []) {
      const dep = manifest[imp];
      if (dep)
        tags.push(`<link rel="modulepreload" href="${base}${dep.file}">`);
    }
    tags.push(
      `<script type="module"${nonce ? ` nonce="${nonce}"` : ""} crossorigin src="${base}${chunk.file}"></script>`,
    );
    return tags.join("\n");
  }

  /**
   * Lit + parse `${outDir}/.vite/manifest.json` (Vite ≥5) une seule fois par
   * `outDir`. Retombe sur `${outDir}/manifest.json` (layout legacy).
   *
   * Un manifest TROUVÉ est caché (hot path : zéro disque par requête). Un
   * manifest ABSENT n'est JAMAIS caché : figer l'absence condamnait le serveur
   * à la page blanche jusqu'au restart, même après un `frontend:build` réussi
   * (vécu). Le coût — 2 lectures ratées par rendu — n'existe que dans l'état
   * dégradé « pas de build », qui n'est pas un hot path à défendre ; dès que
   * le build apparaît, la lecture réussit et le cache reprend.
   */
  private loadManifest(outDir: string): ViteManifest | null {
    const cached = this.manifestCache.get(outDir);
    if (cached !== undefined) return cached;
    let parsed: ViteManifest | null = null;
    for (const rel of [".vite/manifest.json", "manifest.json"]) {
      try {
        const raw = fs.readFileSync(path.join(outDir, rel), "utf8");
        parsed = toViteManifest(JSON.parse(raw));
        if (parsed !== null) break;
      } catch {
        /* essaie le layout suivant */
      }
    }
    if (parsed !== null) {
      this.manifestCache.set(outDir, parsed);
    }
    return parsed;
  }

  /**
   * Collecte récursivement les fichiers CSS d'un chunk + de ses imports
   * (le CSS d'un chunk partagé doit être chargé par toutes les entrées).
   * Dédup via un `Set`, anti-cycle via l'ensemble des clés visitées.
   */
  private collectCss(
    manifest: ViteManifest,
    key: string,
    seen = new Set<string>(),
    out = new Set<string>(),
  ): Set<string> {
    if (seen.has(key)) return out;
    seen.add(key);
    const chunk = manifest[key];
    if (!chunk) return out;
    for (const css of chunk.css ?? []) out.add(css);
    for (const imp of chunk.imports ?? []) {
      this.collectCss(manifest, imp, seen, out);
    }
    return out;
  }
}

export default TemplateHelper;
