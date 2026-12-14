/**
 * Seuils de rétention mémoire et assertion commune du gate (`memory.test.ts`)
 * et des bancs de charge (`tests/load/*`).
 *
 * 🔴 SOURCE UNIQUE des seuils mémoire du dépôt : les documents (CLAUDE.md,
 * skills, guides) renvoient à ce fichier, ils ne recopient pas ces valeurs.
 */
import { expect } from "vitest";
import https from "node:https";
import {
  measureRetention,
  type IMemorySample,
  type IRetentionPlan,
} from "./heapSlope.js";
import { asError } from "./wsText";

const PROBE = { hostname: "localhost", port: 5152, rejectUnauthorized: false };

function probeJson(path: string): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const req = https.request({ ...PROBE, path, method: "GET" }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (c: Buffer) => chunks.push(c));
      res.on("end", () => {
        try {
          resolve(JSON.parse(Buffer.concat(chunks).toString()));
        } catch (e) {
          reject(asError(e));
        }
      });
    });
    req.on("error", reject);
    req.end();
  });
}

function numberField(r: Record<string, unknown>, field: string): number {
  const value = r[field];
  if (typeof value !== "number") {
    throw new Error(`/nodefony/test/memory : champ ${field} absent`);
  }
  return value;
}

async function probeMemory(field: "heapUsed" | "external"): Promise<number> {
  return numberField(await probeJson("/nodefony/test/memory"), field);
}

/**
 * Tas ET mémoire externe du serveur de banc, lus dans la MÊME réponse (un seul
 * GC forcé, un seul instant) — la sonde des boucles de rétention.
 */
export async function serverMemory(): Promise<IMemorySample> {
  const r = await probeJson("/nodefony/test/memory");
  return {
    heap: numberField(r, "heapUsed"),
    external: numberField(r, "external"),
  };
}

/** Tas du serveur de banc, relevé APRÈS un GC forcé (`/nodefony/test/memory`). */
export function serverHeap(): Promise<number> {
  return probeMemory("heapUsed");
}

/**
 * Mémoire EXTERNE du serveur de banc (tampons, `ArrayBuffer`), relevée APRÈS un
 * GC forcé. Le tas ne la compte pas : un tampon de lecture réseau retenu par une
 * connexion inactive y est invisible.
 */
export async function serverExternal(): Promise<number> {
  // Le MINIMUM de trois lectures espacées : une retenue tient à chaque lecture,
  // un pic d'écritures en vol (journal, tampons TLS sortants) non. Vécu : un
  // passage à 32,9 Ko parmi quatre entre −1,7 et 3,1 Ko.
  let floor = await probeMemory("external");
  for (let i = 0; i < 2; i++) {
    await new Promise((r) => setTimeout(r, 400));
    floor = Math.min(floor, await probeMemory("external"));
  }
  return floor;
}

/**
 * Coupe ou rétablit le ring de relecture du syslog du serveur de banc.
 *
 * Borné (2 000 Pdu en développement) mais RE-REMPLI par chaque scénario avec
 * des lignes d'une autre taille : il fabrique plusieurs Ko de pente par
 * requête — 2,45 Mo sur les 1 000 premières requêtes d'un serveur neuf,
 * identiques sur les trois systèmes de la CI. Un banc de rétention le coupe
 * en `beforeAll` et le rétablit en `afterAll`.
 *
 * @param enabled - `false` pour couper, `true` pour rétablir
 */
export async function setSyslogRing(enabled: boolean): Promise<void> {
  const r = await probeJson(
    `/nodefony/test/memory/syslog-ring/${enabled ? "on" : "off"}`,
  );
  expect(r.ringEnabled, "état du ring du syslog").to.equal(enabled);
}

/**
 * Octets RETENUS par unité au-delà desquels une boucle est déclarée fuyante.
 *
 * Posés sur le bruit MESURÉ de la pente, pas choisis à l'œil : 10 passages,
 * chacun sur un serveur NEUF (le régime de la CI). Distribution complète au
 * ticket #490. Resserrer demande de refaire ces 10 passages ; desserrer pour
 * faire passer un run est exclu.
 *
 * Gate (`memory.test.ts`), pente maximale observée en Ko par itération :
 * GET 0,04 · crashs 0,19 · mixtes 0,26 · uploads 0,38 · WS 0,06 / 0,15. Un
 * seuil commun de 1 Ko laisse au moins ×2,6 au pire scénario, et vaut la
 * MOITIÉ de la fuite témoin : 2 Ko retenus par scope (`Container.enterScope`)
 * ont fait tomber les huit contrôles, mesurés entre 1,55 et 2,40 Ko.
 */
