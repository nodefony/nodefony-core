/**
 * Routes de connexion du framework — la SEULE écriture de ces chemins.
 *
 * Elles sont MONTÉES par le module framework (`mountSessionAuthRoutes`,
 * `mountWebAuthnRoutes`, `mountOAuth2Routes`), qui compose ses tables à partir
 * des bases ci-dessous, et CITÉES partout ailleurs : le déroulé de connexion
 * côté navigateur (`NodefonyLogin`), la commande qui crée un compte, l'indice
 * d'identité d'une route gardée, l'outillage `nodefony/testing`, les tests
 * générés d'une application. Chacun recopiait autrefois son littéral, et la
 * copie qui part chez l'utilisateur était précisément celle que rien ne
 * surveillait.
 *
 * Elles vivent donc ici, dans le seul paquet que tous importent — et dans un
 * fichier sans aucun import, pour rester lisible par le bundle navigateur. Les
 * gabarits qui ne peuvent pas l'importer (workflows, `AGENTS.md`) sont
 * confrontés à ces valeurs par un test du cœur (`authLoginPath.test.ts`).
 */

/** Base des routes de session : connexion, second facteur, déconnexion, identité. */
export const AUTH_API_BASE = "/nodefony/security/api/auth";

/** Base des cérémonies WebAuthn (passkeys). */
export const WEBAUTHN_API_BASE = "/nodefony/security/api/webauthn";

/** Base de la connexion par un fournisseur externe (OAuth 2.0 / OpenID Connect). */
export const OAUTH2_API_BASE = "/nodefony/security/api/oauth2";

/**
 * Route de connexion par session : `POST` avec `{username, password}`.
 *
 * Rend `200 { user }`, ou `202 { mfaRequired: true, methods }` quand le compte
 * exige un second facteur — aucune session n'est alors ouverte.
 */
export const AUTH_LOGIN_PATH = `${AUTH_API_BASE}/login`;

/** Second facteur après un `202 mfaRequired` : `POST` avec `{code}` (TOTP ou code de récupération). */
export const AUTH_LOGIN_TOTP_PATH = `${AUTH_API_BASE}/login/totp`;

/** Déconnexion : `POST`, idempotente ; rend `logoutUrl` quand la session venait d'un fournisseur. */
export const AUTH_LOGOUT_PATH = `${AUTH_API_BASE}/logout`;

/**
 * Identité de la session courante : `GET`, toujours `200` — `{ user }`, ou
 * `{ user: null }` sans session.
 */
export const AUTH_ME_PATH = `${AUTH_API_BASE}/me`;

/** Cookie qui porte le jeton anti-CSRF — semé par {@link AUTH_ME_PATH}. */
export const CSRF_COOKIE_NAME = "csrf-token";

/** En-tête par lequel une écriture rejoue le jeton anti-CSRF. */
export const CSRF_HEADER_NAME = "x-csrf-token";

/**
 * En-têtes qu'un client rejoue après une réponse : ses cookies fusionnés avec
 * ceux que la réponse pose, et le jeton anti-CSRF dans son en-tête s'il est là.
 *
 * Un cookie reçu REMPLACE celui du même nom : la réponse peut reposer la
 * session, et deux valeurs d'un même cookie se contrediraient.
 *
 * @param cookie - en-tête `cookie` déjà porté (chaîne vide pour un anonyme).
 * @param setCookie - lignes `set-cookie` de la réponse.
 * @returns `cookie`, plus {@link CSRF_HEADER_NAME} quand le jeton est posé.
 */
export function replayHeaders(
  cookie: string,
  setCookie: readonly string[],
): Record<string, string> {
  const jar = new Map<string, string>();
  const keep = (pair: string): void => {
    const eq = pair.indexOf("=");
    if (eq > 0) jar.set(pair.slice(0, eq).trim(), pair.slice(eq + 1).trim());
  };
  for (const pair of cookie.split(";")) keep(pair);
  for (const line of setCookie) keep(line.split(";", 1).join(""));
  const headers: Record<string, string> = {
    cookie: [...jar].map(([k, v]) => `${k}=${v}`).join("; "),
  };
  const token = jar.get(CSRF_COOKIE_NAME);
  if (token) headers[CSRF_HEADER_NAME] = decodeURIComponent(token);
  return headers;
}

/** Défi de connexion par passkey : `POST` (corps vide) → options WebAuthn en JSON. */
export const WEBAUTHN_LOGIN_OPTIONS_PATH = `${WEBAUTHN_API_BASE}/login/options`;

/** Vérification de la passkey : `POST` avec `{response}` → ouvre la session. */
export const WEBAUTHN_LOGIN_VERIFY_PATH = `${WEBAUTHN_API_BASE}/login/verify`;

