import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import { afterEach, describe, expect, it, vi } from "vitest";
import { NodefonySocket } from "../client/realtime/NodefonySocket";
import { CBOR_FRAME_CODEC } from "../realtime/codec/frameCodec";

afterEach(() => {
  // `shared()` garde ses sockets dans un registre global : un cas n'hérite pas du précédent.
  const g = globalThis as { __nfRealtime__?: Map<string, NodefonySocket> };
  for (const client of g.__nfRealtime__?.values() ?? []) client.disconnect();
  delete g.__nfRealtime__;
});

/**
 * `NodefonySocketOptions.headers` : sous Node, la poignée de main porte les
 * en-têtes demandés (une session par cookie), et la sonde d'échec aussi ; un
 * `WebSocket` qui n'en prend pas (navigateur) fait échouer l'ouverture en le
 * disant. Le serveur est un `node:http` nu qui REFUSE tout en 401 : on lit ce
 * qu'il a reçu, sans dépendre d'un serveur temps réel.
 */
describe("NodefonySocket — en-têtes de la poignée de main", () => {
  let server: Server | null = null;

  afterEach(() => {
    vi.unstubAllGlobals();
    server?.close();
    server = null;
  });

  /** Un serveur qui retient les en-têtes reçus, poignée de main et sonde. */
  async function refusingServer(): Promise<{
    url: string;
    upgrades: IncomingHttpHeaders[];
    probes: IncomingHttpHeaders[];
  }> {
    const upgrades: IncomingHttpHeaders[] = [];
    const probes: IncomingHttpHeaders[] = [];
    const s = createServer((req, res) => {
      probes.push(req.headers);
      res.writeHead(401).end();
    });
    s.on("upgrade", (req, socket) => {
      // La socket d'un `upgrade` n'a AUCUN écouteur `error` (Node retire le
      // sien au passage) : quand le client coupe en RST (macOS, Windows), le
      // `ECONNRESET` qui en sort devient une exception non rattrapée.
      socket.on("error", () => {});
      upgrades.push(req.headers);
      socket.end("HTTP/1.1 401 Unauthorized\r\nContent-Length: 0\r\n\r\n");
    });
    await new Promise<void>((resolve) => s.listen(0, "127.0.0.1", resolve));
    server = s;
    const address = s.address();
    if (address === null || typeof address === "string")
      throw new Error("adresse d'écoute introuvable");
    return {
      url: `http://127.0.0.1:${address.port}/realtime`,
      upgrades,
      probes,
    };
  }

  it("🔴 sous Node, le cookie part avec la poignée de main ET avec la sonde ; le refus est définitif", async () => {
    const { url, upgrades, probes } = await refusingServer();
    const socket = new NodefonySocket({
      url,
      headers: { cookie: "nodefony-session=abc" },
      autoReconnect: false,
      banner: false,
    });
    await expect(socket.connect()).rejects.toThrow(/avant ouverture/u);
    await vi.waitFor(() => expect(socket.state).toBe("error"));
    // Chaque tentative d'ouverture porte le cookie, et la sonde aussi.
    expect(upgrades.length).toBeGreaterThan(0);
    expect(new Set(upgrades.map((h) => h.cookie))).toEqual(
      new Set(["nodefony-session=abc"]),
    );
    expect(probes.map((h) => h.cookie)).toEqual(["nodefony-session=abc"]);
  });

  it("sans `headers`, la poignée de main part sans cookie (le comportement d'avant)", async () => {
    const { url, upgrades } = await refusingServer();
    const socket = new NodefonySocket({
      url,
      autoReconnect: false,
      banner: false,
      probe: false,
    });
    await expect(socket.connect()).rejects.toThrow();
    expect(upgrades.length).toBeGreaterThan(0);
    expect(upgrades.every((h) => h.cookie === undefined)).toBe(true);
  });

  it("🔴 un WebSocket qui refuse les en-têtes (navigateur) : l'ouverture échoue en le disant, sans retenter", async () => {
    /** Le constructeur d'un navigateur : un objet en second argument est un sous-protocole invalide. */
    class BrowserLikeWebSocket {
      constructor(_url: string, protocols?: unknown) {
        if (typeof protocols === "object" && !Array.isArray(protocols))
          throw new SyntaxError("invalid subprotocol");
      }
    }
    vi.stubGlobal("WebSocket", BrowserLikeWebSocket);
    const socket = new NodefonySocket({
      url: "http://127.0.0.1:1/realtime",
      headers: { cookie: "x=1" },
      autoReconnect: true,
      banner: false,
    });
    await expect(socket.connect()).rejects.toThrow(/hors navigateur/u);
    expect(socket.state).toBe("error");
  });

  it("🔴 #1196 — le jeton part en `Authorization` avec la poignée de main ET la sonde, jamais dans l'adresse", async () => {
    const upgradeUrls: string[] = [];
    const { url, upgrades, probes } = await refusingServer();
    server?.on("upgrade", (req) => upgradeUrls.push(req.url ?? ""));
    const socket = new NodefonySocket({
      url,
      token: "jeton-de-test",
      autoReconnect: false,
      banner: false,
    });
    await expect(socket.connect()).rejects.toThrow(/avant ouverture/u);
    await vi.waitFor(() => expect(socket.state).toBe("error"));
    expect(upgrades.length).toBeGreaterThan(0);
    expect(new Set(upgrades.map((h) => h.authorization))).toEqual(
      new Set(["Bearer jeton-de-test"]),
    );
    expect(probes.map((h) => h.authorization)).toEqual([
      "Bearer jeton-de-test",
    ]);
    expect(new Set(upgradeUrls)).toEqual(new Set(["/realtime"]));
  });

  it("🔴 #1196 — la fabrique de transport reçoit le jeton en en-tête, et une adresse sans jeton", () => {
    const calls: {
      url: string;
      headers: Readonly<Record<string, string>> | undefined;
    }[] = [];
    const socket = new NodefonySocket(
      {
        url: "wss://127.0.0.1:1/realtime",
        token: "t",
        headers: { cookie: "x=1" },
        autoReconnect: false,
        banner: false,
      },
      (u, _protocols, headers) => {
        calls.push({ url: u, headers });
        throw new Error("transport non ouvert");
      },
    );
    void socket.connect().catch(() => undefined);
    expect(calls).toEqual([
      {
        url: "wss://127.0.0.1:1/realtime",
        headers: { cookie: "x=1", authorization: "Bearer t" },
      },
    ]);
  });

  it("🔴 #1196 — dans un navigateur, `token` est refusé en le disant : c'est le cookie qui authentifie", async () => {
    class BrowserLikeWebSocket {
      constructor(_url: string, protocols?: unknown) {
        if (typeof protocols === "object" && !Array.isArray(protocols))
          throw new SyntaxError("invalid subprotocol");
      }
    }
    vi.stubGlobal("WebSocket", BrowserLikeWebSocket);
    const socket = new NodefonySocket({
      url: "http://127.0.0.1:1/realtime",
      token: "t",
      banner: false,
    });
    await expect(socket.connect()).rejects.toThrow(/cookie de session/u);
    expect(socket.state).toBe("error");
  });

  /** Une fabrique qui retient les en-têtes reçus et n'ouvre rien. */
  function recordingFactory(
    seen: (Readonly<Record<string, string>> | undefined)[],
  ) {
    return (
      _url: string,
      _protocols?: readonly string[],
      headers?: Readonly<Record<string, string>>,
    ): never => {
      seen.push(headers);
      throw new Error("transport non ouvert");
    };
  }

  it("🔴 le jeton REMPLACE un `Authorization` de `headers`, quelle que soit sa casse", () => {
    const seen: (Readonly<Record<string, string>> | undefined)[] = [];
    const socket = new NodefonySocket(
      {
        url: "wss://127.0.0.1:1/realtime",
        token: "t",
        headers: { Authorization: "Basic abc", cookie: "x=1" },
        banner: false,
      },
      recordingFactory(seen),
    );
    void socket.connect().catch(() => undefined);
    expect(seen).toEqual([{ cookie: "x=1", authorization: "Bearer t" }]);
  });

  it("🔴 le jeton est relu à CHAQUE tentative : la reconnexion présente le jeton du moment", async () => {
    const { url, upgrades } = await refusingServer();
    const options: {
      url: string;
      token: string;
      probe: false;
      reconnectDelay: number;
      banner: false;
    } = {
      url,
      token: "jeton-1",
      probe: false,
      reconnectDelay: 100,
      banner: false,
    };
    const socket = new NodefonySocket(options);
    try {
      await expect(socket.connect()).rejects.toThrow(/avant ouverture/u);
      // L'application renouvelle son jeton entre deux tentatives.
      options.token = "jeton-2";
      // undici peut doubler la poignée de main d'UNE tentative : on attend le
      // jeton de la SECONDE tentative, puis l'ordre de ce qui est arrivé.
      const seen = () => upgrades.map((h) => h.authorization);
      await vi.waitFor(() => expect(seen()).toContain("Bearer jeton-2"), {
        timeout: 5000,
      });
      expect(seen()[0]).toBe("Bearer jeton-1");
      expect(seen().indexOf("Bearer jeton-2")).toBeGreaterThan(
        seen().lastIndexOf("Bearer jeton-1"),
      );
    } finally {
      socket.disconnect();
    }
  });

  it("🔴 une sonde fournie reçoit le jeton ET les en-têtes de la tentative sondée", async () => {
    const { url } = await refusingServer();
    const probed: unknown[][] = [];
    const socket = new NodefonySocket({
      url,
      token: "t",
      headers: { cookie: "x=1" },
      autoReconnect: false,
      banner: false,
      probe: (...args) => {
        probed.push(args);
        return Promise.resolve(401);
      },
    });
    await expect(socket.connect()).rejects.toThrow(/avant ouverture/u);
    await vi.waitFor(() => expect(socket.state).toBe("error"));
    expect(probed).toEqual([
      [
        url.replace(/^http:/u, "http:"),
        "t",
        { cookie: "x=1", authorization: "Bearer t" },
      ],
    ]);
  });

  it("🔴 un jeton qui ne tient pas dans un en-tête est refusé SANS être cité", async () => {
    const socket = new NodefonySocket(
      {
        url: "wss://127.0.0.1:1/realtime",
        token: "SECRET\nx",
        banner: false,
      },
      recordingFactory([]),
    );
    const failure = await socket.connect().then(
      () => null,
      (e: unknown) => e,
    );
    expect(String(failure)).toMatch(/jeton temps réel illisible/u);
    expect(String(failure)).not.toContain("SECRET");
    expect(socket.state).toBe("error");
  });

  it("🔴 `shared()` : une identité par adresse — un AUTRE jeton lève, le même ou aucun rend la socket", () => {
    const url = "wss://127.0.0.1:1/realtime";
    const a = NodefonySocket.shared({ url, token: "A", banner: false });
    expect(NodefonySocket.shared({ url, token: "A" })).toBe(a);
    expect(NodefonySocket.shared({ url })).toBe(a);
    expect(() => NodefonySocket.shared({ url, token: "B" })).toThrow(
      /autre identité/u,
    );
    expect(() =>
      NodefonySocket.shared({ url, headers: { cookie: "autre=1" } }),
    ).toThrow(/autre identité/u);
  });
});

