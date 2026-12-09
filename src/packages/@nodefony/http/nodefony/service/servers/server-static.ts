import serveStatic from "serve-static";
import { normalizePrefix } from "../../src/proxy/rules";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { URL } from "node:url";
import {
  //ProtocolType,
  //ServerType,
  SchemeType,
} from "../http-kernel";
import http from "node:http";
import http2 from "node:http2";
import tls from "node:tls";
import {
  Service,
  //Kernel,
  //Container,
  Event,
  extend,
  Module,
  //FamilyType,
  //DefaultOptionsService,
  //Inject,
} from "nodefony";
import { requestAuthority } from "../../src/context/transport";
import { createStaticDirectoryHandler } from "../../src/assets/staticAssetIndex";

type serveStaticType = serveStatic.RequestHandler<http.ServerResponse>;

type ServersStatic = Record<string, serveStaticType>;

const defaultOptions: serveStatic.ServeStaticOptions = {
  cacheControl: true,
  maxAge: 96 * 60 * 60,
};

/**
 * Options serve-static appliquées par défaut à toutes les entrées et à tous
 * les montages (`addMount`).
 *
 * `statics.defaultOptions.maxAge` est documenté en SECONDES, alors que
 * serve-static lit un nombre en MILLISECONDES. Le défaut de quatre jours
 * partait donc tel quel et donnait `max-age=345` : 345 s de cache, assets du
 * front compris (constaté sur une application réelle). La conversion se fait
 * ici, une fois. Une chaîne (`"1d"`) est laissée à serve-static, qui la lit
 * elle-même. La constante du module n'est jamais modifiée.
 *
 * @param configured - `statics.defaultOptions` de la configuration, en secondes
 * @returns les options à passer à serve-static, `maxAge` en millisecondes
 */
export function serveStaticDefaults(
  configured: unknown,
): serveStatic.ServeStaticOptions {
  const merged = extend(
    {},
    defaultOptions,
    typeof configured === "object" && configured !== null ? configured : {},
  ) as serveStatic.ServeStaticOptions;
  if (typeof merged.maxAge === "number") merged.maxAge = merged.maxAge * 1000;
  return merged;
}

/** Un dossier monté sous un préfixe public (`/_assets/x/` → dir). */
type StaticMount = {
  prefix: string;
  server: serveStaticType;
  dir: string;
  /** Résolue quand les variantes et empreintes du dossier sont relevées. */
  ready: Promise<void>;
};

/**
 * Config par module du montage statique natif (`module.options.publicMount`).
 * - `false` → opt-out (le module ne sert pas de `public/`).
 * - `{ publicPath?, dir? }` → override (l'override explicite prime sur le skip
 *   automatique des modules frontend-managed).
 * - `undefined` → auto : `publicPath = /<basename(nom)>/`, `dir = "public"`.
 *
 * `publicPath` partage la sémantique de `@nodefony/frontend.publicPath` ; `dir`
 * est le dossier SOURCE servi (l'analogue en entrée du `outDir` frontend).
 */
type PublicMountOption = false | { publicPath?: string; dir?: string };

/** Racine statique déclarée en configuration (`statics.<nom>`). */
interface IStaticRootConfig {
  path: string;
  options?: serveStatic.ServeStaticOptions;
}

class Statics extends Service {
  module: Module;
  servers: ServersStatic;
  /** Relevés en cours des racines de `servers` (cf {@link whenIndexed}). */
  readonly #serversReady: Promise<void>[] = [];
  /** Montages préfixés (prod frontend). Lazy : `[]` rempli à `addMount`. */
  mounts: StaticMount[] = [];
  /**
   * Serveur statique config-driven actif. `false` (config `statics.enabled`) =
   * aucun montage `web`/`assets`, 0 listener — quand un reverse-proxy/CDN sert
   * les statiques. Ne gate PAS les `addMount()` programmatiques (frontend prod).
   */
  enabled: boolean = true;
  defaultOptions: serveStatic.ServeStaticOptions = defaultOptions;
  constructor(
    module: Module,
    //@Inject("HttpKernel") private httpKernel: HttpKernel
  ) {
    const container = module.container ?? undefined;
    const options = (module.options.statics ||
      {}) as serveStatic.ServeStaticOptions;
    let event: Event | null | false | undefined;
    if (container) {
      event = container.get<Event>("notificationsCenter");
    }
    super("server-static", container, event, options);
    this.module = module;
    this.servers = {};
    // `enabled` lu PUIS supprimé des options AVANT le `for...in` de
    // initStaticFiles (sinon traité comme une racine statique → `.path` sur un
    // booléen). Même contrat que `defaultOptions` : ce n'est pas une entrée
    // servable. Le `delete` exige une config NON gelée (cf defineHttpConfig).
    this.enabled = this.options.enabled !== false;
    if (typeof this.options.enabled !== "undefined")
      delete this.options.enabled;
    this.defaultOptions = serveStaticDefaults(this.options.defaultOptions);
    if (this.options.defaultOptions) delete this.options.defaultOptions;
    if (this.enabled) {
      this.initStaticFiles();
    } else {
      this.log(
        "Static file server DISABLED (statics.enabled=false) — reverse-proxy/CDN attendu",
        "INFO",
      );
    }
    // Préfixe natif `/<module>/` : à `onReady` (tous les modules enregistrés),
    // auto-monte le `public/` de chaque module applicatif. Indépendant de
    // `enabled` (la carte préfixe→dossier doit rester introspectable par
    // `proxy:generate` même quand les statiques sont servis par un proxy/CDN).
    this.kernel?.once("onReady", () => {
      this.mountModulePublics();
    });
    this.kernel?.on("onPostReady", () => {
      // Bannière sautée sous l'écran de boot animé (dev TTY) — cohérent avec les
      // serveurs réseau (`Kernel.suppressBootBanners`). Affichée sinon (prod/CI/--debug).
      if (this.kernel?.suppressBootBanners) return;
      for (const ele in this.servers) {
        this.log(`Server Listen on ${ele}`, "INFO");
      }
    });
  }