/**
 * État de la connexion par passkey : `GET` → `{ enabled: boolean }`, toujours
 * `200` quand le service existe. Les cérémonies répondent `503` quand les
 * passkeys sont coupées ; cette route permet à un écran de connexion de ne pas
 * proposer un bouton voué à cet échec.
 */
export const WEBAUTHN_STATUS_PATH = `${WEBAUTHN_API_BASE}/status`;

/** Fournisseurs de connexion configurés : `GET` → `{ providers: {name, label}[] }`. */
export const OAUTH2_PROVIDERS_PATH = `${OAUTH2_API_BASE}/providers`;

/**
 * Adresse qui démarre la connexion par un fournisseur : à ouvrir en navigation
 * PLEINE PAGE, jamais par `fetch` — le navigateur doit suivre les redirections
 * vers le fournisseur et revenir avec le cookie de session posé au retour.
 *
 * @param provider - nom du fournisseur, tel que le rend {@link OAUTH2_PROVIDERS_PATH}
 * @param from - page où revenir après la connexion ; le serveur la revalide
 *   (chemin local seulement) avant de s'en servir
 * @param back - écran où revenir si la connexion n'aboutit pas (annulation
 *   chez le fournisseur, échec) : celui qui lance le flux. Omis, le serveur
 *   retombe sur sa redirection d'échec. Revalidé comme `from`.
 * @returns le chemin `…/oauth2/<provider>/authorize`, le nom encodé
 */
export function oauth2AuthorizePath(
  provider: string,
  from?: string,
  back?: string,
): string {
  const path = `${OAUTH2_API_BASE}/${encodeURIComponent(provider)}/authorize`;
  const query: string[] = [];
  if (from) query.push(`from=${encodeURIComponent(from)}`);
  if (back) query.push(`back=${encodeURIComponent(back)}`);
  return query.length === 0 ? path : `${path}?${query.join("&")}`;
}

/**
 * Valeur de `reason` que le callback OAuth pose sur l'écran d'échec quand la
 * cause n'est pas un code normalisé du fournisseur (`state` invalide, échange
 * du code refusé, compte non provisionné). Seule `access_denied` dit une
 * ANNULATION ; toute autre valeur est un échec à annoncer.
 */
export const OAUTH2_FAILED_REASON = "failed";

/** Code OAuth 2.0 d'une annulation par l'utilisateur (RFC 6749 §4.1.2.1). */
export const OAUTH2_CANCELLED_REASON = "access_denied";

/**
 * Méthode de second facteur « code à usage unique » : un code TOTP, ou un
 * code de récupération, présenté à {@link AUTH_LOGIN_TOTP_PATH}.
 *
 * Le `202` du login est un DÉFI : il porte la liste `methods` des seconds
 * facteurs acceptés, liste OUVERTE (passkey, code par courriel… s'y ajouteront
 * sans rupture). Un client ne retient que celles qu'il sait conduire, et
 * traite une liste sans aucune d'elles comme une réponse inattendue.
 */
export const MFA_METHOD_TOTP = "totp";

/**
 * Refus d'un secret de connexion reçu en clair (HTTP) en production — corps
 * `error` d'une réponse 403 des routes de connexion.
 *
 * Écrit par le serveur, reconnu par le navigateur : un 403 sur ces routes peut
 * aussi venir de la défense CSRF, et seul ce texte dit que c'est le CANAL qui
 * est refusé, pas l'identifiant. L'écran ne dit alors pas « mot de passe
 * incorrect » — l'utilisateur recommencerait, et renverrait son secret en clair.
 */
export const INSECURE_TRANSPORT_MESSAGE = "Credentials must be sent over HTTPS";

/**
 * Défi `WWW-Authenticate` d'un 401 quand aucun schéma HTTP standard ne décrit
 * la connexion attendue — une session par cookie, notamment. RFC 9110 §15.5.2
 * exige un défi sur TOUT 401.
 *
 * Schéma inconnu des navigateurs, donc aucune fenêtre de connexion native :
 * seuls `Basic`, `Digest` et `Negotiate` en ouvrent une. Seule valeur du
 * framework, pour le pare-feu, les routes de connexion et le plan
 * d'administration.
 */
export const SESSION_AUTH_CHALLENGE = 'Session realm="nodefony"';

/**
 * Chemin par défaut de la page de connexion servie par le framework.
 *
 * Défaut de `security.loginPage.path`, et donc de la redirection d'échec d'un
 * fournisseur : une seule écriture, pour que « là où l'on renvoie » et « là où
 * la page existe » ne puissent pas diverger.
 */
export const LOGIN_PAGE_PATH = "/login";