/**
 * React Native (#1195) : un `window` global SANS `location`, un `URL` réduit, et
 * un `WebSocket` qui prend ses en-têtes en TROISIÈME argument — un objet en
 * second y est lu comme « aucun sous-protocole », sans lever. Les décors
 * reprennent les sources de React Native (`Libraries/WebSocket/WebSocket.js`,
 * `Libraries/Blob/URL.js`, `Libraries/Core/setUpNavigator.js`).
 */
describe("NodefonySocket — hors navigateur, sous React Native (#1195)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  /** Le `URL` de React Native : `protocol` sans setter, aucune levée sur une adresse relative. */
  class ReactNativeUrl {
    constructor(private readonly raw: string) {}
    get protocol(): string {
      return (
        /^([a-zA-Z][a-zA-Z\d+\-.]*):/u.exec(this.raw)?.[1]?.concat(":") ?? ""
      );
    }
    get href(): string {
      return this.raw;
    }
    // Les deux regex de React Native, recopiées : `http(s)` seulement, premier `@`.
    get username(): string {
      return /^https?:\/\/([^:@]+)(?::[^@]*)?@/u.exec(this.raw)?.[1] ?? "";
    }
    get password(): string {
      return /https?:\/\/.*:(.*)@/u.exec(this.raw)?.[1] ?? "";
    }
    toString(): string {
      return this.raw;
    }
  }

  /** Le `WebSocket` de React Native : il retient ce qu'il reçoit. */
  function reactNativeWebSocket(): {
    created: { url: string; protocols: unknown; options: unknown }[];
  } {
    const created: { url: string; protocols: unknown; options: unknown }[] = [];
    class ReactNativeWebSocket {
      binaryType = "blob";
      readyState = 0;
      constructor(url: string, protocols?: unknown, options?: unknown) {
        created.push({ url, protocols, options });
      }
      addEventListener(): void {}
      close(): void {}
    }
    vi.stubGlobal("WebSocket", ReactNativeWebSocket);
    return { created };
  }

  it("🔴 un `window` sans `location` : la socket se construit et s'ouvre sur une adresse absolue", () => {
    vi.stubGlobal("window", {});
    vi.stubGlobal("navigator", { product: "ReactNative" });
    const { created } = reactNativeWebSocket();
    const socket = NodefonySocket.shared({
      url: "https://127.0.0.1:5152/realtime",
      banner: false,
      autoReconnect: false,
      probe: false,
    });
    void socket.connect().catch(() => undefined);
    expect(created.map((c) => c.url)).toEqual([
      "wss://127.0.0.1:5152/realtime",
    ]);
    socket.disconnect();
  });

  it("🔴 sans page, une adresse RELATIVE : `shared()` ne plante pas (rendu serveur), l'ouverture est refusée en demandant une adresse absolue", async () => {
    vi.stubGlobal("window", {});
    const socket = NodefonySocket.shared({ url: "/realtime", banner: false });
    await expect(socket.connect()).rejects.toThrow(/adresse absolue/u);
    expect(socket.state).toBe("error");
  });

  /** Ouvre une socket sous le `URL` de React Native, et rend l'adresse reçue par le transport — ou l'erreur. */
  async function openUnderReactNativeUrl(url: string): Promise<string | Error> {
    vi.stubGlobal("window", {});
    vi.stubGlobal("navigator", { product: "ReactNative" });
    const { created } = reactNativeWebSocket();
    const NativeUrl = globalThis.URL;
    vi.stubGlobal("URL", ReactNativeUrl);
    const socket = new NodefonySocket({
      url,
      banner: false,
      autoReconnect: false,
      probe: false,
    });
    let opening: Promise<Error | null>;
    try {
      // L'adresse se résout DANS l'appel, sous le `URL` réduit.
      opening = socket.connect().then(
        () => null,
        (e: unknown) => (e instanceof Error ? e : new Error(String(e))),
      );
    } finally {
      vi.stubGlobal("URL", NativeUrl);
    }
    socket.disconnect();
    // Transport créé : l'adresse est rendue (le faux `WebSocket` n'ouvre jamais,
    // `connect()` resterait pendante). Sinon le refus, déjà rendu dans l'appel.
    const reached = created[0]?.url;
    if (reached !== undefined) return reached;
    return (await opening) ?? new Error("aucune ouverture");
  }

  it("🔴 `URL` de React Native : un `@` dans la requête ou le chemin n'est PAS un identifiant", async () => {
    expect(
      await openUnderReactNativeUrl(
        "https://api.example.test/realtime?email=a@b.fr",
      ),
    ).toBe("wss://api.example.test/realtime?email=a@b.fr");
    expect(
      await openUnderReactNativeUrl("https://api.example.test/rooms/@moi"),
    ).toBe("wss://api.example.test/rooms/@moi");
  });

  it("🔴 `URL` de React Native : des identifiants sur `wss:` sont refusés, un schéma en majuscules est lu", async () => {
    const refused = await openUnderReactNativeUrl(
      "wss://u:p@api.example.test/realtime",
    );
    expect(String(refused)).toMatch(/identifiants refusés/u);
    expect(
      await openUnderReactNativeUrl("HTTPS://api.example.test/realtime"),
    ).toBe("wss://api.example.test/realtime");
  });

  it("🔴 le jeton part en TROISIÈME argument, sous-protocoles intacts, adresse sans jeton — `URL` réduit compris", () => {
    vi.stubGlobal("window", {});
    vi.stubGlobal("navigator", { product: "ReactNative" });
    const { created } = reactNativeWebSocket();
    const NativeUrl = globalThis.URL;
    vi.stubGlobal("URL", ReactNativeUrl);
    let socket: NodefonySocket | null = null;
    try {
      socket = new NodefonySocket({
        url: "https://api.example.test/realtime",
        token: "t",
        codec: CBOR_FRAME_CODEC,
        banner: false,
        autoReconnect: false,
        probe: false,
      });
      void socket.connect().catch(() => undefined);
    } finally {
      vi.stubGlobal("URL", NativeUrl);
    }
    expect(created).toHaveLength(1);
    expect(created[0]?.url).toBe("wss://api.example.test/realtime");
    expect(created[0]?.protocols).toEqual([
      CBOR_FRAME_CODEC.protocol,
      "nodefony.jsonrpc.v1",
    ]);
    expect(created[0]?.options).toEqual({
      headers: { authorization: "Bearer t" },
    });
    socket?.disconnect();
  });
});
