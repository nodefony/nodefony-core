/**
 * Un Chrome sans écran, piloté par le protocole DevTools (CDP), SANS dépendance :
 * ni Playwright ni Puppeteer. Sert aux tests qui doivent EXÉCUTER du code dans
 * un vrai moteur (WebGL : le shader du désentrelaceur).
 *
 * TRANSPORT — `--remote-debugging-pipe` : Chrome lit ses commandes sur le
 * descripteur 3 et répond sur le 4, un message JSON terminé par un octet nul.
 * Préféré au WebSocket (`--remote-debugging-port`) pour trois raisons :
 * - aucun port ouvert, donc rien à découvrir ni à disputer à un autre test ;
 * - si le processus de test meurt (Ctrl-C, délai dépassé), le tube se ferme et
 *   Chrome s'arrête de lui-même : pas d'orphelin ;
 * - aucun `WebSocket` global requis.
 *
 * PROFIL — un dossier temporaire par lancement, effacé par `close()`.
 *
 * Ce fichier n'est pas un test (`*.test.ts`) : vitest ne le ramasse pas.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import type { Readable, Writable } from "node:stream";
import { LAUNCH_MS, RUN_MS } from "./patience";

/** Chemin de l'exécutable Chrome ou Chromium à utiliser (prioritaire sur la recherche). */
export const CHROME_PATH_ENV = "NODEFONY_CHROME";
/** Drapeaux supplémentaires, séparés par des espaces (`--no-sandbox`, `--use-angle=swiftshader`…). */
export const CHROME_ARGS_ENV = "NODEFONY_CHROME_ARGS";
/** `1` : une fenêtre visible au lieu d'un Chrome sans écran (mesures de composition, à la main). */
export const CHROME_HEADFUL_ENV = "NODEFONY_CHROME_HEADFUL";
/** `1` : Chrome introuvable = ÉCHEC et non test sauté (intégration continue). */
export const CHROME_REQUIRED_ENV = "NODEFONY_CHROME_REQUIRED";

const KNOWN_PATHS: readonly string[] = [
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
  "/usr/bin/google-chrome",
  "/usr/bin/google-chrome-stable",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
  "/snap/bin/chromium",
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
];
const KNOWN_NAMES: readonly string[] = [
  "google-chrome",
  "google-chrome-stable",
  "chromium",
  "chromium-browser",
  "chrome",
];

export interface IChromeLookup {
  /** L'exécutable trouvé, ou `null`. */
  path: string | null;
  /** Pourquoi il manque (à afficher dans le nom du test sauté), sinon chaîne vide. */
  reason: string;
  /** L'absence doit faire ÉCHOUER le test (cf {@link CHROME_REQUIRED_ENV}). */
  required: boolean;
}

/**
 * Cherche Chrome : la variable d'environnement d'abord — un chemin explicite
 * n'est JAMAIS complété par un repli, on mesurerait un autre navigateur que
 * celui demandé —, puis les emplacements usuels, puis le `PATH`.
 */
export function findChrome(
  env: Readonly<Record<string, string | undefined>> = process.env,
): IChromeLookup {
  const required = env[CHROME_REQUIRED_ENV] === "1";
  const forced = env[CHROME_PATH_ENV];
  if (forced !== undefined && forced !== "") {
    return existsSync(forced)
      ? { path: forced, reason: "", required }
      : {
          path: null,
          reason: `${CHROME_PATH_ENV}=${forced} : fichier introuvable`,
          required,
        };
  }
  const inPath = (env.PATH ?? "")
    .split(delimiter)
    .filter((dir) => dir !== "")
    .flatMap((dir) => KNOWN_NAMES.map((name) => join(dir, name)));
  const found = [...KNOWN_PATHS, ...inPath].find((p) => existsSync(p));
  return found === undefined
    ? {
        path: null,
        reason: `Chrome introuvable — l'installer, ou donner son chemin par ${CHROME_PATH_ENV}`,
        required,
      }
    : { path: found, reason: "", required };
}

