import fs from "node:fs/promises";
import { isAbsolute, resolve } from "node:path";
import { OptionsCommandInterface, CliKernel, Command } from "nodefony";
import {
  generateNginxConfig,
  generateHaproxyConfig,
  defaultIntrospection,
  type ProxyIntrospection,
  type ProxyStaticMount,
} from "../src/proxy/generateProxyConfig";
import {
  collectAssetSources,
  planAssetPublish,
  type IFrontendEntriesProvider,
} from "../src/assets/collectAssets";
import { readImmutableList } from "../src/assets/staticAssetIndex";
import {
  asServersConfig,
  configuredServerPort,
} from "../src/servers/kernelServers";
import {
  resolveTrustedHostNames,
  type ITrustedHostsConfig,
} from "../src/context/domainMatcher";

const options: OptionsCommandInterface = {
  helpGroup: "FRONT ET RÉSEAU",
  showBanner: false,
  // `onReady` : cross-wiring inter-modules terminé → les montages statiques
  // natifs `/<module>/` (server-static.mountModulePublics, posés à onReady) sont
  // dans `mounts`. `onBoot` serait trop tôt (mounts vides). `lifetime: oneshot`
  // → ne démarre pas les serveurs (introspection pure, pas de listen réseau).
  kernelEvent: "onReady",
};

interface StaticServiceShape {
  servers?: Record<string, unknown>;
  mounts?: { prefix: string; dir: string }[];
  mountModulePublics?: () => void;
}

/**
 * Commande CLI `proxy:generate <nginx|haproxy>` — génère une configuration
 * reverse-proxy DÉRIVÉE de l'introspection Nodefony (domaines de confiance,
 * dossiers statiques servis, ports). Évite d'écrire la conf à la main et de la
 * laisser diverger ; résout le « trou statiques multi-modules » côté nginx.
 */
class ProxyGenerate extends Command {
  constructor(cli: CliKernel) {
    super(
      "proxy:generate",
      "engendre une configuration nginx ou haproxy",
      cli,
      {
        ...options,
        examples: [
          "nodefony proxy:generate nginx",
          "nodefony proxy:generate haproxy --out haproxy.cfg",
        ],
      },
    );
    this.addArgument("<target>", "nginx | haproxy");
    this.addOption("-o, --out <file>", "write to file instead of stdout");
    this.addOption(
      "-b, --backend <host>",
      "backend host the proxy connects to (default 127.0.0.1)",
    );
    this.addOption("-l, --listen <port>", "proxy listen port (default 80)");
    this.addOption(
      "--reencrypt",
      "re-encrypt to the HTTPS backend (TLS proxy↔backend) instead of clear",
    );
    this.addOption(
      "--assets-root <dir>",
      "serve every static asset from this single tree (see `assets:publish`)",
    );
    this.addOption("--tls-cert <file>", "TLS certificate chain (nginx only)");
    this.addOption("--tls-key <file>", "TLS private key (nginx only)");
    this.addOption("--tls-listen <port>", "TLS listen port (default 443)");
  }

  override async generate(
    target: string,
    opts: {
      out?: string;
      backend?: string;
      listen?: string;
      reencrypt?: boolean;
      assetsRoot?: string;
      tlsCert?: string;
      tlsKey?: string;
      tlsListen?: string;
    },
  ): Promise<this> {
    if (target !== "nginx" && target !== "haproxy") {
      // LEVER, pas journaliser : une cible inconnue est un échec d'usage, et une
      // commande qui se plaint en rendant 0 laisse un script d'intégration
      // continuer sur une configuration qui n'existe pas.
      throw new Error(`Cible inconnue '${target}' — attendu: nginx | haproxy.`);
    }
    // Un demi-couple ne produit RIEN d'utilisable : nginx refuserait de démarrer
    // sur un `ssl_certificate` sans clé, et l'erreur tomberait au déploiement,
    // loin d'ici. Le dire au moment où la commande est tapée.
    if (Boolean(opts.tlsCert) !== Boolean(opts.tlsKey)) {
      throw new Error(
        "--tls-cert et --tls-key vont ensemble — l'un sans l'autre ne produit aucune écoute TLS.",
      );
    }
    // REFUSER plutôt qu'accepter puis jeter : haproxy veut un PEM COMBINÉ
    // (certificat ET clé dans un seul fichier), que Nodefony ne fabrique pas.
    // Une option silencieusement ignorée se découvre en production.
    if (opts.tlsCert && target === "haproxy") {
      throw new Error(
        "--tls-cert/--tls-key ne valent que pour nginx : haproxy exige un PEM combiné (cf docker/certs/build-haproxy-pem.sh).",
      );
    }
    const intro = await this.buildIntrospection(opts);
    const conf =
      target === "nginx"
        ? generateNginxConfig(intro)
        : generateHaproxyConfig(intro);

    if (opts.out) {
      await fs.writeFile(opts.out, conf, "utf8");
      // Sur la sortie standard, pas dans le journal : une commande de module
      // boote en mode silencieux (`CliKernel.dispatchModuleCommand` pose
      // `quietBoot`), qui coupe tout ce qui est au-dessus d'ERROR. La
      // confirmation d'écriture partait donc dans le vide — le fichier
      // apparaissait sans qu'un mot ne le dise. La sortie standard est libre
      // ici, puisque la configuration est allée dans le fichier.
      process.stdout.write(`Configuration ${target} écrite → ${opts.out}\n`);
    } else {
      process.stdout.write(conf);
    }
    return this;
  }