export const THRESHOLDS = {
  get: 1024,
  crashSync: 1024,
  crashAsync: 1024,
  crashNative: 1024,
  mixed: 1024,
  upload: 1024,
  wsOpenClose: 1024,
  wsEcho: 1024,
  // Portée `request` de l'injecteur (#485) — 5 passages sur serveur neuf, pas
  // 10 : le seuil commun ne s'y resserre pas, il s'y applique. Maximum observé
  // entre parenthèses. Une première mesure rendait 0,29 / 0,53 Ko : c'étaient
  // les tables NON BORNÉES de la sonde du module test — la sonde est le
  // premier suspect. Ce qui voit une vraie fuite de services request, ce sont
  // les comptes EXACTS du scénario : une fuite témoin retenant chaque service
  // (0,57 Ko de pente, sous ce seuil) y a été vue — 381 services non réclamés.
  /** GET résolvant deux services `request` — (0,04 Ko) */
  requestService: 1024,
  /** connexion WS résolvant un service `request` à chaque message — (0,14 Ko) */
  wsRequestService: 1024,
  // Scénarios suivants du gate : 10 passages sur serveur neuf, maximum observé
  // entre parenthèses — le seuil commun s'y applique, il ne s'y resserre pas.
  /**
   * connexion temps réel servie par le pair JSON-RPC (`JsonRpcPeer`) : accueil,
   * requête refusée en `-32601`, notification entrante — (0,52 Ko, le plus
   * proche du seuil : ×1,97)
   */
  wsJsonRpc: 1024,
  /**
   * connexion WS dont 10 messages font échouer l'action, puis un `ping` (#1153).
   * L'ancien rejet non géré retenait chaque promesse rompue dans le filet du CLI :
   * 16,15 puis 17,09 Ko par connexion. Corrigé : -0,01 et 0,14 Ko (2 passages,
   * serveur neuf) — le seuil commun s'y applique.
   */
  wsActionError: 1024,
  /**
   * connexion WS qui joint l'AUTRE contrôleur temps réel de sa zone (#1299,
   * ADR-0022 §11) : il est créé pour la connexion au premier usage et part
   * avec elle. Seuil commun des boucles WebSocket.
   */
  wsZoneSibling: 1024,
  /**
   * GET servis par `renderBytes` (#1146), en alternance 200 / 206 / 416 —
   * (0,05 Ko, serveur neuf) ; le seuil commun s'y applique. Vu ROUGE sur une
   * fuite témoin de 2 Kio par requête (2,01 puis 2,12 Ko). Le même poids en
   * octets bruts (`Uint8Array`) ne monte le tas que de 0,15 Ko : c'est la pente
   * EXTERNE ({@link EXTERNAL_THRESHOLDS}) qui le voit, à 2,00 Ko.
   */
  byteRange: 1024,
  // Bancs de charge (`npm run test:load`, 10 passages sur serveur neuf), par
  // unité indiquée — maximum observé entre parenthèses.
  /** par connexion WS portant 10 messages (`als-load`) — (0,46 Ko) */
  alsMessages: 1024,
  /** par connexion WS ouverte / message / fermée (`als-load`) — (0,24 Ko) */
  alsLifecycle: 1024,
  /**
   * par trame WS échangée (`ws-messages-load`) — (0,58 Ko sur des paliers de
   * 1 000 trames, d'où les paliers de 2 000 : hors production, le contenu des
   * trames est journalisé et les écritures en vol font varier le tas).
   */
  wsFrame: 1024,
  /** par stream servi (`stream-load`) — (0,02 Ko) */
  stream: 1024,
  // Proxy inverse (#528) : le relais tient un pool de sockets amont par
  // montage, borné, dont le remplissage est absorbé par l'échauffement.
  /** GET relayé vers Vite par le proxy inverse — (0,01 Ko) */
  proxyGet: 1024,
  /** socket du rechargement à chaud relayée, ouverte puis fermée — (0,23 Ko) */
  proxyWs: 1024,
  // Flux d'événements serveur (#559).
  /** flux SSE ouvert, trois événements, fermé par le serveur — (0,12 Ko) */
  sseServerClose: 1024,
  /** flux SSE tenu (battement de cœur), abandonné par le client — (0,17 Ko) */
  sseClientLeave: 1024,
  // Flux d'octets (#724) — même brique de cycle de vie que le SSE. 2 passages
  // sur serveur neuf, pas 10 : le seuil commun s'y applique, il ne s'y resserre pas.
  /** flux d'octets, source finie, fin propre — (0,16 Ko) */
  streamServerEnd: 1024,
  /** flux d'octets tenu, abandonné par le client — (−0,03 Ko) */
  streamClientLeave: 1024,
  // HTTP/2, en clair (h2c, 5153) et sur TLS (5152). Fuite témoin : le défaut de
  // Node contourné par `setHttp2SessionTimeout`, rétabli sur 5152, fait tomber
  // la session TLS neuve entre 2,48 et 2,55 Ko.
  /** GET h2c sur une session NEUVE, fermée ensuite (suivie par le drain) — (0,07 Ko) */
  h2cSession: 1024,
  /** GET h2c sur une session PARTAGÉE, la forme d'un proxy — (0,06 Ko) */
  h2cStream: 1024,
  /** GET HTTP/2 TLS sur une session NEUVE : poignée de main + ALPN par itération — (0,12 Ko) */
  h2Session: 1024,
  // Gestion des connexions HTTP/2 (#770) : session neuve fermée PAR LE SERVEUR
  // pour PING abusifs. 1 passage sur serveur neuf : le seuil commun s'y
  // applique, il ne s'y resserre pas. Fuite témoin : sans le désarmement du
  // délai d'inactivité avant la destruction (nodejs/node#66885), 2,21 à
  // 2,88 Ko retenus par session sur les deux ports.
  /** session h2c fermée pour PING abusifs (gRPC A8) — (−0,00 Ko) */
  h2cPingAbuse: 1024,
  /** session HTTP/2 TLS fermée pour PING abusifs (gRPC A8) — (−0,03 Ko) */
  h2PingAbuse: 1024,
  /** GET HTTP/2 TLS sur une session PARTAGÉE — (0,08 Ko) */
  h2Stream: 1024,
  /** GET relayé vers Vite par le proxy interne, reçu en h2c — (0,08 Ko) */
  h2cProxyGet: 1024,
  // Refus d'un handshake AVANT le 101 (#596).
  /** handshake anonyme refusé en 401 sur la zone protégée, aucune socket ouverte — (0,16 Ko) */
  wsRefused: 1024,
  /** sonde HTTP d'un handshake refusé (GET anonyme → 401 avant le 426 différé) — (0,03 Ko) */
  wsProbe: 1024,
  /**
   * COÛT d'une connexion WS TENUE ouverte (`ws-connections-load`) — pas une
   * rétention : ce que le serveur paye tant que la connexion vit. Mesuré
   * entre 1,8 et 14,2 Ko (tas lu socket ouvertes, donc bimodal selon le
   * moment du GC) ; 32 Ko = ×2,25 le maximum. L'ancien plafond (60 Mo pour
   * 500 connexions) en tolérait 120.
   */
  wsHeldConnection: 32 * 1024,
  /**
   * Mémoire EXTERNE retenue par une connexion WS restée INACTIVE après une trame
   * de 60 Ko (`ws-connections-load`) — le cas d'une sonde qui parle puis se tait.
   * Fuite témoin : la trame rangée dans `response.body` jusqu'à la suivante,
   * 64 Ko par connexion (124 Ko en TLS sous ws 8.22.1, qui gardait aussi le
   * masque). Seuil au quart de la fuite témoin.
   */
  wsIdleAfterFrame: 16 * 1024,
} as const;

