/**
 * Le décor commun aux sondes : lancer le navigateur, se connecter, ouvrir une
 * page en étant sûr de mesurer CELLE-LÀ.
 *
 * Pourquoi une brique partagée plutôt que deux copies : les deux scripts sont
 * copiés ensemble (`docker cp <dossier>/. <conteneur>:/app/`), donc la partager
 * ne coûte rien — et la duplication précédente avait déjà divergé en silence,
 * une seule des deux copies rattrapant un état d'authentification périmé.
 *
 * `@env` NF_BROWSER_BASE origine à joindre (défaut CONSTATÉ : 127.0.0.1 en local, host.docker.internal en conteneur)
 * `@env` NF_BROWSER_OUT dossier des captures et de l'état d'authentification (défaut constaté de la même façon)
 * `@env` NF_BROWSER_LOGIN chemin du formulaire de connexion — REQUIS dès qu'un identifiant est donné, aucun défaut n'est deviné
 * `@env` NF_BROWSER_USER identifiant ; sans lui, aucune authentification n'est tentée
 * `@env` NF_BROWSER_PASSWORD mot de passe associé
 * `@env` NF_BROWSER_WHOAMI chemin qui répond 2xx à une session authentifiée, et 401/403 ou un 2xx portant `{ user: null }` sinon — prouve une session reprise (défaut `/nodefony/security/api/auth/me` ; vide = aucune reprise)
 * `@env` NF_BROWSER_ENGINE navigateur imposé (chromium, chrome, msedge, firefox, webkit) ; sans lui, le premier qui répond
 * `@env` NF_BROWSER_COLOR_SCHEME schéma de couleurs émulé (light, dark, no-preference) ; sans lui, aucune émulation : celui du navigateur, et chaque `<iframe>` suit le `color-scheme` de son élément
 * `@env` NF_BROWSER_REDUCED_MOTION préférence de mouvement émulée (reduce, no-preference) — `reduce` mesure une page à fondus au repos
 * `@env` NF_BROWSER_PASSKEYS `1` — authentificateur de passkeys virtuel branché sur la page (Chromium seulement)
 * `@env` NF_BROWSER_STORAGE entrées de stockage local posées AVANT chargement (`clé=valeur`, séparées par des virgules)
 */
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { importDependency } from "./dependencies.mjs";
import {
  environmentDefaults,
  authStateName,
  browserEngine,
  browserOrder,
  sessionVerdict,
  watchNetwork,
  parseColorScheme,
  parseReducedMotion,
  parseStorage,
  parseViewport,
} from "./probes.mjs";

/**
 * Playwright — chargé À LA DEMANDE, pour pouvoir expliquer son absence.
 *
 * Il porte un navigateur de plus de cent mégaoctets : l'imposer à toute
 * application qui installe cet outillage serait disproportionné, alors que
 * seuls ceux qui veulent REGARDER un écran en ont besoin. Il est donc déclaré
 * en pair optionnel — et un `MODULE_NOT_FOUND` nu, qui ne dit ni quoi
 * installer ni pourquoi, n'est pas une réponse acceptable.
 */
let launchers;
try {
  const { chromium, firefox, webkit } = await importDependency("playwright");
  launchers = { chromium, firefox, webkit };
} catch {
  console.error(
    "Playwright est absent — c'est lui qui pilote le navigateur.\n\n" +
      "  npx nodefony see --install   (pose le pilote hors du projet)\n" +
      "  npm i -D playwright           (si le projet doit le porter)\n\n" +
      "Autre voie, si tu préfères ne rien poser sur ta machine : exécuter ces\n" +
      "sondes dans un conteneur qui embarque déjà navigateur et pilote.",
  );
  process.exit(69); // EX_UNAVAILABLE
}

/**
 * Le décor : où joindre l'application, et où déposer ce qu'on produit.
 *
 * Les deux se CONSTATENT plutôt que de se supposer — `/.dockerenv` existe
 * quand, et seulement quand, on s'exécute dans un conteneur. Le déduire de la
 * plateforme serait faux dans les deux sens : un conteneur Linux sur un poste
 * macOS, ou un poste Linux nu, rendraient le même `process.platform`.
 *
 * L'enjeu n'est pas cosmétique : `127.0.0.1` désigne le conteneur LUI-MÊME
 * quand on y est enfermé, et la sonde mesurerait alors une connexion refusée
 * en croyant que l'application est en panne.
 */
