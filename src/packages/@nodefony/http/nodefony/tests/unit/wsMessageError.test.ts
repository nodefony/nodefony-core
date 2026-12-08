/// <reference types="node" />
/**
 * Une erreur sur un MESSAGE WebSocket est traitée par le contexte, jamais
 * laissée en promesse rompue (#1153).
 *
 * L'écouteur `message` de `ws` n'attend pas la promesse de `handleMessage` :
 * un rejet y devenait un `unhandledRejection`, rattrapé par le filet global
 * du CLI, qui le journalisait sans la route ni le `requestId` et retenait la
 * promesse dans une `Map` jamais vidée — un client qui fait lever l'action en
 * boucle faisait grossir la mémoire du serveur.
 *
 * Ce qui est VOULU et gardé : une erreur de l'ACTION ne ferme pas la socket ;
 * seule une erreur de routage ou de `onMessage` la ferme en 1011.
 *
 * Montage minimal : `Object.create(WebsocketContext.prototype)` + doublures.
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import { Nodefony } from "nodefony";
import WebsocketContext from "../../src/context/websocket/WebsocketContext.js";

type Loose = Record<string, unknown>;

/** L'action doublée : ce qu'elle rend, ou ce qu'elle lève. */
type Action = () => unknown;

function makeWs(action: Action, extra: Loose = {}): WebsocketContext & Loose {
  return Object.assign(
    Object.create(WebsocketContext.prototype) as WebsocketContext & Loose,
    {
      rejected: false,
      requestEnded: true,
      kernel: undefined,
      response: null,
      syslog: {},
      url: "/ws/echo",
      remoteAddress: "127.0.0.1",
      requestId: "req-1",
      serverType: "WEBSOCKET",
      resolver: {
        resolve: true,
        route: { name: "echo" },
        match: () => undefined,
        callController: action,
      },
      fireAsync: vi.fn(() => Promise.resolve([])),
      setMetaData: vi.fn(),
      logMessageContent: vi.fn(),
      log: vi.fn(),
      close: vi.fn(),
      reject: vi.fn(),
      ...extra,
    },
  );
}

/** Les lignes ERROR journalisées par le contexte doublé. */
function errorLines(context: WebsocketContext & Loose): string[] {
  const log = context.log as ReturnType<typeof vi.fn>;
  return log.mock.calls
    .filter((call) => call[1] === "ERROR")
    .map((call) => String(call[0]));
}

/** Laisse passer les microtâches PUIS le tour où Node signale les rejets. */
const settle = () => new Promise<void>((done) => setImmediate(done));

afterEach(() => {
  vi.restoreAllMocks();
});

