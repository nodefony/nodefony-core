import { createRequire } from "node:module";
import fs from "node:fs";
import {
  Controller,
  route,
  controller,
  UseSession,
  Csp,
  Query,
} from "@nodefony/framework";
import { Context, HttpContext, HttpError } from "@nodefony/http";
import {
  Inject,
  Fetch,
  nodefonyError as Error,
  RequestContext,
} from "nodefony";

/**
 * Bundle standalone de la debug bar (`nodefony/debugbar.js`), lu UNE fois +
 * caché. Sert à l'inclure via `<script>` sur la page EJS (rendue serveur, sans
 * Vite). `null` = pas encore lu, `false` = irrésoluble.
 */
let debugbarBundle: string | false | null = null;
function loadDebugbarBundle(): string | false {
  if (debugbarBundle !== null) return debugbarBundle;
  try {
    const file = createRequire(import.meta.url).resolve("nodefony/debugbar.js");
    debugbarBundle = fs.readFileSync(file, "utf8");
  } catch {
    debugbarBundle = false;
  }
  return debugbarBundle;
}

// Module-level counter used by P1.2 onAfterResponse integration tests.
// Lives outside the controller: a singleton controller refuses per-request state on `this`.
const afterResponseState = {
  count: 0,
  multiCount: 0,
  lastFiredAtMs: 0,
  // Instant où le HANDLER s'exécute, lu sur la MÊME horloge que `lastFiredAtMs`.
  // C'est ce qui permet d'affirmer l'ORDRE (« le hook tire après la réponse »)
  // sans comparer deux process : le test lisait `Date.now()` chez lui et chez le
  // serveur, et concluait sur un écart d'UNE milliseconde — c'est-à-dire sur la
  // granularité de l'horloge du système, qui est plus grossière sous Windows.
  handlerAtMs: 0,
};

// P1.3 — abort signal observation state. Same singleton pattern.
const abortState = {
  abortedCount: 0,
  completedCount: 0,
  lastAbortReason: "",
  /**
   * Requêtes actuellement DANS l'action — le fait qu'un banc d'abandon doit
   * pouvoir constater avant de couper quoi que ce soit.
   *
   * `abortedCount` ne peut compter que ce que l'action VOIT : une requête
   * coupée avant d'y entrer (poignée de main TLS, routage) n'est comptée nulle
   * part, et c'est légitime. Un test qui lance N requêtes puis coupe après un
   * délai fixe SUPPOSE qu'elles y sont toutes arrivées — vécu : 20 lancées,
   * 9 comptées sur un exécuteur macOS en mode production, et le banc accusait
   * le serveur de perdre des abandons qu'il n'avait jamais reçus.
   */
  inflightCount: 0,
  /**
   * Identifiants des requêtes DANS l'action : un banc qui mesure une durée
   * attend que SA requête y soit avant d'armer son délai. Le délai court alors
   * dans l'intervalle que le serveur mesure — un ordre constaté, pas deviné
   * entre deux horloges (vécu : 115 ms profilées pour 150 ms côté client, le
   * serveur chargé ayant vu la requête en retard).
   */
  inflightIds: new Set<string>(),
};

// P2.5 — request-timeout → AbortSignal observation state. Records that the
// timeout pipeline (onTimeout → onError) also aborts `ctx.signal`.
const timeoutState = {
  signalAbortedCount: 0,
  lastReason: "",
};

// P1.7 — security hooks observation state (populated by Test module
// listeners registered in src/modules/test/index.ts).
export const securityHooksState = {
  beforeResolveCount: 0,
  afterAuthCount: 0,
  onAuthFailureCount: 0,
  lastAuthFailureReason: "",
  lastHook: "" as "beforeResolve" | "afterAuth" | "onAuthFailure" | "",
};

// Context hooks (onSend/onClose) observation state — garde que les gardes
// zéro-listener du pipeline (HttpContext #doSend/close) n'éteignent PAS un
// hook réellement écouté. Module-level : un contrôleur singleton
// refuse l'état de requête sur `this`.
const contextHooksState = {
  onSendCount: 0,
  onCloseCount: 0,
};

