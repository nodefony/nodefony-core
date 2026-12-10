import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { BootConfigurationError, Kernel } from "nodefony";
import { Notifier, NotificationError } from "@nodefony/notification";
import { defineSmsFreeMobileConfig } from "../nodefony/config/defineModuleConfig";
import { configJsonSchema } from "../nodefony/config/configSchema";
import SmsFreeMobileModule, {
  classifyFreeMobileStatus,
  createFreeMobileSmsChannel,
  FreeMobileSmsProvider,
  type IFreeMobileSettings,
} from "../index";

/**
 * Ce que ce banc prouve, SANS secret et sans réseau sortant : un faux serveur
 * Free rend les cinq codes de l'API, et l'on constate ce qui part (méthode,
 * adresse, corps), le verdict rendu à la file, et ce qui est journalisé —
 * jamais la clé. L'envoi réel vit à part, derrière `NF_RUN_REAL_SMS=1`
 * (`realSms.test.ts`).
 */

const USER = "12345678";
const KEY = "cle-secrete-de-banc-0123456789";
const OWNER = "+33612345678";

interface IHit {
  readonly method: string;
  readonly url: string;
  readonly contentType: string | undefined;
  readonly body: string;
}

type Respond = (hit: IHit, res: ServerResponse) => void;

interface IFakeFree {
  readonly endpoint: string;
  readonly hits: IHit[];
  close(): Promise<void>;
}

const servers: IFakeFree[] = [];

/** Un faux serveur Free sur un port libre ; `respond` décide de la réponse. */
async function fakeFree(respond: Respond): Promise<IFakeFree> {
  const hits: IHit[] = [];
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const hit: IHit = {
        method: req.method ?? "",
        url: req.url ?? "",
        contentType: req.headers["content-type"],
        body: Buffer.concat(chunks).toString("utf8"),
      };
      hits.push(hit);
      respond(hit, res);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  const fake: IFakeFree = {
    endpoint: `http://127.0.0.1:${port}/sendmsg`,
    hits,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
  servers.push(fake);
  return fake;
}

/** Répond toujours le même statut. */
const status =
  (code: number): Respond =>
  (_hit, res) => {
    res.statusCode = code;
    res.end();
  };

afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => s.close()));
});

function settings(endpoint: string, timeoutMs = 2_000): IFreeMobileSettings {
  return { user: USER, key: KEY, owner: OWNER, endpoint, timeoutMs };
}

const DELIVERY = { messageId: "m1", attempt: 0, lastAttempt: false };

/** Une file démarrée sans base, réessais immédiats (patron du module). */
function startedNotifier(): Notifier {
  let ids = 0;
  return new Notifier({
    maxQueue: 100,
    maxConcurrent: 4,
    maxRetries: 3,
    instanceId: "test",
    leaseMs: 300_000,
    sweepIntervalMs: 60_000,
    now: () => Date.now(),
    schedule: (fn) => {
      const t = setTimeout(fn, 0);
      return () => clearTimeout(t);
    },
    newMessageId: () => `m${++ids}`,
    log: () => {},
    backoff: () => 0,
  });
}

describe("sms-free-mobile — verdict d'un statut de l'API", () => {
  it.each([
    [200, "sent"],
    [400, "failed"],
    [402, "retry"],
    [403, "failed"],
    [500, "retry"],
    [503, "retry"],
    [302, "failed"],
    [404, "failed"],
  ])("%i → %s", (code, verdict) => {
    expect(classifyFreeMobileStatus(code)).toBe(verdict);
  });
});

