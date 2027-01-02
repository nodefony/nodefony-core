import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Cli, Container, type IQuestion, type Module } from "nodefony";
import SecurityApiKey from "../../nodefony/command/security-api-key";
import { ApiKeyService } from "../../nodefony/service/apiKeys";
import { ApiKeyAuthenticator } from "../../nodefony/src/authenticator/ApiKeyAuthenticator";
import { MemoryTokenStore } from "../../nodefony/src/token/MemoryTokenStore";
import { UserToken } from "../../nodefony/src/token/UserToken";

/**
 * La commande contre le VRAI service de clés, le vrai registre en mémoire et le
 * vrai vérificateur de zone : ce qui est prouvé est que la clé AFFICHÉE marche,
 * pas qu'un service factice a été appelé.
 */

const PORTE_MCP = "https://localhost:5152/mcp";

const comptes = [
  { id: "u-1", identifier: "admin", roles: ["ROLE_NODEFONY_ADMIN"] },
  { id: "u-2", identifier: "ci-bot", roles: ["ROLE_USER"] },
].map((c) =>
  Object.assign(c, {
    isActive: () => true,
    isLocked: () => false,
    hasRole: (r: string) => c.roles.includes(r),
  }),
);

const annuaire = {
  findByIdentifier: async (id: string) =>
    comptes.find((c) => c.identifier === id) ?? null,
  loadUserByIdentifier: async (id: string) => {
    const compte = comptes.find((c) => c.identifier === id);
    if (!compte) throw new Error("inconnu");
    return compte;
  },
  listPage: async () => ({ items: comptes, limit: 50, hasNext: false }),
};

interface IReglages {
  reponses?: Record<string, unknown>;
  droits?: string[];
  config?: Record<string, unknown>;
  zones?: { name: string; pattern: string; authenticators: string[] }[];
}

function decor({
  reponses = {},
  droits = ["orders:read", "orders:write", "admin:read"],
  config = {},
  zones = [
    { name: "api", pattern: "^/api/v1", authenticators: ["apikey", "jwt"] },
    { name: "site", pattern: "^/", authenticators: ["session"] },
  ],
}: IReglages = {}) {
  const container = new Container();
  const store = new MemoryTokenStore();
  const demarrage: (() => void)[] = [];
  const kernel = {
    container,
    once: (evenement: string, suite: () => void) => {
      if (evenement === "onBoot") demarrage.push(suite);
    },
  };
  container.set("kernel", kernel);
  container.set("users", annuaire);
  container.set("tokenStore", store);
  container.set("firewall", { describe: () => ({ zones }) });
  container.set("apiScopeCatalog", {
    collect: () => [{ api: "x", scopes: droits }],
  });
  const keys = new ApiKeyService({
    container,
    notificationsCenter: false,
    options: { apiKeys: config },
  } as unknown as Module);
  for (const suite of demarrage) suite();
  container.set("apiKeys", keys);

  const cmd = new SecurityApiKey(new Cli("TEST") as never);
  Object.defineProperty(cmd, "kernel", { value: kernel });
  const questions: IQuestion[] = [];
  vi.spyOn(cmd, "ask").mockImplementation((async (question: IQuestion) => {
    questions.push(question);
    if (!(question.key in reponses)) {
      throw new Error(`question imprévue : ${question.key}`);
    }
    return reponses[question.key];
  }) as never);
  const journal: string[] = [];
  vi.spyOn(cmd, "log").mockImplementation(((m: unknown) => {
    journal.push(String(m));
  }) as never);
  const verificateur = new ApiKeyAuthenticator(container, {
    prefix: "nf",
    lastUsedThrottleS: 60,
  });
  return { cmd, questions, journal, store, verificateur };
}

let sortie = "";
let erreurs = "";
const avant = {
  in: process.stdin.isTTY,
  out: process.stdout.isTTY,
  code: process.exitCode,
};
function terminal(present: boolean): void {
  process.stdin.isTTY = present;
  process.stdout.isTTY = present;
}