const IN_CONTAINER = existsSync("/.dockerenv");
/**
 * La racine de l'application, pour ancrer `tmp/browser/` — par le sous-chemin
 * léger du cœur (`nodefony/project-root`), et SEULEMENT hors conteneur :
 * là-bas les sondes sont copiées seules, sans `nodefony`, et la sortie est le
 * volume `/output`. Paquet introuvable → `null`, sortie relative au dossier
 * courant.
 */
const APP_ROOT = IN_CONTAINER
  ? null
  : await import("nodefony/project-root").then(
      (m) => m.findProjectRoot(process.cwd()),
      () => null,
    );
const { base: baseUrl, out: OUT } = environmentDefaults({
  inContainer: IN_CONTAINER,
  root: APP_ROOT,
  base: process.env.NF_BROWSER_BASE,
  out: process.env.NF_BROWSER_OUT,
});

/**
 * L'écran mesuré (`NF_BROWSER_VIEWPORT`) — `bureau` (1 440 × 900) par défaut.
 * Un nom inconnu est REFUSÉ (code 64) : mesurer sur un autre écran que celui
 * demandé ferait conclure sur une page qu'on n'a pas regardée.
 */
const viewport = parseViewport(process.env.NF_BROWSER_VIEWPORT);
if ("error" in viewport) {
  console.error(`NF_BROWSER_VIEWPORT : ${viewport.error}`);
  process.exit(64); // EX_USAGE
}
export const VIEWPORT = viewport;

/** Où atterrissent captures et état d'authentification. */
export const OUTPUT = OUT;
export const BASE = baseUrl;

/** Les navigateurs à essayer, dans l'ordre — voir `browserOrder`. */
const BROWSERS = browserOrder(process.env.NF_BROWSER_ENGINE);

/**
 * Le navigateur RÉELLEMENT utilisé, renseigné à l'ouverture.
 *
 * Rendu avec la mesure, parce que le décor en fait partie : un Chrome de
 * système et le Chromium du pilote ne sont pas la même version, et deux
 * chiffres de rendu comparés sans savoir cela ne comparent rien.
 */
export let browserUsed = null;
export const USER = process.env.NF_BROWSER_USER ?? "";
export const PASSWORD = process.env.NF_BROWSER_PASSWORD ?? "";

/**
 * Le chemin du formulaire de connexion — celui de TON application.
 *
 * Aucun défaut : il n'existe pas d'écran de connexion universel, et deviner en
 * enverrait la sonde sur une page inexistante, où elle « se connecterait »
 * silencieusement avant de mesurer un écran d'erreur. Une ignorance ne doit
 * jamais passer pour un contrôle réussi : on le dit, et on s'arrête.
 */
export const LOGIN = process.env.NF_BROWSER_LOGIN ?? "";
if (USER && !LOGIN) {
  console.error(
    "NF_BROWSER_USER est posé mais pas NF_BROWSER_LOGIN : donne le chemin de ton\n" +
      "formulaire de connexion (par exemple /login), sinon la sonde n'a aucun moyen\n" +
      "de savoir où s'authentifier.",
  );
  process.exit(64); // EX_USAGE
}

/**
 * Le point qui PROUVE qu'une session reprise est vivante : 2xx avec un `user`,
 * `{ user: null }` (ou 401/403) sinon. Défaut : celui de `@nodefony/security`, présent dans toute
 * application qui l'installe. Chaîne VIDE = rien pour prouver, donc aucune
 * session n'est reprise — la sonde se connecte à chaque lancement.
 */
export const WHOAMI =
  process.env.NF_BROWSER_WHOAMI ?? "/nodefony/security/api/auth/me";

/**
 * L'état d'authentification, SAUVEGARDÉ puis réutilisé d'une sonde à l'autre.
 *
 * Il vit dans le dossier de sortie — en conteneur, un volume monté, donc il
 * survit à l'arrêt de celui-ci.
 * Sans lui, chaque inspection rejoue le parcours de connexion — quelques
 * secondes perdues et une occasion d'échec de plus à chaque exécution.
 *
 * Son nom porte l'IDENTIFIANT et l'ORIGINE (cf {@link authStateName}) : un état est la session
 * de quelqu'un, et le réutiliser pour un autre compte fait mesurer une identité
 * qu'on n'a pas demandée. Effet de bord bienvenu — deux comptes gardent chacun
 * leur session, donc aucun des deux ne se reconnecte à cause de l'autre.
 */