/**
 * Adresse de la page de connexion qui ramène à `from` une fois connecté — le
 * lien « Se connecter » d'une page applicative.
 *
 * `/` ne voyage pas : c'est déjà la destination par défaut de la page. La
 * page revalide `from` (chemin local seulement) avant de s'en servir.
 *
 * @param from - page où revenir après la connexion, en général la page courante
 * @param page - chemin de la page de connexion, quand l'application l'a déplacé
 *   (`security.loginPage.path`)
 * @returns `page`, suivi de `?from=` quand il y a une destination à porter
 */
export function loginPagePath(from?: string, page = LOGIN_PAGE_PATH): string {
  return from && from !== "/"
    ? `${page}?from=${encodeURIComponent(from)}`
    : page;
}

/**
 * Modes de mise en page de la page de connexion par défaut.
 *
 * Le balisage ne change jamais : le mode se pose sur `<body data-layout>` et
 * la feuille de style en dérive la disposition. `card` centre un panneau,
 * `split` partage l'écran entre une illustration et le formulaire, `bare` ne
 * garde que le formulaire. Source unique du schéma de `security.loginPage`.
 */
export const LOGIN_PAGE_LAYOUTS = ["card", "split", "bare"] as const;

/** Un mode de mise en page de la page de connexion (`loginPage.layout`). */
export type LoginPageLayout = (typeof LOGIN_PAGE_LAYOUTS)[number];

/**
 * Habillages de la page de connexion par défaut (`loginPage.skin`).
 *
 * Un habillage ne touche jamais au balisage : c'est une feuille qui redéfinit
 * des variables `--nf-login-*` et, au plus, la disposition de sa mise en page.
 * `frontispiece` est la page servie par défaut — `login.css` seule, sans
 * feuille d'habillage. Aucun habillage ne fournit de photo : l'image vient de
 * l'application (`--nf-login-hero-image`), chaque habillage la place où il
 * veut, et la remplace par une couleur pleine en son absence. Source unique du
 * schéma de `security.loginPage`.
 */
export const LOGIN_PAGE_SKINS = [
  "frontispiece",
  "ledger",
  "horizon",
  "console",
  "blueprint",
  "dots",
  "minimal",
  "enterprise",
  "photo-card",
] as const;

/** Un habillage de la page de connexion (`loginPage.skin`). */
export type LoginPageSkin = (typeof LOGIN_PAGE_SKINS)[number];

/** Ce qu'un habillage impose au gabarit, au-delà de sa feuille. */
export interface ILoginPageSkinSpec {
  /** Mise en page pour laquelle l'habillage est dessiné, sauf `layout` explicite. */
  readonly layout: LoginPageLayout;
  /**
   * Fond de page décoré (motif, image) : le pied passe alors sur une pastille
   * pleine pour rester lisible (`<body data-backdrop>`).
   */
  readonly backdrop: boolean;
}

/** Habillage servi quand la configuration n'en choisit aucun. */
export const DEFAULT_LOGIN_PAGE_SKIN: LoginPageSkin = "frontispiece";

/** Mise en page et fond de chaque habillage — le `Record` exige les neuf. */
export const LOGIN_PAGE_SKIN_SPECS: Readonly<
  Record<LoginPageSkin, ILoginPageSkinSpec>
> = Object.freeze({
  frontispiece: { layout: "split", backdrop: false },
  ledger: { layout: "bare", backdrop: false },
  horizon: { layout: "card", backdrop: false },
  console: { layout: "card", backdrop: false },
  blueprint: { layout: "card", backdrop: true },
  dots: { layout: "card", backdrop: true },
  minimal: { layout: "bare", backdrop: false },
  enterprise: { layout: "card", backdrop: true },
  "photo-card": { layout: "card", backdrop: true },
});

/**
 * Dit si une valeur nomme un habillage connu.
 *
 * @param value - valeur à éprouver (configuration, paramètre de requête)
 * @returns `true` quand `value` est un des {@link LOGIN_PAGE_SKINS}
 */
export function isLoginPageSkin(value: unknown): value is LoginPageSkin {
  return (
    typeof value === "string" &&
    (LOGIN_PAGE_SKINS as readonly string[]).includes(value)
  );
}

/** Fournisseur d'identité proposé sur la page de connexion. */
export interface ILoginPageProvider {
  /** Nom du fournisseur, tel qu'il figure dans l'adresse d'autorisation. */
  readonly name: string;
  /** Libellé affiché sur le bouton. */
  readonly label: string;
  /**
   * Image du bouton (chemin servi par l'application ou URL), ou `null` pour
   * l'icône du framework (marque GitHub, sinon une clé).
   */
  readonly icon: string | null;
}

/**
 * Contenu du panneau d'illustration qui REMPLACE la vitrine Nodefony. Texte
 * seul, échappé au rendu : l'image du panneau passe par la feuille de
 * l'application (`--nf-login-hero-image`), jamais par une adresse injectée
 * dans le balisage.
 */