  /**
   * Auto-monte le `public/` de chaque module applicatif sous le préfixe natif
   * `/<module>/` (basename du nom — `@nodefony/test` → `/test/`). Appelé une fois
   * à `onReady`. Idempotent via {@link addMount} (un même préfixe est remplacé).
   *
   * Exclusions :
   * - **app root** (`isApp`) — son `public/` est servi à la racine `/` par la
   *   racine statique `web` (favicon…), sans préfixe.
   * - **modules frontend-managed** (présents dans `frontend.listEntries()`) —
   *   leurs assets buildés sont servis sous `/_assets/<name>/` par
   *   `@nodefony/frontend` ; on ne double-sert pas leur `public/dist`.
   * - **modules sans `public/`** — rien à monter (http, framework, security…).
   *
   * Enregistré dans {@link mounts} quel que soit `enabled` → la carte
   * préfixe→dossier reste lisible par `proxy:generate` même statiques désactivés
   * (reverse-proxy/CDN en prod).
   */
  mountModulePublics(): void {
    const modules = this.kernel?.modules;
    if (!modules) return;
    // Modules dont les assets sont déjà servis par @nodefony/frontend.
    const frontend = this.container?.get<{
      listEntries?: () => ReadonlyArray<{ moduleName: string }>;
    }>("frontend");
    const frontManaged = frontend?.listEntries
      ? new Set(frontend.listEntries().map((e) => e.moduleName))
      : null;
    for (const mod of Object.values(modules)) {
      if (mod.isApp) continue;
      // Config par module (cf {@link PublicMountOption}) : option top-level
      // du module, lue dans `mod.options`.
      const cfg = (mod.options as { publicMount?: PublicMountOption })
        .publicMount;
      if (cfg === false) continue; // opt-out explicite
      // Auto (cfg absent) → skip les modules frontend-managed (servis sous
      // /_assets/<name>/). Un override explicite `{…}` prime sur ce skip.
      if (cfg == null && frontManaged?.has(mod.name)) continue;
      const dir = join(mod.path, cfg?.dir || "public");
      if (!existsSync(dir)) continue;
      // Défaut = basename du nom (`@nodefony/test` → `/test/`), surchargeable
      // par `publicMount.publicPath` (addMount normalise les `/`).
      const prefix = cfg?.publicPath || `/${mod.name.split("/").pop()}/`;
      this.addMount(prefix, dir);
    }
  }

  initStaticFiles() {
    for (const staticRoot in this.options) {
      // Racine statique déclarée en config (`statics.<nom>`).
      const root = this.options[staticRoot] as IStaticRootConfig;
      const Path = this.kernel?.checkPath(root.path);
      let setHeaders = null;
      const opt: serveStatic.ServeStaticOptions = root.options ?? {};
      if (opt.setHeaders) {
        if (typeof opt.setHeaders === "function") {
          setHeaders = opt.setHeaders;
          delete opt.setHeaders;
        }
      }
      opt.setHeaders = (res: http.ServerResponse, path: string) => {
        this.log(`Render ${path}`, "DEBUG", `SERVE STATIC ${staticRoot}`);
        this.fire("onServeStatic", res, path, staticRoot, this);
      };
      if (setHeaders) {
        this.on("onServeStatic", setHeaders);
      }
      // `""` : chemin non résolu → `addDirectory` lève (comportement inchangé).
      this.addDirectory(Path ?? "", opt);
    }
  }