const STATE = path.join(
  OUT,
  authStateName(process.env.NF_BROWSER_USER, baseUrl),
);
// Créé AVANT la première écriture : en local, le dossier n'existe pas encore,
// et l'échec ne surviendrait qu'à la sauvegarde — après la connexion, donc
// après avoir fait croire que tout allait bien.
mkdirSync(OUT, { recursive: true });

/**
 * Le schéma de couleurs à émuler, et le stockage à poser avant chargement.
 *
 * Deux leviers plutôt qu'un, parce qu'il existe deux façons de choisir un
 * thème et qu'aucune ne couvre l'autre :
 *
 *  • `prefers-color-scheme` — la média query standard, que le navigateur
 *    expose et que le CSS peut suivre. Générique par construction : elle ne
 *    dépend d'aucune trousse d'interface.
 *  • une entrée de stockage — dès que l'application MÉMORISE le choix de
 *    l'utilisateur, la média query ne décide plus rien, et la clé employée
 *    appartient à l'application. On la reçoit, on ne la devine pas.
 *
 * Un défaut qui n'existe que dans un thème est invisible tant qu'on ne peut pas
 * demander l'autre : c'est ce qui a fait passer un menu à 1,63:1 sous le radar.
 */
const { schema: COLOR_SCHEME, invalid: invalidScheme } = parseColorScheme(
  process.env.NF_BROWSER_COLOR_SCHEME,
);
/** Schéma de couleurs demandé, `null` sans demande — l'audit le pose aussi au moteur. */
export { COLOR_SCHEME };
if (invalidScheme) {
  console.error(
    `NF_BROWSER_COLOR_SCHEME inconnu : « ${invalidScheme} ».\n` +
      "Valeurs acceptées (celles de la média query standard) : light, dark, no-preference.",
  );
  process.exit(64); // EX_USAGE
}
const { motion: REDUCED_MOTION, invalid: invalidMotion } = parseReducedMotion(
  process.env.NF_BROWSER_REDUCED_MOTION,
);
if (invalidMotion) {
  console.error(
    `NF_BROWSER_REDUCED_MOTION inconnu : « ${invalidMotion} ».\n` +
      "Valeurs acceptées (celles de la média query standard) : reduce, no-preference.",
  );
  process.exit(64); // EX_USAGE
}
const { entries: STORAGE, rejected: storageRejected } = parseStorage(
  process.env.NF_BROWSER_STORAGE,
);
if (storageRejected.length > 0) {
  console.error(
    `NF_BROWSER_STORAGE — entrée(s) malformée(s) ignorable(s) en silence, donc REFUSÉE(S) : ${storageRejected.join(", ")}\n` +
      "Forme attendue : clé=valeur, séparées par des virgules.",
  );
  process.exit(64); // EX_USAGE
}

/**
 * Ouvre un navigateur et un contexte prêts à mesurer.
 *
 * @param options.anonymous - ne reprendre AUCUN état d'authentification : la
 *   séquence se connecte elle-même en route (`connecter:`).
 * @param options.permissions - permissions accordées d'avance à toutes les
 *   origines (`notifications`…) : une page qui les DEMANDE les reçoit sans
 *   boîte de dialogue — un navigateur piloté n'en montre aucune.
 * @param options.persistent - un PROFIL sur disque (jetable, supprimé à la
 *   fermeture) au lieu d'un contexte éphémère : Chrome refuse l'abonnement Web
 *   Push en navigation privée (« Registration failed - permission denied »),
 *   même permission accordée. Constaté, pas supposé.
 * @returns `{ browser, ctx, page, reuse }` — `reuse` dit si un état
 *   d'authentification a été repris, ce qui décide s'il faut se connecter.
 *   `browser.close()` ferme tout, profil persistant compris.
 */
