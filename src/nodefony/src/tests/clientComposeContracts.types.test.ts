import { describe, it } from "vitest";
import { NodefonySocket } from "../client/realtime/NodefonySocket";
import type {
  ContractClientListen,
  IRealtimeContract,
} from "../realtime/RealtimeEventMap";
import * as react from "../client/react/index";

/**
 * Composition des contrats (#1299) — une socket joint les contrôleurs de sa zone,
 * la page compose leurs contrats par intersection (`TvContract & AmpliContract`).
 * Compilation seule : chaque `@ts-expect-error`
 * est une promesse que le typecheck tient (une directive inutilisée le fait échouer).
 *
 * `on`, `emit`, `request` et `get` restent des portes PERMISSIVES (un nom hors
 * contrat passe, sa charge est `unknown`) : ce qui se prouve ici, c'est que
 * chaque nom DÉCLARÉ garde sa forme, et que les gardes strictes (hooks, types
 * nommés) refusent un nom qu'aucun contrat ne déclare.
 */
interface TvContract extends IRealtimeContract {
  serverToClient: { "tv:state": { on: boolean } };
  serverMethods: { "tv:info": { in: { id: string }; out: { name: string } } };
  serverRoutes: { "GET /api/tv/channels": { result: { list: string[] } } };
}
interface AmpliContract extends IRealtimeContract {
  serverToClient: {
    "ampli:state": { volume: number };
    [k: `ampli:zone:${string}`]: { db: number };
  };
  clientToServer: { "ampli:knob": { delta: number } };
}
interface NetContract extends IRealtimeContract {
  serverMethods: {
    "net:rate": { in: Record<string, never>; out: { bps: number } };
  };
}

export function _typeOnlyComposed(): void {
  const s = NodefonySocket.fromContract<
    TvContract & AmpliContract & NetContract
  >({ url: "/api/tv/realtime", shared: true });
  s.on("tv:state", (p) => {
    const on: boolean = p.on;
    void on;
  });
  s.on("ampli:state", (p) => {
    const v: number = p.volume;
    void v;
  });
  s.on("ampli:zone:salon", (p) => {
    const db: number = p.db;
    void db;
  });
  void s.request("tv:info", { id: "a" }).then((r) => r.name);
  void s.request("net:rate", {}).then((r) => r.bps);
  // @ts-expect-error — la forme de l'entrée est celle du contrat
  void s.request("tv:info", { id: 1 });
  s.emit("ampli:knob", { delta: 1 });
  // @ts-expect-error — la forme de l'entrée est celle du contrat
  s.emit("ampli:knob", { delta: "1" });
  void s.get("/api/tv/channels").then((r) => r.list);

  // Les hooks lisent la socket composée comme une socket à contrat unique.
  react.useNodefonyChannel(s, "ampli:state", (p) => {
    const v: number = p.volume;
    void v;
  });
  // @ts-expect-error — le hook refuse un canal hors des contrats
  react.useNodefonyChannel(s, "typo:state", () => {});

  // Un contrat seul : l'ampli n'en fait pas partie.
  const one = NodefonySocket.fromContract<TvContract>({ url: "/x" });
  // @ts-expect-error — l'ampli n'est pas dans ce contrat
  react.useNodefonyChannel(one, "ampli:state", () => {});
}

/** Une direction qu'aucun contrat ne déclare reste permissive, comme pour un contrat seul. */
export function _typeOnlyPermissive(): void {
  const s = NodefonySocket.fromContract<TvContract & NetContract>({
    url: "/x",
  });
  s.emit("n'importe:quoi", { libre: true });
  // La composition ne retire rien de ce qu'un contrat ne déclare pas : ses
  // actions restent celles du moule, appelables par n'importe quel nom.
  void s.request("tv:info", { id: "a" }).then((r) => r.name);
}

/** Le type nommé, pour une prop ou un service. */
export type MaisonListen = ContractClientListen<TvContract & AmpliContract>;
export function _typeOnlyNamed(l: MaisonListen): void {
  const on: boolean = l["tv:state"].on;
  void on;
  // @ts-expect-error — le type nommé ne contient que les noms déclarés
  void l["net:rate"];
}

describe("composition des contrats — une socket, plusieurs contrôleurs (compile-only)", () => {
  it("compile quand la socket et les hooks lisent les contrats composés", () => {
    void _typeOnlyComposed;
    void _typeOnlyPermissive;
    void _typeOnlyNamed;
  });
});
