import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseEnv } from "node:util";
import { describe, expect, it } from "vitest";
import { MailChannel } from "../index";
import {
  nodemailerTransport,
  readMailConnection,
} from "../nodefony/src/channels/MailChannel";
import { TemplateComposer } from "../nodefony/src/templates/TemplateComposer";
import { FIXTURE_NOTIFICATIONS, SHOWCASE_DATA } from "./fixtures/showcase";

/**
 * Banc MANUEL sur un vrai compte SMTP (Free, OVH, Gmail…) : il prouve qu'un
 * fournisseur réel ACCEPTE les messages composés — le gabarit d'exemple de
 * l'application et le gros gabarit publicitaire des tests — ce que Mailpit,
 * qui accepte tout, ne peut pas dire. Le compte est personnel : le banc
 * n'existe pas en intégration continue et n'est donc déclaré dans aucune
 * attente de décor.
 *
 * Il ne part QUE sur demande explicite : `NF_RUN_REAL_SMTP=1`, lue dans
 * l'environnement du processus SEULEMENT, jamais dans le `.env`. Le compte et
 * l'adresse vivent dans le `.env` pour qu'on n'ait pas à les retaper ; s'ils
 * suffisaient à déclencher le banc, chaque `npm test` du module écrirait dans
 * une vraie boîte aux lettres. La non-régression du fil passe par Mailpit.
 *
 * Les deux variables du compte se lisent dans l'environnement, sinon dans le
 * `.env` du dépôt (lu sans l'appliquer à `process.env`).
 */
const root = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "..",
  "..",
  "..",
);

/**
 * La valeur de l'environnement, sinon celle du `.env`. L'appelant lit
 * `process.env.NF_…` EN TOUTES LETTRES : c'est la forme que le catalogue des
 * variables (`npm run env:snapshot`) relève — un nom passé en argument lui
 * échappe, et la variable n'est alors documentée nulle part.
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

const SMTP = readSetting(
  "NF_NOTIFICATION_REAL_SMTP_URL",
  process.env.NF_NOTIFICATION_REAL_SMTP_URL,
);
const TO = readSetting(
  "NF_NOTIFICATION_REAL_TO",
  process.env.NF_NOTIFICATION_REAL_TO,
);

/** Les gabarits envoyés : où ils vivent, et leurs valeurs. */
const CASES = [
  {
    template: "welcome",
    appDir: join(root, "nodefony", "notifications"),
    data: { name: "banc réel" },
  },
  {
    template: "showcase",
    appDir: FIXTURE_NOTIFICATIONS,
    data: SHOWCASE_DATA,
  },
];

/** L'interrupteur — environnement du processus uniquement, jamais le `.env`. */
const REQUESTED = process.env.NF_RUN_REAL_SMTP === "1";

describe.skipIf(!REQUESTED || SMTP === undefined || TO === undefined)(
  "Canal courriel — compte SMTP réel",
  () => {
    it.each(CASES)(
      "le fournisseur accepte le gabarit « $template », texte et HTML",
      async ({ template, appDir, data }) => {
        const connection = readMailConnection(SMTP ?? "");
        // Un fournisseur grand public refuse un expéditeur autre que le compte
        // connecté : l'expéditeur est l'identifiant de l'URL.
        const sender = decodeURIComponent(new URL(connection.href).username);
        const composer = new TemplateComposer({
          defaultLocale: "fr",
          publicUrl: "https://localhost:5152",
          cache: false,
          appDir,
          moduleDir: () => null,
        });
        const { subject, text, html } = await composer.compose(template, {
          locale: "fr",
          data,
        });
        // Toutes les parties : un HTML seul part en spam (RFC 2046 §5.1.4,
        // SpamAssassin MIME_HTML_ONLY).
        if (subject === undefined || text === undefined || html === undefined) {
          throw new Error(
            `le gabarit ${template} doit rendre sujet, texte ET HTML`,
          );
        }
        const mail = new MailChannel({
          from: `Nodefony <${sender}>`,
          transport: nodemailerTransport(connection.href),
          log: () => {},
        });
        try {
          const outcome = await mail.deliver(
            { to: TO ?? "", subject, text, html },
            { messageId: randomUUID(), attempt: 0, lastAttempt: true },
          );
          expect(outcome).toBe("sent");
        } finally {
          await mail.close();
        }
      },
      30_000,
    );
  },
);