export async function open({
  anonymous = false,
  permissions = [],
  persistent = false,
} = {}) {
  // On CONSTATE quel navigateur répond, au lieu de supposer lequel est là.
  //
  // `channel` demande un navigateur COMPLET plutôt que le
  // `chrome-headless-shell` que le pilote lance par défaut sans interface — une
  // image de conteneur n'embarque souvent que le premier, et sur un poste c'est
  // lui qui rend le plus fidèlement ce qu'un utilisateur verra.
  //
  // L'ordre essaie d'abord celui que le pilote installe, puis ceux DÉJÀ posés
  // sur la machine : la plupart des postes n'ont alors rien à télécharger.
  const options = {
    ignoreHTTPSErrors: true, // certificat de développement auto-signé
    viewport: { width: VIEWPORT.width, height: VIEWPORT.height },
    // Un écran de téléphone se dit TACTILE et dense : des pages en dépendent
    // (`pointer: coarse`, `hover: none`), et une fenêtre étroite seule ne
    // l'annoncerait pas.
    ...(VIEWPORT.mobile
      ? { isMobile: true, hasTouch: true, deviceScaleFactor: 2 }
      : {}),
    // Sans schéma demandé : `null`, AUCUNE émulation. Omettre la clé ne suffit
    // pas — le pilote émule alors `light` sur tous les cadres, et un `<iframe>`
    // ne suit plus le `color-scheme` de l'élément qui l'embarque (CSS Color
    // Adjustment 1 §2.3), règle que le moteur applique bel et bien. Mesuré : un
    // courriel en aperçu restait clair sous `color-scheme: dark`.
    colorScheme: COLOR_SCHEME ?? null,
    ...(REDUCED_MOTION ? { reducedMotion: REDUCED_MOTION } : {}),
    ...(permissions.length > 0 ? { permissions } : {}),
  };
  let browser = null;
  let persistentCtx = null;
  const failures = [];
  for (const channel of BROWSERS) {
    try {
      // `--no-sandbox` est un drapeau de Chromium : Firefox et WebKit n'en
      // ont pas l'usage, et le pilote ne leur passe aucun canal.
      const { engine, channel: variant } = browserEngine(channel);
      const launchOptions =
        engine === "chromium"
          ? { channel: variant, args: ["--no-sandbox"] }
          : {};
      if (persistent) {
        const profile = mkdtempSync(
          path.join(os.tmpdir(), "nf-browser-profile-"),
        );
        try {
          persistentCtx = await launchers[engine].launchPersistentContext(
            profile,
            { ...launchOptions, ...options },
          );
        } catch (e) {
          rmSync(profile, { recursive: true, force: true });
          throw e;
        }
        // Un contexte persistant n'a pas de navigateur à part : la fermeture
        // emporte le profil, que personne ne relira.
        browser = {
          close: async () => {
            await persistentCtx.close();
            rmSync(profile, { recursive: true, force: true });
          },
        };
      } else {
        browser = await launchers[engine].launch(launchOptions);
      }
      browserUsed = channel;
      break;
    } catch (e) {
      failures.push(`  ${channel} — ${String(e).split("\n")[0].slice(0, 120)}`);
    }
  }
  if (!browser) {
    console.error(
      `Aucun navigateur utilisable parmi : ${BROWSERS.join(", ")}.\n\n` +
        `${failures.join("\n")}\n\n` +
        "Installer celui du pilote (une fois par machine, partagé par tous tes projets) :\n\n" +
        "  npx playwright install chromium\n\n" +
        "Ou viser un navigateur déjà présent : NF_BROWSER_ENGINE=chrome (ou msedge).\n" +
        "Autre moteur : NF_BROWSER_ENGINE=firefox (ou webkit), après npx playwright install firefox.",
    );
    process.exit(69); // EX_UNAVAILABLE
  }
  let reuse = !anonymous && Boolean(USER) && existsSync(STATE);
  let ctx = persistentCtx;
  if (reuse) {
    try {
      if (persistentCtx === null) {
        ctx = await browser.newContext({ ...options, storageState: STATE });
      } else {
        // Un profil persistant ne prend pas d'état en option : on lui rend
        // les cookies de la session sauvegardée.
        const state = JSON.parse(readFileSync(STATE, "utf8"));
        await persistentCtx.addCookies(state.cookies ?? []);
      }
    } catch (e) {
      // Un fichier d'état corrompu (tronqué, schéma inattendu) ne doit jamais
      // valoir un crash : on le dit, on le jette, et on rejoue le parcours de
      // connexion complet — l'ignorance ne passe pas pour un contrôle réussi.
      console.error(
        `État d'authentification illisible — il est supprimé et le parcours de connexion est rejoué.\n${String(e).slice(0, 200)}`,
      );
      rmSync(STATE, { force: true });
      reuse = false;
    }
  }
  if (reuse && ctx) {
    const why = await staleSessionReason(ctx);
    if (why !== null) {
      // Un contexte NEUF plutôt que des cookies effacés : le stockage local
      // peut avoir mémorisé un identifiant, et le jeton anti-CSRF est lié à la
      // session morte. La reprise se DIT — rejouée en silence, elle cacherait
      // qu'il y avait quelque chose à rejouer.
      console.error(
        `Session reprise ${why} — l'état est jeté et le parcours de connexion est rejoué.`,
      );
      if (persistentCtx === null) {
        await ctx.close();
        ctx = null;
      } else {
        await persistentCtx.clearCookies();
      }
      rmSync(STATE, { force: true });
      reuse = false;
    }
  }
  if (!ctx) ctx = await browser.newContext(options);
  if (STORAGE.length > 0) {
    // AVANT tout script de la page, et à CHAQUE navigation : une application
    // lit son thème mémorisé au tout premier rendu. Poser la valeur après coup
    // obligerait à recharger, et l'on mesurerait l'entre-deux.
    //
    // Cela l'emporte volontairement sur un état d'authentification réutilisé
    // qui porterait l'ancienne valeur : ce que la ligne de commande demande
    // prime sur ce qu'une session précédente avait laissé.
    await ctx.addInitScript((entries) => {
      try {
        for (const { key, value } of entries) localStorage.setItem(key, value);
      } catch {
        // Stockage refusé (mode privé, origine opaque) : la sonde continue —
        // le thème sera celui par défaut, et la mesure le DIRA (champ `theme`).
      }
    }, STORAGE);
  }
  const page = await ctx.newPage();
  if (process.env.NF_BROWSER_PASSKEYS === "1")
    await addVirtualPasskeys(ctx, page);
  return { browser, ctx, page, reuse };
}

