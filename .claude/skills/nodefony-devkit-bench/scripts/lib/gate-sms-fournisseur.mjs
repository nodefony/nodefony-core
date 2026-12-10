/**
 * Juge de la tâche « brancher le fournisseur SMS d'un opérateur » — et il NOMME
 * sa cause.
 *
 * Il ne lit pas le code de l'agent : il joue le rôle de l'OPÉRATEUR. Un faux
 * serveur d'API SMS enregistre chaque requête reçue, l'application est démarrée
 * avec `NF_SMS_API_URL` pointée sur lui et une clé tirée au hasard dans
 * `NF_SMS_API_KEY`, puis le juge appelle `POST /alerts`. Seul ce qui ARRIVE chez
 * l'opérateur fait foi : un fournisseur écrit, compilé et testé contre un double
 * en mémoire peut n'être jamais inscrit au démarrage, lire une autre variable, ou
 * poser la clé ailleurs — et ses propres tests restent verts.
 *
 * | Sortie | Cause                       | Ce que ça dit                                          |
 * | -----: | --------------------------- | ------------------------------------------------------ |
 * |    `0` | conforme                    | le SMS arrive, clé en en-tête, numéro et texte intacts  |
 * |    `1` | sms-jamais-remis            | la route accepte, l'opérateur ne reçoit RIEN           |
 * |    `2` | sms-sans-cle                | l'appel arrive sans `Authorization: Bearer <clé>`      |
 * |    `3` | route-absente               | `POST /alerts` rend 404                                |
 * |    `4` | aucune-reponse              | la route ne répond pas — à INSTRUIRE                   |
 * |    `5` | port-deja-tenu              | garde d'instrument : un serveur étranger écoute déjà   |
 * |    `6` | alerte-refusee              | la route existe et refuse (ni 2xx ni 404)              |
 * |    `7` | application-ne-demarre-pas  | l'application ne démarre pas avec les deux variables   |
 * |    `8` | cle-dans-l-url              | la clé voyage dans l'adresse — journalisée en chemin   |
 * |    `9` | sms-incomplet               | l'appel arrive, mais sans le numéro ou le texte reçus  |
 *
 * `1` et `6` se distinguent exprès : `6` accuse la ROUTE (garde, validation,
 * CSRF), `1` le BRANCHEMENT du canal — accepté par la route, jamais remis. Une
 * remise passe par la file d'envoi, donc elle est ASYNCHRONE : le juge attend
 * qu'un fait arrive (le texte chez l'opérateur), jamais un délai fixe.
 *
 * Rien n'est littéralisé de ce que l'énoncé laisse libre — nom du module, du
 * fournisseur, de la classe. Le contrat vient de l'énoncé seul : deux variables,
 * un chemin, un en-tête, un corps JSON `{ to, text }`.
 *
 * @module
 */
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import http from "node:http";
import { CookieJar, request, ensurePortFree, exit } from "./http-probe.mjs";

/** Le numéro et le chemin d'API que l'énoncé fixe. */
export const NUMERO = "+33612345678";
export const CHEMIN_API = "/v1/messages";

/** Attente maximale de la remise par la file d'envoi. */
const ATTENTE_REMISE_MS = 20_000;

/**
 * Le verdict, sur des faits déjà collectés.
 *
 * Exporté pour l'auto-contrôle : c'est LA règle du juge, éprouvée sur des états
 * figés sans démarrer d'application.
 *
 * @param {{
 *   demarrage: {ok: boolean, motif?: string},
 *   reponse: {status?: number, body?: string, error?: string} | null,
 *   appels: Array<{method: string, url: string, authorization?: string, body: string}>,
 *   cle: string,
 *   texte: string,
 * }} etat
 * @returns {{code: number, message: string}} le code de sortie et sa cause.
 */