/**
 * Octets de mémoire EXTERNE retenus par unité au-delà desquels une boucle est
 * déclarée fuyante — la seconde pente de {@link retention}, relevée dans la
 * même réponse que le tas.
 *
 * Pourquoi une seconde pente : le contenu d'un `ArrayBuffer` (`Uint8Array`,
 * `Buffer`) vit HORS du tas V8. Une fuite témoin de 2 Kio d'octets bruts par
 * requête (`renderBytes`, #1146) ne montait le tas que de 0,15 Ko — sous le
 * seuil, gate vert ; la pente externe la chiffre à 2,00 Ko.
 *
 * 10 passages de `npm run test:load`, chacun sur un serveur NEUF : 0,00 Ko sur
 * presque tous les scénarios, maximum 0,43 Ko (handshakes WS refusés : un
 * palier de 64 Ko d'une réserve de tampons, qui redescend). Le seuil commun de
 * 1 Ko est celui du tas : ×2,3 sur le pire bruit, la MOITIÉ de la fuite témoin.
 */
export const EXTERNAL_THRESHOLDS = {
  common: 1024,
  /**
   * POST de plus de 256 Kio vers une route inconnue : les corps encore en vol
   * pendant la fermeture attardée font varier la mémoire externe de plusieurs
   * Mo d'un relevé à l'autre, sans tendance — pente de −4,50 à 19,18 Ko sur 16
   * passages. Une fuite de ce scénario retiendrait un corps ENTIER (≥ 256 Kio
   * par connexion) : le seuil en vaut la moitié, comme le seuil commun vaut la
   * moitié de sa fuite témoin — ×6,7 le bruit maximal observé.
   */
  unroutedLargeBody: 128 * 1024,
} as const;