  /** Construit le modèle d'introspection depuis le kernel + le service statique. */
  private async buildIntrospection(opts: {
    backend?: string;
    listen?: string;
    reencrypt?: boolean;
    assetsRoot?: string;
    tlsCert?: string;
    tlsKey?: string;
    tlsListen?: string;
  }): Promise<ProxyIntrospection> {
    const module = this.kernel?.getModules()["http"];
    // Deux réglages du SERVEUR que le proxy doit refléter, sans quoi il impose
    // les siens en silence : la taille de corps acceptée (nginx coupe à 1 Mo par
    // défaut) et le battement du heartbeat WebSocket (d'où se dérive le délai
    // d'inactivité, faute de quoi le proxy tranche des sockets vivantes).
    // 🔴 `trustedHosts` n'est PAS une liste : son type est
    // `boolean | string | string[]`, et son DÉFAUT est `false` — la valeur que
    // porte toute application générée. Le lire comme un tableau faisait lever
    // `domains.filter is not a function` au premier appel chez un utilisateur.
    const httpOpts = (module?.options ?? {}) as {
      trustedHosts?: ITrustedHostsConfig;
      maxBodySize?: number;
      websocket?: { keepaliveInterval?: number };
      health?: { enabled?: boolean; readinessPath?: string };
    };
    const servers = (
      this.kernel?.options as
        | {
            // Indexé par nom de serveur : une entrée peut manquer.
            servers?: Partial<Record<string, { port?: string | number }>>;
          }
        | undefined
    )?.servers;
    const staticSvc = module?.get<StaticServiceShape>("server-static");

    let staticRoots = staticSvc?.servers ? Object.keys(staticSvc.servers) : [];
    // Les sources sont celles qu'`assets:publish` copie (montages natifs ET
    // bundles front, `collectAssetSources`). La liste des fichiers empreints
    // se lit là où le build l'a écrite — le
    // dossier BÂTI, y compris quand `--assets-root` sert une copie : ses
    // chemins sont relatifs, ils valent pour l'une comme pour l'autre.
    const frontendModule = this.kernel?.getModules()["frontend"];
    let mounts: ProxyStaticMount[] = await Promise.all(
      collectAssetSources(
        staticSvc,
        frontendModule?.get<IFrontendEntriesProvider>("frontend"),
      ).map(async (m) => ({
        prefix: m.prefix,
        dir: m.dir,
        immutable: [...(await readImmutableList(m.dir))],
      })),
    );

    // `--assets-root` : les statiques ne sont plus lus là où ils ont été BÂTIS,
    // mais dans l'arbre unique qu'`assets:publish` assemble — celui qu'on copie
    // dans l'image du frontal, ou qu'on pousse sur un CDN. Les dossiers de la
    // machine de construction n'existent pas chez le proxy ; les nommer ferait
    // une configuration valide qui ne sert aucun fichier.
    //
    // La correspondance préfixe → dossier vient de `planAssetPublish`, celle-là
    // même qui a écrit l'arbre : une seconde règle recopiée ici divergerait le
    // jour où la convention change, et chacune passerait ses propres tests.
    if (opts.assetsRoot) {
      const root = isAbsolute(opts.assetsRoot)
        ? opts.assetsRoot
        : resolve(process.cwd(), opts.assetsRoot);
      const immutableByPrefix = new Map(
        mounts.map((m) => [m.prefix, m.immutable]),
      );
      mounts = planAssetPublish(mounts, root).map((p) => ({
        prefix: p.prefix,
        dir: p.target,
        immutable: immutableByPrefix.get(p.prefix) ?? [],
      }));
      // Un SEUL root : l'arbre publié reçoit aussi le `public/` de l'app (que
      // `assets:publish` ne collecte pas — il ne prend que les préfixés), ce qui
      // rend `/favicon.ico` servi par le frontal comme le reste. La chaîne
      // `try_files` multi-dossiers n'a alors plus lieu d'être.
      staticRoots = [root];
    }

    return {
      ...defaultIntrospection,
      // La barrière accepte TOUJOURS le domaine canonique, en plus des hôtes
      // déclarés : le `server_name` généré doit donc dire la même chose qu'elle,
      // sous peine de décrire un déploiement que le serveur refuserait.
      domains: resolveTrustedHostNames(
        this.kernel?.domain ?? "",
        httpOpts.trustedHosts,
      ),
      backendHost: opts.backend ?? "127.0.0.1",
      httpPort: Number(servers?.http?.port) || defaultIntrospection.httpPort,
      httpsPort: Number(servers?.https?.port) || defaultIntrospection.httpsPort,
      // Règle unique : `undefined` tant que servers.h2c n'est pas activé.
      h2cPort:
        configuredServerPort(
          asServersConfig(this.kernel?.options.servers),
          "h2c",
        ) ?? null,
      staticRoots,
      mounts,
      listen: opts.listen ? Number(opts.listen) : defaultIntrospection.listen,
      reencrypt: Boolean(opts.reencrypt),
      maxBodyBytes: Number(httpOpts.maxBodySize) || 0,
      keepaliveIntervalMs: Number(httpOpts.websocket?.keepaliveInterval) || 0,
      // Sondes désactivées → pas de `httpchk` : il interrogerait un chemin
      // que plus rien ne sert, et retirerait l'exemplaire pour toujours.
      readinessPath:
        httpOpts.health?.enabled === false
          ? null
          : (httpOpts.health?.readinessPath ?? "/readyz"),
      // Chemins tels que le PROXY les verra à l'exécution — pas ceux de cette
      // machine : la clé se monte au déploiement, elle n'entre dans aucune image.
      tls:
        opts.tlsCert && opts.tlsKey
          ? {
              certPath: opts.tlsCert,
              keyPath: opts.tlsKey,
              listen: Number(opts.tlsListen) || 443,
            }
          : null,
    };
  }
}

export default ProxyGenerate;
