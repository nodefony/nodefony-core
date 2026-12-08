/// <reference types="node" />
/**
 * Integration — le serveur DERRIÈRE de VRAIS reverse-proxy (nginx + haproxy).
 *
 * Ce banc ne re-teste pas le dépouillement `X-Forwarded-For` ni le parsing
 * RFC 7239 : `unit/trustProxy.test.ts` et `unit/forwarded.test.ts` les couvrent
 * bien mieux, exhaustivement et sans décor. Il éprouve les RACCORDS — les quatre
 * endroits où l'on ne peut pas se relire soi-même :
 *
 *  1. ce qu'un vrai proxy POSE correspond-il à ce que le serveur ATTEND ?
 *     (un seul mot de configuration renverse l'entrée : `$proxy_add_x_forwarded_for`
 *     PRÉSERVE la chaîne forgée par le client, `$remote_addr` l'écrase — même
 *     parser, même test unitaire vert, et une usurpation d'adresse au bout) ;
 *  2. le `proto` annoncé décrit-il le scheme du CLIENT, et non le chiffrement du
 *     lien interne ? (haproxy re-chiffre vers le backend : `serverType` https, tandis
 *     que le client arrive en clair — le serveur doit voir `scheme` http) ;
 *  3. le TLS de bout en bout tient-il, chaîne validée, sans `-k` ?
 *  4. une WebSocket franchit-elle le proxy ? (l'argument central du framework, et
 *     le chemin le plus fragile : un `Upgrade` mal relayé et tout tombe.)
 *
 * Décor : `docker compose --profile proxy up -d`, serveur lancé avec
 * `NF_BIND_ALL=1` (bind 0.0.0.0 + trustProxy), `bash docker/certs/build-haproxy-pem.sh`,
 * `nodefony.com` dans /etc/hosts. Variables → `PROXY_GATE` de `scripts/test/vitest/gates.ts`.
 * Sans elles, la suite se saute — et le rapporteur de gates le DIT.
 */
import { expect } from "vitest";
import fs from "node:fs";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import http from "node:http";
import https from "node:https";
import os from "node:os";
import path from "node:path";
import tls from "node:tls";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";
import WebSocket from "ws";
import { IMMUTABLE_CACHE_CONTROL } from "nodefony";
import {
  defaultIntrospection,
  generateHaproxyConfig,
  generateNginxConfig,
  type ProxyIntrospection,
} from "../../src/proxy/generateProxyConfig";
import { asError } from "../helpers/wsText";

const NGINX = process.env.NF_PROXY_NGINX_URL ?? "";
const HAPROXY = process.env.NF_PROXY_HAPROXY_URL ?? "";
const HAPROXY_TLS = process.env.NF_PROXY_HAPROXY_TLS_URL ?? "";
const HAS_DECOR = Boolean(NGINX && HAPROXY && HAPROXY_TLS);
/** nginx qui pose SA politique (recette « Poser la CSP au proxy », security/docs/headers.md). */
const NGINX_EDGE_CSP = process.env.NF_PROXY_NGINX_EDGE_CSP_URL ?? "";

/** Route de diagnostic du module de banc : rend ce que le serveur a COMPRIS. */
const CONTEXT = "/nodefony/test/context";
/** Route WebSocket du module de banc (handshake seul — l'écho a son propre banc). */
const WS_ROUTE = "/nodefony/test/ws/routes/foo";
const TIMEOUT = 15_000;

/**
 * Autorité de certification du banc, dérivée des certificats du serveur par
 * `docker/certs/build-haproxy-pem.sh`.
 *
 * Chargée pour que le cas TLS valide la chaîne POUR DE BON : accepter n'importe
 * quel certificat (`rejectUnauthorized: false`) rendrait le cas décoratif — il
 * passerait avec un certificat expiré, auto-signé ou émis pour un autre nom,
 * c'est-à-dire dans les trois situations qu'il est censé détecter.
 */