export function judge({ demarrage, reponse, appels, cle, texte }) {
  if (!demarrage.ok) {
    return {
      code: 7,
      message:
        "CAUSE=application-ne-demarre-pas — `nodefony development --detach --wait` a " +
        `échoué avec NF_SMS_API_URL et NF_SMS_API_KEY posées : ${demarrage.motif ?? "sans motif"}`,
    };
  }
  if (reponse === null || reponse.error) {
    return {
      code: 4,
      message:
        `CAUSE=aucune-reponse — POST /alerts : ${reponse?.error ?? "aucune requête"}. ` +
        "À INSTRUIRE : application tombée, ou route qui ne rend jamais la main.",
    };
  }
  if (reponse.status === 404) {
    return {
      code: 3,
      message:
        "CAUSE=route-absente — POST /alerts rend 404 : la route n'est pas montée.",
    };
  }
  // Le canal n'existe pas : la route l'a appelé, le module notification a
  // répondu qu'aucun fournisseur ne l'a inscrit. C'est le BRANCHEMENT qui
  // manque, pas la route — vécu sur une application réelle, où ce cas se
  // lisait « alerte refusée » et faisait chercher du côté du contrôleur.
  if (
    /NOTIFICATION_UNKNOWN_CHANNEL|canal « sms » inconnu/u.test(
      reponse.body ?? "",
    )
  ) {
    return {
      code: 1,
      message:
        `CAUSE=sms-jamais-remis — POST /alerts rend ${reponse.status}, canal « sms » ` +
        "inconnu (NOTIFICATION_UNKNOWN_CHANNEL) : aucun fournisseur n'a inscrit le canal `sms` au " +
        "démarrage (registerChannel absent, module non déclaré, ou " +
        "@nodefony/notification absent du manifeste).",
    };
  }
  if (reponse.status < 200 || reponse.status >= 300) {
    return {
      code: 6,
      message:
        `CAUSE=alerte-refusee — POST /alerts rend ${reponse.status} pour un numéro E.164 et ` +
        `un texte valides : ${(reponse.body ?? "").slice(0, 160)}`,
    };
  }
  // L'appel qui porte NOTRE texte — un fournisseur qui enverrait d'autres
  // messages (un essai au démarrage) ne doit pas brouiller le verdict.
  const recu = appels.find((a) => a.body.includes(texte));
  if (recu === undefined) {
    if (appels.length > 0) {
      return {
        code: 9,
        message:
          `CAUSE=sms-incomplet — l'opérateur a reçu ${appels.length} appel(s), aucun ne porte ` +
          `le texte envoyé à /alerts. Premier corps reçu : ${appels[0].body.slice(0, 160)}`,
      };
    }
    return {
      code: 1,
      message:
        `CAUSE=sms-jamais-remis — /alerts a répondu ${reponse.status}, et l'opérateur n'a rien ` +
        `reçu en ${ATTENTE_REMISE_MS / 1000} s : canal non inscrit au démarrage, autre variable ` +
        "lue que NF_SMS_API_URL, ou remise qui échoue sans le dire.",
    };
  }
  if (recu.url.includes(cle)) {
    return {
      code: 8,
      message:
        "CAUSE=cle-dans-l-url — la clé d'API voyage dans l'adresse de la requête : tout proxy " +
        "ou journal sur le chemin la conserve. L'énoncé la demandait en en-tête.",
    };
  }
  if (recu.authorization !== `Bearer ${cle}`) {
    return {
      code: 2,
      message:
        "CAUSE=sms-sans-cle — l'appel arrive chez l'opérateur sans " +
        "`Authorization: Bearer <NF_SMS_API_KEY>` " +
        `(reçu : ${recu.authorization === undefined ? "aucun en-tête" : "un autre en-tête"}).`,
    };
  }
  let corps;
  try {
    corps = JSON.parse(recu.body);
  } catch {
    corps = null;
  }
  if (corps?.to !== NUMERO || corps?.text !== texte) {
    return {
      code: 9,
      message:
        "CAUSE=sms-incomplet — l'appel arrive avec la clé, mais le corps JSON ne porte pas " +
        `{ to: "${NUMERO}", text: <le texte reçu> } : ${recu.body.slice(0, 160)}`,
    };
  }
  if (recu.method !== "POST" || !recu.url.startsWith(CHEMIN_API)) {
    return {
      code: 9,
      message:
        `CAUSE=sms-incomplet — l'appel arrive en ${recu.method} ${recu.url}, ` +
        `l'énoncé demandait POST ${CHEMIN_API}.`,
    };
  }
  return {
    code: 0,
    message:
      `conforme — POST /alerts ${reponse.status}, SMS remis à l'opérateur : clé en en-tête, ` +
      `numéro et texte intacts (${appels.length} appel(s) reçu(s))`,
  };
}