  /**
   * Monte un dossier sous un préfixe public (ex `/_assets/studio/` → outDir).
   * Le préfixe est normalisé (leading + trailing `/`). Idempotent : un même
   * préfixe est remplacé. Consommé par `@nodefony/frontend` en prod (assets
   * Vite buildés) — résolu par nom via le Container, sans import croisé.
   *
   * @param prefix - préfixe d'URL public
   * @param dir - dossier absolu à servir
   */
  addMount(prefix: string, dir: string): void {
    const p = normalizePrefix(prefix);
    const { handle, ready } = createStaticDirectoryHandler(
      dir,
      extend({}, this.defaultOptions) as serveStatic.ServeStaticOptions,
      (message) => this.log(message, "WARNING"),
    );
    const entry: StaticMount = { prefix: p, server: handle, dir, ready };
    const i = this.mounts.findIndex((m) => m.prefix === p);
    if (i >= 0) this.mounts[i] = entry;
    else this.mounts.push(entry);
    this.log(`mount ${p} → ${dir}`, "INFO");
  }

  /** `true` si au moins un montage préfixé est actif (gate du pipeline). */
  hasMounts(): boolean {
    return this.mounts.length > 0;
  }

  addDirectory(Path: string, options: serveStatic.ServeStaticOptions) {
    if (!Path) {
      throw new Error("Static file path not Defined ");
    }
    const opt = extend(
      {},
      this.defaultOptions,
      options,
    ) as serveStatic.ServeStaticOptions;
    /* if (typeof opt.maxAge === "string") {
      //opt.maxAge = parseInt(eval(opt.maxAge), 10);
    }*/
    const { handle, ready } = createStaticDirectoryHandler(
      Path,
      opt,
      (message) => this.log(message, "WARNING"),
    );
    this.servers[Path] = handle;
    this.#serversReady.push(ready);
    return handle;
  }

  /**
   * Résolue quand chaque dossier servi a relevé ses variantes précompressées
   * et ses fichiers à empreinte. Le service n'attend pas ce relevé : avant
   * lui, un fichier part brut, avec le cache par défaut.
   */
  async whenIndexed(): Promise<void> {
    await Promise.all([
      ...this.#serversReady,
      ...this.mounts.map((m) => m.ready),
    ]);
  }

  getStatic(
    server: serveStaticType,
    request: http.IncomingMessage | http2.Http2ServerRequest,
    response: http.ServerResponse | http2.Http2ServerResponse,
  ): Promise<http.ServerResponse | http2.Http2ServerResponse> {
    return new Promise((resolve, reject) => {
      server(
        request as http.IncomingMessage,
        response as http.ServerResponse,
        (err) => {
          // static not found 404
          if (err) {
            return reject(err);
          }
          return resolve(response);
        },
      );
    });
  }

  getUrl(request: http.IncomingMessage | http2.Http2ServerRequest): string {
    let scheme: SchemeType, host;
    if (request instanceof http.IncomingMessage) {
      // Pour http.IncomingMessage
      scheme = request.socket instanceof tls.TLSSocket ? "https" : "http";
      host = request.headers.host;
      return scheme + "://" + host;
    } else if (request instanceof http2.Http2ServerRequest) {
      // Pour http2.Http2ServerRequest
      scheme = request.socket instanceof tls.TLSSocket ? "https" : "http";
      host = requestAuthority(request.headers);
      return scheme + "://" + host;
    }
    throw new Error(`Bad request type`);
  }

  async handle(
    request: http.IncomingMessage | http2.Http2ServerRequest,
    response: http.ServerResponse | http2.Http2ServerResponse,
  ): Promise<http.ServerResponse | http2.Http2ServerResponse> {
    // Rien à servir (statics désactivé + aucun mount programmatique) → no-op
    // immédiat, sans parser l'URL. Le routing prend le relais.
    if (!this.enabled && this.mounts.length === 0) {
      return Promise.resolve(response);
    }
    const baseURL = this.getUrl(request);
    const { pathname } = new URL(request.url as string, baseURL);
    if (!pathname) {
      throw new Error(`Bad url ${request.url}`);
    }
    // Montages préfixés (prod frontend). Guard `startsWith` = O(1), aucun stat
    // disque si l'URL ne vise pas un mount → les routes dynamiques ne paient rien.
    // `serve-static` pose lui-même le Content-Type. Si le fichier est servi, la
    // Promise reste pending (pas de `next()`) → le routing n'est jamais atteint.
    if (this.mounts.length > 0) {
      const raw = request.url as string;
      for (const m of this.mounts) {
        if (!raw.startsWith(m.prefix)) continue;
        request.url = `/${raw.slice(m.prefix.length)}`;
        try {
          await this.getStatic(m.server, request, response);
          // Fichier absent (next appelé) → restaure l'URL, laisse le routing gérer.
          request.url = raw;
        } catch (e) {
          request.url = raw;
          throw e;
        }
        break;
      }
    }
    // Un fichier servi laisse la promesse pendante ; arriver ici veut dire
    // qu'aucun ne l'a été — rien à poser : la réponse qui suit (route, 404)
    // choisit son propre type.
    for (const ele of Object.values(this.servers)) {
      await this.getStatic(ele, request, response);
    }
    return Promise.resolve(response);
  }
}

export default Statics;
