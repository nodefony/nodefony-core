import assert from "node:assert/strict";
import { Container, RequestContext } from "nodefony";
import type { Module } from "nodefony";
import type { IAuditEvent } from "../../nodefony/contracts/IAuditEvent";
import AuditService from "../../nodefony/service/auditService";
import { AuthFlow } from "../../nodefony/service/authFlow";

/**
 * Le journal d'audit ne retient aucun secret, y compris le mot de passe tapé par
 * erreur dans le champ IDENTIFIANT. Seul un compte EXISTANT y est nommé.
 */

const SENTINEL = "S3ntinelle-Mot-De-Passe";

const alice = {
  id: "1",
  identifier: "alice",
  roles: ["ROLE_USER"],
  isLocked: () => false,
  isActive: () => true,
};

const users = {
  authenticate: async () => null,
  loadUserByIdentifier: async (identifier: string) => {
    if (identifier !== "alice") throw new Error(`inconnu : ${identifier}`);
    return alice;
  },
};

type LoginContext = Parameters<AuthFlow["login"]>[0];

function setup(options: Record<string, unknown> = {}) {
  const container = new Container();
  const bootCbs: Array<() => void> = [];
  container.set("kernel", {
    container,
    once: (ev: string, cb: () => void) => {
      if (ev === "onBoot") bootCbs.push(cb);
    },
    registerStoreResolution() {},
  });
  const moduleOf = (moduleOptions: Record<string, unknown>) =>
    ({
      container,
      notificationsCenter: false,
      options: moduleOptions,
    }) as unknown as Module;
  const audit = new AuditService(moduleOf({ audit: { enabled: true } }));
  container.set("auditService", audit);
  container.set("users", users);
  const flow = new AuthFlow(moduleOf(options));
  for (const cb of bootCbs) cb();
  // Ce que reçoivent la console en direct et les webhooks : le même événement.
  const live: IAuditEvent[] = [];
  audit.subscribe((event) => live.push(event));
  return { container, audit, flow, live };
}

function fakeContext() {
  return {
    remoteAddress: "203.0.113.7",
    requestId: "req-42",
    getUserAgent: () => "vitest",
    request: { headers: { authorization: `Bearer ${SENTINEL}` } },
    user: null,
    session: null,
  } as unknown as LoginContext;
}

async function journal(audit: AuditService): Promise<IAuditEvent[]> {
  return (await audit.listPage({ limit: 100 })).items;
}

describe("Journal d'audit — aucun secret, même tapé au mauvais endroit", () => {
  it.each([
    ["mot de passe rempli lui aussi", "autre"],
    ["mot de passe laissé vide", ""],
  ])(
    "secret dans le champ identifiant (%s) → jamais écrit ni diffusé",
    async (_cas, password) => {
      const { audit, flow, live } = setup();
      await assert.rejects(() => flow.login(fakeContext(), SENTINEL, password));
      const events = await journal(audit);
      assert.equal(events.length, 1);
      assert.equal(live.length, 1);
      assert.ok(!JSON.stringify([events, live]).includes(SENTINEL));
      assert.equal(events[0]!.actor, null);
      assert.equal(events[0]!.metadata?.identityUnresolved, true);
      // L'enquête garde de quoi corréler.
      assert.equal(events[0]!.ip, "203.0.113.7");
      assert.equal(events[0]!.requestId, "req-42");
    },
  );

  it("secret dans le champ identifiant, tentatives bloquées → jamais écrit", async () => {
    const { container, audit, flow } = setup();
    container.set("loginThrottler", {
      check: () => 30,
      recordFailure() {},
      recordSuccess() {},
    });
    await assert.rejects(() => flow.login(fakeContext(), SENTINEL, "x"));
    assert.ok(!JSON.stringify(await journal(audit)).includes(SENTINEL));
  });

  it("compte existant en échec → toujours nommé, sans marque d'inconnu", async () => {
    const { audit, flow } = setup();
    await assert.rejects(() => flow.login(fakeContext(), "alice", SENTINEL));
    const events = await journal(audit);
    assert.equal(events[0]!.actor, "alice");
    assert.equal(events[0]!.metadata, undefined);
    assert.ok(!JSON.stringify(events).includes(SENTINEL));
  });

  it("annuaire en panne → l'échec est journalisé sans nom, la réponse reste un 401", async () => {
    const { container, audit, flow } = setup();
    container.set("users", {
      authenticate: async () => null,
      loadUserByIdentifier: async () => {
        throw new Error("base injoignable");
      },
    });
    await assert.rejects(() => flow.login(fakeContext(), "alice", "x"), {
      name: "AuthenticationError",
    });
    assert.equal((await journal(audit))[0]!.actor, null);
  });
});

describe("Journal d'audit absent — la connexion échoue normalement", () => {
  it("sans service d'audit : 401, aucune lecture de l'annuaire en plus", async () => {
    const { container, flow } = setup();
    container.remove("auditService");
    let reads = 0;
    container.set("users", {
      authenticate: async () => null,
      loadUserByIdentifier: async () => {
        reads++;
        return alice;
      },
    });
    await assert.rejects(() => flow.login(fakeContext(), "alice", "x"), {
      name: "AuthenticationError",
    });
    assert.equal(reads, 0);
  });
});

describe("Journal d'audit — provenance complétée depuis la requête", () => {
  it("un émetteur sans provenance (changement de rôle) reçoit l'IP et l'id de requête", async () => {
    const { audit } = setup();
    RequestContext.run({ requestId: "req-42", context: fakeContext() }, () =>
      audit.record({
        category: "authz",
        action: "user.updated",
        outcome: "success",
        actor: "admin",
        resource: "7",
        metadata: { fields: ["roles"] },
      }),
    );
    const [event] = await journal(audit);
    assert.equal(event!.ip, "203.0.113.7");
    assert.equal(event!.requestId, "req-42");
    assert.equal(event!.userAgent, "vitest");
    assert.equal(event!.flags?.hasAuthorization, true);
    assert.ok(!JSON.stringify(event).includes(SENTINEL));
  });

  it("une provenance fournie par l'émetteur n'est pas écrasée", async () => {
    const { audit } = setup();
    RequestContext.run({ requestId: "req-42", context: fakeContext() }, () =>
      audit.record({
        category: "auth",
        action: "login.failure",
        outcome: "failure",
        actor: null,
        ip: "198.51.100.9",
        requestId: "req-7",
      }),
    );
    const [event] = await journal(audit);
    assert.equal(event!.ip, "198.51.100.9");
    assert.equal(event!.requestId, "req-7");
  });
});
