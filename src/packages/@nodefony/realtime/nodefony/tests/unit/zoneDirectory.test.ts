import { describe, expect, it } from "vitest";
import type { ISecurityZone } from "@nodefony/http";
import {
  buildZoneDirectory,
  controllerZone,
  controllerZoneVerdict,
  type IZoneCandidate,
  type IZoneRouteFacts,
} from "../../src/server/zoneDirectory";

/**
 * Une socket par ZONE (ADR-0022 §11) — le registre calculé au démarrage :
 * quelle classe sert quel nom, pour quelle porte. Règle pure, sans serveur.
 */

function zone(name: string): ISecurityZone {
  return {
    name,
    security: true,
    stateless: false,
    mode: "first",
    authenticators: ["session"],
    roles: null,
  };
}

const MAISON = zone("maison");
const ADMIN = zone("admin");

function route(
  path: string,
  over: Partial<IZoneRouteFacts> = {},
): IZoneRouteFacts {
  return {
    path,
    params: false,
    bypassFirewall: false,
    guarded: false,
    ...over,
  };
}

const byPath = (path: string): ISecurityZone | null | undefined =>
  path.startsWith("/api/maison")
    ? MAISON
    : path.startsWith("/api/admin")
      ? ADMIN
      : path.startsWith("/vhost")
        ? undefined
        : null;

class Ampli {}
class Tv {}
class Net {}
class Logs {}

function candidate(
  ctor: object,
  zoneOf: ISecurityZone | null | undefined,
  names: Partial<IZoneCandidate["names"]> = {},
  overridesFactory = false,
): IZoneCandidate {
  return {
    ctor,
    label: String(Reflect.get(ctor, "name")),
    zone: zoneOf,
    names: { actions: [], channels: [], inbound: [], ...names },
    overridesFactory,
  };
}

describe("controllerZone — la zone d'un contrôleur d'après ses routes WebSocket", () => {
  it("une route sans paramètre dans une zone → cette zone", () => {
    expect(controllerZone([route("/api/maison/ampli")], byPath)).toBe(MAISON);
  });

  it("hors de toute zone → null (les contrôleurs hors zone partagent)", () => {
    expect(controllerZone([route("/api/public")], byPath)).toBeNull();
  });

  it("deux routes de la même zone → la zone", () => {
    expect(
      controllerZone([route("/api/maison/a"), route("/api/maison/b")], byPath),
    ).toBe(MAISON);
  });

  it.each([
    ["aucune route", [] as IZoneRouteFacts[]],
    ["route à paramètres", [route("/api/maison/:room", { params: true })]],
    [
      "route qui contourne le pare-feu",
      [route("/api/maison/x", { bypassFirewall: true })],
    ],
    [
      "route gardée au-delà de sa zone",
      [route("/api/maison/x", { guarded: true })],
    ],
    ["zone décidée par l'hôte", [route("/vhost/x")]],
    ["routes dans deux zones", [route("/api/maison/x"), route("/api/admin/x")]],
    [
      "une route hors zone, une en zone",
      [route("/api/public"), route("/api/maison/x")],
    ],
  ])("%s → non partagé (undefined : sa seule route)", (_label, routes) => {
    expect(controllerZone(routes, byPath)).toBeUndefined();
  });
});