beforeEach(() => {
  sortie = "";
  erreurs = "";
  vi.stubEnv("NF_NO_TTY", undefined);
  terminal(false);
  process.exitCode = 0;
  vi.spyOn(process.stdout, "write").mockImplementation((chunk: unknown) => {
    sortie += String(chunk);
    return true;
  });
  vi.spyOn(process.stderr, "write").mockImplementation((chunk: unknown) => {
    erreurs += String(chunk);
    return true;
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  process.stdin.isTTY = avant.in;
  process.stdout.isTTY = avant.out;
  process.exitCode = avant.code;
});

describe("security:api:key — la clé affichée", () => {
  it("🔴 ouvre une zone `apikey`, avec ses droits, et AUCUNE porte MCP", async () => {
    const d = decor();
    await d.cmd.generate("ci-bot", { scope: "orders:read", json: true });
    const { key } = JSON.parse(sortie);
    const jeton = await d.verificateur.authenticate(
      new UserToken("apikey", key),
    );
    expect(jeton.getUser().identifier).toBe("ci-bot");
    expect(jeton.getScopes()).toEqual(["orders:read"]);
    expect(await d.verificateur.verifyForResource(key, [PORTE_MCP])).toBeNull();
  });

  it("🔴 montrée une seule fois, avec la façon de l'envoyer et ce qu'elle ouvre", async () => {
    const d = decor();
    await d.cmd.generate("ci-bot", { name: "CI", scope: "orders:read" });
    expect(sortie.match(/nf_[\w-]{57}/gu)).toHaveLength(1);
    expect(sortie).toContain("Authorization: Bearer");
    expect(sortie).toContain("api (^/api/v1)");
    expect(sortie).not.toContain("site (");
  });
});

describe("security:api:key — en script, jamais une question", () => {
  it("🔴 sans compte : refus qui nomme le geste — jamais `admin` en silence", async () => {
    for (const json of [true, false]) {
      const d = decor();
      await d.cmd.generate(undefined, { json });
      expect(process.exitCode).toBe(1);
      expect(d.questions).toEqual([]);
      expect(await d.store.findBySubject("admin")).toEqual([]);
      expect(d.journal.join()).toContain("compte requis");
    }
  });

  it("🔴 --json devant un terminal : aucune question, du JSON seul", async () => {
    terminal(true);
    const d = decor();
    await d.cmd.generate("ci-bot", { json: true });
    expect(d.questions).toEqual([]);
    expect(JSON.parse(sortie)).toMatchObject({
      name: "robot",
      account: "ci-bot",
      scopes: [],
      zones: ["api"],
    });
    expect(erreurs).toBe("");
  });

  it("🔴 un droit que le compte ne peut pas obtenir : refus, aucune clé", async () => {
    const d = decor();
    await d.cmd.generate("ci-bot", { scope: "admin:read" });
    expect(process.exitCode).toBe(1);
    expect(d.journal.join()).toContain("admin:read");
    expect(await d.store.findBySubject("ci-bot")).toEqual([]);
  });

  it("une durée qui n'est pas un nombre de jours est refusée", async () => {
    for (const days of ["0", "-3", "30j", ""]) {
      const d = decor();
      await d.cmd.generate("ci-bot", { days });
      expect(process.exitCode).toBe(1);
      expect(await d.store.findBySubject("ci-bot")).toEqual([]);
    }
  });

  it("un compte inconnu est refusé, avec la commande qui le crée", async () => {
    const d = decor();
    await d.cmd.generate("fantome", {});
    expect(process.exitCode).toBe(1);
    expect(d.journal.join()).toContain("security:user:add fantome");
  });
});

describe("security:api:key — en terminal", () => {
  const reponses = {
    identifier: "ci-bot",
    scope: ["orders:read"],
    name: "robot de nuit",
    days: "30",
  };

  it("🔴 compte, droits, nom, durée — puis la commande complète", async () => {
    terminal(true);
    const d = decor({ reponses });
    await d.cmd.generate(undefined, {});
    expect(d.questions.map((q) => q.key)).toEqual([
      "identifier",
      "scope",
      "name",
      "days",
    ]);
    expect(sortie).toContain(
      'npx nodefony security:api:key ci-bot --name "robot de nuit" --scope orders:read --days 30\n',
    );
  });

  it("🔴 les droits des routes, moins ceux que le compte ne peut obtenir — nommés, rien de coché", async () => {
    terminal(true);
    const d = decor({ reponses });
    await d.cmd.generate(undefined, {});
    const q = d.questions.find((question) => question.key === "scope");
    const choix = q && "choices" in q ? q.choices : [];
    expect(choix.map((c) => c.value)).toEqual(["orders:read", "orders:write"]);
    expect(choix.some((c) => c.checked === true)).toBe(false);
    expect(sortie).toMatch(
      /« ci-bot »[^\n]*ne peut pas obtenir[^\n]*admin:read/u,
    );
  });

  it("🔴 aucun compte présélectionné : Entrée ne doit pas donner une clé d'administrateur", async () => {
    terminal(true);
    const d = decor({ reponses });
    await d.cmd.generate(undefined, {});
    expect(d.questions[0]).not.toHaveProperty("default");
  });

  it("la liste de la configuration complète celle des routes", async () => {
    terminal(true);
    const d = decor({
      reponses: { ...reponses, scope: [] },
      droits: [],
      config: { allowedScopes: ["batch:run"] },
    });
    await d.cmd.generate(undefined, {});
    const q = d.questions.find((question) => question.key === "scope");
    expect(q && "choices" in q ? q.choices.map((c) => c.value) : []).toEqual([
      "batch:run",
    ]);
  });

  it("aucun droit exigé par l'application : pas de question, et c'est dit", async () => {
    terminal(true);
    const d = decor({ reponses, droits: [] });
    await d.cmd.generate("ci-bot", {});
    expect(d.questions.map((q) => q.key)).toEqual(["name", "days"]);
    expect(sortie).toContain("Aucune route n'exige de droit");
  });
});

describe("security:api:key — aucune zone n'accepte les clés", () => {
  const zones = [{ name: "site", pattern: "^/", authenticators: ["session"] }];

  it("🔴 le dit, avec la ligne à écrire ; en JSON sur la sortie d'erreur", async () => {
    await decor({ zones }).cmd.generate("ci-bot", {});
    expect(sortie).toContain("n'ouvre rien");
    expect(sortie).toContain('authenticators: ["apikey"]');
    sortie = "";
    await decor({ zones }).cmd.generate("ci-bot", { json: true });
    expect(JSON.parse(sortie).zones).toEqual([]);
    expect(erreurs).toContain("n'ouvre rien");
  });
});
