/**
 * Audit Lighthouse d'une page, y compris DERRIÈRE une authentification.
 *
 * Pourquoi un script à part plutôt qu'une famille d'`inspect.mjs` : Lighthouse
 * ne mesure pas une page ouverte, il en PILOTE le chargement — il recharge, vide
 * le cache, bride le réseau et le processeur, et chronomètre. C'est l'inverse de
 * la photographie d'un instant, et cela prend des dizaines de secondes.
 *
 * Comment l'authentification survit, alors que Lighthouse ouvre son propre
 * onglet : le navigateur est lancé avec un PROFIL PERSISTANT et un port de
 * débogage. On s'y connecte normalement — les témoins de session vivent alors
 * dans le profil, pas dans un contexte isolé — puis Lighthouse se branche sur ce
 * même navigateur et hérite du profil. Sans cela, il mesurerait l'écran de
 * connexion en croyant tenir la page demandée.
 *
 * `@usage` node audit.mjs /tableau-de-bord
 * `@env` NF_BROWSER_BASE origine à joindre (défaut constaté : local ou conteneur)
 * `@env` NF_BROWSER_OUT dossier de sortie (le rapport complet y est déposé)
 * `@env` NF_BROWSER_LOGIN chemin du formulaire de connexion — aucun défaut deviné
 * `@env` NF_BROWSER_USER identifiant ; sans lui, aucune authentification n'est tentée
 * `@env` NF_BROWSER_PASSWORD mot de passe associé
 * `@env` NF_BROWSER_COLOR_SCHEME `light` ou `dark` — posé au MOTEUR, seul réglage que l'onglet de Lighthouse reçoit ; sans lui, le thème du système
 * `@env` NF_BROWSER_CATEGORIES catégories à jouer, séparées par des virgules (défaut : toutes celles que ce Lighthouse connaît)
 * `@env` NF_BROWSER_FORMFACTOR `desktop` (défaut) ou `mobile` — un score de performance ne veut RIEN dire sans son appareil
 * `@env` NF_BROWSER_SEUIL_AUDIT score en deçà duquel un audit est retenu, en pourcentage (défaut 90)
 * `@requires` `lighthouse` et `playwright` installés (pairs optionnels)
 * `@output` un résumé JSON sur stdout + le rapport COMPLET dans le dossier de sortie
 * `@exit` 0 mesure rendue (le verdict est une DONNÉE) · 64 usage · 69 outil indisponible
 */
import { createServer } from "node:net";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { importDependency } from "./lib/dependencies.mjs";
import {
  BASE,
  COLOR_SCHEME,
  LOGIN,
  PASSWORD,
  OUTPUT,
  USER,
} from "./lib/browser.mjs";
import {
  browserEngine,
  browserOrder,
  captureSlug,
  colorSchemeLaunchArgs,
  stampedName,
  summarizeLighthouse,
} from "./lib/probes.mjs";

const PAGE = process.argv[2] ?? process.env.NF_BROWSER_PAGE ?? "/";
const THRESHOLD = Number(process.env.NF_BROWSER_SEUIL_AUDIT ?? 90) / 100;
const FORMFACTOR = (process.env.NF_BROWSER_FORMFACTOR ?? "desktop").trim();
if (FORMFACTOR !== "desktop" && FORMFACTOR !== "mobile") {
  console.error(
    `NF_BROWSER_FORMFACTOR inconnu : « ${FORMFACTOR} ». Valeurs : desktop, mobile.`,
  );
  process.exit(64); // EX_USAGE
}

const tools = {};
for (const name of ["lighthouse", "playwright"]) {
  try {
    tools[name] = await importDependency(name);
  } catch {
    console.error(
      `${name} est absent — cet audit ne peut pas avoir lieu sans lui.\n\n` +
        `  npx nodefony see --audit --install   (hors du projet)\n` +
        `  npm i -D lighthouse playwright       (si le projet doit les porter)\n\n` +
        "Les deux sont des pairs OPTIONNELS : seuls ceux qui auditent une page\n" +
        "les installent, personne ne les paie sans les vouloir.",
    );
    process.exit(69); // EX_UNAVAILABLE
  }
}
const lighthouse = tools.lighthouse.default;
const { chromium } = tools.playwright;
// Le préréglage BUREAU officiel de Lighthouse : appareil, écran, agent ET bridage
// réseau/processeur (`desktopDense4G`, sans ralentissement du processeur).
// Demander `formFactor: "desktop"` seul gardait le bridage d'un téléphone (RTT
// 150 ms, 1,6 Mbit/s, processeur ×4) sous les courbes de score du bureau, plus
// sévères : le pire des deux. Une page à 100 sur mobile y tombait à 96.
const desktopConfig =
  FORMFACTOR === "desktop"
    ? (await importDependency("lighthouse/core/config/desktop-config.js"))
        .default
    : undefined;

/**
 * Un port libre, demandé au système plutôt que choisi au hasard.
 *
 * Un port fixe entrerait en collision avec un autre navigateur de débogage —
 * et l'audit se brancherait alors sur le mauvais, ce qui ne produit pas une
 * erreur mais une mesure d'une AUTRE page.
 *
 * @returns {Promise<number>} un port que rien n'écoute au moment du rendu.
 */