describe("sms-free-mobile — fournisseur contre un faux serveur Free", () => {
  it("envoie identifiant, clé et texte dans le CORPS d'un POST JSON, jamais dans l'adresse", async () => {
    const free = await fakeFree(status(200));
    const provider = new FreeMobileSmsProvider(settings(free.endpoint));
    const outcome = await provider.deliver(
      { to: OWNER, text: "Déploiement terminé ✅" },
      DELIVERY,
    );
    expect(outcome).toBe("sent");
    expect(free.hits).toHaveLength(1);
    const [hit] = free.hits;
    expect(hit?.method).toBe("POST");
    expect(hit?.url).toBe("/sendmsg");
    expect(hit?.contentType).toBe("application/json");
    expect(JSON.parse(hit?.body ?? "")).toEqual({
      user: USER,
      pass: KEY,
      msg: "Déploiement terminé ✅",
    });
  });

  it.each([
    [200, "sent", null],
    [400, "failed", "ERROR"],
    [402, "retry", "WARNING"],
    [403, "failed", "ERROR"],
    [500, "retry", "WARNING"],
  ])(
    "statut %i → verdict %s, journal %s, sans jamais la clé",
    async (code, verdict, severity) => {
      const free = await fakeFree(status(code));
      const logs: [string, string][] = [];
      const provider = new FreeMobileSmsProvider(
        settings(free.endpoint),
        (message, level) => void logs.push([level, message]),
      );
      const outcome = await provider.deliver(
        { to: OWNER, text: "x" },
        DELIVERY,
      );
      expect(outcome).toBe(verdict);
      if (severity === null) {
        expect(logs).toEqual([]);
      } else {
        expect(logs).toHaveLength(1);
        expect(logs[0]?.[0]).toBe(severity);
        expect(logs[0]?.[1]).toContain(`(${code})`);
      }
      expect(JSON.stringify(logs)).not.toContain(KEY);
    },
  );

  it("le 403 nomme les deux variables à vérifier", async () => {
    const free = await fakeFree(status(403));
    const logs: string[] = [];
    const provider = new FreeMobileSmsProvider(settings(free.endpoint), (m) =>
      logs.push(m),
    );
    await provider.deliver({ to: OWNER, text: "x" }, DELIVERY);
    expect(logs[0]).toContain("NF_SMS_FREE_MOBILE_USER");
    expect(logs[0]).toContain("NF_SMS_FREE_MOBILE_KEY");
  });

  it("une API injoignable vaut un réessai, journalisé sans l'adresse ni la clé", async () => {
    const free = await fakeFree(status(200));
    const endpoint = free.endpoint;
    await free.close();
    const logs: string[] = [];
    const provider = new FreeMobileSmsProvider(settings(endpoint), (m) =>
      logs.push(m),
    );
    const outcome = await provider.deliver({ to: OWNER, text: "x" }, DELIVERY);
    expect(outcome).toBe("retry");
    expect(logs[0]).toContain("injoignable");
    expect(logs[0]).not.toContain(KEY);
    expect(logs[0]).not.toContain("127.0.0.1");
  });

  it("une API muette au-delà du délai vaut un réessai « délai dépassé »", async () => {
    // Le faux serveur ne répond jamais : seule la coupure du délai rend la main.
    const free = await fakeFree(() => {});
    const logs: string[] = [];
    const provider = new FreeMobileSmsProvider(
      settings(free.endpoint, 150),
      (m) => logs.push(m),
    );
    const outcome = await provider.deliver({ to: OWNER, text: "x" }, DELIVERY);
    expect(outcome).toBe("retry");
    expect(logs[0]).toContain("délai dépassé");
  });

  it("une redirection n'est PAS suivie : la clé ne part pas ailleurs, échec définitif", async () => {
    const elsewhere = await fakeFree(status(200));
    const free = await fakeFree((_hit, res) => {
      res.statusCode = 307;
      res.setHeader("location", elsewhere.endpoint);
      res.end();
    });
    const provider = new FreeMobileSmsProvider(settings(free.endpoint));
    const outcome = await provider.deliver({ to: OWNER, text: "x" }, DELIVERY);
    expect(outcome).toBe("failed");
    expect(elsewhere.hits).toHaveLength(0);
  });

  it("déclare la ligne de l'abonné comme destinataire fixe", () => {
    const provider = new FreeMobileSmsProvider(settings("http://127.0.0.1:9/"));
    expect(provider.fixedRecipient).toBe(OWNER);
    expect(provider.name).toBe("free-mobile");
  });
});

