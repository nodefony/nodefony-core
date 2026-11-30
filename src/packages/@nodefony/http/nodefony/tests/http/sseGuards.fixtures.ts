/// <reference types="node" />
import { expect } from "vitest";
import http from "node:http";
import https from "node:https";
import type WebSocket from "ws";
import { SseParser, type ISseEvent } from "nodefony/client";

/**
 * Décor commun des bancs RED-TEAM #568 (gardes d'un flux SSE, parité
 * WebSocket) : la passe d'intégration (`sse-guards.attack.test.ts`) et le banc
 * EXCLUSIF du plafond par IP (`sse-connection-budget.exclusive.test.ts`), qui
 * sature un budget partagé par tout ce qui parle au serveur depuis 127.0.0.1 et
 * ne peut donc tourner qu'une fois les autres suites finies.
 */

export const H1 = "http://localhost:5151";
export const TLS = {
  hostname: "127.0.0.1",
  port: 5152,
  rejectUnauthorized: false,
};
export const SSE = "/nodefony/test/sse";
export const SECURE = "/nodefony/test/secure/sse/hold";
export const STREAM = "/nodefony/test/stream";

/**
 * Les deux réponses en flux reposent sur la MÊME brique de cycle de vie
 * (`StreamLifecycle`, #724) : le plafond par IP, le pare-feu et la révocation
 * se rejouent donc sur chacune. `bytes` : le flux est accepté à son premier
 * morceau d'octets, pas à un événement `ready`.
 */
export interface IKind {
  name: string;
  base: string;
  secure: string;
  bytes: boolean;
}

export const SSE_KIND: IKind = {
  name: "SSE",
  base: SSE,
  secure: SECURE,
  bytes: false,
};

export const KINDS: IKind[] = [
  SSE_KIND,
  {
    name: "flux d'octets",
    base: STREAM,
    secure: "/nodefony/test/secure/stream/hold",
    bytes: true,
  },
];
const LOGIN = "/nodefony/security/api/auth/login";
export const LOGOUT = "/nodefony/security/api/auth/logout";
const CONFIG = "/nodefony/kernel/api/config/http";
const PASSWORD = "secret-de-dev-42";

export interface IJson {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: unknown;
}

/** Requête JSON sur 5152 (le cookie de session `__Host-` exige TLS). */
export function call(
  method: string,
  path: string,
  headers: Record<string, string> = {},
  body?: unknown,
): Promise<IJson> {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? undefined : JSON.stringify(body);
    const h: Record<string, string> = { ...headers };
    if (payload !== undefined) {
      h["content-type"] = "application/json";
      h["content-length"] = String(Buffer.byteLength(payload));
    }
    const req = https.request({ ...TLS, method, path, headers: h }, (res) => {
      let raw = "";
      res.setEncoding("utf8");
      res.on("data", (c: string) => (raw += c));
      res.on("end", () => {
        let parsed: unknown = raw;
        try {
          parsed = JSON.parse(raw);
        } catch {
          /* texte brut */
        }
        resolve({
          status: res.statusCode ?? 0,
          headers: res.headers,
          body: parsed,
        });
      });
    });
    req.on("error", reject);
    req.setTimeout(10_000, () => req.destroy(new Error("http timeout")));
    if (payload !== undefined) req.write(payload);
    req.end();
  });
}

/** Connecte `username` et rend son cookie de session. */
export async function login(username: string): Promise<string> {
  const res = await call("POST", LOGIN, {}, { username, password: PASSWORD });
  expect(res.status, `login ${username}`).to.equal(200);
  const setCookie = res.headers["set-cookie"];
  const first = Array.isArray(setCookie) ? setCookie[0] : setCookie;
  expect(first, "cookie de session").to.be.a("string");
  return (first as string).split(";")[0] as string;
}

/** Pose à chaud une clé de la config http (compte admin). */
export const patchConfig = (
  admin: string,
  path: string,
  value: unknown,
): Promise<IJson> => call("PATCH", CONFIG, { cookie: admin }, { path, value });

/** Un flux tenu ouvert : statut, événements reçus, fin observée. */
export interface IStream {
  status: number;
  events: ISseEvent[];
  ended: Promise<void>;
  close(): void;
}

/**
 * Ouvre un flux et attend sa PREMIÈRE réponse : l'événement `ready` d'un flux
 * accepté, ou la fin d'une réponse refusée.
 */
export function open(
  url: string,
  options: {
    headers?: Record<string, string>;
    method?: string;
    tls?: boolean;
    /** Accepté au premier morceau d'octets, pas à l'événement `ready`. */
    bytes?: boolean;
  } = {},
): Promise<IStream> {
  return new Promise((resolve, reject) => {
    const events: ISseEvent[] = [];
    let endedResolve!: () => void;
    const ended = new Promise<void>((r) => (endedResolve = r));
    const onResponse = (res: http.IncomingMessage): void => {
      const status = res.statusCode ?? 0;
      const stream: IStream = {
        status,
        events,
        ended,
        close: () => req.destroy(),
      };
      const parser = new SseParser({
        onEvent: (e) => {
          events.push(e);
          if (e.type === "ready") resolve(stream);
        },
      });
      res.setEncoding("utf8");
      res.on("data", (c: string) => {
        if (options.bytes === true) resolve(stream);
        else parser.push(c);
      });
      res.on("end", endedResolve);
      res.on("close", endedResolve);
      if (status !== 200) {
        res.resume();
        resolve(stream);
      }
    };
    const init = {
      method: options.method ?? "GET",
      headers: { accept: "text/event-stream", ...options.headers },
    };
    const req = options.tls
      ? https.request({ ...TLS, ...init, path: url }, onResponse)
      : http.request(
          url.startsWith("http") ? url : `${H1}${url}`,
          init,
          onResponse,
        );
    req.on("error", (e) => {
      endedResolve();
      reject(e);
    });
    req.end();
  });
}

/** La fin d'un flux survient-elle avant `ms` ? */
export async function endsWithin(
  stream: IStream,
  ms: number,
): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<false>(
    (r) => (timer = setTimeout(() => r(false), ms)),
  );
  const result = await Promise.race([stream.ended.then(() => true), timeout]);
  clearTimeout(timer);
  return result;
}

export interface IFlowState {
  opened: number;
  closed: number;
  /** Flux d'octets seulement : sources de banc encore vivantes. */
  liveSources?: number;
}

/** Compteurs d'ouverture et de fermeture du banc de flux `base`. */
export const state = async (base = SSE): Promise<IFlowState> =>
  (await call("GET", `${base}/state`)).body as IFlowState;

/**
 * Ferme les flux et sockets d'un cas, puis remet les compteurs à zéro.
 *
 * Attendre que le serveur ait CONSTATÉ chaque fermeture avant le `reset` : une
 * fermeture vue après lui incrémente le compteur du cas SUIVANT (vécu :
 * contrôle positif de V35 rouge sur macOS en production, le flux du cas
 * précédent se fermant après la remise à zéro).
 */
export async function closeAndReset(
  streams: IStream[],
  sockets: WebSocket[],
): Promise<void> {
  for (const s of streams.splice(0)) s.close();
  for (const ws of sockets.splice(0)) ws.terminate();
  for (const kind of KINDS) {
    for (let i = 0; i < 100; i++) {
      const { opened, closed } = await state(kind.base);
      if (closed >= opened) break;
      await new Promise((r) => setTimeout(r, 20));
    }
    await call("GET", `${kind.base}/reset`);
  }
}