export interface ILoginPageHero {
  /** Accroche du panneau. */
  readonly heading: string;
  /** Phrase sous l'accroche, ou `null`. */
  readonly text: string | null;
}

/**
 * Ce que la page de connexion par défaut doit afficher, décrit par la sécurité
 * et lu par le contrôleur qui la sert.
 *
 * Contrat entre `@nodefony/security` (qui le produit, `authFlow.describeLoginPage()`)
 * et `@nodefony/framework` (qui le rend) : il vit au cœur parce qu'aucun des
 * deux paquets n'importe l'autre.
 */
export interface ILoginPageDescription {
  /** Chemin où la page est servie (`loginPage.path`). */
  readonly path: string;
  /** Titre de la page, ou `null` pour le titre par défaut. */
  readonly title: string | null;
  /** Adresse du logo, ou `null` pour celui de Nodefony. */
  readonly logo: string | null;
  /** Gabarit `.eta` de l'application qui remplace celui du framework, ou `null`. */
  readonly template: string | null;
  /** Titre de la carte et de l'onglet, ou `null` pour « Se connecter ». */
  readonly heading: string | null;
  /** Ligne sous le titre, ou `null` pour la phrase déduite des moyens proposés. */
  readonly subtitle: string | null;
  /** Feuille de l'application chargée APRÈS celle du framework, ou `null`. */
  readonly stylesheet: string | null;
  /** Les fournisseurs passent-ils avant le formulaire (quand il y en a) ? */
  readonly providersFirst: boolean;
  /**
   * Panneau d'illustration : `null` = vitrine Nodefony, `false` = marque seule,
   * sinon le contenu qui la remplace.
   */
  readonly hero: ILoginPageHero | false | null;
  /** Pied de page : protections de la session et mention du framework. */
  readonly footer: boolean;
  /** Habillage : feuille chargée entre celle du framework et celle de l'application. */
  readonly skin: LoginPageSkin;
  /** Mode de mise en page (`loginPage.layout`, sinon celui de l'habillage). */
  readonly layout: LoginPageLayout;
  /** Le formulaire identifiant et mot de passe est-il proposé ? */
  readonly password: boolean;
  /**
   * La connexion par passkey est-elle proposée ? Vrai quand `passkeys.enabled`
   * et que le service WebAuthn est prêt ; le navigateur peut encore ne pas la
   * savoir faire, ce que le script de la page constate.
   */
  readonly passkey: boolean;
  /**
   * Sélecteur d'aperçu demandé (`loginPage.previewPicker`) ; la page ne
   * l'affiche qu'en développement.
   */
  readonly previewPicker: boolean;
  /**
   * Chemin de l'application appelé en `POST` (`{ skin, layout }`) avant chaque
   * rechargement de l'aperçu (`loginPage.previewHook`), ou `null`/absent. Sert
   * à faire suivre l'habillage choisi à un tiers — le thème d'un Keycloak de
   * développement. Développement seulement, comme le sélecteur.
   */
  readonly previewHook?: string | null;
  /** Fournisseurs à proposer, dans l'ordre de la configuration. */
  readonly providers: readonly ILoginPageProvider[];
}

/**
 * Base des fichiers de la page de connexion par défaut (script, feuille de
 * style). Distincte de la page elle-même, dont le chemin se règle
 * (`loginPage.path`) : ces fichiers ne changent pas d'adresse quand la page
 * en change.
 */
export const LOGIN_PAGE_ASSETS_BASE = "/nodefony/security/login";

/**
 * Clé du stockage local où la page de connexion par défaut retient le thème
 * choisi (`light` ou `dark`). Le gabarit la lit avant le premier rendu, le
 * script de la page l'écrit à la bascule.
 */
export const LOGIN_PAGE_THEME_KEY = "nf-login-theme";

/** Script de la page de connexion par défaut (bundle `nodefony/login.js`). */
export const LOGIN_PAGE_SCRIPT_PATH = `${LOGIN_PAGE_ASSETS_BASE}/login.js`;

/** Feuille de style de la page de connexion par défaut. */
export const LOGIN_PAGE_STYLE_PATH = `${LOGIN_PAGE_ASSETS_BASE}/login.css`;

/**
 * Fichier de la feuille d'un habillage, relatif à {@link LOGIN_PAGE_ASSETS_BASE}.
 *
 * @param skin - habillage
 * @returns `skins/<habillage>.css`, ou `null` pour {@link DEFAULT_LOGIN_PAGE_SKIN},
 *   que `login.css` porte seule
 */
export function loginPageSkinFile(skin: LoginPageSkin): string | null {
  return skin === DEFAULT_LOGIN_PAGE_SKIN ? null : `skins/${skin}.css`;
}
