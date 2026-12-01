/**
 * L'outil `users` : les comptes lus par le plan d'administration, sous
 * l'identité de qui parle à l'agent — la garde de rôle est celle de la
 * lecture d'administration, jamais une règle recopiée ici.
 */
import { describe, expect, it } from "vitest";
import type {
  IAdminApi,
  IAdminBrokerLike,
  IAdminRequest,
  IMcpCaller,
  IMcpToolResult,
} from "nodefony";
import { createUsersTool } from "../nodefony/mcp/mcp-tools";

/** Les requêtes reçues par le faux producteur, pour vérifier ce qui part. */
const received: IAdminRequest[] = [];

const userApi: IAdminApi = {
  adminNamespace: "user",
  adminDescriptor: () => ({ label: "Utilisateurs" }),
  adminEndpoints: () => [
    {
      path: "users",
      method: "GET",
      // Aucun `role` : la garde par défaut du plan d'administration
      // (`ROLE_NODEFONY_ADMIN`) s'applique, comme pour le vrai producteur.
      handler: (request) => {
        received.push(request);
        return { items: [{ identifier: "admin", roles: ["ROLE_ADMIN"] }] };
      },
    },
  ],
};
const broker: IAdminBrokerLike = { list: () => [userApi] };

const anonymous: IMcpCaller = { authenticated: false, scopes: [], roles: [] };
const admin: IMcpCaller = {
  authenticated: true,
  scopes: [],
  roles: ["ROLE_NODEFONY_ADMIN"],
  subject: "admin",
};
const plainUser: IMcpCaller = {
  authenticated: true,
  scopes: [],
  roles: ["ROLE_USER"],
  subject: "user",
};

const text = (result: IMcpToolResult) =>
  result.content.map((part) => ("text" in part ? part.text : "")).join("");

describe("outil users", () => {
  const tool = createUsersTool(() => broker);

  it("un administrateur reçoit les comptes", async () => {
    const result = await tool.handler({ limit: 5 }, admin);
    expect(result.isError).not.toBe(true);
    expect(text(result)).toContain('"identifier":"admin"');
    expect(received.at(-1)?.query).toEqual({ limit: "5" });
  });

  it("un anonyme et un utilisateur ordinaire reçoivent le refus du plan d'administration", async () => {
    for (const caller of [anonymous, plainUser]) {
      const result = await tool.handler({}, caller);
      expect(result.isError).toBe(true);
      expect(text(result)).not.toContain('"identifier"');
    }
  });

  it("le module utilisateur absent : la lecture le dit, l'outil ne plante pas", async () => {
    const result = await createUsersTool(() => undefined).handler({}, admin);
    expect(result.isError).toBe(true);
    expect(text(result)).toContain("« user »");
  });

  it("borne la taille de la liste rendue au modèle", async () => {
    await tool.handler({ limit: 10_000, q: "  adm " }, admin);
    expect(received.at(-1)?.query).toEqual({ limit: "50", q: "adm" });
  });
});
