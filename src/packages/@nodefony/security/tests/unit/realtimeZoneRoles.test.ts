import assert from "node:assert/strict";
import { describe, it } from "vitest";
import type { ISecurityZone } from "@nodefony/http";
import {
  buildFrameAuthorizer,
  DEFAULT_SYSTEM_RULES,
  type IChannelPolicyResolver,
  type IFrameAuthorizerFirewall,
} from "../../nodefony/src/realtime/frameAuthorizer";
import type {
  IChannelPolicies,
  IRealtimeToken,
} from "../../nodefony/src/realtime/realtimeContracts";

/**
 * Rôles de la ZONE d'entrée, jugés par le verrou de trames.
 *
 * La poignée de main WebSocket est dispensée des rôles de zone (« ce sont les
 * trames qui accèdent ») : c'est donc le verrou qui les applique, au même titre
 * qu'une route HTTP de la zone — à tout nom de l'application qui ne tranche
 * pas lui-même le RÔLE. Le protocole (`ping`, `unsubscribe`) et les canaux de
 * plateforme n'en relèvent pas.
 */

const ADMIN_ZONE: ISecurityZone = {
  name: "admin",
  security: true,
  stateless: false,
  mode: "first",
  authenticators: ["session"],
  roles: ["ROLE_ADMIN"],
};

/** Jeton dont on compte les lectures de rôles — la copie que paie chaque appel. */
function countingToken(
  roles: string[],
  authenticated = true,
): IRealtimeToken & { reads: number } {
  const token = {
    reads: 0,
    type: "session",
    getUserIdentifier: () => "someone",
    isAuthenticated: () => authenticated,
    getRoles: () => {
      token.reads += 1;
      return [...roles];
    },
    getScopes: () => [],
    getAttribute: () => undefined,
  };
  return token;
}

const firewall: IFrameAuthorizerFirewall = {
  matchPath: () => null,
  hasRole: (roles, required) =>
    roles.includes(required) ||
    (required === "ROLE_USER" && roles.includes("ROLE_ADMIN")),
};

const policies: Record<string, IChannelPolicies> = {
  // Action sans politique : le hub lui donne le défaut fermé (`authenticated`).
  "logs:purge": { policy: { authenticated: true }, write: null },
  "app:authed": { policy: { authenticated: true }, write: null },
  "app:userRole": { policy: { roles: ["ROLE_USER"] }, write: null },
  // Liste de rôles VIDE : ne tranche rien, ne doit pas « ouvrir » le nom.
  "app:emptyRoles": { policy: { roles: [] }, write: null },
};
const resolver: IChannelPolicyResolver = {
  resolveChannelPolicies: (channel) => policies[channel] ?? null,
};

const authorize = buildFrameAuthorizer(firewall, {
  channelResolver: resolver,
  systemRules: DEFAULT_SYSTEM_RULES,
});
const sub = (channel: string) => ({
  method: "subscribe",
  params: { channel },
});