/**
 * Branche un authentificateur VIRTUEL sur la page : l'application enregistre et
 * emploie de vraies passkeys, sans empreinte ni fenêtre du système. Elles
 * vivent le temps de la page, et ne se voient que par elle.
 *
 * @param ctx - le contexte du navigateur.
 * @param page - la page qui recevra l'authentificateur.
 */
async function addVirtualPasskeys(ctx, page) {
  let cdp;
  try {
    cdp = await ctx.newCDPSession(page);
  } catch {
    // Le protocole de pilotage de Chromium est le seul à l'offrir.
    console.error(
      `NF_BROWSER_PASSKEYS exige un navigateur Chromium (chromium, chrome, msedge) — ici : ${browserUsed}.`,
    );
    process.exit(64); // EX_USAGE
  }
  await cdp.send("WebAuthn.enable");
  await cdp.send("WebAuthn.addVirtualAuthenticator", {
    options: {
      protocol: "ctap2",
      transport: "internal",
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  });
}

/**
 * Prouve qu'une session reprise est vivante, AVANT toute navigation.
 *
 * Sans cette preuve, la sonde ne constatait une session morte que si la page
 * renvoyait vers le formulaire de connexion — ce qu'une page PUBLIQUE ne fait
 * jamais : elle mesurait alors en anonyme, sans le dire.
 *
 * @param ctx - le contexte ouvert sur l'état repris (ses cookies servent la requête).
 * @returns `null` si la session est prouvée vivante, sinon la raison de la jeter.
 */
async function staleSessionReason(ctx) {
  if (WHOAMI === "") return "non prouvable (NF_BROWSER_WHOAMI vide)";
  let status;
  let body;
  try {
    const answer = await ctx.request.get(`${BASE}${WHOAMI}`, {
      failOnStatusCode: false,
      maxRedirects: 0,
      timeout: 10000,
    });
    status = answer.status();
    // Le corps dit l'anonymat quand le statut ne le dit pas (`{ user: null }`).
    body = await answer.json().catch(() => undefined);
  } catch (e) {
    return `non prouvable (${WHOAMI} injoignable : ${String(e).split("\n")[0].slice(0, 120)})`;
  }
  const verdict = sessionVerdict(status, body);
  if (verdict === "alive") return null;
  return verdict === "dead"
    ? `PÉRIMÉE (${WHOAMI} → ${status}${status < 300 ? ", user: null" : ""})`
    : `non prouvable (${WHOAMI} → ${status}, attendu 2xx, ou 401/403 — NF_BROWSER_WHOAMI)`;
}

/**
 * Connexion par le formulaire, en deux temps (identifiant, puis mot de passe).
 *
 * Cible les champs par leur LIBELLÉ, jamais par un sélecteur CSS : « CSS and
 * XPath are not recommended as the DOM can often change » — une classe de
 * composant suit la bibliothèque, le libellé visible est le contrat avec
 * l'utilisateur. On valide par Entrée plutôt que de viser un bouton, dont le
 * texte varie d'une étape à l'autre.
 *
 * `getByRole("textbox", …)` et non `getByLabel(…)` seul : le champ mot de passe
 * partage souvent son libellé avec le bouton « afficher le mot de passe », et le
 * mode strict de Playwright REFUSE alors d'agir (« resolved to 2 elements »)
 * plutôt que de choisir au hasard.
 *
 * @param page - la page à piloter.
 * @param ctx - son contexte, dont l'état est sauvegardé après succès.
 */
export async function signIn(page, ctx) {
  // Témoin réseau du parcours de connexion, relevé SEULEMENT si l'écran
  // n'apparaît pas. Sans lui, « aucun champ » ne distingue pas un mauvais
  // chemin d'une application qui n'a jamais démarré : vécu en CI, onze modules
  // préchargés jamais servis, page vide, et le journal du serveur muet — seul
  // le navigateur savait quelles requêtes restaient en vol.
  const witness = watchNetwork(page);
  await page.goto(`${BASE}${LOGIN}`, { waitUntil: "domcontentloaded" });
  const id = page.getByRole("textbox", {
    name: /identifiant|utilisateur|username|e-?mail/i,
  });
  const pw = page.getByRole("textbox", {
    name: /mot de passe|password/i,
  });
  // Un écran de connexion en deux étapes peut MÉMORISER l'identifiant (stockage
  // local) et présenter directement le mot de passe : exiger l'étape 1 faisait
  // expirer la sonde sur un parcours parfaitement sain. On attend la PREMIÈRE
  // des deux étapes qui se présente, et on ne remplit l'identifiant que si son
  // champ existe.
  // Aucun champ trouvé : dire CE QU'ON A CHERCHÉ et où, plutôt que de laisser
  // remonter un dépassement de délai brut. Les deux causes réelles sont
  // banales — le chemin donné n'est pas un écran de connexion (une page
  // d'erreur en rend un 404 tout aussi silencieux), ou les libellés du
  // formulaire ne sont pas ceux qu'on reconnaît. L'un et l'autre se corrigent
  // en une seconde quand on les lit, et coûtent un quart d'heure sinon.
  try {
    await id.or(pw).first().waitFor({ timeout: 15000 });
  } catch {
    const title = await page.title().catch(() => "");
    console.error(
      `Aucun champ de connexion trouvé sur ${BASE}${LOGIN}\n` +
        `  page réellement ouverte : ${page.url()}${title ? ` (« ${title} »)` : ""}\n\n` +
        "Deux causes, à vérifier dans cet ordre :\n" +
        "  1. ce chemin n'est pas ton écran de connexion — une route absente rend\n" +
        "     une page d'erreur, où la sonde attendrait indéfiniment ;\n" +
        "  2. tes champs ne portent pas les libellés reconnus (identifiant,\n" +
        "     utilisateur, e-mail / mot de passe) — la sonde vise le LIBELLÉ\n" +
        "     visible, pas un sélecteur, parce que c'est lui le contrat avec\n" +
        "     l'utilisateur. Ajoute un `aria-label` si ton champ n'en a pas." +
        witness.report(),
    );
    process.exit(65); // EX_DATAERR — l'écran attendu n'est jamais apparu
  }
  witness.stop();
  if ((await id.count()) > 0) {
    await id.fill(USER);
    await id.press("Enter");
  }
  await pw.fill(PASSWORD, { timeout: 15000 });
  await pw.press("Enter");
  // Connexion aboutie = on a quitté l'écran de connexion, OU le formulaire a
  // disparu. Le second cas est celui d'un fournisseur d'identité (OpenID
  // Connect) : la page demandée renvoie chez lui, et il RAMÈNE sur cette même
  // page — l'URL finit donc comme elle a commencé, et attendre de la quitter
  // expirait sur une connexion réussie. Un mot de passe refusé laisse le champ
  // en place : les deux attentes expirent, comme avant.
  await Promise.any([
    page.waitForURL((u) => !u.pathname.endsWith(LOGIN), { timeout: 20000 }),
    pw.waitFor({ state: "detached", timeout: 20000 }),
  ]);
  await ctx.storageState({ path: STATE });
}

/**
 * Se connecte dans un AUTRE onglet du même contexte, puis le referme — la page
 * mesurée n'est ni rechargée ni quittée. C'est le geste d'un utilisateur qui
 * ouvre sa session ailleurs (console, autre onglet) pendant qu'une page déjà
 * ouverte doit le constater d'elle-même : les cookies sont partagés, rien
 * d'autre.
 *
 * @param ctx - le contexte de la page mesurée.
 */
export async function signInElsewhere(ctx) {
  const tab = await ctx.newPage();
  try {
    await signIn(tab, ctx);
  } finally {
    await tab.close();
  }
}

/**
 * Ouvre la page demandée, en garantissant que c'est bien ELLE qu'on mesure.
 *
 * Un état d'authentification réutilisé peut être PÉRIMÉ (session expirée,
 * serveur redémarré, magasin vidé) : l'application renvoie alors sur le
 * formulaire, et l'on mesurerait l'écran de connexion en croyant tenir la page
 * demandée. On le constate et on refait le parcours plutôt que de rendre une
 * mesure fausse.
 *
 * @param page - la page à piloter.
 * @param ctx - son contexte.
 * @param pathname - le chemin à ouvrir, relatif à l'origine.
 * @param reuse - un état d'authentification a-t-il été repris au lancement.
 * @param options.anonymous - ouvrir la page SANS se connecter d'abord : la
 *   séquence s'en charge en route (`connecter:`).
 */
export async function goTo(
  page,
  ctx,
  pathname,
  reuse,
  { anonymous = false } = {},
) {
  if (anonymous) {
    await page.goto(`${BASE}${pathname}`, { waitUntil: "domcontentloaded" });
    return;
  }
  if (USER && !reuse) await signIn(page, ctx);
  await page.goto(`${BASE}${pathname}`, { waitUntil: "domcontentloaded" });
  if (USER && reuse) {
    // 🔴 L'URL au `domcontentloaded` MENT sur une application à rendu client :
    // le serveur répond 200 sur toutes les routes, et c'est le code de la
    // page qui, une fois monté, constate la session invalide et renvoie vers
    // le formulaire. Tester l'URL immédiatement laissait donc passer TOUT
    // état périmé — la sonde restait sur l'écran de connexion et concluait
    // « identifiants refusés » sur des identifiants valides. On accorde à ce
    // détour le temps d'avoir lieu ; la fenêtre couvre aussi la redirection
    // serveur (déjà sur le formulaire ⇒ résolue immédiatement), et ne se paie
    // que sur une session REPRISE — jamais après une connexion fraîche.
    const redirected = await page
      .waitForURL((u) => u.pathname.endsWith(LOGIN), { timeout: 3000 })
      .then(
        () => true,
        () => false,
      );
    if (redirected) {
      // Repartir d'un contexte VIERGE avant de rejouer le parcours — cookies
      // ET stockage web. Les cookies : le jeton anti-CSRF est lié à la session
      // morte, la garder fait refuser la soumission et accuser le mot de
      // passe. Le stockage : l'application peut y avoir MÉMORISÉ l'identifiant
      // et présenter un formulaire raccourci — voire connecter un AUTRE
      // utilisateur que celui demandé. Vécu, les deux.
      await ctx.clearCookies();
      await page.evaluate(() => {
        localStorage.clear();
        sessionStorage.clear();
      });
      await signIn(page, ctx);
      await page.goto(`${BASE}${pathname}`, { waitUntil: "domcontentloaded" });
    }
  }
}
