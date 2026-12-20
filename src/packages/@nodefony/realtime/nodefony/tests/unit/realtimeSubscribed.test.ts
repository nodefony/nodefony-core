import { describe, it, expect, afterEach, vi } from "vitest";
import "reflect-metadata";
import { RealtimeController } from "../../src/server/RealtimeController.js";
import { getRealtimeHub } from "../../src/server/RealtimeHub.js";
import {
  RealtimeChannel,
  RealtimeSubscribed,
} from "../../decorators/realtimeDecorators.js";
import type { ContextType } from "@nodefony/http";
import type { IRealtimeConnection } from "../../interfaces/IRealtimeConnection.js";
import type { IRealtimeToken } from "../../interfaces/IRealtimeToken.js";
import { createRealtimeHarness } from "../../testing/index.js";
import {
  buildFrameAuthorizer,
  DEFAULT_SYSTEM_RULES,
  type IFrameAuthorizerFirewall,
} from "../../../../security/nodefony/src/realtime/frameAuthorizer.js";

/**
 * #1359 — `@RealtimeSubscribed` : le serveur dit qu'un client est ENTRÉ sur un
 * canal. Le contrôleur est instancié par connexion : les appels se relèvent
 * dans un journal du module, partagé par toutes les connexions.
 */
const seen: { channel: string; userId: string | null; by: string }[] = [];

class BootRt extends RealtimeController {
  constructor(context: ContextType) {
    super("boot-rt", context);
  }

  @RealtimeChannel("boot:screen")
  screen(): () => void {
    return () => {};
  }

  @RealtimeChannel("boot:members", { authenticated: true })
  members(): () => void {
    return () => {};
  }

  @RealtimeChannel("boot:vip", { allow: () => false })
  vip(): () => void {
    return () => {};
  }

  @RealtimeChannel("room:*")
  room(): () => void {
    return () => {};
  }

  @RealtimeChannel("boot:broken")
  broken(): () => void {
    return () => {};
  }

  @RealtimeChannel("boot:async")
  later(): () => void {
    return () => {};
  }

  @RealtimeSubscribed("boot:screen")
  @RealtimeSubscribed("boot:members")
  @RealtimeSubscribed("boot:vip")
  onEnter(channel: string, client: IRealtimeConnection): void {
    seen.push({ channel, userId: client.userId, by: this.constructor.name });
  }

  @RealtimeSubscribed("room:*")
  onRoom(channel: string, client: IRealtimeConnection): void {
    seen.push({ channel, userId: client.userId, by: "pattern" });
  }

  @RealtimeSubscribed("boot:broken")
  onBroken(): void {
    throw new Error("écouteur cassé");
  }

  /** Écouteur d'un canal que PERSONNE ne sert : il ne doit jamais sonner. */
  @RealtimeSubscribed("boot:ghost")
  onGhost(channel: string, client: IRealtimeConnection): void {
    seen.push({ channel, userId: client.userId, by: "ghost" });
  }

  @RealtimeSubscribed("boot:async")
  async onAsync(): Promise<void> {
    await Promise.resolve();
    throw new Error("rejet asynchrone");
  }
}

/** Contrôleur SANS écouteur : le coût de l'option se mesure sur lui. */
class PlainRt extends RealtimeController {
  constructor(context: ContextType) {
    super("plain-rt", context);
  }

  @RealtimeChannel("plain:feed")
  feed(): () => void {
    return () => {};
  }
}

const token = (id: string | null): IRealtimeToken => ({
  type: id === null ? "anonymous" : "session",
  getUserIdentifier: () => id ?? "anonymous",
  isAuthenticated: () => id !== null,
  getRoles: () => (id === null ? [] : ["ROLE_USER"]),
  getScopes: () => [],
  getAttribute: () => undefined,
  getIdentity: () => ({
    type: id === null ? "anonymous" : "session",
    authenticated: id !== null,
    id,
    userIdentifier: id ?? "anonymous",
    roles: id === null ? [] : ["ROLE_USER"],
    scopes: [],
    issuer: null,
    account: id !== null,
  }),
});

const firewall: IFrameAuthorizerFirewall = {
  matchPath: () => null,
  hasRole: (roles, required) => roles.includes(required),
};
const realAuthorizer = () =>
  buildFrameAuthorizer(firewall, {
    channelResolver: getRealtimeHub(),
    systemRules: DEFAULT_SYSTEM_RULES,
  });

const connect = async (id: string | null, authorize = false) => {
  const h = createRealtimeHarness((ctx) => new BootRt(ctx), {
    identity: token(id),
    resetHub: false,
    ...(authorize ? { frameAuthorizer: realAuthorizer() } : {}),
  });
  await h.connect();
  return h;
};