describe("WebsocketContext.handleMessage — l'erreur de l'ACTION", () => {
  it("🔴 levée en SYNCHRONE : journalisée (route, requestId), jamais rendue, socket ouverte", async () => {
    const context = makeWs(() => {
      throw new Error("action cassée");
    });
    await expect(context.handleMessage("coucou", false)).resolves.toBe(
      undefined,
    );
    const [line, ...more] = errorLines(context);
    expect(more).toHaveLength(0);
    expect(line).toContain("action cassée");
    expect(line).toContain("echo");
    expect(line).toContain("req-1");
    expect(context.reject).not.toHaveBeenCalled();
    expect(context.close).not.toHaveBeenCalled();
  });

  it("🔴 promesse rompue de l'action : même traitement", async () => {
    const context = makeWs(() => Promise.reject(new Error("refus tardif")));
    await expect(context.handleMessage("coucou", false)).resolves.toBe(
      undefined,
    );
    expect(errorLines(context)[0]).toContain("refus tardif");
    expect(context.reject).not.toHaveBeenCalled();
  });

  it("une valeur levée qui n'est PAS une Error est nommée sans appeler son toString", async () => {
    const piege = {
      toString(): string {
        throw new Error("toString piégé");
      },
    };
    for (const value of ["texte", null, undefined, 42, Symbol("s"), piege]) {
      const context = makeWs(() => {
        // oxlint-disable-next-line typescript/only-throw-error -- cas limite éprouvé : une action peut lever autre chose qu'une Error
        throw value;
      });
      await expect(context.handleMessage("x", false)).resolves.toBe(undefined);
      const lines = errorLines(context);
      expect(lines, typeof value).toHaveLength(1);
      // Le `toString` piégé n'est jamais appelé : il lèverait ici.
      expect(lines[0]).toContain(value === piege ? "[object Object]" : "error");
    }
  });

  it("le résultat de l'action est rendu tel quel, synchrone comme asynchrone", async () => {
    const sync = makeWs(() => "rendu");
    await expect(sync.handleMessage("x", false)).resolves.toBe("rendu");
    const later = makeWs(() => Promise.resolve("plus tard"));
    await expect(later.handleMessage("x", false)).resolves.toBe("plus tard");
    expect(errorLines(sync)).toHaveLength(0);
    expect(errorLines(later)).toHaveLength(0);
  });

  it("contexte déjà nettoyé (client parti pendant l'action) : l'erreur passe par le noyau", async () => {
    const kernelLog = vi.fn();
    vi.spyOn(Nodefony, "getKernel").mockReturnValue({
      log: kernelLog,
    } as unknown as ReturnType<typeof Nodefony.getKernel>);
    const context = makeWs(
      () => Promise.reject(new Error("après la fermeture")),
      { syslog: null },
    );
    await expect(context.handleMessage("x", false)).resolves.toBe(undefined);
    expect(context.log).not.toHaveBeenCalled();
    expect(kernelLog).toHaveBeenCalledTimes(1);
    expect(String(kernelLog.mock.calls[0]?.[0])).toContain(
      "après la fermeture",
    );
  });

  it("la PILE n'est journalisée qu'en debug — un client peut faire échouer l'action en rafale", async () => {
    const fail = () => {
      throw new Error("pile ou pas");
    };
    const quiet = makeWs(fail);
    await quiet.handleMessage("x", false);
    expect(errorLines(quiet)[0]).toContain("pile ou pas");
    expect(errorLines(quiet)[0]).not.toMatch(/\n\s+at /u);

    vi.spyOn(Nodefony, "getKernel").mockReturnValue({
      debug: true,
    } as unknown as ReturnType<typeof Nodefony.getKernel>);
    const verbose = makeWs(fail);
    await verbose.handleMessage("x", false);
    expect(errorLines(verbose)[0]).toMatch(/\n\s+at /u);
  });

  it("ni contexte ni noyau : rien ne lève, rien n'est rendu", async () => {
    vi.spyOn(Nodefony, "getKernel").mockReturnValue(null);
    const context = makeWs(
      () => {
        throw new Error("personne pour l'écrire");
      },
      { syslog: null },
    );
    await expect(context.handleMessage("x", false)).resolves.toBe(undefined);
  });
});

describe("WebsocketContext.handleMessage — l'erreur de ROUTAGE", () => {
  it("🔴 `match` qui lève : fermée en 1011, journalisée, jamais rendue", async () => {
    const context = makeWs(() => "jamais appelée", {
      resolver: {
        resolve: true,
        route: { name: "echo" },
        match: () => {
          throw new Error("route introuvable");
        },
        callController: vi.fn(),
      },
    });
    await expect(context.handleMessage("x", false)).resolves.toBe(undefined);
    expect(context.reject).toHaveBeenCalledWith(1011, "Internal Error");
    expect(errorLines(context)[0]).toContain("route introuvable");
  });

  it("🔴 écouteur `onMessage` rompu : même chose, l'action n'est pas appelée", async () => {
    const action = vi.fn();
    const context = makeWs(action, {
      fireAsync: vi.fn(() => Promise.reject(new Error("onMessage"))),
    });
    await expect(context.handleMessage("x", false)).resolves.toBe(undefined);
    expect(context.reject).toHaveBeenCalledWith(1011, "Internal Error");
    expect(action).not.toHaveBeenCalled();
  });
});

describe("WebsocketContext.handleMessage — appelé comme `ws` l'appelle", () => {
  it("⭐ une rafale de messages dont l'action lève : AUCUN rejet non géré", async () => {
    // `ws` appelle l'écouteur et JETTE ce qu'il rend : c'est le seul appelant
    // réel. Le témoin compte ce que Node signale au process.
    const unhandled: unknown[] = [];
    const witness = (reason: unknown) => {
      unhandled.push(reason);
    };
    process.on("unhandledRejection", witness);
    try {
      const context = makeWs(() => Promise.reject(new Error("rafale")));
      const listener = context.handleMessage.bind(context);
      const N = 2_000;
      for (let i = 0; i < N; i++) {
        void listener("x", false);
      }
      await settle();
      await settle();
      expect(unhandled).toHaveLength(0);
      expect(errorLines(context)).toHaveLength(N);
    } finally {
      process.removeListener("unhandledRejection", witness);
    }
  });
});