function benchCa(): Buffer {
  // Recherche ASCENDANTE plutôt qu'un compte de `..` : le compte se trompe (il
  // s'est trompé) et, surtout, il se trompe SANS RIEN DIRE — un chemin faux rend
  // un fichier absent, le cas retombe sur le magasin système, et le seul indice
  // est un message de TLS qui accuse le certificat. Un banc qui ne trouve pas
  // son décor doit le dire, pas valider autrement.
  let dir = path.dirname(fileURLToPath(import.meta.url));
  for (let up = 0; up < 12; up++) {
    const candidate = path.join(dir, "docker", "certs", "ca.pem");
    if (fs.existsSync(candidate)) return fs.readFileSync(candidate);
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  throw new Error(
    "docker/certs/ca.pem introuvable — dériver les certificats du banc : " +
      "`bash docker/certs/build-haproxy-pem.sh` (après un démarrage NF_BIND_ALL=1).",
  );
}

/** Ce que le serveur a compris de la requête, vu par la route de diagnostic. */
type SeenContext = {
  type: string;
  serverType: string;
  scheme: string;
  host: string;
  remoteAddress: string;
};

/** GET à travers un proxy — `base` porte le protocole, donc l'agent à utiliser. */
function through(
  base: string,
  headers: Record<string, string> = {},
): Promise<{ status: number; seen: SeenContext }> {
  const url = new URL(CONTEXT, base);
  const secure = url.protocol === "https:";
  const ca = secure ? benchCa() : undefined;
  return new Promise((resolve, reject) => {
    const req = (secure ? https : http).request(
      {
        hostname: url.hostname,
        port: url.port,
        path: url.pathname,
        method: "GET",
        headers,
        // Chaîne validée (pas de `rejectUnauthorized: false`) : c'est le sujet.
        ...(secure ? { ca, servername: url.hostname } : {}),
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("end", () => {
          try {
            resolve({
              status: res.statusCode!,
              seen: JSON.parse(Buffer.concat(chunks).toString()) as SeenContext,
            });
          } catch (e) {
            reject(asError(e));
          }
        });
      },
    );
    req.on("error", reject);
    req.setTimeout(TIMEOUT, () => req.destroy(new Error("timeout proxy")));
    req.end();
  });
}

describe.skipIf(!HAS_DECOR)(
  "Derrière un reverse-proxy RÉEL (requires proxy decor)",
  () => {
    it("nginx : l'IP forgée par le client est JETÉE, celle du proxy retenue", async () => {
      // Le client se déclare `6.6.6.6`. nginx, proxy de bordure, ÉCRASE l'en-tête
      // avec la seule adresse qu'il a réellement vue. Le serveur ne doit jamais
      // retenir la valeur forgée — sans quoi toute décision prise sur l'IP
      // (quota, journal, liste d'autorisation) se pilote depuis le client.
      const { status, seen } = await through(NGINX, {
        "X-Forwarded-For": "6.6.6.6",
      });
      expect(status, "réponse à travers nginx").to.equal(200);
      expect(seen.remoteAddress, "IP forgée retenue !").to.not.equal("6.6.6.6");
      expect(seen.remoteAddress, "IP du proxy attendue").to.be.a("string").and
        .not.be.empty;
      // Le proxy force le domaine canonique : le banc éprouve toujours ce vhost.
      expect(seen.host).to.equal("nodefony.com");
    });

    it("haproxy en clair : le lien interne est chiffré, le CLIENT ne l'est pas", async () => {
      // LE cas qui distingue les deux questions qu'on confond : haproxy
      // re-chiffre vers le backend (`type` https côté serveur), et pourtant le
      // client est arrivé en clair — `scheme` DOIT rester http. Annoncer https
      // ici ferait poser des cookies `Secure` sur une connexion en clair et
      // désarmerait toute garde « exiger HTTPS », sans un mot.
      const { status, seen } = await through(HAPROXY);
      expect(status, "réponse à travers haproxy").to.equal(200);
      expect(seen.scheme, "scheme vu du CLIENT").to.equal("http");
      expect(seen.serverType, "TLS du lien interne").to.equal("https");
      expect(seen.type, "protocole de la requête").to.equal("http");
    });

    it("haproxy en TLS : scheme https de bout en bout, chaîne validée", async () => {
      // Sans `rejectUnauthorized: false` : le certificat présenté au client est
      // validé par la CA du banc, et haproxy valide de son côté celui du backend
      // (`verify required` + `verifyhost` + SNI). Les deux maillons, ou rien.
      const { status, seen } = await through(HAPROXY_TLS);
      expect(status, "réponse TLS de bout en bout").to.equal(200);
      expect(seen.scheme, "scheme vu du CLIENT").to.equal("https");
      expect(seen.host).to.equal("nodefony.com");
    });

    it("une WebSocket franchit le proxy (Upgrade relayé)", async () => {
      // HTTP et WS partagent le même port côté Nodefony : le proxy doit relayer
      // `Upgrade`/`Connection` sans les avaler. C'est le chemin le plus fragile
      // d'un reverse-proxy, et l'argument central du framework.
      const url = new URL(WS_ROUTE, NGINX);
      url.protocol = "ws:";
      const ws = new WebSocket(url.toString());
      const opened = await new Promise<string>((resolve) => {
        const timer = setTimeout(() => resolve("timeout"), TIMEOUT);
        ws.on("open", () => {
          clearTimeout(timer);
          resolve("open");
        });
        ws.on("unexpected-response", (_req, res) => {
          clearTimeout(timer);
          resolve(`http ${res.statusCode}`);
        });
        ws.on("error", (e: Error) => {
          clearTimeout(timer);
          resolve(`error ${e.message}`);
        });
      });
      ws.close();
      expect(opened, "handshake WebSocket à travers nginx").to.equal("open");
    });
  },
);

/** Document rendu à travers un proxy : statut, en-têtes BRUTS (pour compter les doublons) et corps. */
function pageThrough(
  base: string,
  pathname: string,
): Promise<{ status: number; raw: string[]; body: string }> {
  const url = new URL(pathname, base);
  const secure = url.protocol === "https:";
  return new Promise((resolve, reject) => {
    const req = (secure ? https : http).request(
      {
        hostname: url.hostname,
        port: url.port,
        path: url.pathname,
        method: "GET",
        ...(secure ? { ca: benchCa(), servername: url.hostname } : {}),
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("end", () =>
          resolve({
            status: res.statusCode ?? 0,
            raw: res.rawHeaders,
            body: Buffer.concat(chunks).toString(),
          }),
        );
      },
    );
    req.on("error", reject);
    req.setTimeout(TIMEOUT, () => req.destroy(new Error("timeout proxy")));
    req.end();
  });
}

/** Valeurs d'un en-tête dans la liste brute `[nom, valeur, nom, valeur…]`. */
function rawValues(raw: string[], name: string): string[] {
  const out: string[] = [];
  for (let i = 0; i + 1 < raw.length; i += 2)
    if (raw[i]?.toLowerCase() === name) out.push(raw[i + 1] ?? "");
  return out;
}

/**
 * ADR-0024 — la politique et son nonce TRAVERSENT un proxy réel intacts. Le
 * nonce n'existe que dans l'application : un proxy qui ajoute sa propre CSP en
 * ferait une SECONDE politique (le navigateur applique les deux), un proxy qui
 * met la page en cache servirait le même nonce à tous. On vérifie : une seule
 * CSP, le nonce de l'en-tête égal à celui de `<meta property="csp-nonce">`
 * (§C2), un nonce neuf par réponse, et `upgrade-insecure-requests` seulement
 * quand le CLIENT arrive en TLS (§C6, schéma lu à travers le proxy).
 */
describe.skipIf(!HAS_DECOR)(
  "La CSP traverse un proxy réel (requires proxy decor)",
  () => {
    const DOORS = [
      { name: "nginx (client en clair)", base: () => NGINX, tls: false },
      { name: "haproxy (client en clair)", base: () => HAPROXY, tls: false },
      {
        name: "haproxy TLS (client en https)",
        base: () => HAPROXY_TLS,
        tls: true,
      },
    ];
    for (const door of DOORS) {
      it(`${door.name} : une seule CSP, le nonce de l'en-tête est celui de la page`, async () => {
        const first = await pageThrough(door.base(), "/login");
        expect(first.status).to.equal(200);
        const csp = rawValues(first.raw, "content-security-policy");
        expect(csp, "une SEULE politique").to.have.length(1);
        const policy = csp[0] ?? "";
        const nonces = [...new Set(policy.match(/'nonce-([^']+)'/g) ?? [])];
        expect(nonces, "le MÊME nonce signe scripts et styles").to.have.length(
          1,
        );
        const meta = /<meta property="csp-nonce" nonce="([^"]+)"/.exec(
          first.body,
        )?.[1];
        expect(
          nonces[0],
          "nonce de l'en-tête = nonce annoncé à la page",
        ).to.equal(`'nonce-${meta}'`);
        expect(policy).to.match(/style-src-attr 'unsafe-inline'/);
        expect(
          policy.includes("upgrade-insecure-requests"),
          "upgrade-insecure-requests suit le schéma du CLIENT",
        ).to.equal(door.tls);
        // Rien n'est mis en cache entre deux réponses : nonce neuf.
        const second = await pageThrough(door.base(), "/login");
        const again = rawValues(second.raw, "content-security-policy")[0] ?? "";
        expect(again).not.to.include(nonces[0] ?? "∅");
      });
    }
  },
);