describe("#1359 — @RealtimeSubscribed : un client est entré sur le canal", () => {
  afterEach(() => {
    seen.length = 0;
    getRealtimeHub().clear();
    vi.restoreAllMocks();
  });

  it("appelé une fois par client, avec le nom du canal et la connexion", async () => {
    const alice = await connect("alice");
    await alice.subscribe("boot:screen");
    expect(seen).to.deep.equal([
      { channel: "boot:screen", userId: "alice", by: "BootRt" },
    ]);

    // Second client : le canal est DÉJÀ ouvert (sa fabrique n'est plus
    // appelée) — l'écouteur, lui, l'est.
    const bob = await connect("bob");
    await bob.subscribe("boot:screen");
    expect(seen.map((s) => s.userId)).to.deep.equal(["alice", "bob"]);
    alice.dispose();
    bob.dispose();
  });

  it("un subscribe répété sur un canal déjà tenu ne le rappelle pas", async () => {
    const h = await connect("alice");
    await h.subscribe("boot:screen");
    await h.subscribe("boot:screen");
    expect(seen).to.have.length(1);
    h.dispose();
  });

  it("un motif écoute la famille et reçoit le nom réel", async () => {
    const h = await connect(null);
    await h.subscribe("room:42");
    expect(seen).to.deep.equal([
      { channel: "room:42", userId: null, by: "pattern" },
    ]);
    h.dispose();
  });

  it("jamais appelé pour un abonnement REFUSÉ par la politique du canal", async () => {
    // Refus du VERROU DES TRAMES : il tombe avant le contrôleur, si bien
    // qu'aucun écouteur, où qu'on le branche dans celui-ci, n'est atteint.
    // Ce cas garde le contrat ; les deux suivants gardent l'emplacement.
    const h = await connect(null, true);
    await h.subscribe("boot:members");
    expect(h.denials().map((d) => d.channel)).to.deep.equal(["boot:members"]);
    expect(seen).to.have.length(0);
    h.dispose();
  });

  it("jamais appelé pour un abonnement refusé par allow", async () => {
    const h = await connect("alice");
    await h.subscribe("boot:vip");
    expect(h.denials().map((d) => d.channel)).to.deep.equal(["boot:vip"]);
    expect(seen).to.have.length(0);
    h.dispose();
  });

  it("jamais appelé pour un canal inconnu, même écouté", async () => {
    const h = await connect("alice");
    await h.subscribe("boot:ghost");
    expect(h.denials().map((d) => d.channel)).to.deep.equal(["boot:ghost"]);
    expect(seen).to.have.length(0);
    h.dispose();
  });

  it("un écouteur qui lève est journalisé, l'abonnement reste ouvert", async () => {
    const log = vi.spyOn(RealtimeController.prototype, "log");
    const h = await connect("alice");
    await h.subscribe("boot:broken");
    expect(h.subscriptions()).to.deep.equal(["boot:broken"]);
    const errors = log.mock.calls.filter((c) => c[1] === "ERROR");
    expect(errors).to.have.length(1);
    expect(String(errors[0]?.[0])).to.match(/écouteur cassé/u);
    h.dispose();
  });

  it("une Promise rejetée est journalisée de même", async () => {
    const log = vi.spyOn(RealtimeController.prototype, "log");
    const h = await connect("alice");
    await h.subscribe("boot:async");
    await new Promise((r) => setImmediate(r));
    expect(h.subscriptions()).to.deep.equal(["boot:async"]);
    const errors = log.mock.calls.filter((c) => c[1] === "ERROR");
    expect(errors).to.have.length(1);
    expect(String(errors[0]?.[0])).to.match(/rejet asynchrone/u);
    h.dispose();
  });

  it("un canal sans écouteur ne paie rien : la métadonnée est lue UNE fois par classe", async () => {
    const read = vi.spyOn(Reflect, "getMetadata");
    const subscribedReads = () =>
      read.mock.calls.filter((c) => c[0] === "realtime:subscribed").length;
    for (let i = 0; i < 3; i += 1) {
      const h = createRealtimeHarness((ctx) => new PlainRt(ctx), {
        resetHub: false,
      });
      await h.connect();
      await h.subscribe("plain:feed");
      expect(h.subscriptions()).to.deep.equal(["plain:feed"]);
      h.dispose();
    }
    // Trois abonnements, une seule lecture : les suivants s'arrêtent au
    // `null` retenu pour la classe — aucune table, aucune fermeture.
    expect(subscribedReads()).to.equal(1);
  });
});