describe("verrou de trames — rôles de la zone d'entrée", () => {
  it("canal LIBRE : la zone exige ROLE_ADMIN → un ROLE_USER est refusé, un admin passe", () => {
    assert.equal(
      authorize(sub("logs:stream"), countingToken(["ROLE_USER"]), ADMIN_ZONE),
      false,
    );
    assert.equal(
      authorize(sub("logs:stream"), countingToken(["ROLE_ADMIN"]), ADMIN_ZONE),
      true,
    );
  });

  it("action sans politique propre (défaut `authenticated`) : les rôles de zone s'ajoutent", () => {
    const call = { method: "logs:purge", id: 1, params: {} };
    assert.equal(
      authorize(call, countingToken(["ROLE_USER"]), ADMIN_ZONE),
      false,
    );
    assert.equal(
      authorize(call, countingToken(["ROLE_ADMIN"]), ADMIN_ZONE),
      true,
    );
  });

  it("politique sans clause de rôle (`authenticated`) : la zone tranche quand même le rôle", () => {
    assert.equal(
      authorize(sub("app:authed"), countingToken(["ROLE_USER"]), ADMIN_ZONE),
      false,
    );
  });

  it("attaque : `roles: []` ne vaut pas décision de rôle — la zone tranche", () => {
    const user = countingToken(["ROLE_USER"]);
    assert.equal(authorize(sub("app:emptyRoles"), user, ADMIN_ZONE), false);
    assert.equal(
      authorize(
        sub("app:emptyRoles"),
        countingToken(["ROLE_ADMIN"]),
        ADMIN_ZONE,
      ),
      true,
    );
  });

  it("politique qui TRANCHE le rôle : elle garde la main, la zone ne s'ajoute pas", () => {
    // Miroir de `@IsGranted` sur une route HTTP : la garde d'action décide.
    assert.equal(
      authorize(sub("app:userRole"), countingToken(["ROLE_USER"]), ADMIN_ZONE),
      true,
    );
  });

  it("protocole (`ping`, `unsubscribe`) : le hub ne remet pas la zone, ils passent", () => {
    // Savoir ce qui est du protocole appartient au hub (`namesApplicationAccess`) :
    // le verrou reçoit `null` pour ces trames, et n'a rien à en deviner.
    const user = countingToken(["ROLE_USER"]);
    assert.equal(authorize({ method: "ping", id: 1 }, user, null), true);
    assert.equal(
      authorize(
        { method: "unsubscribe", params: { channel: "x" } },
        user,
        null,
      ),
      true,
    );
  });

  it("entrée déclarée SANS politique (rien au registre) : la zone s'applique", () => {
    const user = countingToken(["ROLE_USER"]);
    const admin = countingToken(["ROLE_ADMIN"]);
    const note = { method: "logs:note", params: { text: "x" } };
    assert.equal(authorize(note, user, ADMIN_ZONE), false);
    assert.equal(authorize(note, admin, ADMIN_ZONE), true);
  });

  it("anonyme dans une zone à rôles : refusé sur un canal libre", () => {
    assert.equal(
      authorize(sub("logs:stream"), countingToken([], false), ADMIN_ZONE),
      false,
    );
  });

  it("sans zone (ou zone sans rôle) : rien ne change", () => {
    const user = countingToken(["ROLE_USER"]);
    assert.equal(authorize(sub("logs:stream"), user), true);
    assert.equal(authorize(sub("logs:stream"), user, null), true);
  });

  it("PERF : le verdict favorable se calcule UNE fois par jeton, jamais par trame", () => {
    const admin = countingToken(["ROLE_ADMIN"]);
    for (let i = 0; i < 1000; i++)
      assert.equal(
        authorize({ method: "logs:purge", id: i }, admin, ADMIN_ZONE),
        true,
      );
    assert.equal(admin.reads, 1);
  });

  it("un refus n'est pas retenu : le jeton refusé est rejugé (aucun faux accord)", () => {
    const user = countingToken(["ROLE_USER"]);
    assert.equal(authorize(sub("logs:stream"), user, ADMIN_ZONE), false);
    assert.equal(authorize(sub("logs:stream"), user, ADMIN_ZONE), false);
    assert.equal(user.reads, 2);
  });

  it("un accord dans une zone ne vaut pas pour une AUTRE zone", () => {
    const admin = countingToken(["ROLE_ADMIN"]);
    const rootZone: ISecurityZone = {
      ...ADMIN_ZONE,
      name: "root",
      roles: ["ROLE_ROOT"],
    };
    assert.equal(authorize(sub("logs:stream"), admin, ADMIN_ZONE), true);
    assert.equal(authorize(sub("logs:stream"), admin, rootZone), false);
  });
});

describe("verrou de trames — roleDecidedBy : le verrou dit QUI tranche le rôle (inspect realtime)", () => {
  it("règle système, clause `roles` du nom, sinon la zone", () => {
    const decide = authorize.roleDecidedBy;
    assert.ok(decide, "le verrou se décrit");
    assert.equal(decide("nodefony:syslog", false), "system");
    assert.equal(decide("app:userRole", false), "name");
    assert.equal(decide("app:emptyRoles", false), "zone");
    assert.equal(decide("app:authed", true), "zone");
    assert.equal(decide("libre:canal", false), "zone");
  });

  it("concorde avec le VERDICT : « zone » ⇔ un ROLE_USER entré par la zone admin est refusé", () => {
    for (const name of [
      "app:userRole",
      "app:emptyRoles",
      "app:authed",
      "libre:canal",
    ]) {
      const granted = authorize(
        sub(name),
        countingToken(["ROLE_USER"]),
        ADMIN_ZONE,
      );
      assert.equal(
        authorize.roleDecidedBy?.(name, false) === "zone",
        !granted,
        name,
      );
    }
  });
});
