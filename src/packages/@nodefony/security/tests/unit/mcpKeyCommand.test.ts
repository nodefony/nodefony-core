import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ADMIN_WRITE_SCOPES, Cli, type IQuestion } from "nodefony";
import SecurityMcpKey from "../../nodefony/command/security-mcp-key";
import SecurityMcpToken from "../../nodefony/command/security-mcp-token";
import { scriptLine } from "../../nodefony/command/credentialCommand";

/**
 * Ce que cette suite prouve : la commande questionne quand une valeur MANQUE et
 * qu'un TERMINAL est là — jamais autrement. Un script qui attend une réponse est
 * un script bloqué, et personne ne lit sa question.
 */

const OUTILLAGE = "http://localhost:5151/nodefony/mcp";
const BOUTIQUE = "https://localhost:5152/mcp/boutique";
const FERMEE = "https://localhost:5152/mcp/fermee";

const porte = (
  resource: string,
  scopesSupported: string[],
  acceptsAccessKeys: boolean,
  onDemandScopes: string[] = [],
) => ({
  resource,
  authorizationServers: ["http://localhost:5151"],
  scopesSupported,
  acceptsAccessKeys,
  onDemandScopes,
});

interface IDecor {
  cmd: SecurityMcpKey | SecurityMcpToken;
  questions: IQuestion[];
  creations: unknown[][];
  jetons: unknown[][];
  journal: string[];
}

function decor(
  Ctor: typeof SecurityMcpKey | typeof SecurityMcpToken,
  reponses: Record<string, unknown> = {},
  portes = [
    porte(OUTILLAGE, ["admin:read", "admin:write"], true),
    porte(BOUTIQUE, ["shop:read"], true),
    porte(FERMEE, ["admin:read"], false),
  ],
  racine = process.cwd(),
  interdits: readonly string[] = ["admin:write"],
): IDecor {
  const creations: unknown[][] = [];
  const jetons: unknown[][] = [];
  const questions: IQuestion[] = [];
  const compte = {
    identifier: "admin",
    roles: ["ROLE_NODEFONY_ADMIN"],
    isActive: () => true,
  };
  // « admin:write » refusé : ce que le compte ne peut pas obtenir ne se propose pas.
  const obtainableScopes = (scopes: readonly string[]) =>
    scopes.filter((s) => !interdits.includes(s));
  const services: Record<string, unknown> = {
    users: {
      findByIdentifier: async (id: string) => (id === "admin" ? compte : null),
      listPage: async () => ({ items: [compte], limit: 50, hasNext: false }),
    },
    apiKeys: {
      isEnabled: () => true,
      obtainableScopes,
      describeCapabilities: () => ({ defaultExpiryDays: 90 }),
      createForSubject: async (...a: unknown[]) => {
        creations.push(a);
        return {
          id: "k1",
          token: "nf_CLE_EN_CLAIR",
          expiresAt: 1_900_000_000_000,
        };
      },
    },
    tokenService: {
      obtainableScopes,
      issueTokens: async (...a: unknown[]) => {
        jetons.push(a);
        return {
          access_token: "eyJ.JETON",
          expires_in: 900,
          scope: "admin:read",
        };
      },
    },
    porte: { publishedProtectedResources: () => portes },
  };
  const cmd = new Ctor(new Cli("TEST") as never);
  Object.defineProperty(cmd, "kernel", {
    value: {
      path: racine,
      environment: "development",
      modules: {
        devkit: {
          options: { mcp: { authorization: { resource: OUTILLAGE } } },
        },
        security: { options: { jwt: { keystore: { dir: "var/keys" } } } },
      },
      container: {
        get: (k: string) => services[k],
        keys: () => Object.keys(services),
      },
    },
  });
  vi.spyOn(cmd, "ask").mockImplementation((async (
    question: IQuestion,
    options?: { prompt?: boolean; fallback?: unknown },
  ) => {
    questions.push(question);
    if (!(question.key in reponses)) {
      if (options?.fallback !== undefined) return options.fallback;
      throw new Error(`question imprévue : ${question.key}`);
    }
    return reponses[question.key];
  }) as never);
  const journal: string[] = [];
  vi.spyOn(cmd, "log").mockImplementation(((m: unknown) => {
    journal.push(String(m));
  }) as never);
  return { cmd, questions, creations, jetons, journal };
}