describe("sms-free-mobile — canal `sms` et file d'envoi", () => {
  it("refuse au dépôt un numéro autre que la ligne de l'abonné", () => {
    const channel = createFreeMobileSmsChannel(settings("http://127.0.0.1:9/"));
    let caught: unknown;
    try {
      channel.validate({ to: "+33700000000", text: "x" });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(NotificationError);
    expect((caught as NotificationError).code).toBe(
      "NOTIFICATION_SMS_RECIPIENT_REFUSED",
    );
  });

  it("de bout en bout : la file dépose, Free reçoit le texte, issue « sent »", async () => {
    const free = await fakeFree(status(200));
    const notifier = startedNotifier();
    notifier.registerChannel(
      createFreeMobileSmsChannel(settings(free.endpoint)),
    );
    notifier.start(null);
    try {
      const { settled } = await notifier.sendAndWait("sms", {
        to: OWNER,
        text: "Astreinte : la base ne répond plus",
      });
      expect(await settled).toBe("sent");
      expect(free.hits).toHaveLength(1);
      expect(JSON.parse(free.hits[0]?.body ?? "").msg).toBe(
        "Astreinte : la base ne répond plus",
      );
    } finally {
      await notifier.stop();
    }
  });

  it("402 puis 200 : la file réessaie, et le SMS part au second essai", async () => {
    let calls = 0;
    const free = await fakeFree((_hit, res) => {
      res.statusCode = ++calls === 1 ? 402 : 200;
      res.end();
    });
    const notifier = startedNotifier();
    notifier.registerChannel(
      createFreeMobileSmsChannel(settings(free.endpoint)),
    );
    notifier.start(null);
    try {
      const { settled } = await notifier.sendAndWait("sms", {
        to: OWNER,
        text: "x",
      });
      expect(await settled).toBe("sent");
      expect(free.hits).toHaveLength(2);
    } finally {
      await notifier.stop();
    }
  });
});

describe("sms-free-mobile — inscription au démarrage", () => {
  /** Le module sur un vrai noyau, journal coupé, config passée par `use()`. */
  async function bootModule(
    options: Record<string, unknown>,
    notification: unknown,
  ): Promise<{ logs: string[] }> {
    const kernel = new Kernel("development", null, { log: { active: false } });
    if (notification !== null)
      kernel.container?.set("notification", notification);
    const module = new SmsFreeMobileModule(kernel);
    module.options = options;
    const logs: string[] = [];
    module.log = ((message: unknown) => {
      logs.push(String(message));
      return undefined as never;
    }) as typeof module.log;
    await module.onKernelRegister();
    await module.onKernelBoot();
    return { logs };
  }

  it("identifiants complets : le canal `sms` Free Mobile est inscrit au service", async () => {
    const registered: string[] = [];
    await bootModule(
      { user: USER, key: KEY, owner: OWNER },
      { registerChannel: (c: { name: string }) => registered.push(c.name) },
    );
    expect(registered).toEqual(["sms"]);
  });

  it("aucun identifiant : rien d'inscrit, et le module le dit une fois", async () => {
    const registered: string[] = [];
    const { logs } = await bootModule(
      {},
      { registerChannel: (c: { name: string }) => registered.push(c.name) },
    );
    expect(registered).toEqual([]);
    expect(logs).toHaveLength(1);
    expect(logs[0]).toContain("NF_SMS_FREE_MOBILE_USER");
  });

  it("notification absente du manifeste : avertissement nommé, pas de plantage", async () => {
    const { logs } = await bootModule(
      { user: USER, key: KEY, owner: OWNER },
      null,
    );
    expect(logs).toHaveLength(1);
    expect(logs[0]).toContain("@nodefony/notification");
    expect(logs.join("")).not.toContain(KEY);
  });
});

describe("sms-free-mobile — configuration", () => {
  it("s'importe sans kernel", () => {
    expect(SmsFreeMobileModule).toBeTypeOf("function");
  });

  it("sans identifiants : valide et inerte, sur l'API de Free", () => {
    const config = defineSmsFreeMobileConfig({});
    expect(config.enabled).toBe(true);
    expect(config.user).toBeUndefined();
    expect(config.endpoint).toBe("https://smsapi.free-mobile.fr/sendmsg");
    expect(config.timeoutMs).toBe(10_000);
  });

  it("les trois identifiants ensemble : acceptés, config gelée", () => {
    const config = defineSmsFreeMobileConfig({
      user: USER,
      key: KEY,
      owner: OWNER,
    });
    expect(config.owner).toBe(OWNER);
    expect(Object.isFrozen(config)).toBe(true);
  });

  it("un jeu incomplet interrompt le démarrage en nommant les variables qui manquent", () => {
    expect(() => defineSmsFreeMobileConfig({ user: USER })).toThrow(
      BootConfigurationError,
    );
    expect(() => defineSmsFreeMobileConfig({ user: USER })).toThrow(
      /NF_SMS_FREE_MOBILE_KEY.*NF_SMS_FREE_MOBILE_OWNER.*manquent/u,
    );
    expect(() => defineSmsFreeMobileConfig({ user: USER, key: KEY })).toThrow(
      /NF_SMS_FREE_MOBILE_OWNER\) manque :/u,
    );
  });

  it("le message d'un jeu incomplet ne cite jamais la clé", () => {
    let message = "";
    try {
      defineSmsFreeMobileConfig({ key: KEY });
    } catch (error) {
      message = error instanceof Error ? error.message : "";
    }
    expect(message).toContain("NF_SMS_FREE_MOBILE_USER");
    expect(message).not.toContain(KEY);
  });

  // Free Mobile n'a que des lignes françaises : l'écriture nationale est
  // donc sans ambiguïté, et c'est celle qu'on recopie de son forfait.
  it.each([
    ["0612345678", "+33612345678"],
    ["07 12 34 56 78", "+33712345678"],
    ["06.12.34.56.78", "+33612345678"],
    ["+33 6 12 34 56 78", "+33612345678"],
    ["0033612345678", "+33612345678"],
    ["+33612345678", "+33612345678"],
  ])("ramène la ligne %s à %s", (owner, expected) => {
    expect(
      defineSmsFreeMobileConfig({ user: USER, key: KEY, owner }).owner,
    ).toBe(expected);
  });

  it.each([
    "+3361234567", // un chiffre perdu — vécu à la saisie
    "06123456789", // un chiffre de trop
    "+0612345678",
    "0112345678", // une ligne fixe : Free Mobile n'en remet pas
    "+447700900123", // E.164 valide, mais pas une ligne Free Mobile
    "06 12 34 56 7a",
  ])("refuse %s en nommant la variable et les formes attendues", (owner) => {
    expect(() =>
      defineSmsFreeMobileConfig({ user: USER, key: KEY, owner }),
    ).toThrow(/NF_SMS_FREE_MOBILE_OWNER.*0612345678 ou \+33612345678/u);
  });

  it("refuse une adresse d'API qui n'est pas HTTP(S)", () => {
    expect(() =>
      defineSmsFreeMobileConfig({ endpoint: "ftp://smsapi.example/sendmsg" }),
    ).toThrow(/endpoint/u);
  });

  // Zod retire par défaut une clé inconnue : l'application démarrerait en
  // ignorant ce qui a été écrit. Le schéma est `strictObject` pour cette raison.
  it("refuse une clé INCONNUE plutôt que de l'ignorer", () => {
    expect(() => defineSmsFreeMobileConfig({ pass: KEY })).toThrow(/pass/u);
  });

  it("publie les noms courts et marque la clé comme secrète", () => {
    const schema = JSON.stringify(configJsonSchema());
    expect(schema).toContain("NF_SMS_FREE_MOBILE_USER");
    expect(schema).toContain("NF_SMS_FREE_MOBILE_OWNER");
    const { properties } = configJsonSchema() as {
      properties: Record<string, { env?: string; secret?: boolean }>;
    };
    expect(properties.key?.env).toBe("NF_SMS_FREE_MOBILE_KEY");
    expect(properties.key?.secret).toBe(true);
  });
});