export interface IHeadlessChrome {
  /** Produit et version annoncés par le navigateur (`HeadlessChrome/…`). */
  readonly product: string;
  /**
   * Évalue une expression dans la page et rend sa valeur (JSON). Une promesse
   * est attendue ; une exception de la page devient une erreur ici.
   */
  evaluate: <T>(expression: string, timeoutMs?: number) => Promise<T>;
  /**
   * Ce que l'écran montre VRAIMENT (la composition, vidéo comprise), en PNG
   * encodé en base64 — ce qu'aucune lecture de pixels dans la page ne donne :
   * une `<video>` vidée ne se relit pas, elle s'affiche (ou non).
   */
  screenshot: () => Promise<string>;
  /**
   * Une commande DevTools brute : `page` l'adresse à la page (sa session),
   * sinon au navigateur (`Browser.*`, `Target.*`). Pour ce qu'`evaluate` ne
   * fait pas : cacher la page, réduire la fenêtre…
   */
  cdp: (
    method: string,
    params?: Record<string, unknown>,
    target?: "page" | "browser",
  ) => Promise<Record<string, unknown>>;
  /** L'identifiant de cible de la page (`Target.*`, `Browser.getWindowForTarget`). */
  readonly targetId: string;
  /** Ferme Chrome (le tue s'il ne répond pas) et efface son profil. Ne lève jamais. */
  close: () => Promise<void>;
}

interface ICdpReply {
  id?: number;
  result?: Record<string, unknown>;
  error?: { message?: string };
}

