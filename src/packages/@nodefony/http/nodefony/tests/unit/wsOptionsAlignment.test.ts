/// <reference types="node" />
/**
 * Chaque option du serveur `ws` est DÉCLARÉE dans le schéma de config, avec le défaut
 * de `ws` — ou un écart nommé ici, avec sa raison.
 *
 * Pourquoi un test : `ws` ajoute ses parades anti-DoS sous forme d'OPTIONS
 * (`maxFragments` et `maxBufferedChunks` en 8.21, `maxPendingAutoPongs` en 8.23). La
 * section `websocket` étant un `looseObject`, une option non déclarée passe quand même,
 * mais sans validation, sans défaut lisible dans `nodefony inspect config`, et sans que
 * personne sache qu'elle existe : les deux premières sont restées hors du schéma de la
 * 8.21 à la 8.23.2. Une option neuve de `ws` fait désormais tomber ce test.
 */
import { describe, expect, it } from "vitest";
import { WebSocketServer } from "ws";
import { httpConfigSchema } from "../../config/config.js";

/**
 * Options que Nodefony POSE lui-même (`createNodefonyWebSocketServer`) ou qui n'ont
 * pas de sens sous `noServer` : jamais exposées à la configuration.
 */
const OWNED_BY_NODEFONY = new Set([
  "noServer",
  "server",
  "host",
  "port",
  "backlog",
  "path",
  "clientTracking",
  "handleProtocols",
  "verifyClient",
  "WebSocket",
]);

/** Écarts VOULUS au défaut de `ws`, chacun avec sa raison. */
const HARDENED: Record<string, string> = {
  maxPayload:
    "1 MiB au lieu de 100 MiB : un message borné par défaut (anti-DoS mémoire)",
  closeTimeout:
    "5 s au lieu de 30 s : une poignée de fermeture qui traîne libère sa socket plus tôt",
};

function wsDefaults(): Record<string, unknown> {
  const server = new WebSocketServer({ noServer: true });
  const options = { ...(server.options as Record<string, unknown>) };
  server.close();
  return options;
}

describe("@nodefony/http — options du serveur ws déclarées dans le schéma", () => {
  const defaults = wsDefaults();
  const tunable = Object.keys(defaults).filter(
    (k) => !OWNED_BY_NODEFONY.has(k),
  );
  const config = httpConfigSchema.parse({});

  for (const section of ["websocket", "websocketSecure"] as const) {
    const declared = config[section] as Record<string, unknown>;

    it(`${section} : aucune option de ws n'est oubliée`, () => {
      expect(tunable.filter((k) => !(k in declared))).toEqual([]);
    });

    it(`${section} : chaque défaut est celui de ws, sauf écart nommé`, () => {
      const drift = tunable
        .filter((k) => k in declared && !(k in HARDENED))
        .filter((k) => declared[k] !== defaults[k])
        .map((k) => `${k}: ${String(declared[k])} ≠ ${String(defaults[k])}`);
      expect(drift).toEqual([]);
    });
  }

  it("un écart nommé vise une option qui existe encore dans ws", () => {
    expect(Object.keys(HARDENED).filter((k) => !(k in defaults))).toEqual([]);
  });
});