@controller("/nodefony/test")
@UseSession()
class DefaultController extends Controller {
  constructor(
    context: Context,
    @Inject("Fetch") private readonly fetchService: Fetch,
  ) {
    super("DefaultController", context);
  }

  /**
   * Contexte de la requête courante — toujours posé quand une route s'exécute.
   *
   * @throws Error si l'action tourne hors requête (défaut de câblage).
   */
  #requireContext(): NonNullable<Controller["context"]> {
    const context = this.context;
    if (!context)
      throw new Error("DefaultController : aucun contexte de requête");
    return context;
  }

  @route("index", {
    path: "/index",
    requirements: { methods: ["GET", "HEAD"] },
  })
  index() {
    return this.renderJson({});
  }

  // P6 — `@Csp` per-route : directives CSP additionnelles fusionnées dans le CSP
  // de la réponse (ex. embarquer une iframe, autoriser une CDN). Banc live
  // `security-headers.test.ts` (la directive `frame-src` n'existe que sur CETTE route).
  @route("csp-embed", {
    path: "/csp-embed",
    requirements: { methods: ["GET", "HEAD"] },
  })
  @Csp({
    "frame-src": ["https://www.youtube.com"],
    "img-src": ["https://cdn.example.test"],
  })
  cspEmbed() {
    return this.renderJson({ embed: true });
  }

  @route("forward", { path: "/forward" })
  testForward() {
    // Forward interne (RFC : re-dispatch serveur, PAS un 3xx) vers un controller
    // réel du module. Format "module:Controller:action".
    return this.forward("test:RouteController:method1");
  }

  // Témoin de la zone `test-login-guarded` : une route ORDINAIRE sous la même
  // zone que la page de connexion. Un anonyme y reçoit 401 — c'est ce qui
  // prouve que la page, elle, répond parce qu'elle échappe au pare-feu.
  @route("login-guarded", { path: "/login-guarded" })
  loginGuarded() {
    return this.renderJson({ ok: true });
  }

  // Témoin de la zone `test-pages` (#548) : une page protégée dont la zone
  // porte `entryPoint`. GET + WEBSOCKET : le banc vérifie aussi que la socket
  // garde son refus au lieu d'être « redirigée ».
  @route("page-guarded", {
    path: "/page-guarded",
    requirements: { methods: ["GET", "HEAD", "POST", "WEBSOCKET"] },
  })
  pageGuarded() {
    return this.renderJson({ ok: true });
  }

  @route("index2", { path: "/index2" })
  index2() {
    throw new Error("myError", 502);
  }

  @route("index3", { path: "/index3" })
  index3() {
    throw new HttpError({ foo: "bar" }, 503, this.context);
  }

  @route("index4", { path: "/index4" })
  index4() {
    return this.render({
      route: this.route,
    });
  }

  // RFC 9110 §6.4.1 + §15.3.5 — 204 No Content : corps vide, et PAS de
  // Content-Length > 0 (le framework retire l'en-tête pour 204/304, cf
  // Response.setLength → noContentLengthStatusCodes). Banc `http-rfc-errors`.
  @route("nocontent", {
    path: "/nocontent",
    requirements: { methods: ["GET", "HEAD"] },
  })
  noContent() {
    return this.render("", "utf-8", 204);
  }

  // Sert le bundle standalone de la debug bar pour la page EJS (rendue serveur,
  // hors Vite). La page `/index4` l'inclut via <script type="module">.
  @route("debugbar-js", {
    path: "/debugbar.js",
    requirements: { methods: ["GET", "HEAD"] },
  })
  debugbarJs() {
    const js = loadDebugbarBundle();
    if (js === false) {
      throw new HttpError("debugbar bundle introuvable", 404, this.context);
    }
    // Auto-montage appended : la page EJS l'inclut en <script src> EXTERNE
    // (autorisé par CSP `script-src 'self'`) — un script inline serait bloqué.
    return this.render(`${js}\nmountDebugBar();\n`, "utf-8", 200, {
      "content-type": "text/javascript; charset=utf-8",
      "cache-control": "no-cache",
    });
  }

  // ── context inspection ──────────────────────────────────────────
  @route("context-info", { path: "/context" })
  contextInfo() {
    const ctx = this.context as HttpContext;
    return this.renderJson({
      type: ctx.type,
      scheme: ctx.scheme,
      alpnProtocol: ctx.alpnProtocol,
      serverType: ctx.serverType,
      method: this.method,
      host: ctx.getHost(),
      remoteAddress: ctx.getRemoteAddress(),
      userAgent: ctx.getUserAgent() ?? null,
      sessionId: ctx.session?.id ?? null,
    });
  }

  // ── security probe — echoes ?x-val into a response header ───────
  // Tests Node.js header sanitization: CR/LF in value → ERR_INVALID_HTTP_TOKEN
  @route("header-echo", { path: "/header-echo" })
  headerEcho() {
    // Sonde de décor : `qs` peut rendre un objet (`?x-val[a]=b`), converti en
    // `[object Object]` comme depuis toujours — la réponse ne doit pas bouger.
    // Getter typé `Record` : `undefined` hors requête HTTP.
    const query = this.query as Record<string, unknown> | undefined;
    // oxlint-disable-next-line typescript/no-base-to-string -- sonde : un objet `qs` doit rester `[object Object]`, la réponse ne bouge pas
    const val = String(query?.["x-val"] ?? "none");
    (this.context as HttpContext).response.setHeader("x-echoed", val);
    return this.renderJson({ echoed: val });
  }

  /**
   * Écrit UNE entrée ERROR au journal, hors ligne d'accès, et répond 200 :
   * le banc du flux d'octets s'en sert comme requête ÉTRANGÈRE à sa fenêtre
   * de journal (`byteStream.test.ts`).
   */
  @route("journal-error", { path: "/journal/error" })
  journalError() {
    this.log("erreur écrite par une requête étrangère", "ERROR", "FOREIGN");
    return { written: true };
  }

  // ── resilience routes ────────────────────────────────────────────
  @route("crash-sync", { path: "/crash/sync" })
  crashSync() {
    throw new Error("simulated sync crash");
  }

  @route("crash-async", { path: "/crash/async" })
  async crashAsync() {
    await Promise.reject(new Error("simulated async crash"));
  }

  @route("crash-native", { path: "/crash/native" })
  crashNative() {
    throw new TypeError("native error — no HttpError");
  }

  // Erreur levée APRÈS `redirect()` (#581) : la requête doit recevoir l'ERREUR
  // (500 ou son code), sans `Location` — jamais rester sans réponse.
  @route("crash-after-redirect", { path: "/crash/after-redirect" })
  crashAfterRedirect() {
    this.redirect("/nodefony/test/index");
    throw new TypeError("après redirection");
  }

  @route("crash-after-redirect-async", { path: "/crash/after-redirect/async" })
  async crashAfterRedirectAsync() {
    this.redirect("/nodefony/test/index");
    await Promise.reject(new TypeError("après redirection (async)"));
  }

  @route("crash-after-redirect-http", { path: "/crash/after-redirect/http" })
  crashAfterRedirectHttp() {
    this.redirect("/nodefony/test/index");
    throw new HttpError("refusé après redirection", 403, this.context);
  }

  /**
   * Coupe (`off`) ou rétablit (`on`) le ring de relecture du syslog. Le banc
   * mémoire le coupe pendant sa mesure : ring borné mais RE-REMPLI à chaque
   * scénario par des Pdu d'une autre taille (une trace de crash n'a pas la
   * taille d'une ligne d'accès), il fabrique une pente de plusieurs Ko par
   * requête qui n'est pas une rétention du pipeline.
   */
  @route("memory-syslog-ring-off", { path: "/memory/syslog-ring/off" })
  memorySyslogRingOff() {
    return this.setSyslogRing(false);
  }

  /** Rétablit le ring coupé par `memory-syslog-ring-off`. */
  @route("memory-syslog-ring-on", { path: "/memory/syslog-ring/on" })
  memorySyslogRingOn() {
    return this.setSyslogRing(true);
  }

  private setSyslogRing(enabled: boolean) {
    const syslog = this.kernel?.syslog;
    if (!syslog) {
      throw new HttpError("syslog du kernel absent", 500, this.context);
    }
    syslog.setRingEnabled(enabled);
    return this.renderJson({ ringEnabled: syslog.ringEnabled });
  }

  @route("memory-stats", { path: "/memory" })
  memoryStats() {
    // Force un GC si le serveur tourne avec `--expose-gc` → on mesure le heap
    // RETENU, pas le garbage transitoire en attente de collecte. No-op sinon
    // (comportement inchangé). C'est ce qui rend le gate mémoire fiable : sans
    // ça, 5000 frames WS laissent ~180 MB de déchets non collectés qui passent
    // pour une « fuite » alors que le GC les récupère (cf gate ws-messages-load).
    // Remplissage du ring de relecture du syslog (2 000 Pdu en développement,
    // `Kernel.ts`, `maxStack`) : tant qu'il n'est pas plein, chaque requête y
    // AJOUTE ses lignes de log et le tas monte — ~2,5 Mo sur un serveur neuf,
    // un plateau et non une fuite. Le banc mémoire attend ce plein pour mesurer.
    // Lu AVANT le GC : `ringStack` copie le ring, la copie part avec lui.
    const syslog = this.kernel?.syslog;
    const syslogRing = syslog
      ? { size: syslog.ringStack.length, capacity: syslog.bufferCapacity }
      : null;
    const forceGc = (globalThis as { gc?: () => void }).gc;
    if (forceGc) {
      forceGc();
    }
    const mem = process.memoryUsage();
    const active = process.getActiveResourcesInfo();
    const activeByType: Record<string, number> = {};
    for (const kind of active) {
      activeByType[kind] = (activeByType[kind] ?? 0) + 1;
    }
    return this.renderJson({
      rss: mem.rss,
      heapTotal: mem.heapTotal,
      heapUsed: mem.heapUsed,
      external: mem.external,
      // 🔴 Le no-op ci-dessus est SILENCIEUX, et c'est ce qui le rend
      // dangereux : sans `--expose-gc`, cette route rend un heap plein de
      // déchets en attente de collecte, qu'un banc de durée lit comme une
      // fuite. Une capacité se CONSTATE — l'appelant doit pouvoir refuser de
      // mesurer plutôt que publier un chiffre faux.
      gcForced: Boolean(forceGc),
      syslogRing,
      // Ce que `process.memoryUsage()` ne dira JAMAIS : combien de ressources
      // le runtime tient encore ouvertes. Un RSS qui monte pendant que le tas
      // reste plat désigne du hors-V8, et la première question devient « des
      // sockets ou des timers s'accumulent-ils ? ». Un compte stable élimine
      // cette famille entière ; un compte qui croît EST le défaut.
      //
      // `getActiveResourcesInfo()` est l'API PUBLIQUE et typée — pas
      // `process._getActiveHandles()`, interne et non typée, qu'un banc ne
      // devrait pas avoir à caster pour lire.
      activeResources: activeByType,
      activeResourcesTotal: active.length,
    });
  }

  // "action" phase is still open here (controller runs inside it),
  // so its endMs/durationMs may be null. Other phases are closed.
  @route("timing", { path: "/timing" })
  timing() {
    const ctx = this.context as HttpContext;
    return this.renderJson({
      phases: ctx.phases.map((p) => ({
        name: p.name,
        startMs: p.startMs,
        endMs: p.endMs ?? null,
        durationMs: p.durationMs ?? null,
      })),
    });
  }

  // ── P1.2 onAfterResponse probes ─────────────────────────────────
  @route("after-incr", { path: "/after/incr" })
  afterIncr() {
    afterResponseState.handlerAtMs = Date.now();
    this.#requireContext().onAfterResponse(() => {
      afterResponseState.count++;
      afterResponseState.lastFiredAtMs = Date.now();
    });
    return this.renderJson({ ok: true });
  }

  @route("after-multi", { path: "/after/multi" })
  afterMulti() {
    this.#requireContext().onAfterResponse(() => {
      afterResponseState.multiCount += 1;
    });
    this.#requireContext().onAfterResponse(() => {
      afterResponseState.multiCount += 10;
    });
    this.#requireContext().onAfterResponse(() => {
      afterResponseState.multiCount += 100;
    });
    return this.renderJson({ ok: true });
  }

  @route("after-throw", { path: "/after/throw" })
  afterThrow() {
    this.#requireContext().onAfterResponse(() => {
      afterResponseState.count++;
    });
    throw new Error("after-throw — hook must still fire", 500);
  }

  @route("after-state", { path: "/after/state" })
  afterState() {
    return this.renderJson({
      count: afterResponseState.count,
      multiCount: afterResponseState.multiCount,
      lastFiredAtMs: afterResponseState.lastFiredAtMs,
      handlerAtMs: afterResponseState.handlerAtMs,
    });
  }

  @route("after-reset", { path: "/after/reset" })
  afterReset() {
    afterResponseState.count = 0;
    afterResponseState.multiCount = 0;
    afterResponseState.lastFiredAtMs = 0;
    afterResponseState.handlerAtMs = 0;
    return this.renderJson({ ok: true });
  }

  // ── P1.3 abort signal probes ────────────────────────────────────
  // Waits up to 2s; resolves early if context.signal aborts (client disconnect).
  @route("abort-wait", { path: "/abort/wait" })
  async abortWait() {
    const context = this.#requireContext();
    const signal = context.signal;
    abortState.inflightCount++;
    abortState.inflightIds.add(context.requestId);
    try {
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => {
          abortState.completedCount++;
          resolve();
        }, 2000);
        const onAbort = () => {
          clearTimeout(timer);
          abortState.abortedCount++;
          abortState.lastAbortReason =
            signal.reason instanceof Error
              ? signal.reason.message
              : String(signal.reason ?? "aborted");
          reject(new Error("aborted"));
        };
        if (signal.aborted) {
          onAbort();
          return;
        }
        signal.addEventListener("abort", onAbort, { once: true });
      });
    } catch {
      // Aborted — client already gone, but action returns so server stays clean.
      abortState.inflightCount--;
      abortState.inflightIds.delete(context.requestId);
      return this.renderJson({ aborted: true });
    }
    abortState.inflightCount--;
    abortState.inflightIds.delete(context.requestId);
    return this.renderJson({ aborted: false });
  }

  @route("abort-state", { path: "/abort/state" })
  abortStateRoute(@Query("id") id?: string) {
    return this.renderJson({
      // `?id=X` : la requête X est-elle dans l'action en ce moment ?
      inflight: id === undefined ? null : abortState.inflightIds.has(id),
      abortedCount: abortState.abortedCount,
      completedCount: abortState.completedCount,
      lastAbortReason: abortState.lastAbortReason,
      inflightCount: abortState.inflightCount,
    });
  }

  @route("abort-reset", { path: "/abort/reset" })
  abortReset() {
    abortState.abortedCount = 0;
    abortState.completedCount = 0;
    abortState.lastAbortReason = "";
    // `inflightCount` n'est PAS remis à zéro : c'est un compteur d'état vivant,
    // pas un cumul. L'écraser mentirait sur les requêtes encore en cours.
    return this.renderJson({ ok: true });
  }

  // ── Délai d'action → 503 + AbortSignal (#767) ───────────────────
  // Délai PROPRE à la route (option `responseTimeout`, 250 ms au lieu des
  // 30 s du serveur), puis l'action se tait. À l'échéance : `_onTimeout` →
  // `ctx.signal` annulé (cet écouteur compte) → le noyau rend 503, en HTTP/1.1
  // comme en HTTP/2.
  @route("timeout-probe", { path: "/timeout/probe", responseTimeout: 250 })
  async timeoutProbe() {
    const ctx = this.context as HttpContext;
    const signal = ctx.signal;
    await new Promise<void>((resolve) => {
      if (signal.aborted) {
        timeoutState.signalAbortedCount++;
        return resolve();
      }
      signal.addEventListener(
        "abort",
        () => {
          timeoutState.signalAbortedCount++;
          timeoutState.lastReason =
            signal.reason instanceof Error
              ? signal.reason.message
              : String(signal.reason ?? "aborted");
          resolve();
        },
        { once: true },
      );
    });
    // Le 503 est déjà rendu par `_onTimeout` → `onError` ; rien à renvoyer
    // (`onError` se garde sur `sended`).
    return;
  }

  @route("timeout-state", { path: "/timeout/state" })
  timeoutStateRoute() {
    return this.renderJson({
      signalAbortedCount: timeoutState.signalAbortedCount,
      lastReason: timeoutState.lastReason,
    });
  }

  @route("timeout-reset", { path: "/timeout/reset" })
  timeoutReset() {
    timeoutState.signalAbortedCount = 0;
    timeoutState.lastReason = "";
    return this.renderJson({ ok: true });
  }

  // ── P1.7 security hooks probes ──────────────────────────────────
  @route("hooks-state", { path: "/hooks/state" })
  hooksState() {
    return this.renderJson({
      beforeResolveCount: securityHooksState.beforeResolveCount,
      afterAuthCount: securityHooksState.afterAuthCount,
      onAuthFailureCount: securityHooksState.onAuthFailureCount,
      lastAuthFailureReason: securityHooksState.lastAuthFailureReason,
      lastHook: securityHooksState.lastHook,
    });
  }

  @route("hooks-reset", { path: "/hooks/reset" })
  hooksReset() {
    securityHooksState.beforeResolveCount = 0;
    securityHooksState.afterAuthCount = 0;
    securityHooksState.onAuthFailureCount = 0;
    securityHooksState.lastAuthFailureReason = "";
    securityHooksState.lastHook = "";
    return this.renderJson({ ok: true });
  }

  // ── Context hooks probes (onSend/onClose sous gardes zéro-listener) ────
  // L'action attache les listeners sur le CONTEXTE (per-request, détruit avec
  // lui). `onSend` fire AVANT writeHead → le header posé par le listener DOIT
  // partir dans la réponse : preuve par le fil, pas par un état interne.
  @route("hooks-context", { path: "/hooks/context" })
  hooksContext() {
    this.#requireContext().on("onSend", () => {
      contextHooksState.onSendCount++;
      this.#requireContext().response?.setHeader("x-hook-onsend", "fired");
    });
    this.#requireContext().on("onClose", () => {
      contextHooksState.onCloseCount++;
    });
    return this.renderJson({ armed: true });
  }

  @route("hooks-context-state", { path: "/hooks/context/state" })
  hooksContextState() {
    return this.renderJson({
      onSendCount: contextHooksState.onSendCount,
      onCloseCount: contextHooksState.onCloseCount,
    });
  }

  @route("hooks-context-reset", { path: "/hooks/context/reset" })
  hooksContextReset() {
    contextHooksState.onSendCount = 0;
    contextHooksState.onCloseCount = 0;
    return this.renderJson({ ok: true });
  }

  // ── P1.4 RequestContext (ALS) probes ────────────────────────────
  // Sync read of ALS state at controller execution time.
  @route("als-now", { path: "/als/now" })
  alsNow() {
    return this.renderJson({
      requestId: RequestContext.getRequestId() ?? null,
      scheme: RequestContext.get()?.scheme ?? null,
      contextRequestId: this.#requireContext().requestId,
    });
  }

  // Read ALS state AFTER an async hop (setTimeout + await).
  // Validates propagation across the event loop boundary.
  @route("als-async", { path: "/als/async" })
  async alsAsync() {
    const beforeAwait = RequestContext.getRequestId();
    await new Promise<void>((r) => setTimeout(r, 20));
    const afterAwait = RequestContext.getRequestId();
    return this.renderJson({
      beforeAwait: beforeAwait ?? null,
      afterAwait: afterAwait ?? null,
      sameAcrossAwait: beforeAwait === afterAwait,
      contextRequestId: this.#requireContext().requestId,
    });
  }
}

export default DefaultController;