interface IPending {
  resolve: (result: Record<string, unknown>) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

/**
 * La patience d'une commande : au-delà, Chrome est dit muet. Une borne de
 * vie, pas un critère — à 15 s, une machine saturée (plusieurs suites en
 * parallèle, charge ≈ 600) la franchissait à la seule évaluation du paquet
 * d'un banc, et le banc rougissait sans que rien ne soit jugé.
 */
const DEFAULT_TIMEOUT_MS = 60_000;

/** Les drapeaux de lancement : un Chrome muet, sans réseau de fond, au profil jetable. */
const flags = (profile: string, extra: readonly string[]): string[] => [
  // `NODEFONY_CHROME_HEADFUL=1` : une VRAIE fenêtre, composée par l'écran et la
  // carte graphique de la machine — ce qu'un Chrome sans écran ne charge pas
  // (une prise qui perd des images seulement page visible : mesuré le 12/12).
  ...(process.env[CHROME_HEADFUL_ENV] === "1" ? [] : ["--headless=new"]),
  "--remote-debugging-pipe",
  `--user-data-dir=${profile}`,
  "--no-first-run",
  "--no-default-browser-check",
  "--disable-extensions",
  "--disable-background-networking",
  "--disable-component-update",
  "--disable-sync",
  "--disable-default-apps",
  "--mute-audio",
  // Sans carte graphique (exécuteur d'intégration continue), WebGL retombe sur
  // le rendu logiciel SwiftShader — que Chrome n'accorde plus sans ce drapeau.
  "--enable-unsafe-swiftshader",
  // `requestAnimationFrame` doit tourner : la page n'est jamais au premier plan.
  "--disable-background-timer-throttling",
  "--disable-renderer-backgrounding",
  "--disable-backgrounding-occluded-windows",
  ...extra,
  "about:blank",
];

/** Chrome lancé n'a pas dit son premier mot (ou s'est arrêté avant) ; `stderr` : ses dernières lignes. */
class ChromeMuteError extends Error {
  constructor(
    cause: unknown,
    readonly stderr: string,
  ) {
    super(cause instanceof Error ? cause.message : String(cause), { cause });
    this.name = "ChromeMuteError";
  }
}

/** Lancements tentés avant de dire que Chrome ne démarre pas. */
const LAUNCH_ATTEMPTS = 3;

/**
 * Lance Chrome, ouvre une page vide et s'y attache.
 *
 * Un Chrome qui ne dit pas son premier mot est TUÉ et relancé, en le disant
 * (`console.warn`), {@link LAUNCH_ATTEMPTS} fois au plus. Mesuré le 22/12,
 * une douzaine de Chrome lancés ensemble par trois suites : l'un d'eux n'a
 * rien répondu en 240 s, quand les autres répondent en quelques secondes —
 * un lancement perdu, pas une machine lente. Ce n'est PAS la relance d'un
 * test : aucun banc ne garde le démarrage de Chrome, et rien de ce qu'un
 * banc juge n'a encore tourné.
 *
 * @param path - l'exécutable (cf {@link findChrome})
 * @param extraArgs - drapeaux ajoutés à ceux de {@link CHROME_ARGS_ENV}
 * @throws si Chrome ne démarre pas ou ne répond pas — l'appelant doit alors
 *   ÉCHOUER, pas sauter le test : le navigateur était là
 */
export async function launchChrome(
  path: string,
  extraArgs: readonly string[] = [],
): Promise<IHeadlessChrome> {
  const patience = Math.round(LAUNCH_MS / LAUNCH_ATTEMPTS);
  for (let attempt = 1; ; attempt++) {
    try {
      return await launchOnce(path, extraArgs, patience);
    } catch (e) {
      if (!(e instanceof ChromeMuteError) || attempt === LAUNCH_ATTEMPTS)
        throw e;
      console.warn(
        `\n⚠  Chrome n'a pas dit son premier mot (essai ${attempt}/${LAUNCH_ATTEMPTS}) : ${e.message} — tué, relancé.${e.stderr === "" ? "" : ` Ses dernières lignes : ${e.stderr}`}\n`,
      );
    }
  }
}

/** Un lancement ; `firstWordMs` : la patience pour le premier mot de Chrome. */
async function launchOnce(
  path: string,
  extraArgs: readonly string[],
  firstWordMs: number,
): Promise<IHeadlessChrome> {
  const profile = mkdtempSync(join(tmpdir(), "nodefony-chrome-"));
  const fromEnv = (process.env[CHROME_ARGS_ENV] ?? "")
    .split(/\s+/)
    .filter((a) => a !== "");
  const child: ChildProcess = spawn(
    path,
    flags(profile, [...fromEnv, ...extraArgs]),
    { stdio: ["ignore", "ignore", "pipe", "pipe", "pipe"] },
  );
  // Ce que Chrome écrit sur sa sortie d'erreur : lu (un tube plein le
  // bloquerait), la fin gardée pour dire pourquoi un lancement s'est perdu.
  let stderr = "";
  child.stderr?.on("data", (chunk: Buffer) => {
    stderr = (stderr + chunk.toString("utf8")).slice(-2000);
  });
  const toChrome = child.stdio[3] as Writable;
  const fromChrome = child.stdio[4] as Readable;

  let exited = false;
  let lastId = 0;
  const pending = new Map<number, IPending>();
  const failAll = (why: string) => {
    for (const [id, p] of pending) {
      clearTimeout(p.timer);
      p.reject(new Error(why));
      pending.delete(id);
    }
  };
  const gone = new Promise<void>((resolve) => {
    child.once("exit", () => {
      exited = true;
      failAll("Chrome s'est arrêté");
      resolve();
    });
    child.once("error", (e) => {
      exited = true;
      failAll(`Chrome n'a pas démarré : ${e.message}`);
      resolve();
    });
  });
  // Dernier filet : le processus de test sort sans être passé par `close()`.
  const onExit = () => {
    if (!exited) child.kill("SIGKILL");
  };
  process.once("exit", onExit);
  // Tube fermé par Chrome qui meurt : l'écriture suivante ne doit pas faire tomber le test.
  toChrome.on("error", () => undefined);

  let buffered = Buffer.alloc(0);
  fromChrome.on("data", (chunk: Buffer) => {
    buffered = Buffer.concat([buffered, chunk]);
    for (;;) {
      const end = buffered.indexOf(0);
      if (end < 0) break;
      const message = JSON.parse(
        buffered.subarray(0, end).toString("utf8"),
      ) as ICdpReply;
      buffered = buffered.subarray(end + 1);
      if (message.id === undefined) continue;
      const p = pending.get(message.id);
      if (p === undefined) continue;
      pending.delete(message.id);
      clearTimeout(p.timer);
      if (message.error !== undefined)
        p.reject(new Error(`CDP : ${message.error.message ?? "erreur"}`));
      else p.resolve(message.result ?? {});
    }
  });

  const send = (
    method: string,
    params: Record<string, unknown>,
    sessionId?: string,
    timeoutMs = DEFAULT_TIMEOUT_MS,
  ): Promise<Record<string, unknown>> =>
    new Promise((resolve, reject) => {
      if (exited) {
        reject(new Error("Chrome s'est arrêté"));
        return;
      }
      const id = ++lastId;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`CDP : ${method} sans réponse en ${timeoutMs} ms`));
      }, timeoutMs);
      pending.set(id, { resolve, reject, timer });
      toChrome.write(`${JSON.stringify({ id, method, params, sessionId })}\0`);
    });

  const close = async (): Promise<void> => {
    if (!exited) {
      // Fermeture propre d'abord (Chrome vide son profil), la force ensuite.
      send("Browser.close", {}, undefined, 2000).catch(() => undefined);
      const timer = setTimeout(() => child.kill("SIGKILL"), 2000);
      await gone;
      clearTimeout(timer);
    }
    // Le dernier filet ne se retire qu'une fois Chrome PARTI : retiré avant,
    // un processus de test qui sortait pendant ces 2 s laissait un Chrome
    // orphelin (trouvé le 22/12 : un Chrome muet au lancement, 50 min après).
    process.removeListener("exit", onExit);
    failAll("Chrome est fermé");
    rmSync(profile, {
      recursive: true,
      force: true,
      maxRetries: 10,
      retryDelay: 100,
    });
  };

  try {
    // Le premier mot de Chrome : son processus démarre.
    const version = await send(
      "Browser.getVersion",
      {},
      undefined,
      firstWordMs,
    ).catch((e: unknown) => {
      throw new ChromeMuteError(
        e,
        stderr.trim().split("\n").slice(-6).join(" | "),
      );
    });
    const created = await send("Target.createTarget", { url: "about:blank" });
    const attached = await send("Target.attachToTarget", {
      targetId: created.targetId,
      flatten: true,
    });
    const sessionId = String(attached.sessionId);
    await send("Runtime.enable", {}, sessionId);
    return {
      product: String(version.product),
      targetId: String(created.targetId),
      cdp: (method, params = {}, target = "page") =>
        send(method, params, target === "page" ? sessionId : undefined),
      async evaluate<T>(expression: string, timeoutMs = DEFAULT_TIMEOUT_MS) {
        const reply = await send(
          "Runtime.evaluate",
          // `userGesture` : chaque évaluation compte comme un geste de la
          // personne — le plein écran et la lecture sonore l'exigent.
          {
            expression,
            awaitPromise: true,
            returnByValue: true,
            userGesture: true,
          },
          sessionId,
          timeoutMs,
        );
        const failure = reply.exceptionDetails as
          { text?: string; exception?: { description?: string } } | undefined;
        if (failure !== undefined)
          throw new Error(
            `page : ${failure.exception?.description ?? failure.text ?? "exception"}`,
          );
        return (reply.result as { value: T }).value;
      },
      async screenshot() {
        // La commande la plus lourde (elle attend une image composée) : sa
        // première, à froid, met 7 à 13 s sous charge (22/12) et a passé les
        // 60 s d'une commande — la patience d'une évaluation.
        const shot = await send(
          "Page.captureScreenshot",
          { format: "png" },
          sessionId,
          RUN_MS,
        );
        return String(shot.data);
      },
      close,
    };
  } catch (e) {
    await close();
    throw e;
  }
}