describe("buildZoneDirectory — qui sert quoi, porte par porte", () => {
  const errors: string[] = [];
  const directory = buildZoneDirectory(
    [
      candidate(Ampli, MAISON, {
        channels: ["ampli:state", "shared:dup"],
        actions: ["ampli:volume"],
        inbound: ["ampli:knob", "ping"],
      }),
      candidate(Tv, MAISON, {
        channels: ["tv:state", "shared:dup", "tv:room:*"],
        actions: ["tv:power"],
      }),
      candidate(Net, MAISON, {
        channels: ["net:rate", "tv:room:vip:*"],
        inbound: ["net:note"],
      }),
      candidate(Logs, ADMIN, { channels: ["logs:stream"] }),
    ],
    (message) => errors.push(message),
  );

  it("une porte voit ce que les AUTRES contrôleurs de sa zone servent", () => {
    const view = directory.doorOf(Ampli, MAISON);
    expect(view).not.toBeNull();
    expect(view?.foreignChannels).toEqual(["tv:state", "net:rate"]);
    expect(view?.foreignActions).toEqual(["tv:power"]);
    expect(view?.foreignInbound).toEqual(["net:note"]);
    expect(view?.share.channels.get("net:rate")).toBe(Net);
  });

  it("table d'actions non déclarée dans une zone PARTAGÉE → WARNING qui nomme la classe et la ligne ; seule dans sa zone → rien", () => {
    const warnings: string[] = [];
    buildZoneDirectory(
      [
        candidate(Ampli, MAISON),
        { ...candidate(Tv, MAISON), undeclaredActionTable: true },
        { ...candidate(Logs, ADMIN), undeclaredActionTable: true },
      ],
      () => {},
      (m) => warnings.push(m),
    );
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("Tv sert des actions par realtimeActions()");
    expect(warnings[0]).toContain("-32601");
    expect(warnings[0]).toContain("static readonly serverMethods");
  });

  it("seule dans sa zone, une porte n'a AUCUNE vue (rien n'est payé)", () => {
    expect(directory.doorOf(Logs, ADMIN)).toBeNull();
  });

  it("zone constatée ≠ zone calculée → aucune vue", () => {
    expect(directory.doorOf(Ampli, ADMIN)).toBeNull();
    expect(directory.doorOf(Ampli, null)).toBeNull();
  });

  it("un nom déclaré par deux classes de la zone n'est servi par aucune autre route, et se dit", () => {
    expect(
      directory.doorOf(Net, MAISON)?.share.channels.has("shared:dup"),
    ).toBe(false);
    expect(errors.some((e) => e.includes("« shared:dup »"))).toBe(true);
    expect(errors.find((e) => e.includes("« shared:dup »"))).toContain("Ampli");
    expect(errors.find((e) => e.includes("« shared:dup »"))).toContain("Tv");
  });

  it("une entrée au nom du protocole ne se partage pas (`ping` passe sans juge)", () => {
    expect(directory.doorOf(Tv, MAISON)?.share.inbound.has("ping")).toBe(false);
  });

  it("motif : le plus spécifique gagne, quelle que soit la classe", () => {
    const share = directory.doorOf(Ampli, MAISON)?.share;
    expect(share?.patternOwner("tv:room:42")).toBe(Tv);
    expect(share?.patternOwner("tv:room:vip:1")).toBe(Net);
    expect(share?.patternOwner("radio:1")).toBeUndefined();
  });

  it("canal servi dans une zone : nommé pour expliquer un refus venu d'une autre", () => {
    expect(directory.zoneServing("logs:stream")).toBe("admin");
    expect(directory.zoneServing("inconnu")).toBeNull();
  });

  it("la zone hors zone (null) se partage aussi entre ses contrôleurs", () => {
    const open = buildZoneDirectory(
      [
        candidate(Ampli, null, { channels: ["a"] }),
        candidate(Tv, null, { channels: ["b"] }),
      ],
      () => {},
    );
    expect(open.doorOf(Ampli, null)?.foreignChannels).toEqual(["b"]);
  });

  it("une classe non partagée (zone undefined) n'apparaît nulle part", () => {
    const d = buildZoneDirectory(
      [
        candidate(Ampli, MAISON, { channels: ["a"] }),
        candidate(Tv, undefined, { channels: ["b"] }),
        candidate(Net, MAISON, { channels: ["c"] }),
      ],
      () => {},
    );
    expect(d.doorOf(Ampli, MAISON)?.foreignChannels).toEqual(["c"]);
    expect(d.doorOf(Tv, MAISON)).toBeNull();
  });

  it("une classe qui surcharge sa fabrique ne partage pas ses MOTIFS (ses noms exacts, si)", () => {
    const d = buildZoneDirectory(
      [
        candidate(Ampli, MAISON, { channels: ["a"] }),
        candidate(Tv, MAISON, { channels: ["tv:state", "tv:room:*"] }, true),
      ],
      () => {},
    );
    const share = d.doorOf(Ampli, MAISON)?.share;
    expect(share?.channels.get("tv:state")).toBe(Tv);
    expect(share?.patternOwner("tv:room:1")).toBeUndefined();
  });

  it("deux motifs de même poids à deux classes : ni l'un ni l'autre", () => {
    const d = buildZoneDirectory(
      [
        candidate(Ampli, MAISON, { channels: ["room:a:*"] }),
        candidate(Tv, MAISON, { channels: ["room:*:x"] }),
      ],
      () => {},
    );
    expect(d.doorOf(Net, MAISON)).toBeNull();
    expect(
      d.doorOf(Ampli, MAISON)?.share.patternOwner("room:a:x"),
    ).toBeUndefined();
  });
});

