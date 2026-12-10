import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseEnv } from "node:util";
import { describe, expect, it } from "vitest";
import { FreeMobileSmsProvider } from "../index";

/**
 * Banc MANUEL sur le vrai service « Notifications par SMS » de Free Mobile :
 * il prouve que l'API ACCEPTE ce que le fournisseur envoie — le faux serveur
 * de `sms-free-mobile.test.ts`, qui rend ce qu'on lui dit, ne peut pas le
 * dire. Le compte est personnel : le banc n'existe pas en intégration
 * continue et n'est déclaré dans aucune attente de décor.
 *
 * Il ne part QUE sur demande explicite : `NF_RUN_REAL_SMS=1`, lue dans
 * l'environnement du processus SEULEMENT, jamais dans le `.env` — sinon chaque
 * `npm test` du module ferait sonner le téléphone de l'abonné. Identifiant et
 * clé se lisent dans l'environnement, sinon dans le `.env` du dépôt (lu sans
 * l'appliquer à `process.env`).
 */
const root = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "..",
  "..",
);

/**
 * La valeur de l'environnement, sinon celle du `.env`. L'appelant lit
 * `process.env.NF_…` EN TOUTES LETTRES : c'est la forme que le catalogue des
 * variables relève.
 */
function readSetting(
  name: string,
  fromProcess: string | undefined,
): string | undefined {
  if (fromProcess !== undefined && fromProcess !== "") return fromProcess;
  const file = join(root, ".env");
  if (!existsSync(file)) return undefined;
  const value = parseEnv(readFileSync(file, "utf8"))[name];
  return value === "" ? undefined : value;
}

const USER = readSetting(
  "NF_SMS_FREE_MOBILE_USER",
  process.env.NF_SMS_FREE_MOBILE_USER,
);
const KEY = readSetting(
  "NF_SMS_FREE_MOBILE_KEY",
  process.env.NF_SMS_FREE_MOBILE_KEY,
);
/**
 * Free écrit TOUJOURS à la ligne de l'abonné, quel que soit le numéro : il ne
 * sert ici qu'à la garde du canal. Absent, un numéro de forme valide suffit.
 */
const OWNER =
  readSetting(
    "NF_SMS_FREE_MOBILE_OWNER",
    process.env.NF_SMS_FREE_MOBILE_OWNER,
  ) ?? "+33600000000";

/** L'interrupteur — environnement du processus uniquement, jamais le `.env`. */
const REQUESTED = process.env.NF_RUN_REAL_SMS === "1";

describe.skipIf(!REQUESTED || USER === undefined || KEY === undefined)(
  "Fournisseur SMS — service Free Mobile réel",
  () => {
    it("l'API accepte le SMS (200), qui arrive sur la ligne de l'abonné", async () => {
      const provider = new FreeMobileSmsProvider({
        user: USER ?? "",
        key: KEY ?? "",
        owner: OWNER,
        endpoint: "https://smsapi.free-mobile.fr/sendmsg",
        timeoutMs: 15_000,
      });
      const outcome = await provider.deliver(
        {
          to: OWNER,
          text: `Nodefony — banc réel du fournisseur SMS Free Mobile (${new Date().toISOString()}).`,
        },
        { messageId: randomUUID(), attempt: 0, lastAttempt: true },
      );
      expect(outcome).toBe("sent");
    }, 30_000);
  },
);