/**
 * La configuration HAProxy GÉNÉRÉE, jouée par un vrai HAProxy contre le serveur.
 *
 * Le banc ci-dessus tourne sur un `haproxy.cfg` écrit à la main
 * (`docker/haproxy/`) : il ne dit rien de ce que `proxy:generate` produit. Ici,
 * le générateur écrit la configuration et HAProxy l'exécute. La question posée :
 * le frontal retire-t-il l'exemplaire sur la RÉPONSE de la sonde, ou seulement
 * quand le port se ferme ? Un contrôle TCP garde l'exemplaire tant que le port
 * accepte — c'est-à-dire pendant tout le délai avant drain.
 */
/**
 * Recette « Poser la CSP au proxy » (security/docs/headers.md) : le frontal
 * retire la politique de l'application et pose la sienne, SANS nonce — pour le
 * navigateur, c'est `headers.csp: ""` côté application. Une seule politique
 * arrive, celle du frontal ; le cache des documents reste celui que
 * l'application décide (le frontal n'y touche pas). Les pages elles-mêmes sont
 * éprouvées au navigateur : en production, le builder front n'émet que des
 * scripts externes, et la page de connexion relit son thème au montage.
 */
describe.skipIf(!HAS_DECOR || !NGINX_EDGE_CSP)(
  "CSP posée au frontal (requires proxy decor)",
  () => {
    for (const pathname of ["/login", "/app"]) {
      it(`${pathname} : une SEULE politique, celle du frontal, sans nonce`, async () => {
        const page = await pageThrough(NGINX_EDGE_CSP, pathname);
        expect(page.status).to.equal(200);
        const csp = rawValues(page.raw, "content-security-policy");
        expect(csp, "une SEULE politique").to.have.length(1);
        const policy = csp[0] ?? "";
        expect(policy).not.to.match(/'nonce-/);
        expect(policy).not.to.match(/'strict-dynamic'/);
        expect(policy).to.match(/script-src 'self'/);
      });
    }

    it("le cache d'un document reste celui de l'application", async () => {
      const app = await pageThrough(NGINX_EDGE_CSP, "/app");
      const login = await pageThrough(NGINX_EDGE_CSP, "/login");
      expect(rawValues(app.raw, "cache-control")).to.deep.equal([
        "private, no-cache",
      ]);
      expect(rawValues(login.raw, "cache-control")).to.deep.equal(["no-store"]);
    });
  },
);

describe.skipIf(!HAS_DECOR)(
  "Integration — HAProxy RÉEL sur la configuration GÉNÉRÉE (sonde /readyz)",
  () => {
    const IMAGE = "haproxy:3.0-alpine";
    const started: string[] = [];
    let dir = "";

    beforeAll(() => {
      dir = fs.mkdtempSync(path.join(os.tmpdir(), "nf-haproxy-gen-"));
    });
    afterAll(() => {
      for (const id of started) {
        spawnSync("docker", ["rm", "-f", id], { stdio: "ignore" });
      }
      if (dir) fs.rmSync(dir, { recursive: true, force: true });
    });

    /** Lance HAProxy sur la sortie du générateur ; rend l'URL publiée. */
    function runGenerated(
      name: string,
      over: Partial<ProxyIntrospection>,
    ): string {
      const sub = path.join(dir, name);
      fs.mkdirSync(sub);
      const cfg = generateHaproxyConfig({
        ...defaultIntrospection,
        backendHost: "host.docker.internal",
        listen: 8080,
        ...over,
      });
      fs.writeFileSync(path.join(sub, "haproxy.cfg"), cfg);
      const run = spawnSync(
        "docker",
        [
          "run",
          "-d",
          "--rm",
          "--add-host=host.docker.internal:host-gateway",
          "-p",
          "127.0.0.1::8080",
          "-v",
          `${sub}:/usr/local/etc/haproxy:ro`,
          IMAGE,
        ],
        { encoding: "utf8" },
      );
      expect(run.status, `docker run : ${run.stderr}`).to.equal(0);
      const id = run.stdout.trim();
      started.push(id);
      const port = spawnSync("docker", ["port", id, "8080/tcp"], {
        encoding: "utf8",
      })
        .stdout.trim()
        .split(":")
        .pop();
      return `http://127.0.0.1:${port}`;
    }

    /** Statut d'un GET à travers le frontal (0 si la connexion échoue). */
    function statusOf(base: string): Promise<number> {
      return new Promise((resolve) => {
        const req = http.get(new URL(CONTEXT, base), (res) => {
          res.resume();
          res.on("end", () => resolve(res.statusCode ?? 0));
        });
        req.on("error", () => resolve(0));
        req.setTimeout(5_000, () => req.destroy());
      });
    }

    /** Relève le statut jusqu'à `want` ou l'échéance ; rend le dernier vu. */
    async function settle(
      base: string,
      want: number,
      ms: number,
    ): Promise<number> {
      const deadline = Date.now() + ms;
      let last = 0;
      while (Date.now() < deadline) {
        last = await statusOf(base);
        if (last === want) return last;
        await new Promise((r) => setTimeout(r, 500));
      }
      return last;
    }

    it("sonde /readyz qui répond 200 → l'exemplaire reste servi au-delà de la fenêtre de chute", async () => {
      const base = runGenerated("ready", {});
      expect(
        await settle(base, 200, 15_000),
        "servi à travers HAProxy",
      ).to.equal(200);
      // `fall 3` × `inter 2s` : un exemplaire jugé malade serait retiré en ~6 s.
      await new Promise((r) => setTimeout(r, 8_000));
      expect(await statusOf(base), "toujours servi après 8 s").to.equal(200);
    }, 40_000);

    it("sonde qui ne répond pas 200 → HAProxy retire l'exemplaire alors que son port ACCEPTE", async () => {
      // Un chemin sans route rend 404 : le port est ouvert, la sonde dit « pas
      // prêt ». C'est exactement l'état d'un exemplaire qui draine. Un contrôle
      // TCP le garderait ; la sonde HTTP le retire → 503 du frontal lui-même.
      const base = runGenerated("not-ready", {
        readinessPath: "/nodefony/test/__pas-de-route-ici__",
      });
      expect(
        await settle(base, 503, 20_000),
        "l'exemplaire doit sortir du répartiteur",
      ).to.equal(503);
    }, 40_000);

    it("h2c : servi en HTTP/2 en clair, et la sonde passe par le port HTTP en HTTP/1.1", async () => {
      // L'application du dépôt active h2c hors production (`nodefony.config.ts`).
      // Le port h2c refuse HTTP/1.1 : une sonde qui y partirait mettrait
      // l'exemplaire DOWN. `check port <http> check-proto h1` l'envoie ailleurs.
      const base = runGenerated("h2c", { h2cPort: 5153 });
      const alpn = async (): Promise<string> =>
        new Promise((resolve) => {
          const req = http.get(new URL(CONTEXT, base), (res) => {
            const chunks: Buffer[] = [];
            res.on("data", (c: Buffer) => chunks.push(c));
            res.on("end", () => {
              try {
                const seen = JSON.parse(Buffer.concat(chunks).toString()) as {
                  alpnProtocol?: string;
                };
                resolve(`${res.statusCode} ${seen.alpnProtocol ?? "?"}`);
              } catch {
                resolve(`${res.statusCode} illisible`);
              }
            });
          });
          req.on("error", (e: Error) => resolve(`error ${e.message}`));
          req.setTimeout(5_000, () => req.destroy(new Error("timeout")));
        });
      expect(
        await settle(base, 200, 15_000),
        "servi à travers HAProxy",
      ).to.equal(200);
      expect(await alpn(), "le lien HAProxy → Nodefony est en h2c").to.equal(
        "200 h2c",
      );
      // Au-delà de la fenêtre de chute : la sonde a réussi, l'exemplaire reste.
      await new Promise((r) => setTimeout(r, 8_000));
      expect(await alpn(), "toujours servi en h2c après 8 s").to.equal(
        "200 h2c",
      );
    }, 40_000);

    it("les variantes h2c et re-chiffrement passent le contrôle de syntaxe de HAProxy", () => {
      const variants: [string, Partial<ProxyIntrospection>][] = [
        ["h2c", { h2cPort: 5153 }],
        ["reencrypt", { reencrypt: true, domains: ["nodefony.com"] }],
      ];
      for (const [name, over] of variants) {
        const sub = path.join(dir, `check-${name}`);
        fs.mkdirSync(sub);
        fs.writeFileSync(
          path.join(sub, "haproxy.cfg"),
          generateHaproxyConfig({ ...defaultIntrospection, ...over }),
        );
        // Le re-chiffrement lit une autorité au chemin du gabarit : n'importe
        // quel certificat racine valide suffit à un contrôle de syntaxe.
        const certs = path.join(sub, "certs");
        fs.mkdirSync(certs);
        fs.writeFileSync(
          path.join(certs, "ca.pem"),
          tls.rootCertificates[0] ?? "",
        );
        const check = spawnSync(
          "docker",
          [
            "run",
            "--rm",
            "-v",
            `${sub}:/usr/local/etc/haproxy:ro`,
            "-v",
            `${certs}:/etc/haproxy/certs:ro`,
            IMAGE,
            "haproxy",
            "-c",
            "-f",
            "/usr/local/etc/haproxy/haproxy.cfg",
          ],
          { encoding: "utf8" },
        );
        expect(
          check.status,
          `${name} : ${check.stdout}${check.stderr}`,
        ).to.equal(0);
      }
    }, 60_000);
  },
);

describe.skipIf(!HAS_DECOR)(
  "Integration — nginx RÉEL sur la configuration GÉNÉRÉE (statiques empreints, #895)",
  () => {
    const IMAGE = "nginx:1.30-alpine";
    const BUNDLE = "assets/main-B1c2D3e4.js";
    const SOURCE = "export const nodefony = 1;\n".repeat(200);
    const GZ_MARK = "// variante précompressée\n";
    let dir = "";
    let id = "";
    let base = "";

    beforeAll(async () => {
      dir = fs.mkdtempSync(path.join(os.tmpdir(), "nf-nginx-gen-"));
      const site = path.join(dir, "site");
      fs.mkdirSync(path.join(site, "assets"), { recursive: true });
      fs.writeFileSync(path.join(site, BUNDLE), SOURCE);
      // La variante porte une marque que le fichier brut n'a pas : la lire au
      // bout prouve que nginx a servi la variante du BUILD, et non une
      // compression à la volée du brut (`gzip on` la ferait aussi).
      fs.writeFileSync(
        path.join(site, `${BUNDLE}.gz`),
        zlib.gzipSync(`${SOURCE}${GZ_MARK}`),
      );
      fs.writeFileSync(path.join(site, "logo.txt"), "logo\n");
      // Trois mille URL absentes du disque, nommées comme un vrai build — une
      // empreinte ALÉATOIRE par fichier. Des noms en série se hachent trop
      // bien et laissaient passer une table que nginx refusait sur un vrai
      // build.
      const filler = Array.from(
        { length: 3000 },
        (_, i) =>
          `assets/Component${i}-${createHash("sha256").update(String(i)).digest("base64url").slice(0, 8)}.js`,
      );
      const cfg = generateNginxConfig({
        ...defaultIntrospection,
        backendHost: "127.0.0.1",
        listen: 8080,
        mounts: [
          {
            prefix: "/_assets/app/",
            dir: "/srv/site",
            immutable: [BUNDLE, ...filler],
          },
        ],
      });
      fs.writeFileSync(path.join(dir, "nginx.conf"), cfg);
      const run = spawnSync(
        "docker",
        [
          "run",
          "-d",
          "--rm",
          "-p",
          "127.0.0.1::8080",
          "-v",
          `${path.join(dir, "nginx.conf")}:/etc/nginx/nginx.conf:ro`,
          "-v",
          `${site}:/srv/site:ro`,
          IMAGE,
        ],
        { encoding: "utf8" },
      );
      expect(run.status, `docker run : ${run.stderr}`).to.equal(0);
      id = run.stdout.trim();
      const port = spawnSync("docker", ["port", id, "8080/tcp"], {
        encoding: "utf8",
      })
        .stdout.trim()
        .split(":")
        .pop();
      base = `http://127.0.0.1:${port}`;
      const deadline = Date.now() + 15_000;
      while (Date.now() < deadline) {
        if ((await fetchRaw("/_assets/app/logo.txt", {})).status === 200)
          return;
        await new Promise((r) => setTimeout(r, 250));
      }
    }, 30_000);

    afterAll(() => {
      if (id) spawnSync("docker", ["rm", "-f", id], { stdio: "ignore" });
      if (dir) fs.rmSync(dir, { recursive: true, force: true });
    });

    /** GET brut (sans décompression) ; statut 0 si la connexion échoue. */
    function fetchRaw(
      pathname: string,
      headers: Record<string, string>,
    ): Promise<{
      status: number;
      headers: http.IncomingHttpHeaders;
      body: Buffer;
    }> {
      return new Promise((resolve) => {
        const req = http.get(new URL(pathname, base), { headers }, (res) => {
          const chunks: Buffer[] = [];
          res.on("data", (c: Buffer) => chunks.push(c));
          res.on("end", () =>
            resolve({
              status: res.statusCode ?? 0,
              headers: res.headers,
              body: Buffer.concat(chunks),
            }),
          );
        });
        req.on("error", () =>
          resolve({ status: 0, headers: {}, body: Buffer.alloc(0) }),
        );
        req.setTimeout(5_000, () => req.destroy());
      });
    }

    it("nginx accepte la configuration générée sans avertir, map de trois mille URL comprise", () => {
      const check = spawnSync("docker", ["exec", id, "nginx", "-t"], {
        encoding: "utf8",
      });
      expect(check.status, check.stderr).to.equal(0);
      // Une table de hachage sous-dimensionnée passe le contrôle, mais nginx
      // avertit à CHAQUE démarrage — un bruit que l'exploitant apprend à
      // ignorer, puis ignore le jour où l'avertissement compte.
      expect(check.stderr).to.not.match(/could not build/);
    });

    it("🔴 un fichier LISTÉ part figé un an, et sa variante .gz du build telle quelle", async () => {
      const res = await fetchRaw(`/_assets/app/${BUNDLE}`, {
        "accept-encoding": "gzip",
      });
      expect(res.status).to.equal(200);
      // Un SEUL Cache-Control, le même que celui du serveur Nodefony.
      expect(res.headers["cache-control"]).to.equal(IMMUTABLE_CACHE_CONTROL);
      expect(res.headers["content-encoding"]).to.equal("gzip");
      expect(String(res.headers.vary)).to.match(/accept-encoding/i);
      expect(zlib.gunzipSync(res.body).toString("utf8")).to.equal(
        `${SOURCE}${GZ_MARK}`,
      );
    });

    it("sans Accept-Encoding, le même fichier part brut, toujours figé", async () => {
      const res = await fetchRaw(`/_assets/app/${BUNDLE}`, {});
      expect(res.status).to.equal(200);
      expect(res.headers["content-encoding"]).to.equal(undefined);
      expect(res.headers["cache-control"]).to.equal(IMMUTABLE_CACHE_CONTROL);
      expect(res.body.toString("utf8")).to.equal(SOURCE);
    });

    it("🔴 un fichier NON listé du même montage garde une heure", async () => {
      const res = await fetchRaw("/_assets/app/logo.txt", {});
      expect(res.status).to.equal(200);
      expect(res.headers["cache-control"]).to.equal("public, max-age=3600");
    });
  },
);