describe("controllerZoneVerdict — POURQUOI un contrôleur garde sa seule route (inspect)", () => {
  it.each([
    ["no-websocket-route", [] as IZoneRouteFacts[]],
    ["route-params", [route("/api/maison/:room", { params: true })]],
    ["bypass-firewall", [route("/api/maison/x", { bypassFirewall: true })]],
    ["own-guard", [route("/api/maison/x", { guarded: true })]],
    ["zone-undecided", [route("/vhost/x")]],
    ["two-zones", [route("/api/maison/x"), route("/api/admin/x")]],
  ])("%s", (reason, routes) => {
    expect(controllerZoneVerdict(routes, byPath)).toBe(reason);
  });

  it("partagé : la zone, ou null hors zone", () => {
    expect(controllerZoneVerdict([route("/api/maison/x")], byPath)).toBe(
      MAISON,
    );
    expect(controllerZoneVerdict([route("/api/public")], byPath)).toBeNull();
  });
});

describe("RealtimeZoneDirectory.describe — jusqu'où une socket atteint chaque nom", () => {
  const reachOf = (
    entries: ReturnType<ReturnType<typeof buildZoneDirectory>["describe"]>,
    kind: string,
    name: string,
  ) => entries.find((e) => e.kind === kind && e.name === name)?.routeOnly;

  const entries = buildZoneDirectory(
    [
      candidate(Ampli, MAISON, {
        channels: ["ampli:state", "shared:dup"],
        actions: ["ampli:volume"],
        inbound: ["ping"],
      }),
      candidate(Tv, MAISON, { channels: ["shared:dup", "tv:room:*"] }, true),
      {
        ...candidate(Net, undefined, { channels: ["net:rate"] }),
        excluded: "own-guard",
      },
      candidate(Logs, ADMIN, { channels: ["logs:stream"] }),
    ],
    () => {},
  ).describe();

  it("partagé dans la zone → null (toute la zone)", () => {
    expect(reachOf(entries, "canal", "ampli:state")).toBeNull();
    expect(reachOf(entries, "action", "ampli:volume")).toBeNull();
  });

  it("chaque raison de garder sa seule route est nommée", () => {
    expect(reachOf(entries, "canal", "shared:dup")).toBe("declared-twice");
    expect(reachOf(entries, "motif", "tv:room:*")).toBe("factory-override");
    expect(reachOf(entries, "entrée", "ping")).toBe("protocol-name");
    expect(reachOf(entries, "canal", "net:rate")).toBe("own-guard");
    expect(reachOf(entries, "canal", "logs:stream")).toBe("alone-in-zone");
  });

  it("chaque nom décoré de chaque contrôleur est rendu, même exclu", () => {
    expect(entries.map((e) => `${e.controller}:${e.name}`)).toEqual([
      "Ampli:ampli:state",
      "Ampli:shared:dup",
      "Ampli:ampli:volume",
      "Ampli:ping",
      "Tv:shared:dup",
      "Tv:tv:room:*",
      "Net:net:rate",
      "Logs:logs:stream",
    ]);
  });
});