const ko = (octets: number): string => `${(octets / 1024).toFixed(2)} Ko`;
const marginOf = (seuil: number, slope: number): string =>
  slope <= 0 ? "∞" : `×${(seuil / slope).toFixed(1)}`;
const mo = (points: number[]): string =>
  points.map((p) => (p / 1048576).toFixed(2)).join(" ");

/**
 * Mesure ce qu'une boucle retient par unité, PUBLIE la mesure, et rend
 * l'assertion à jouer — APRÈS les comptes exacts (scopes, contextes), qui
 * nomment la cause quand la pente, elle, ne fait que la chiffrer.
 *
 * Une pente (Theil–Sen sur des paliers relevés GC forcé, `heapSlope.ts`) et
 * non un écart avant/après : l'ancien écart sur 1 000 requêtes laissait passer
 * jusqu'à 35 Ko par requête, et un conteneur volontairement cassé qui gardait
 * 1 043 scopes est resté vert.
 *
 * DEUX pentes sur les mêmes relevés : le tas (`seuil`) et la mémoire externe
 * (`externalSeuil`) — un octet retenu dans un `Uint8Array` n'existe que pour la
 * seconde.
 *
 * Une pente au-dessus du seuil est CONFIRMÉE par une seconde fenêtre avant de
 * conclure : une fuite retient à chaque itération, donc elle se retrouve ; un
 * à-coup du serveur de développement (profileur, HMR) ne tombe qu'une fois. Le
 * rouge exige les deux — sans cela, le gate flancherait en CI sur un à-coup.
 *
 * @param quoi - libellé de la boucle, repris dans la ligne publiée
 * @param plan - sonde, action, échauffement, paliers et unité
 * @param seuil - octets de tas retenus par unité, pris dans {@link THRESHOLDS}
 * @param externalSeuil - octets de mémoire externe retenus par unité, pris dans
 *   {@link EXTERNAL_THRESHOLDS}
 * @returns l'assertion, à appeler après les comptes exacts
 */
export async function retention(
  quoi: string,
  plan: IRetentionPlan,
  seuil: number,
  externalSeuil: number = EXTERNAL_THRESHOLDS.common,
): Promise<() => void> {
  const first = await measureRetention(plan);
  const suspect = first.slope >= seuil || first.externalSlope >= externalSeuil;
  const confirm = suspect
    ? await measureRetention({ ...plan, warmup: 0 })
    : null;
  const verdict = confirm ?? first;
  console.log(
    `[retention] ${quoi} : ${ko(first.slope)} / unité` +
      (confirm ? ` → confirmation ${ko(confirm.slope)}` : "") +
      ` · seuil ${ko(seuil)} · marge ${marginOf(seuil, verdict.slope)}`,
  );
  console.log(
    `[external] ${quoi} : ${ko(first.externalSlope)} / unité` +
      (confirm ? ` → confirmation ${ko(confirm.externalSlope)}` : "") +
      ` · seuil ${ko(externalSeuil)} · marge ${marginOf(externalSeuil, verdict.externalSlope)}`,
  );
  return () => {
    expect(
      verdict.slope,
      `${quoi} : ${ko(verdict.slope)} retenus par unité, confirmé sur une ` +
        `seconde fenêtre (première : ${ko(first.slope)}). Tas relevé (Mo) : ` +
        mo(verdict.points),
    ).to.be.below(seuil);
    expect(
      verdict.externalSlope,
      `${quoi} : ${ko(verdict.externalSlope)} de mémoire EXTERNE (tampons, ` +
        `\`Uint8Array\`) retenus par unité, confirmé sur une seconde fenêtre ` +
        `(première : ${ko(first.externalSlope)}). Externe relevée (Mo) : ` +
        mo(verdict.externalPoints),
    ).to.be.below(externalSeuil);
  };
}