let sortie = "";
const tty = {
  in: process.stdin.isTTY,
  out: process.stdout.isTTY,
  code: process.exitCode,
  env: process.env.NF_NO_TTY,
};
function terminal(present: boolean): void {
  process.stdin.isTTY = present;
  process.stdout.isTTY = present;
}

beforeEach(() => {
  sortie = "";
  delete process.env.NF_NO_TTY;
  terminal(false);
  process.exitCode = 0;
  vi.spyOn(process.stdout, "write").mockImplementation((chunk: unknown) => {
    sortie += String(chunk);
    return true;
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  process.stdin.isTTY = tty.in;
  process.stdout.isTTY = tty.out;
  process.exitCode = tty.code;
  if (tty.env !== undefined) process.env.NF_NO_TTY = tty.env;
});

describe("security:mcp:key — en script, jamais une question", () => {
  it("🔴 sans terminal et sans option : les défauts sûrs, aucune question", async () => {
    const d = decor(SecurityMcpKey);
    await d.cmd.generate(undefined, {});
    expect(d.questions).toEqual([]);
    expect(d.creations).toEqual([
      [
        "admin",
        "user",
        { name: "agent MCP", scopes: ["admin:read"], audience: OUTILLAGE },
        ["ROLE_NODEFONY_ADMIN"],
      ],
    ]);
    expect(sortie).toContain("export NF_MCP_TOKEN=nf_CLE_EN_CLAIR");
  });

  it("🔴 tout est fourni : aucune question, MÊME devant un terminal", async () => {
    terminal(true);
    const d = decor(SecurityMcpKey);
    await d.cmd.generate("admin", {
      name: "robot de nuit",
      scope: "shop:read",
      resource: BOUTIQUE,
      days: "30",
    });
    expect(d.questions).toEqual([]);
    expect(d.creations[0]?.[2]).toEqual({
      name: "robot de nuit",
      scopes: ["shop:read"],
      audience: BOUTIQUE,
      expiresInDays: 30,
    });
    // Une autre porte que l'outillage : jamais sa variable.
    expect(sortie).not.toContain("export NF_MCP_TOKEN");
  });

  it("🔴 --json devant un terminal : aucune question, du JSON seul", async () => {
    terminal(true);
    const d = decor(SecurityMcpKey);
    await d.cmd.generate(undefined, { json: true });
    expect(d.questions).toEqual([]);
    expect(JSON.parse(sortie)).toMatchObject({
      id: "k1",
      key: "nf_CLE_EN_CLAIR",
      resource: OUTILLAGE,
      scopes: ["admin:read"],
      agents: [],
    });
  });

  it("🔴 aucun défaut sûr : elle s'arrête en nommant l'option, sans rien émettre", async () => {
    const d = decor(SecurityMcpKey);
    await d.cmd.generate("admin", { resource: BOUTIQUE });
    expect(process.exitCode).toBe(1);
    expect(d.creations).toEqual([]);
    expect(d.journal.join()).toContain("--scope est requis");
    expect(d.journal.join()).toContain("shop:read");
  });
});

describe("security:mcp:key — en terminal, elle propose ce que l'application connaît", () => {
  const reponses = {
    identifier: "admin",
    resource: OUTILLAGE,
    scope: ["admin:read"],
    name: "robot de nuit",
    days: "30",
    write: false,
  };

  it("🔴 rien fourni : compte, porte, droits, nom, durée — puis la commande complète", async () => {
    terminal(true);
    const d = decor(SecurityMcpKey, reponses);
    await d.cmd.generate(undefined, {});
    expect(d.questions.map((q) => q.key)).toEqual([
      "identifier",
      "resource",
      "scope",
      "name",
      "days",
      "write",
    ]);
    expect(sortie).toContain(
      `npx nodefony security:mcp:key admin --name "robot de nuit" --scope admin:read --resource ${OUTILLAGE} --days 30\n`,
    );
  });

  it("🔴 seules les portes qui acceptent les clés, et les droits obtenables", async () => {
    terminal(true);
    const d = decor(SecurityMcpKey, reponses);
    await d.cmd.generate(undefined, {});
    const choix = (key: string) => {
      const q = d.questions.find((question) => question.key === key);
      return q && "choices" in q ? q.choices.map((c) => c.value) : null;
    };
    expect(choix("resource")).toEqual([OUTILLAGE, BOUTIQUE]);
    expect(choix("scope")).toEqual(["admin:read"]);
  });

  /** La question des droits, telle que posée. */
  const droits = (d: IDecor) => {
    const q = d.questions.find((question) => question.key === "scope");
    return q && "choices" in q ? q.choices : [];
  };

  for (const Ctor of [SecurityMcpKey, SecurityMcpToken]) {
    it(`🔴 ${Ctor.name} : \`admin:write\` est proposé DÉCOCHÉ sur la porte de l'outillage, et chaque droit s'explique`, async () => {
      // La porte ne publie que ce qu'elle exige TOUJOURS : `admin:write`,
      // demandé par un seul argument, n'y figure pas.
      terminal(true);
      const d = decor(
        Ctor,
        reponses,
        [
          porte(OUTILLAGE, ["admin:read"], true),
          porte(BOUTIQUE, ["shop:read"], true),
        ],
        undefined,
        [],
      );
      await d.cmd.generate(undefined, {});
      expect(
        droits(d).map((c) => [c.value, "checked" in c && c.checked]),
      ).toEqual([
        ["admin:read", true],
        ["admin:write", false],
      ]);
      for (const c of droits(d)) expect(c.hint, c.value).toBeTruthy();
      // Comment donner un vrai pouvoir d'écrire, et la voie hors liste.
      expect(sortie).toContain("nodefony create controller mcp --kind mcp");
      expect(sortie).toContain("--scope");
    });
  }

  it("🔴 une porte de l'application ne propose QUE ses droits", async () => {
    terminal(true);
    const d = decor(
      SecurityMcpKey,
      { ...reponses, resource: BOUTIQUE, scope: ["shop:read"] },
      undefined,
      undefined,
      [],
    );
    await d.cmd.generate(undefined, {});
    expect(droits(d).map((c) => c.value)).toEqual(["shop:read"]);
  });

  it("🔴 les droits d'ÉCRITURE de la porte sont proposés, expliqués, jamais cochés", async () => {
    terminal(true);
    const d = decor(
      SecurityMcpKey,
      reponses,
      [porte(OUTILLAGE, ["admin:read"], true, [...ADMIN_WRITE_SCOPES])],
      undefined,
      [],
    );
    await d.cmd.generate(undefined, {});
    const proposes = droits(d);
    expect(proposes.map((c) => c.value)).toEqual([
      "admin:read",
      "admin:write",
      ...ADMIN_WRITE_SCOPES,
    ]);
    expect(
      proposes.filter((c) => "checked" in c && c.checked).map((c) => c.value),
    ).toEqual(["admin:read"]);
    for (const scope of ADMIN_WRITE_SCOPES) {
      expect(proposes.find((c) => c.value === scope)?.hint, scope).toContain(
        "ÉCRIRE",
      );
    }
  });

  it("🔴 un droit que le compte ne peut pas obtenir est NOMMÉ, pas tu", async () => {
    terminal(true);
    const d = decor(SecurityMcpKey, reponses);
    await d.cmd.generate(undefined, {});
    expect(droits(d).map((c) => c.value)).toEqual(["admin:read"]);
    expect(sortie).toMatch(
      /« admin »[^\n]*ne peut pas obtenir[^\n]*admin:write/u,
    );
  });

  it("une seule valeur manque : une seule question à son sujet", async () => {
    terminal(true);
    const d = decor(SecurityMcpKey, reponses);
    await d.cmd.generate("admin", {
      scope: "shop:read",
      resource: BOUTIQUE,
      name: "robot",
    });
    expect(d.questions.map((q) => q.key)).toEqual(["days"]);
  });

  it("🔴 une question annulée ne laisse aucune clé orpheline au registre", async () => {
    terminal(true);
    const d = decor(SecurityMcpKey, { ...reponses, days: undefined });
    vi.spyOn(d.cmd, "ask").mockRejectedValue(new Error("annulé"));
    await expect(d.cmd.generate(undefined, {})).rejects.toThrow("annulé");
    expect(d.creations).toEqual([]);
  });
});

describe("security:mcp:key — les portes", () => {
  it("🔴 une porte qui n'accepte pas les clés est refusée avant d'émettre", async () => {
    const d = decor(SecurityMcpKey);
    await d.cmd.generate("admin", { resource: FERMEE, scope: "admin:read" });
    expect(process.exitCode).toBe(1);
    expect(d.creations).toEqual([]);
    expect(d.journal.join()).toContain("apiKeys: true");
  });

  it("🔴 aucune porte n'accepte les clés : le réglage est nommé", async () => {
    const d = decor(SecurityMcpKey, {}, [porte(FERMEE, ["admin:read"], false)]);
    await d.cmd.generate("admin", {});
    expect(process.exitCode).toBe(1);
    expect(d.journal.join()).toContain("apiKeys: true");
  });

  it("🔴 --write vers une autre porte que l'outillage est refusé", async () => {
    const d = decor(SecurityMcpKey);
    await d.cmd.generate("admin", {
      resource: BOUTIQUE,
      scope: "shop:read",
      write: true,
    });
    expect(process.exitCode).toBe(1);
    expect(d.creations).toEqual([]);
  });

  it("🔴 un --agent inconnu est refusé AVANT d'émettre", async () => {
    const d = decor(SecurityMcpKey);
    await d.cmd.generate("admin", { write: true, agent: "inconnu" });
    expect(process.exitCode).toBe(1);
    expect(d.creations).toEqual([]);
  });

  it("une durée qui n'est pas un nombre de jours est refusée", async () => {
    for (const days of ["0", "-3", "30j", ""]) {
      const d = decor(SecurityMcpKey);
      await d.cmd.generate("admin", { days });
      expect(d.creations).toEqual([]);
    }
  });
});

describe("security:mcp:token — les mêmes règles que la clé", () => {
  it("🔴 --json devant un terminal ne pose aucune question", async () => {
    terminal(true);
    const d = decor(SecurityMcpToken);
    await d.cmd.generate(undefined, { json: true });
    expect(d.questions).toEqual([]);
    expect(JSON.parse(sortie).access_token).toBe("eyJ.JETON");
  });

  it("🔴 un --agent inconnu est refusé AVANT de signer", async () => {
    const d = decor(SecurityMcpToken);
    await d.cmd.generate("admin", { write: true, agent: "inconnu" });
    expect(process.exitCode).toBe(1);
    expect(d.jetons).toEqual([]);
  });

  it("en terminal : compte, porte, droits, pose", async () => {
    terminal(true);
    const d = decor(SecurityMcpToken, {
      identifier: "admin",
      resource: OUTILLAGE,
      scope: ["admin:read"],
      write: false,
    });
    await d.cmd.generate(undefined, {});
    expect(d.questions.map((q) => q.key)).toEqual([
      "identifier",
      "resource",
      "scope",
      "write",
    ]);
    expect(sortie).toContain(
      "npx nodefony security:mcp:token admin --scope admin:read\n",
    );
  });

  it("--write garde la rotation sans questionnaire", async () => {
    terminal(true);
    const d = decor(SecurityMcpToken);
    await d.cmd.generate("admin", { write: true, agent: "none" });
    expect(d.questions).toEqual([]);
    expect(d.jetons[0]?.[1]).toEqual(["admin:read"]);
  });
});

describe("--write — jamais de secret dans un fichier du dépôt", () => {
  let racine = "";
  beforeEach(() => {
    racine = mkdtempSync(path.join(tmpdir(), "nf-mcp-secret-"));
    // 🔴 Le dossier personnel AUSSI est factice : la détection y cherche Vibe et
    // Codex, et une rotation y écrirait sur la vraie clé du développeur.
    vi.stubEnv("HOME", racine);
    vi.stubEnv("USERPROFILE", racine);
    // L'ignore global du poste (`~/.config/git/ignore`) masquerait le trou.
    vi.stubEnv("XDG_CONFIG_HOME", undefined);
    vi.stubEnv("VIBE_HOME", undefined);
    vi.stubEnv("CODEX_HOME", undefined);
    for (const d of [".claude", ".cursor", ".vscode"]) {
      mkdirSync(path.join(racine, d));
    }
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(racine, { recursive: true, force: true });
  });

  it("le décor ne voit pas le vrai dossier personnel", () => {
    expect(homedir()).toBe(racine);
  });

  for (const Ctor of [SecurityMcpKey, SecurityMcpToken]) {
    const secret = Ctor === SecurityMcpKey ? "nf_CLE_EN_CLAIR" : "eyJ.JETON";

    it(`🔴 ${Ctor.name} : Cursor et Copilot nommés — rien d'écrit, la ligne d'export`, async () => {
      const d = decor(Ctor, {}, undefined, racine);
      await d.cmd.generate("admin", {
        write: true,
        agent: "claude,cursor,copilot",
      });
      expect(existsSync(path.join(racine, ".cursor", "mcp.json"))).toBe(false);
      expect(existsSync(path.join(racine, ".vscode", "mcp.json"))).toBe(false);
      expect(
        readFileSync(path.join(racine, ".claude/settings.local.json"), "utf8"),
      ).toContain(secret);
      expect(sortie).toContain(`export NF_MCP_TOKEN=${secret}`);
    });
  }

  it("🔴 fichier du dépôt non ignoré par git : rien d'écrit ; ignoré : posé", async () => {
    execFileSync("git", ["init", "-q"], { cwd: racine });
    const cible = path.join(racine, ".claude", "settings.local.json");
    const poser = () =>
      decor(SecurityMcpKey, {}, undefined, racine).cmd.generate("admin", {
        write: true,
        agent: "claude",
      });
    await poser();
    expect(existsSync(cible)).toBe(false);
    // Le secret n'est pas perdu, et le geste est nommé.
    expect(sortie).toContain("export NF_MCP_TOKEN=nf_CLE_EN_CLAIR");
    expect(sortie).toContain(".gitignore");
    writeFileSync(
      path.join(racine, ".gitignore"),
      ".claude/settings.local.json\n",
    );
    await poser();
    expect(readFileSync(cible, "utf8")).toContain("nf_CLE_EN_CLAIR");
  }, 30_000);

  it("🔴 un foyer d'agent redirigé DANS le projet suit la même garde", async () => {
    execFileSync("git", ["init", "-q"], { cwd: racine });
    vi.stubEnv("VIBE_HOME", path.join(racine, ".vibe"));
    await decor(SecurityMcpKey, {}, undefined, racine).cmd.generate("admin", {
      write: true,
      agent: "vibe",
    });
    expect(existsSync(path.join(racine, ".vibe", ".env"))).toBe(false);
  }, 30_000);

  it("🔴 présents mais non nommés : jamais proposés", async () => {
    terminal(true);
    const d = decor(SecurityMcpKey, { agent: [] }, undefined, racine);
    await d.cmd.generate("admin", {
      name: "robot",
      scope: "admin:read",
      resource: OUTILLAGE,
      days: "30",
      write: true,
    });
    const q = d.questions.find((question) => question.key === "agent");
    const proposes = q && "choices" in q ? q.choices.map((c) => c.value) : [];
    expect(proposes).toContain("claude");
    expect(proposes).not.toContain("cursor");
    expect(proposes).not.toContain("copilot");
  });
});

describe("porte en http hors du poste — le secret y voyage en clair", () => {
  const EN_CLAIR = "http://monsite.fr/mcp";
  const portes = [porte(EN_CLAIR, [], true)];

  it.each([
    ["clé", SecurityMcpKey],
    ["jeton", SecurityMcpToken],
  ])(
    "🔴 %s : l'adresse est nommée ; en JSON, `cleartext` le dit",
    async (_, Ctor) => {
      terminal(false);
      const options = { resource: EN_CLAIR, scope: "admin:read" };
      await decor(Ctor, {}, portes).cmd.generate("admin", options);
      expect(sortie).toContain(`${EN_CLAIR} est en http`);
      sortie = "";
      await decor(Ctor, {}, portes).cmd.generate("admin", {
        ...options,
        json: true,
      });
      expect(JSON.parse(sortie).cleartext).toBe(true);
    },
  );

  it("se tait pour la porte locale", async () => {
    terminal(false);
    await decor(SecurityMcpKey).cmd.generate("admin", {});
    expect(sortie).not.toContain("est en http");
  });
});

describe("la commande complète rappelée en fin de dialogue", () => {
  it("protège ce que le shell interpréterait", () => {
    expect(
      scriptLine("x", [
        [null, "admin"],
        ["--name", 'a "b" $c'],
        ["--write", true],
        ["--days", undefined],
        ["--json", false],
      ]),
    ).toBe('npx nodefony x admin --name "a \\"b\\" \\$c" --write');
  });
});