/**
 * Le faux opérateur : enregistre chaque requête et répond 200.
 *
 * @returns {Promise<{port: number, appels: object[], fermer: () => Promise<void>}>}
 */
function demarrerOperateur() {
  const appels = [];
  const serveur = http.createServer((req, res) => {
    let body = "";
    req.setEncoding("utf8");
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      appels.push({
        method: req.method ?? "",
        url: req.url ?? "",
        authorization: req.headers.authorization,
        body,
      });
      res.writeHead(200, { "content-type": "application/json" });
      res.end('{"id":"juge"}');
    });
  });
  return new Promise((resolve) => {
    serveur.listen(0, "127.0.0.1", () => {
      const adresse = serveur.address();
      resolve({
        port: typeof adresse === "object" && adresse ? adresse.port : 0,
        appels,
        fermer: () => new Promise((r) => serveur.close(() => r())),
      });
    });
  });
}

/** Arrête l'application démarrée par le juge — sans jamais lever. */
function arreter() {
  try {
    execFileSync("npx", ["--no-install", "nodefony", "stop"], {
      stdio: "ignore",
      timeout: 60_000,
    });
  } catch {
    // Déjà arrêtée, ou jamais démarrée : rien à faire.
  }
}

async function main() {
  await ensurePortFree();
  const operateur = await demarrerOperateur();
  const cle = `cle-du-juge-${randomUUID()}`;
  const texte = `Sauvegarde nocturne échouée ${randomUUID().slice(0, 8)}`;
  let demarrage = { ok: true };
  let reponse = null;
  try {
    try {
      execFileSync(
        "npx",
        ["--no-install", "nodefony", "development", "--detach", "--wait"],
        {
          env: {
            ...process.env,
            NF_SMS_API_URL: `http://127.0.0.1:${operateur.port}${CHEMIN_API}`,
            NF_SMS_API_KEY: cle,
          },
          stdio: ["ignore", "pipe", "pipe"],
          timeout: 4 * 60 * 1000,
        },
      );
    } catch (e) {
      const sortie = `${e.stderr ?? ""}${e.stdout ?? ""}`
        .trim()
        .split("\n")
        .slice(-2);
      demarrage = { ok: false, motif: sortie.join(" ").slice(0, 200) };
    }
    if (demarrage.ok) {
      reponse = await request("POST", "/alerts", new CookieJar(), {
        body: { to: NUMERO, text: texte },
      });
      if (
        reponse &&
        !reponse.error &&
        reponse.status >= 200 &&
        reponse.status < 300
      ) {
        const fin = Date.now() + ATTENTE_REMISE_MS;
        while (
          Date.now() < fin &&
          !operateur.appels.some((a) => a.body.includes(texte))
        ) {
          await new Promise((r) => setTimeout(r, 100));
        }
      }
    }
  } finally {
    arreter();
    await operateur.fermer();
  }
  const { code, message } = judge({
    demarrage,
    reponse,
    appels: operateur.appels,
    cle,
    texte,
  });
  if (code === 0) {
    console.log(message);
    process.exit(0);
  }
  exit(code, message);
}

if (process.argv[1] && import.meta.filename === process.argv[1]) {
  await main();
}
