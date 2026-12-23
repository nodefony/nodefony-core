/// <reference types="node" />
import https from "node:https";

/**
 * Attendre qu'une requête soit CONSTATÉE dans `/nodefony/test/abort/wait`
 * avant de la couper.
 *
 * Le serveur ne compte que les abandons que l'action voit : une requête coupée
 * pendant sa poignée de main TLS ou son routage n'est comptée nulle part, et
 * c'est légitime. Couper après un délai fixe suppose qu'elle est arrivée — sur
 * un exécuteur lent, le banc accuse alors le serveur à tort (#1403).
 */

const BASE = { hostname: "localhost", port: 5152, rejectUnauthorized: false };

/** La requête `id` est-elle dans l'action en ce moment ? */
function isInAction(id: string): Promise<boolean> {
  return new Promise((resolve, reject) => {
    const req = https.request(
      {
        ...BASE,
        method: "GET",
        path: `/nodefony/test/abort/state?id=${encodeURIComponent(id)}`,
      },
      (res) => {
        let raw = "";
        res.setEncoding("utf8");
        res.on("data", (chunk: string) => (raw += chunk));
        res.on("end", () => {
          const body: unknown = JSON.parse(raw);
          resolve(
            typeof body === "object" &&
              body !== null &&
              "inflight" in body &&
              body.inflight === true,
          );
        });
      },
    );
    req.on("error", reject);
    req.end();
  });
}

/**
 * Rend la main quand la requête est dans l'action.
 *
 * @param id - son `X-Request-Id`, que le serveur reprend tel quel
 * @param timeoutMs - au-delà, la requête n'arrivera plus (l'action dure 2 s)
 * @throws Error si elle n'y est jamais vue : le banc n'aurait rien mesuré
 */
export async function waitInAction(
  id: string,
  timeoutMs = 10_000,
): Promise<void> {
  const deadline = performance.now() + timeoutMs;
  while (performance.now() < deadline) {
    if (await isInAction(id)) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error(`requête ${id} jamais vue dans l'action`);
}