function freePort() {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

const port = await freePort();
// Profil PERSISTANT : c'est lui qui porte la session entre notre connexion et
// l'onglet que Lighthouse ouvrira. Jetable — il vit le temps de l'audit.
const profile = mkdtempSync(path.join(tmpdir(), "nf-audit-"));
// Le navigateur se CONSTATE, dans le même ordre que les autres sondes
// (`browserOrder` : celui du pilote, puis ceux DÉJÀ posés sur la machine). Un
// `channel: "chromium"` codé en dur faisait échouer l'audit sur un poste où
// seul Chrome est installé — là même où `inspect.mjs` passait.
let ctx = null;
const failures = [];
// Lighthouse parle au navigateur par le protocole de débogage de Chromium :
// Firefox et WebKit ne l'exposent pas. Refuser en le disant, plutôt que de se
// rabattre sur Chromium et d'attribuer l'audit au moteur qu'on n'a pas lancé.
const wanted = (process.env.NF_BROWSER_ENGINE ?? "").trim();
if (wanted && browserEngine(wanted).engine !== "chromium") {
  console.error(
    `L'audit exige un navigateur de la famille Chromium (protocole de débogage) — « ${wanted} » n'en est pas un.\n` +
      "Pour regarder la page sous ce moteur : inspect.mjs avec le même NF_BROWSER_ENGINE.",
  );
  process.exit(64); // EX_USAGE
}
for (const channel of browserOrder(process.env.NF_BROWSER_ENGINE)) {
  try {
    ctx = await chromium.launchPersistentContext(profile, {
      channel,
      ignoreHTTPSErrors: true,
      // `null` : le pilote n'émule rien — c'est le réglage du moteur qui
      // décide, le même pour la connexion et pour l'onglet de Lighthouse.
      colorScheme: null,
      args: [
        `--remote-debugging-port=${port}`,
        "--no-sandbox",
        ...colorSchemeLaunchArgs(COLOR_SCHEME),
      ],
    });
    break;
  } catch (e) {
    failures.push(`${channel} : ${String(e).split("\n")[0]}`);
  }
}
if (!ctx) {
  console.error(
    `Aucun navigateur n'a répondu :\n  ${failures.join("\n  ")}\n` +
      "Installer celui du pilote (npx playwright install chromium) ou viser un\n" +
      "navigateur présent : NF_BROWSER_ENGINE=chrome (ou msedge).",
  );
  rmSync(profile, { recursive: true, force: true });
  process.exit(69); // EX_UNAVAILABLE
}

try {
  const page = ctx.pages()[0] ?? (await ctx.newPage());
  if (USER) {
    if (!LOGIN) {
      console.error(
        "NF_BROWSER_USER est posé mais pas NF_BROWSER_LOGIN : donne le chemin de\n" +
          "ton formulaire de connexion, sinon l'audit mesurerait l'écran de connexion.",
      );
      process.exit(64); // EX_USAGE
    }
    await page.goto(`${BASE}${LOGIN}`, { waitUntil: "domcontentloaded" });
    const id = page.getByRole("textbox", {
      name: /identifiant|utilisateur|username|e-?mail/iu,
    });
    const pw = page.getByRole("textbox", { name: /mot de passe|password/iu });
    await id.or(pw).first().waitFor({ timeout: 15000 });
    if ((await id.count()) > 0) {
      await id.fill(USER);
      await id.press("Enter");
    }
    await pw.fill(PASSWORD, { timeout: 15000 });
    await pw.press("Enter");
    await page.waitForURL((u) => !u.pathname.endsWith(LOGIN), {
      timeout: 20000,
    });
  }

  const target = `${BASE}${PAGE}`;
  const categories = (process.env.NF_BROWSER_CATEGORIES ?? "")
    .split(",")
    .map((c) => c.trim())
    .filter(Boolean);

  const runnerResult = await lighthouse(
    target,
    {
      port,
      output: "json",
      logLevel: "error",
      // 🔴 Sans ceci, Lighthouse VIDE le stockage avant de mesurer — donc les
      // témoins de session — et audite l'écran de connexion en silence. C'est le
      // piège central d'un audit derrière authentification.
      disableStorageReset: true,
      ...(categories.length > 0 ? { onlyCategories: categories } : {}),
    },
    // Mobile : le défaut de Lighthouse (téléphone de milieu de gamme, 4G lente).
    desktopConfig,
  );

  const lhr = runnerResult?.lhr;
  if (!lhr) {
    console.error("Lighthouse n'a rendu aucun rapport.");
    process.exit(69); // EX_UNAVAILABLE
  }

  // Le rapport COMPLET est conservé : le résumé sert à décider, l'original à
  // vérifier — et à comparer dans le temps.
  mkdirSync(OUTPUT, { recursive: true });
  const slug = captureSlug(PAGE);
  const fullPath = path.join(
    OUTPUT,
    stampedName(`lighthouse-${slug}`, new Date(), process.pid, "json"),
  );
  writeFileSync(fullPath, JSON.stringify(lhr), "utf8");

  console.log(
    JSON.stringify(
      {
        ...summarizeLighthouse(lhr, THRESHOLD),
        colorScheme: COLOR_SCHEME ?? "système",
        fullReport: fullPath,
      },
      null,
      2,
    ),
  );
} finally {
  await ctx.close();
  // Le profil est jetable : fermé, il ne sert plus à rien et resterait dans le
  // dossier temporaire du système.
  rmSync(profile, { recursive: true, force: true });
}
