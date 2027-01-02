/// <reference types="node" />
import { describe, expect, it } from "vitest";
import {
  ADMIN_DEFAULT_ROLE,
  ADMIN_SCOPE_READ,
  ADMIN_SCOPE_USERS_WRITE,
  ADMIN_SCOPE_WEBHOOKS_WRITE,
  ADMIN_SCOPE_WRITE,
  ADMIN_WRITE_SCOPES,
  adminWriterFromMcp,
  buildProtectedResourceMetadata,
  callAdminEndpoint,
  mergeProtectedResources,
  collectProtectedResources,
  refusedAdminScopes,
  rolesFromScopes,
} from "../index";
import type { IAdminApi, IAdminRequest, IMcpCaller } from "../index";

/**
 * Les droits d'ÉCRITURE de l'administration : un par domaine, chacun n'ouvrant
 * que le sien. Ce que la suite garde : aucun ne donne de RÔLE, seul un
 * administrateur les obtient, aucun n'est publié.
 */

const bearer = (
  scopes: readonly string[],
  over: Partial<IMcpCaller> = {},
): IMcpCaller => ({
  authenticated: true,
  subject: "alice",
  scopes,
  roles: [],
  ...over,
});

describe("les droits d'écriture de l'administration", () => {
  it("🔴 aucun ne donne un rôle : il ouvrirait tout le plan", () => {
    for (const scope of ADMIN_WRITE_SCOPES) {
      expect(rolesFromScopes([scope]), scope).toEqual([]);
    }
  });

  it("🔴 un compte ordinaire n'en obtient aucun ; un administrateur, tous", () => {
    expect(refusedAdminScopes(ADMIN_WRITE_SCOPES, ["ROLE_USER"])).toEqual([
      ...ADMIN_WRITE_SCOPES,
    ]);
    expect(
      refusedAdminScopes(ADMIN_WRITE_SCOPES, [ADMIN_DEFAULT_ROLE]),
    ).toEqual([]);
  });

  it("un scope `admin:…` propre à l'application reste le sien", () => {
    expect(refusedAdminScopes(["admin:reports"], ["ROLE_USER"])).toEqual([]);
  });
});

describe("adminWriterFromMcp — le rôle n'est prêté que pour CE droit", () => {
  const scope = ADMIN_SCOPE_USERS_WRITE;

  it("le porteur du droit agit, et la trace le nomme", () => {
    expect(adminWriterFromMcp(bearer([scope]), scope)).toMatchObject({
      roles: [ADMIN_DEFAULT_ROLE],
      user: { id: "alice", identifier: "alice" },
    });
  });

  it.each([
    ["un autre droit d'écriture", bearer([ADMIN_SCOPE_WEBHOOKS_WRITE])],
    [
      "une clé d'AVANT, lecture et « admin:write »",
      bearer([ADMIN_SCOPE_READ, ADMIN_SCOPE_WRITE], {
        roles: [ADMIN_DEFAULT_ROLE],
      }),
    ],
    [
      "l'opérateur d'une porte non protégée",
      bearer([], { authenticated: false, roles: [ADMIN_DEFAULT_ROLE] }),
    ],
    [
      "un anonyme qui porterait le scope",
      bearer([scope], { authenticated: false }),
    ],
    ["un porteur sans identité", bearer([scope], { subject: undefined })],
  ])("🔴 %s : aucun rôle", (_, caller) => {
    expect(adminWriterFromMcp(caller, scope).roles).toEqual([]);
  });
});

describe("callAdminEndpoint — une écriture", () => {
  const seen: IAdminRequest[] = [];
  const api = (handler: (request: IAdminRequest) => unknown): IAdminApi => ({
    adminNamespace: "banc",
    adminDescriptor: () => ({ label: "Banc" }),
    adminEndpoints: () => [
      { path: "chose/{id}", method: "PATCH", summary: "modifie", handler },
    ],
  });
  const run = (
    handler: (request: IAdminRequest) => unknown,
    caller = adminWriterFromMcp(
      bearer([ADMIN_SCOPE_USERS_WRITE]),
      ADMIN_SCOPE_USERS_WRITE,
    ),
  ) =>
    callAdminEndpoint(
      { list: () => [api(handler)] },
      {
        namespace: "banc",
        path: "chose/{id}",
        method: "PATCH",
        params: { id: "7" },
        body: { enabled: false },
        label: "chose 7",
      },
      caller,
    );

  it("le corps composé atteint le producteur", async () => {
    await run((request) => {
      seen.push(request);
      return { ok: true };
    });
    expect(seen[0]?.body).toEqual({ enabled: false });
    expect(seen[0]?.params).toEqual({ id: "7" });
  });

  it("🔴 sans rôle, le producteur n'est jamais appelé", async () => {
    let ran = false;
    const result = await run(
      () => {
        ran = true;
      },
      adminWriterFromMcp(bearer([]), ADMIN_SCOPE_USERS_WRITE),
    );
    expect(result.ok).toBe(false);
    expect(ran).toBe(false);
  });

  it("un refus du producteur se dit « refusé », une cible absente « introuvable »", async () => {
    const refused = await run(() => ({
      status: 409,
      body: { error: "cannot disable your own account" },
    }));
    expect(refused.ok ? "" : refused.message).toContain("refusé (409)");
    const missing = await run(() => ({ status: 404, body: {} }));
    expect(missing.ok ? "" : missing.message).toContain("introuvable (404)");
  });
});

describe("onDemandScopes — connus de l'application, jamais publiés", () => {
  const RESOURCE = "https://app.example/nodefony/mcp";
  const entry = (onDemandScopes: readonly string[]) => ({
    resource: RESOURCE,
    authorizationServers: ["https://app.example"],
    scopesSupported: [ADMIN_SCOPE_READ],
    onDemandScopes,
  });

  it("🔴 le document RFC 9728 ne les porte pas", () => {
    const document = JSON.stringify(
      buildProtectedResourceMetadata(entry([ADMIN_SCOPE_USERS_WRITE])),
    );
    expect(document).toContain(ADMIN_SCOPE_READ);
    expect(document).not.toContain(ADMIN_SCOPE_USERS_WRITE);
    expect(document).not.toContain("onDemand");
  });

  it("deux portes sur la même ressource : leurs droits s'ajoutent", () => {
    const [merged] = mergeProtectedResources([
      entry([ADMIN_SCOPE_USERS_WRITE]),
      entry([ADMIN_SCOPE_WEBHOOKS_WRITE]),
    ]);
    expect([...(merged?.onDemandScopes ?? [])].sort()).toEqual([
      ADMIN_SCOPE_USERS_WRITE,
      ADMIN_SCOPE_WEBHOOKS_WRITE,
    ]);
  });

  it("une forme fausse écarte la déclaration, sans rien inventer", () => {
    const service = {
      publishedProtectedResources: () => [
        { ...entry([]), onDemandScopes: "admin:users:write" },
      ],
    };
    expect(
      collectProtectedResources({ keys: () => ["s"], get: () => service }),
    ).toEqual([]);
  });
});
