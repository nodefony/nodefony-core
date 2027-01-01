/**
 * Le support « dépôt HTTP » (D17) : chaque objet part par `PUT <base>/<clé>`
 * (RFC 9110 §9.3.4 : créer ou remplacer la ressource), taille connue. Le
 * serveur range où il veut — disque, stockage réseau, stockage objet : les
 * identifiants d'un stockage ne passent jamais par le navigateur.
 *
 * Isomorphe : `fetch` (navigateur, Node ≥ 18).
 */
import { RecordError } from "./recorder";
import type { IRecordingTarget } from "./recorder";

/** Réglages du dépôt HTTP. */
export interface IHttpTargetOptions {
  /** En-têtes ajoutés à chaque dépôt (jeton…). */
  readonly headers?: Readonly<Record<string, string>> | undefined;
  /** Remplace le `fetch` global (jeton à renouveler, tests). */
  readonly fetch?: typeof fetch | undefined;
}

/**
 * Un refus définitif : un statut 4xx, sauf 408 (délai) et 429 (trop de
 * requêtes), qui disent « plus tard » (RFC 9110 §15.5.9 ; RFC 6585 §4).
 * Un 5xx ou une coupure réseau : réessayé par l'enregistreur.
 */
const final = (status: number): boolean =>
  status >= 400 && status < 500 && status !== 408 && status !== 429;

/** Dépose sous `base` (sans `/` final) : `PUT base/init.mp4`, `PUT base/000001.m4s`, … */
export function httpTarget(
  base: string,
  options: IHttpTargetOptions = {},
): IRecordingTarget {
  const send = options.fetch ?? fetch;
  return {
    async put(key, bytes, type) {
      const r = await send(`${base}/${encodeURIComponent(key)}`, {
        method: "PUT",
        headers: { ...options.headers, "content-type": type },
        body: new Blob([bytes], { type }),
      });
      // Le corps n'apprend rien de plus : libéré.
      await r.body?.cancel();
      if (r.ok) return;
      if (final(r.status)) throw new RecordError("refused", r.status);
      throw new Error(`dépôt refusé (${r.status})`);
    },
  };
}
