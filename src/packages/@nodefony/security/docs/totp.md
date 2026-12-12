---
title: "TOTP — second facteur 2FA (RFC 6238) chiffré au repos"
navTitle: TOTP
lang: fr
module: "@nodefony/security"
topic: totp
coverageModule: security
coverageFiles: "totpCrypto,totpOperations,totpCipher,MemoryTotpSecretStore"
section: "Sécurité"
audience: [developer]
tags:
  [
    security,
    totp,
    2fa,
    mfa,
    rfc6238,
    rfc4226,
    hkdf,
    aes-gcm,
    step-up,
    recovery-codes,
  ]
version: "doc"
status: stable
updated: 2026-07-19
source: "src/packages/@nodefony/security/docs/totp.md"
---

# TOTP — le second facteur à 6 chiffres

> Un mot de passe volé suffit à se connecter. Le TOTP ajoute une **deuxième preuve** : un code à
> 6 chiffres qui change toutes les 30 secondes, calculé **des deux côtés** (serveur + application
> d'authentification) à partir d'un secret partagé et de l'horloge — aucun code ne circule sur le
> réseau. Nodefony l'implémente selon la **RFC 6238**, avec le secret **chiffré au repos** (jamais
> haché : le serveur doit le relire), un **anti-rejeu**, et des **codes de récupération** pour le jour
> où le téléphone tombe dans l'eau.

📍 [Documentation](../../../../../docs/index.md) › [Sécurité](index.md) › **TOTP**

## 🧠 Le modèle mental — un secret partagé, une horloge commune

Le serveur et le téléphone ne se parlent **jamais** après l'enrôlement. Ils partagent un secret `K`,
regardent la même horloge, et calculent le même code chacun de leur côté. Se connecter, c'est prouver
qu'on détient `K` — sans jamais le transmettre.

```mermaid
flowchart LR
  subgraph ENR["1 · Enrôlement (une fois)"]
    E1["POST …/totp/enroll<br/>secret 160 bits"] --> E2["secret CHIFFRÉ<br/>AES-256-GCM<br/>confirmedAt = null"]
    E2 --> E3["QR otpauth://<br/>secret en clair<br/>SEUL moment"]
    E3 --> E4["POST …/totp/confirm<br/>1ᵉʳ code : 2FA actif<br/>+ codes récup."]
  end
```

```mermaid
flowchart LR
  subgraph LOG["2 · Login (à chaque connexion)"]
    L1["POST …/auth/login<br/>identifiant + mdp"] --> L2{"2FA activé ?"}
    L2 -->|non| OK1["200<br/>session ouverte"]
    L2 -->|oui| L3["202 mfaRequired<br/>défi PENDING<br/>identité NON posée"]
  end
```

```mermaid
flowchart LR
  subgraph LOT["2 · Login — second facteur (POST …/login/totp)"]
    L5{"code TOTP valide ?<br/>±1 pas · jamais rejoué"} -->|oui| OK2["200<br/>session ouverte"]
    L5 -->|non| L6{"code de<br/>récupération ?"}
    L6 -->|oui| OK3["200 · code consommé<br/>(usage unique)"]
    L6 -->|non| KO["401<br/>message uniforme"]
  end
```

Tant que le second facteur n'est pas validé, **l'identité n'est pas établie** : `session.user` reste
vide et le Zero Trust du firewall répond 401 sur tout le reste (`AuthFlow.login()`,
`authFlow.ts#AuthFlow.login`).

## 📖 Lexique

| Terme                    | Sens                                                                                                        |
| ------------------------ | ----------------------------------------------------------------------------------------------------------- |
| **TOTP**                 | _Time-based One-Time Password_ (RFC 6238) : code dérivé d'un secret **et** du temps.                        |
| **HOTP**                 | _HMAC-based One-Time Password_ (RFC 4226) : la brique sous TOTP (compteur au lieu du temps).                |
| **2FA / MFA**            | Authentification à deux (ou plusieurs) facteurs : ce que je sais **+** ce que je détiens.                   |
| **Secret partagé `K`**   | Les 20 octets aléatoires communs au serveur et à l'application d'authentification.                          |
| **Pas / tranche `T`**    | Le numéro de la période de 30 s en cours — `T = ⌊epoch / 30⌋`. C'est le compteur HOTP.                      |
| **Fenêtre de dérive**    | Tolérance d'horloge : ±1 pas (±30 s) de part et d'autre.                                                    |
| **Anti-rejeu**           | Un code déjà accepté ne peut plus resservir, même dans sa fenêtre de validité.                              |
| **Step-up**              | Le second facteur est demandé **au login** (pas à chaque requête) — élévation depuis un 1ᵉʳ facteur validé. |
| **Code de récupération** | Code de secours à usage unique, imprimé une fois, pour un appareil perdu.                                   |
| **HKDF**                 | _HMAC-based Key Derivation Function_ (RFC 5869) : fabrique une clé AES à partir d'un secret de config.      |
| **AES-256-GCM**          | Chiffrement **authentifié** : confidentialité + détection de toute altération.                              |
| **base32**               | Encodage RFC 4648 du secret — lisible, saisissable à la main, compris par toutes les apps.                  |
| **`otpauth://`**         | Format d'URI (_Key Uri Format_) encodé dans le QR code d'enrôlement.                                        |

## Qu'est-ce que le TOTP — et quelle faille il bloque

**La faille.** Un mot de passe est un secret **statique** : phishing, fuite de base, réutilisation
d'un mot de passe compromis ailleurs — une fois volé, il ouvre la porte, et personne ne le remarque.

**La parade.** Exiger une **seconde preuve d'une autre nature** : non plus « ce que je sais » mais
« ce que je détiens ». L'attaquant qui a le mot de passe n'a pas le téléphone.

**Pourquoi TOTP plutôt qu'un SMS.** Le code se calcule **hors ligne**, sur l'appareil :

- pas de SMS interceptable (SIM swap, réseau SS7) — le NIST déconseille le SMS comme facteur ;
- pas de dépendance à un opérateur ni à une connexion réseau ;
- interopérable avec toutes les applications existantes (Google Authenticator, Authy, 1Password,
  Bitwarden…) via l'URI `otpauth://`.

**Ce que le TOTP ne fait PAS.** Il n'est **pas résistant au phishing** : un site miroir qui demande
le code en temps réel peut le rejouer dans les 30 secondes. Pour cette menace-là, la réponse est
[WebAuthn / passkeys](webauthn.md), où la preuve est liée cryptographiquement au domaine. Le TOTP
reste le second facteur **universel** — celui qui marche sans matériel dédié.

## La vision Nodefony — coquille fine, logique pure, secret chiffré

Trois partis pris, tous vérifiables dans le code.

**1. La logique est PURE, le service n'est qu'une prise de courant.** `TotpService` (`totp.ts#TotpService`)
résout au boot deux choses seulement : le **store** de secrets et la **clé de chiffrement**
(`TotpService.#build()`, `totp.ts#TotpService.#build`). Tout le reste — enrôler, confirmer, vérifier — vit dans des
fonctions sans I/O ni container (`totpOperations.ts`), qui reçoivent leurs dépendances en argument
(`ITotpDeps`, `totpOperations.ts#ITotpDeps`). Conséquence directe : la logique critique se teste **sans
serveur, sans base, avec une horloge injectée** — et c'est pour ça qu'elle est couverte à ~100 %.

**2. Le secret est CHIFFRÉ, jamais haché.** Un mot de passe se hache (à sens unique) parce que le
serveur n'a qu'à le **comparer**. Un secret TOTP, lui, doit être **relu en clair** à chaque
vérification pour recalculer le code → il est **chiffré** en AES-256-GCM
(`ITotpSecret.secretEnc`, `ITotpSecret.ts#ITotpSecret.secretEnc`). C'est la différence de nature qui commande la
différence de traitement, pas une négligence.

**3. Le TOTP n'est pas un authenticator du firewall — c'est un step-up de login.** Il n'apparaît
jamais dans `area.authenticators` : il s'insère **dans le flux de session BFF**, entre le mot de
passe et l'ouverture de session (`AuthFlow.completeMfaLogin()`, `authFlow.ts#AuthFlow.completeMfaLogin`). Même dessin que
WebAuthn et OAuth : le firewall n'a qu'un seul mécanisme à connaître, la **session**.

> [!IMPORTANT]
> Le couplage est fait **par nom de service**, jamais par import : `AuthFlow` ne connaît du 2FA
> qu'une interface locale de trois méthodes (`ITotpLoginVerifier`, `authFlow.ts#ITotpLoginVerifier`). 2FA désactivé
> ⇒ service absent ⇒ le login nominal **ne paie strictement rien** (`AuthFlow.#resolveTotp()`,
> `authFlow.ts#AuthFlow.#resolveTotp`).

## 🚀 Démarrage rapide

**Le besoin.** Ton application a des comptes à mot de passe. Tu veux que chaque utilisateur puisse
activer un second facteur depuis sa page « ma sécurité », et que le login l'exige ensuite.

### 1. Générer la clé de chiffrement

Le secret TOTP est chiffré au repos → il faut une clé **stable** (sinon les secrets deviennent
illisibles au redémarrage). La commande la génère et te dit exactement où la coller
(`nodefony security:secrets`, `security-secrets.ts#SecuritySecrets`) :

```bash
npx nodefony security:secrets --write
# 🔐 Secrets security — 3 étapes, 3 FICHIERS
# 1. Fichier .env — les valeurs
#    ✓ écrit dans .env (NF_TOTP_KEY, NF_WEBHOOK_KEY, NF_CSRF_SECRET)
# 2. Fichier env.ts — la déclaration typée
# 3. Fichier nodefony.config.ts — le câblage vers le module security
```

Elle produit 32 octets aléatoires en base64 (`randomBytes(32)`, `security-secrets.ts#SecuritySecrets.generate`) et
**n'écrase jamais** une valeur existante — une rotation reste un geste manuel et conscient.

### 2. Déclarer puis câbler la clé

```typescript
// env.ts — SEUL lecteur de process.env (catalogue typé, validé au boot).
// nodefony.config.ts — `ctx.env` EST ce catalogue (typé par le paramètre générique).
import { defineConfig, defineEnv, envString, use } from "nodefony";

export const env = defineEnv({
  // Clé de chiffrement du secret 2FA au repos — générée par `nodefony security:secrets`.
  NF_TOTP_KEY: envString({ optional: true }),
});

export default defineConfig<typeof env>((ctx) => ({
  modules: [
    "@nodefony/http",
    "@nodefony/framework",
    // La persistance des secrets 2FA passe par un backend durable : charger
    // l'adapter suffit, il s'enregistre tout seul (`store: "auto"` le trouve).
    "@nodefony/drizzle",
    use("@nodefony/security", {
      totp: {
        // Nom affiché dans l'app d'authentification (label du QR). Omis = nom de l'app.
        issuer: "Mon App",
        // Absente en production = 2FA DÉSACTIVÉ (fail-closed, jamais une clé jetable).
        encryptionKey: ctx.env.NF_TOTP_KEY,
      },
    }),
  ],
}));
```

### 3. Les endpoints sont FOURNIS — tu n'écris aucun controller

`mountTotpRoutes()` (`TotpController.ts#mountTotpRoutes`) monte quatre routes self-service dès que
`@nodefony/security` est chargé (le service `totp` est alors toujours enregistré). 2FA désactivé, ou
service non initialisé : elles répondent `503 2FA unavailable` :

| Route                                      | Corps      | Réponse                                        |
| ------------------------------------------ | ---------- | ---------------------------------------------- |
| `POST /nodefony/security/api/totp/enroll`  | —          | `{ secretBase32, otpauthUri }` — affichés 1×   |
| `POST /nodefony/security/api/totp/confirm` | `{ code }` | `{ recoveryCodes }` — affichés 1×              |
| `POST /nodefony/security/api/totp/disable` | —          | `{ ok: true }`                                 |
| `GET /nodefony/security/api/totp/status`   | —          | `{ enabled, pending, recoveryCodesRemaining }` |

Et côté login, deux routes du flux de session BFF (`mountSessionAuthRoutes()`,
`SessionAuthController.ts#mountSessionAuthRoutes`) :

| Route                                         | Corps                    | Réponse                                    |
| --------------------------------------------- | ------------------------ | ------------------------------------------ |
| `POST /nodefony/security/api/auth/login`      | `{ username, password }` | `200` + identité, **ou** `202 mfaRequired` |
| `POST /nodefony/security/api/auth/login/totp` | `{ code }`               | `200` + identité, `401`, ou `429`          |

Le `202` est un **défi**, pas un succès : `{ mfaRequired: true, methods: [...] }`. La liste
`methods` est **ouverte** — aujourd'hui `["totp"]` (`MFA_METHOD_TOTP`, exporté par `nodefony`),
demain une passkey ou un code par courriel s'y ajouteront sans rupture. Un client ne retient que
les méthodes qu'il sait conduire ; `NodefonyLogin` traite un défi sans aucune méthode connue comme
une réponse inattendue (erreur `server`), jamais comme un écran de code.

> [!WARNING]
> Les routes `totp/*` **n'ont pas** `bypassFirewall` (`TotpController.ts#TotpController`) : elles vivent dans la
> zone data plane et exigent une session BFF. Le sujet est **toujours** l'utilisateur courant, lu
> depuis la session (`TotpController.#currentSubject()`, `TotpController.ts#TotpController.#currentSubject`) — jamais un
> paramètre : on n'active ni ne désactive le 2FA d'autrui (anti-IDOR).

### 4. Ce qu'on observe

```bash
# 1) ENRÔLEMENT — session BFF requise. Le secret n'apparaît QU'ICI.
curl -s -b /tmp/jar -X POST http://localhost:5151/nodefony/security/api/totp/enroll
# {"secretBase32":"JBSWY3DPEHPK3PXPJBSWY3DP",
#  "otpauthUri":"otpauth://totp/Mon%20App:alice?secret=JBSWY3DPEHPK3PXPJBSWY3DP&issuer=Mon+App&algorithm=SHA1&digits=6&period=30"}
#  ↑ c'est cette URI que l'UI transforme en QR code. Le 2FA n'est PAS encore actif.

# 2) CONFIRMATION — le 1ᵉʳ code lu dans l'app prouve que le scan a marché.
curl -s -b /tmp/jar -H 'Content-Type: application/json' \
  -d '{"code":"492039"}' http://localhost:5151/nodefony/security/api/totp/confirm
# {"recoveryCodes":["K7M2P-9XQ4R","T3VBN-2HJKD", … 10 au total …]}
#  ↑ affichés UNE seule fois : au repos, seuls leurs condensats sont gardés.

curl -s -b /tmp/jar http://localhost:5151/nodefony/security/api/totp/status
# {"enabled":true,"pending":false,"recoveryCodesRemaining":10}
```

```bash
# 3) LOGIN — le mot de passe ne suffit plus : 202, pas 200.
curl -si -c /tmp/jar2 -H 'Content-Type: application/json' \
  -d '{"username":"alice","password":"…"}' \
  http://localhost:5151/nodefony/security/api/auth/login
# HTTP/1.1 202 Accepted
# {"mfaRequired":true,"methods":["totp"]}

# 4) L'identité n'est PAS établie tant que le code n'est pas donné.
curl -s -o /dev/null -w '%{http_code}\n' -b /tmp/jar2 \
  http://localhost:5151/nodefony/security/api/auth/me
# 401

# 5) Le second facteur ouvre la session.
curl -si -b /tmp/jar2 -c /tmp/jar2 -H 'Content-Type: application/json' \
  -d '{"code":"492039"}' \
  http://localhost:5151/nodefony/security/api/auth/login/totp | head -1
# HTTP/1.1 200 OK
```

## 🏗️ Les deux cérémonies — enrôlement, puis vérification

### L'enrôlement se fait en deux temps (et c'est volontaire)

Générer un secret ne suffit pas : il faut **prouver que l'utilisateur l'a bien enregistré** avant
d'exiger le second facteur — sinon on l'enferme dehors dès la prochaine connexion.

```mermaid
sequenceDiagram
  autonumber
  participant U as Utilisateur
  participant UI as Console « ma sécurité »
  participant C as TotpController
  participant S as totpOperations
  participant DB as Store de secrets

  U->>UI: « Activer la 2FA »
  UI->>C: POST …/totp/enroll (cookie de session)
  C->>S: beginTotpEnrollment(userId, account)
  S->>S: secret aléatoire 160 bits
  S->>S: encryptSecret(secret, clé AES)
  S->>DB: save({ secretEnc, confirmedAt: null })
  S-->>UI: { secretBase32, otpauthUri }
  UI-->>U: QR code + clé en clair (SEUL moment)
  U->>U: scanne avec son app d'authentification
  U->>UI: saisit le 1ᵉʳ code affiché
  UI->>C: POST …/totp/confirm { code }
  C->>S: confirmTotpEnrollment(userId, code)
  S->>DB: findByUser → secretEnc
  S->>S: decryptSecret + verifyTotp(code)
  S->>DB: update({ confirmedAt, recoveryCodes hachés, lastUsedStep })
  S-->>UI: { recoveryCodes } en clair, 1×
  UI-->>U: « Notez ces codes de secours »
```

Ce que le code garantit à chaque étape :

- **`beginTotpEnrollment()`** (`totpOperations.ts#beginTotpEnrollment`) écrit le secret **déjà chiffré** avec
  `confirmedAt: null` — l'état « en attente ». Il est **idempotent** : rappeler l'enrôlement écrase
  simplement le précédent non confirmé (l'utilisateur qui a raté son scan recommence, sans support).
- **`confirmTotpEnrollment()`** (`totpOperations.ts#confirmTotpEnrollment`) refuse si aucun enrôlement n'est en cours
  ou s'il est déjà confirmé, et **reste en attente** si le code est faux — aucun état intermédiaire
  bancal.
- Le pas qui a servi à confirmer est marqué **consommé** (`lastUsedStep: res.step`,
  `totpOperations.ts#confirmTotpEnrollment`) : le code de confirmation n'est pas rejouable comme premier code de login.

> [!TIP]
> Le HTTP ne laisse jamais fuir le détail : code faux, enrôlement absent, ou déjà confirmé donnent
> tous le **même** `400 Invalid or expired code` (`TotpController.confirm()`, `TotpController.ts#TotpController.confirm`).
> La cause fine reste côté serveur.

### La vérification au login

```mermaid
sequenceDiagram
  autonumber
  participant U as Navigateur
  participant A as AuthFlow
  participant T as TotpService
  participant DB as Store de secrets

  U->>A: login(identifiant, mot de passe)
  A->>A: throttle NIST, puis vérification du mot de passe
  A->>T: isEnabledFor(user)
  T->>DB: findByUser
  T-->>A: true
  A->>A: session.set("mfa:pending", user) — identité NON posée
  A-->>U: 202 { mfaRequired: true, methods: ["totp"] }
  U->>A: completeMfaLogin(code)
  A->>A: throttle sur l'identité en attente
  A->>T: verifyLogin(user, code)
  T->>DB: findByUser → secretEnc
  T->>T: decrypt + verifyTotp (fenêtre ±window)
  T->>T: anti-rejeu : step > lastUsedStep ?
  T->>DB: update({ lastUsedStep, lastUsedAt })
  T-->>A: { ok: true, method: "totp" }
  A->>A: défi consommé, puis session ouverte (ID régénéré)
  A-->>U: 200 { user }
```

Trois propriétés à retenir de `AuthFlow.completeMfaLogin()` (`authFlow.ts#AuthFlow.completeMfaLogin`) :

1. **Le défi vit en session, pas dans l'URL ni dans un jeton client** — clé `mfa:pending`
   (`authFlow.ts#AuthFlow.completeMfaLogin`), posée par le login, **consommée** avant l'ouverture de session
   (`authFlow.ts#AuthFlow.completeMfaLogin`).
2. **Le code à 6 chiffres est throttlé** comme un mot de passe — même backoff partagé
   (`AuthFlow.#resolveThrottler()`, `authFlow.ts#AuthFlow.#resolveThrottler`) : 10⁶ combinaisons se forcent brute en
   quelques minutes sans lui. Trop de tentatives → `429` + `Retry-After`.
3. **Un échec ne détruit pas le défi** — l'utilisateur qui s'est trompé de chiffre ressaisit ; il
   n'a pas à refaire son mot de passe.

### La fenêtre de dérive et l'anti-rejeu

Les deux horloges ne sont jamais parfaitement synchrones. `verifyTotp()` (`totpCrypto.ts#verifyTotp`)
balaie donc les tranches `T-window … T+window` et compare **en temps constant**
(`timingSafeEqual`, `totpCrypto.ts#verifyTotp`) — une comparaison naïve fuirait le préfixe correct par le
temps de réponse.

| `window` | Tolérance réelle | Codes acceptés simultanément | Verdict                                  |
| -------- | ---------------- | ---------------------------- | ---------------------------------------- |
| `0`      | aucune           | 1                            | Casse dès quelques secondes de dérive.   |
| `1`      | ±30 s            | 3                            | **Défaut** — la valeur de la RFC 6238.   |
| `2`      | ±60 s            | 5                            | Surface d'attaque ×1,7 pour peu de gain. |

Le contrepoids obligatoire, c'est l'**anti-rejeu** : la tranche qui a validé est mémorisée
(`ITotpSecret.lastUsedStep`, `ITotpSecret.ts#ITotpSecret.lastUsedStep`), et tout code d'une tranche **≤** à la dernière
consommée est refusé par la garde `lastUsedStep` (`totpOperations.ts#verifyTotpLogin`). Un code intercepté —
épaule, proxy, phishing en temps réel — est donc **mort dès qu'il a servi une fois**.

> [!WARNING]
> La fenêtre tolère la dérive d'horloge, elle ne la corrige pas. Un serveur sans NTP finit par
> dériver au-delà de ±30 s et **tous** les codes sont refusés, sans message explicite.

## 🔐 Le secret au repos — HKDF puis AES-256-GCM

### Pourquoi une dérivation de clé plutôt que la clé de config directement

La valeur de `totp.encryptionKey` est une chaîne d'application : passphrase, hex, base64, longueur
quelconque. AES-256 exige exactement **32 octets de haute entropie**. `deriveKey()`
(`runtime/secretCipher.ts#deriveKey`) passe donc le matériel dans **HKDF-SHA256** (RFC 5869) :

- **Déterministe** — tous les pods d'un cluster dérivent la **même** clé du même secret : un secret
  écrit par un pod se relit par les autres, sans réplication de clé.
- **Séparation de domaine** — chaque brique dérive avec un `salt`/`info` distinct. Le contexte TOTP
  est figé (`TOTP_DERIVATION`, `totpCipher.ts#TOTP_DERIVATION`) : un blob de webhook ne se déchiffre **jamais**
  avec la clé TOTP, par construction, même si la clé maître de config est la même.
- **Longueur libre en entrée** — une passphrase courte ne devient jamais une clé AES faible.

### Le format du blob

`encryptSecret()` (`runtime/secretCipher.ts#encryptSecret`) produit une chaîne opaque, préfixée par sa version :

```
gcm1.<base64url( iv‖tag‖ciphertext )>
      └ 12 o ┘└16 o┘
```

- **IV de 12 octets tiré à chaque chiffrement** (`runtime/secretCipher.ts#IV_BYTES`) — deux enrôlements du même
  secret donnent deux blobs différents.
- **GCM = chiffrement authentifié** : le tag de 16 octets fait échouer `decryptSecret()`
  (`runtime/secretCipher.ts#decryptSecret`) si le blob a été altéré **ou** si la clé est la mauvaise. GCM ne distingue
  pas les deux cas, par construction — toute manipulation du secret stocké est donc détectée.
- **Préfixe versionné `gcm1`** : une rotation d'algorithme future pourra cohabiter avec les secrets
  existants.

Le store, lui, ne voit que des octets : il ne déchiffre jamais rien (`ITotpSecret.secretEnc`,
`ITotpSecret.ts#ITotpSecret.secretEnc`).

### La politique de clé — bruyante en dev, fail-closed en production

`TotpService.#resolveKey()` (`totp.ts#TotpService.#resolveKey`) tranche au boot :

| Situation                    | Environnement | Comportement                                                        |
| ---------------------------- | ------------- | ------------------------------------------------------------------- |
| `totp.encryptionKey` fournie | tous          | Clé dérivée HKDF — cas nominal (`totp.ts#TotpService.#resolveKey`). |
| Clé absente                  | dev / test    | Clé **éphémère** + `WARNING` (`totp.ts#TotpService.#resolveKey`).   |
| Clé absente                  | production    | `CRITIC` + **2FA désactivé** (`totp.ts#TotpService.#resolveKey`).   |
| `store: "memory"` en prod    | production    | `WARNING` — secrets volatils, comptes verrouillés au reboot.        |

Le refus en production est délibéré : une clé éphémère chiffrerait des secrets **illisibles au
redémarrage suivant** et sur les autres pods — les utilisateurs seraient enfermés dehors, sans
message. Mieux vaut un 2FA absent et bruyant qu'un 2FA qui casse silencieusement en pleine nuit.

> [!CAUTION]
> Ne **jamais** modifier `TOTP_DERIVATION` (`totpCipher.ts#TOTP_DERIVATION`). Changer son sel ou son `info` rend
> illisibles **tous** les secrets déjà stockés — chaque utilisateur devra ré-enrôler.

## Les codes de récupération — perdre son téléphone

Un second facteur crée un risque neuf : **s'enfermer dehors**. Les codes de récupération sont la
sortie de secours — le NIST les classe comme _look-up secrets_ (SP 800-63B §5.1.2).

**Comment ils sont fabriqués** (`generateRecoveryCodes()`, `totpCrypto.ts#generateRecoveryCodes`) :

- 10 codes par défaut (`totp.recoveryCodes`), au format lisible `XXXXX-XXXXX` ;
- alphabet **sans caractères ambigus** — ni `I`, ni `L`, ni `O`, ni `U` (`totpCrypto.ts#unbiasedIndices`) : on les
  recopie à la main, souvent sous stress ;
- ~50 bits d'aléa chacun — non devinable, mais ce n'est **pas** un mot de passe humain.

**Comment ils sont stockés** : en condensat `sha256` (`hashRecoveryCode()`, `totpCrypto.ts#hashRecoveryCode`),
jamais en clair. Un `sha256` simple suffit ici, précisément parce que l'entrée est **aléatoire** (une
attaque par dictionnaire n'a rien à mordre) — contrairement à un mot de passe, qui exige Argon2id.

**Comment ils sont consommés** : au login, si le code présenté n'est pas un TOTP valide,
`verifyTotpLogin()` cherche une correspondance parmi les condensats — **en temps constant sur chaque
entrée**, et sans court-circuit à la première trouvaille (`matchRecoveryCode()`,
`totpCrypto.ts#matchRecoveryCode`). Le code trouvé est **retiré de la liste** (`totpOperations.ts#verifyTotpLogin`) : usage
unique, strictement.

La saisie est tolérante — casse et tirets ignorés à la normalisation (`totpCrypto.ts#unbiasedIndices`) :
`k7m2p9xq4r` vaut `K7M2P-9XQ4R`.

> [!TIP]
> `recoveryCodesRemaining` (route `…/totp/status`) est l'indicateur qui compte : c'est lui qui dit
> **qui va se verrouiller** au prochain changement d'appareil. Il est exposé jusque dans la vue
> admin, sans jamais exposer les condensats.

## ⚙️ Configuration et mises en situation

La section `totp` du schéma Zod (`config.ts#securityConfigSchema`) — validée au boot, donc une valeur hors bornes
échoue **au démarrage**, pas au premier login :

| Option          | Type                         | Défaut | Effet                                                                          |
| --------------- | ---------------------------- | ------ | ------------------------------------------------------------------------------ |
| `enabled`       | `boolean`                    | `true` | Coupe le 2FA : service inerte, routes en `503` (`totp.ts#TotpService.#build`). |
| `issuer`        | `string?`                    | —      | Nom affiché dans l'app d'authentification. Omis = nom de l'app.                |
| `algorithm`     | `"SHA1"\|"SHA256"\|"SHA512"` | `SHA1` | Fonction HMAC. `SHA1` = compat maximale (`config.ts#totpSchema`).              |
| `digits`        | `int` 6–8                    | `6`    | Longueur du code (RFC 4226 §5.3 : 6 minimum).                                  |
| `period`        | `int` > 0                    | `30`   | Durée de vie d'un code, en secondes.                                           |
| `window`        | `int` ≥ 0                    | `1`    | Tolérance de dérive, en pas (`config.ts#totpSchema`).                          |
| `recoveryCodes` | `int` > 0                    | `10`   | Nombre de codes générés à l'activation (`config.ts#passkeysSchema`).           |
| `encryptionKey` | `string?`                    | —      | Clé de chiffrement du secret au repos (`config.ts#totpSchema`).                |
| `store`         | `string`                     | `auto` | Backend de persistance du secret (`config.ts#passkeysSchema`).                 |

### Situation 1 — un utilisateur active la 2FA sur son compte

C'est le cas nominal, et il ne demande **aucune configuration** au-delà de la clé : les routes
self-service sont déjà là, la console Studio les consomme déjà (`/nodefony/profile`).

```typescript
use("@nodefony/security", {
  totp: { encryptionKey: ctx.env.NF_TOTP_KEY },
});
```

| L'utilisateur fait…              | Ce qu'il observe                                                     |
| -------------------------------- | -------------------------------------------------------------------- |
| clique « Activer »               | QR code + clé base32 copiable, 2FA **pas encore actif**              |
| saisit le 1ᵉʳ code               | 10 codes de récupération à noter, badge « 2FA active »               |
| se déconnecte puis se reconnecte | après le mot de passe : écran « code à 6 chiffres » (réponse `202`)  |
| quitte la page sans confirmer    | rien n'est armé — un `enroll` suivant écrase simplement le brouillon |

### Situation 2 — exiger une re-vérification avant une action sensible

Le second facteur validé au login ne dit rien de **qui est devant l'écran dix minutes plus tard**
(poste laissé ouvert, session volée). Pour une suppression de compte ou une rotation de clés, on
redemande le code : c'est le _sudo mode_.

**La voie déclarative** — une étiquette sur la route, qui lit ce que la session a retenu à son
ouverture (quand, et avec quels moyens) :

```typescript
import { Post, RequireAuthentication } from "@nodefony/framework";

@Post("/delete")
@RequireAuthentication({ maxAge: 300, amr: ["otp"] }) // connexion < 5 min, avec le code
async remove() { … }
```

Une connexion trop ancienne ou sans le code reçoit un **401** dont le `WWW-Authenticate` porte
`error="insufficient_user_authentication"` (RFC 9470) : le client redemande une connexion — mot de
passe puis code — et rejoue l'action. Évaluée APRÈS `@IsGranted` : un rôle absent reste un 403.
Une session qui ne dit pas comment elle a été ouverte est refusée.

**La voie composée** — quand le code doit être saisi DANS l'action, sans repasser par la page de
connexion, à partir du service public `TotpService.verifyLogin()` (`totp.ts#TotpService.verifyLogin`) :

```typescript
import { controller, Controller, Post } from "@nodefony/framework";
import type { TotpService } from "@nodefony/security";

@controller("/api/secure/account")
class DangerController extends Controller {
  @Post("/delete")
  async remove() {
    const totp = this.get<TotpService>("totp");
    const code = (this.body as { code?: unknown }).code;
    // Zone protégée : le firewall a déjà authentifié. On exige la PREUVE FRAÎCHE.
    if (!totp?.isEnabled() || typeof code !== "string") {
      return this.renderJson({ error: "2FA required" }, 403);
    }
    const proof = await totp.verifyLogin(this.context.user as string, code);
    if (!proof.ok) {
      return this.renderJson({ error: "Invalid code" }, 403);
    }
    // … l'action destructrice ici …
    return this.renderJson({ ok: true });
  }
}
```

L'anti-rejeu joue en ta faveur : le code utilisé pour cette action ne pourra plus être rejoué pour
une autre. Variante **sans** TOTP, purement déclarative, si la re-saisie du mot de passe te suffit :
une zone firewall en `mode: "all"` avec `["session", "userpassword"]` — voir
[firewall](firewall.md).

### Situation 3 — le contre-exemple piégeux : « durcir » les paramètres

La tentation est grande de monter `digits: 8` et `algorithm: "SHA512"` pour « renforcer ». C'est un
piège d'interopérabilité :

```typescript
totp: { algorithm: "SHA1", digits: 6 },     // ✅ lu par toutes les apps
totp: { algorithm: "SHA512", digits: 8 },   // ❌ Google Authenticator ignore ces paramètres
```

L'URI `otpauth://` transporte bien `algorithm` et `digits` (`buildOtpauthUri()`,
`totpCrypto.ts#buildOtpauthUri`), mais plusieurs applications grand public les **ignorent** et calculent en
`SHA1`/6 chiffres. Résultat : le QR est scanné, l'app affiche un code… systématiquement refusé, sans
que rien ne semble anormal. Le gain de sécurité réel est par ailleurs nul — l'anti-rejeu et le
throttle bornent déjà les tentatives bien avant l'espace des codes.

## L'entité de persistance — un secret par utilisateur

Le modèle est volontairement minimal : **clé naturelle = `userId`**, `save` est un upsert
(`ITotpSecretStore`, `ITotpSecretStore.ts#ITotpSecretStore`). Pas d'identifiant de ligne, pas d'index secondaire —
tout accès passe par la clé primaire.

**`userId` vaut `IUser.identifier`, jamais `IUser.id`** — la même clé que la session et les jetons,
et elle est immuable. Les deux sont des chaînes : un appelant qui passe l'`id` ne se fait pas
refuser, il vise une clé vide et reçoit un succès qui n'a rien touché. Le plan d'administration,
qui adresse les comptes par leur `id`, traduit donc d'abord l'`id` en `identifier`
(`resolveSubject`, `SecurityAdminApi.ts#resolveSubject`).

**Le secret disparaît avec le compte.** Supprimer un compte (plan d'administration ou
`security:user:delete`) passe par `UserService.delete`, qui émet `onUserRevoked`
(`reason: "deleted"`) ; la cascade retire le secret
TOTP et les passkeys (`cascadeUserRevocation`, `userRevocationCascade.ts#cascadeUserRevocation`). Sans elle, un compte
recréé sous le même identifiant hériterait du second facteur de l'ancien titulaire. Un compte
seulement désactivé ou verrouillé garde ses facteurs.

Spécification logique de la table (`TOTP_SECRET_TABLE`, `totpSecretEntity.ts#TOTP_SECRET_TABLE`), déclinée par
dialecte via le colKit :

| Colonne         | Rôle                                            | SQLite             | PostgreSQL | MySQL / MariaDB |
| --------------- | ----------------------------------------------- | ------------------ | ---------- | --------------- |
| `userId` **PK** | Propriétaire (clé naturelle)                    | `text`             | `text`     | `varchar(512)`  |
| `secretEnc`     | Secret `K` **chiffré** (blob opaque)            | `text`             | `text`     | `text`          |
| `algorithm`     | `SHA1` / `SHA256` / `SHA512`                    | `text`             | `text`     | `text`          |
| `digits`        | Longueur du code                                | `integer`          | `integer`  | `int`           |
| `period`        | Durée d'un code (s)                             | `integer`          | `integer`  | `int`           |
| `recoveryCodes` | Condensats des codes **non consommés**          | `text` (mode json) | `jsonb`    | `json`          |
| `confirmedAt`   | Activation (epoch ms) ou `null` = en attente    | `integer`          | `bigint`   | `bigint`        |
| `lastUsedStep`  | Dernière tranche `T` validée (**pas** une date) | `integer`          | `bigint`   | `bigint`        |
| `createdAt`     | Création (epoch ms)                             | `integer`          | `bigint`   | `bigint`        |
| `lastUsedAt`    | Dernier usage réussi (epoch ms) ou `null`       | `integer`          | `bigint`   | `bigint`        |

Deux pièges de lecture, signalés dans l'entité elle-même :

- `lastUsedStep` est un **numéro de tranche RFC 6238**, pas un horodatage — d'où le type `int`
  partout, quand les vraies dates sont en `int64` (`totpSecretEntity.ts#TotpSecretRow.algorithm`).
- Un epoch en millisecondes **déborde** un `integer` 32 bits → `bigint` en PostgreSQL et MySQL
  (SQLite, lui, a des INTEGER 64 bits).

### Les backends disponibles

| Backend    | Enregistré par                                                           | Durabilité                          | État                 |
| ---------- | ------------------------------------------------------------------------ | ----------------------------------- | -------------------- |
| `memory`   | builtin (`totpSecretStoreRegistry.ts`)                                   | **volatile** — perdu au redémarrage | ✅ dev / tests       |
| `drizzle`  | `@nodefony/drizzle` (`registerStores.ts#registerDrizzleFrameworkStores`) | durable, partagé entre pods         | ✅ 3 dialectes SQL   |
| `mongoose` | `@nodefony/mongoose` (`registerStores.ts`)                               | durable, partagé entre pods         | ✅ MongoDB           |
| `redis`    | —                                                                        | —                                   | ⏳ manquant, à venir |

Une application peut donc activer le 2FA **entièrement sur MongoDB**, sans charger d'ORM SQL : une
application choisit son ORM, elle ne choisit pas de se passer du second facteur.

Reste une absence, et c'est un **manque**, pas un choix de périmètre.

`redis` le portera **en opt-in explicite, jamais choisi par `auto`** — exactement le régime des
passkeys qu'il porte déjà. Un secret TOTP est de la même famille qu'un credential passkey : une
petite valeur, durable, relue à chaque authentification, dont la perte verrouille l'utilisateur
dehors. Porter l'un et refuser l'autre au nom du « cache évincible » serait incohérent : le risque
est identique, et il est déjà assumé, avec son avertissement — sur Redis, la persistance devient la
responsabilité de l'exploitant (AOF, pas d'éviction sur ces clés).

Côté `mongoose`, le store est **100 % portable** lui aussi : tout passe par le contrat
`IRepository` et le helper `paginate()` d'orm-core, sans query native
(`MongooseTotpSecretStore.ts`). Le modèle « un secret par utilisateur » y est porté par la clé
primaire (`_id` = `userId`) — donc l'unicité existe dès le premier document, sans index construit
en tâche de fond.

Côté `drizzle`, les **trois dialectes** sont portés — `TOTP_PORTED` vaut l'ensemble des dialectes
(`registerStores.ts#TOTP_PORTED`) : SQLite, PostgreSQL, MySQL/MariaDB. Le store n'écrit **aucun SQL natif**,
tout passe par le contrat `IRepository` (`DrizzleTotpSecretStore`, `DrizzleTotpSecretStore.ts#DrizzleTotpSecretStore`)
— c'est ce qui rend la portabilité gratuite.

**Comment le backend est choisi.** `store: "auto"` (le défaut) suit l'infra déclarée puis les
adapters réellement chargés (`TotpService.#resolveStore()`, `totp.ts#TotpService.#resolveStore`) :

1. `NF_STORE` (override global de banc de charge), s'il est enregistré ici ;
2. infra base de données déclarée (`NF_DATABASE_URL`) → `drizzle` ;
3. sinon, backend local persistant chargé → `drizzle` (SQLite) ;
4. sinon **repli `memory`, annoncé** — jamais silencieux.

Un `store` **explicite** introuvable, en revanche, ne se replie pas : `CRITIC` en dev, boot avorté en
production (`totp.ts#TotpService.#resolveStore`). Une faute de frappe ne dégrade jamais la sécurité en douce.

## Le listing paginé des enrôlements

Question d'exploitation : « quelle est la **couverture** 2FA, et qui est resté bloqué en attente de
confirmation ? » Un secret jamais confirmé ne protège personne, et c'est invisible depuis la fiche
d'un seul utilisateur.

`ITotpSecretStore.listPage()` (`ITotpSecretStore.ts#ITotpSecretStore.listPage`) répond, avec trois garanties :

- **pagination native au store** — jamais de parcours complet en mémoire ; l'ordre est contractuel
  (`createdAt` DESC, départagé par `userId` ASC) ;
- **filtres appliqués côté backend** — `confirmed` (activés / en attente) et `q` (préfixe d'`userId`,
  donc indexable : le critère `$like` est **ancré à gauche**, `DrizzleTotpSecretStore.ts#DrizzleTotpSecretStore.#listCriteria`) ;
- **la vue ne peut pas porter de secret** — `ITotpEnrollmentSummary` (`ITotpSecretStore.ts#ITotpEnrollmentSummary`)
  n'a ni `secretEnc` ni les condensats de récupération, seulement leur **nombre**
  (`recoveryCodesLeft`).

Ce dernier point est une garantie **de contrat**, pas une redaction faite à l'affichage : quel que
soit le backend, ces champs ne peuvent pas remonter par ce chemin, même si un appelant les demandait
(`toTotpEnrollment()`, `MemoryTotpSecretStore.ts#toTotpEnrollment`). C'est ce qu'exerce le banc de contrat partagé.

`countEnrollments()` (`ITotpSecretStore.ts#ITotpSecretStore.countEnrollments`) donne le KPI de couverture sans énumérer une seule
ligne.

## 🧰 API publique

Tout est exporté depuis `@nodefony/security` — signatures complètes dans `.ai/symbols.json`.

**Le service** (`TotpService`, `totp.ts#TotpService`), résolu par nom dans le container (`"totp"`) :

| Méthode                                                         | Rôle                                                         |
| --------------------------------------------------------------- | ------------------------------------------------------------ |
| `isEnabled()` (`totp.ts#TotpService.isEnabled`)                 | 2FA opérationnel (activé en config **et** boot réussi).      |
| `beginEnrollment()` (`totp.ts#TotpService.beginEnrollment`)     | Démarre l'enrôlement → secret + URI `otpauth://`, 1×.        |
| `confirmEnrollment()` (`totp.ts#TotpService.confirmEnrollment`) | Confirme par un 1ᵉʳ code → active + codes de récupération.   |
| `verifyLogin()` (`totp.ts#TotpService.verifyLogin`)             | Vérifie un code TOTP **ou** de récupération. Ne lève jamais. |
| `disable()` (`totp.ts#TotpService.disable`)                     | Retire secret et codes.                                      |
| `status()` (`totp.ts#TotpService.status`)                       | `{ enabled, pending, recoveryCodesRemaining }`.              |
| `isEnabledFor()` (`totp.ts#TotpService.isEnabledFor`)           | Raccourci du flux de login (`false` si le 2FA est inerte).   |
| `listPage()` (`totp.ts#TotpService.listPage`)                   | Page d'enrôlements (data plane admin).                       |
| `countEnrollments()` (`totp.ts#TotpService.countEnrollments`)   | Compte filtré, sans énumération.                             |

**Les opérations pures**, si tu veux le 2FA **sans** le service (test, script, autre transport) —
elles prennent leurs dépendances en argument : `beginTotpEnrollment()`, `confirmTotpEnrollment()`,
`verifyTotpLogin()`, `disableTotp()`, `totpStatus()` (`totpOperations.ts#totpStatus`).

**Les primitives crypto**, pour écrire un client ou un banc de test : `totpCode()`
(`totpCrypto.ts#totpCode`), `base32Decode()` (`totpCrypto.ts#base32Decode`), `deriveTotpKey()`
(`totpCipher.ts#deriveTotpKey`).

```typescript
// Calculer le code attendu côté « application d'authentification » — exactement
// ce que fait le banc e2e drizzle pour piloter un vrai login.
import { totpCode, base32Decode } from "@nodefony/security";
const code = totpCode(base32Decode(secretBase32), { epochMs: Date.now() });
```

## 🧩 Extension — brancher son propre store

Le registre découple le cœur du backend : implémente `ITotpSecretStore`
(`ITotpSecretStore.ts#ITotpSecretStore`), enregistre la fabrique, sélectionne-la en config.

```typescript
import { registerTotpStore, type ITotpSecretStore } from "@nodefony/security";

registerTotpStore("mon-backend", ({ container, config }) => {
  return new MonTotpStore(container, config.totp.period);
});
// puis : use("@nodefony/security", { totp: { store: "mon-backend" } })
```

Six méthodes à tenir : `findByUser`, `save` (upsert), `update` (patch **partiel** — un champ absent
ne doit **pas** être écrasé à `null`), `delete`, `listPage`, `countEnrollments`. Le contrat de
listing se prouve en branchant le banc partagé sur ton store (voir la section Tests) — c'est lui qui
vérifie que ta projection n'expose ni secret ni condensat.

## 📜 Normes appliquées

| Domaine                     | Norme                    | Ancrage dans le code                                                        |
| --------------------------- | ------------------------ | --------------------------------------------------------------------------- |
| TOTP (algorithme)           | RFC 6238 §4              | `totpCode()` (`totpCrypto.ts#totpCode`)                                     |
| HOTP + troncature dynamique | RFC 4226 §5.3            | `hotp()` (`totpCrypto.ts#hotp`), masque `0x7f` (`totpCrypto.ts#hotp`)       |
| Taille du secret (≥ 128 b)  | RFC 4226 R6              | `TOTP_DEFAULTS.secretBytes` = 20 (`totpCrypto.ts#TOTP_DEFAULTS`)            |
| Fenêtre de dérive           | RFC 6238 §5.2            | `verifyTotp()` (`totpCrypto.ts#verifyTotp`)                                 |
| Anti-rejeu du code          | RFC 6238 §5.2            | garde `lastUsedStep` (`totpOperations.ts#verifyTotpLogin`)                  |
| Encodage du secret          | RFC 4648 (base32)        | `base32Encode()` (`totpCrypto.ts#base32Encode`)                             |
| Dérivation de clé           | RFC 5869 (HKDF)          | `deriveKey()` (`runtime/secretCipher.ts#deriveKey`)                         |
| Nonce GCM 96 bits           | NIST SP 800-38D §5.2.1.1 | `IV_BYTES` (`runtime/secretCipher.ts#IV_BYTES`)                             |
| Codes de secours            | NIST SP 800-63B §5.1.2   | `generateRecoveryCodes()` (`totpCrypto.ts#generateRecoveryCodes`)           |
| Backoff des tentatives      | NIST SP 800-63B          | `AuthFlow.completeMfaLogin()` (`authFlow.ts#AuthFlow.completeMfaLogin`)     |
| Rate limit (429)            | RFC 6585                 | `429` + `Retry-After` (`SessionAuthController.ts#SessionAuthController.me`) |

Les **vecteurs de test de la RFC 6238 (Appendix B)** sont rejoués en test sur les trois fonctions de
hachage — c'est la preuve d'interopérabilité, pas une auto-évaluation.

## ⚡ Performance & mémoire

Le 2FA est un chemin **froid** : il ne coûte rien tant qu'on ne se connecte pas.

- **Sur le login nominal** (2FA absent ou désactivé) : `AuthFlow.#resolveTotp()` (`authFlow.ts#AuthFlow.#resolveTotp`)
  résout le service **une seule fois** puis met le résultat en cache. Service absent ⇒ `null` ⇒
  **zéro accès au store**, zéro allocation par login.
- **Aucun coût par requête** : le TOTP n'est pas un authenticator du firewall, il ne s'exécute donc
  jamais dans le pipeline HTTP/WS.
- **Allocation paresseuse du store** : la `Map` de `MemoryTotpSecretStore`
  (`MemoryTotpSecretStore.ts#MemoryTotpSecretStore.#byUser`) n'existe que si le 2FA est activé — le service ne construit rien
  quand `totp.enabled` est `false` (`totp.ts#TotpService.#build`).
- **Le coût réel d'une vérification** : ≤ `2·window + 1` HMAC (3 par défaut) + un déchiffrement
  AES-GCM. De l'ordre de la microseconde — négligeable devant le hachage Argon2id du mot de passe
  qui l'a précédé.
- **Arrêt propre** : si le store sait se vider sur disque, `TotpService.#shutdown()` (`totp.ts#TotpService.#shutdown`)
  le déclenche à `onTerminate` — aucune écriture en attente perdue.

## 📡 Observabilité — Studio

| Écran                                 | Ce qu'il montre                                                                   |
| ------------------------------------- | --------------------------------------------------------------------------------- |
| **Profil** `/nodefony/profile`        | Carte 2FA self-service : statut, activation par QR, désactivation.                |
| **Utilisateur** `/nodefony/users/:id` | Vue admin : statut 2FA + **réinitialisation** (appareil perdu). Pas d'enrôlement. |
| **Stores** `/nodefony/stores`         | Backend résolu pour la brique `totp` + emplacement physique.                      |
| **Login** `/nodefony/login`           | La phase « code à 6 chiffres » du step-up (réponse `202`).                        |

Le data plane admin correspondant, gardé par `ROLE_NODEFONY_ADMIN` :

- `GET /nodefony/security/api/totp/list` — couverture 2FA paginée, `?q=` = préfixe d'`userId`
  (`SecurityAdminApi.ts#createSecurityAdminApi`).
  Réponse **honnête** si le 2FA est désactivé : `{ enabled: false, items: [] }`, jamais une erreur —
  la console doit pouvoir afficher « 2FA désactivé ».
- `GET /nodefony/security/api/users/{id}/totp` — statut d'un utilisateur (`SecurityAdminApi.ts#createSecurityAdminApi`).
- `POST /nodefony/security/api/users/{id}/totp/disable` — reset admin, **audité**
  (`SecurityAdminApi.ts#createSecurityAdminApi`).

Ces deux routes répondent `503` si le service `users` manque : sans lui, l'`id` ne se traduit pas en
clé de sujet, et agir quand même rendrait un faux succès.

L'admin peut **désactiver**, jamais **activer** pour autrui : le secret se scanne sur l'appareil de
l'utilisateur, lui seul peut l'armer.

Côté journal d'audit, cinq actions tracent le cycle : `login.mfa_required` (`authFlow.ts#AuthFlow.login`),
`login.success` avec `reason: "totp"` ou `"recovery"` (`authFlow.ts#AuthFlow.login`), `login.failure` avec
`reason: "mfa_invalid"` (`authFlow.ts#AuthFlow.completeMfaLogin`), `user.totp_enabled` quand le titulaire active son
facteur (`totp.ts#TotpService.confirmEnrollment`), et `user.totp_disabled` — par le titulaire (`totp.ts#TotpService.disable`,
`viaAdmin: false`) ou par un administrateur (`SecurityAdminApi.ts#createSecurityAdminApi`, `viaAdmin: true`). Les
deux gestes du titulaire portent l'IP, le navigateur et l'identifiant de la requête.

## ⚠️ Pièges (symptôme → cause → correction)

| Symptôme                                                      | Cause (dans le code)                                                                       | Correction                                                         |
| ------------------------------------------------------------- | ------------------------------------------------------------------------------------------ | ------------------------------------------------------------------ |
| 2FA inactif en production, `CRITIC` au boot                   | `totp.encryptionKey` absente — fail-closed (`totp.ts#TotpService.#resolveKey`)             | `npx nodefony security:secrets`, puis câbler `ctx.env.NF_TOTP_KEY` |
| Tous les secrets illisibles après déploiement                 | Clé éphémère (dev) ou `TOTP_DERIVATION` modifié                                            | Clé **stable** partagée ; ne jamais toucher au contexte HKDF       |
| Secrets perdus à chaque redémarrage                           | Store résolu en `memory` (aucun adapter durable chargé)                                    | Charger `@nodefony/drizzle` ou déclarer `NF_DATABASE_URL`          |
| Code « juste » systématiquement refusé                        | Horloge décalée de plus d'un pas (fenêtre = ±30 s)                                         | Synchroniser NTP serveur **et** téléphone                          |
| Le QR est scanné mais aucun code ne passe                     | `digits`/`algorithm` non standard, ignorés par l'app                                       | Rester en `SHA1` / 6 chiffres                                      |
| `202` au login au lieu de `200`                               | Comportement **attendu** : second facteur requis                                           | Enchaîner sur `POST …/auth/login/totp`                             |
| `…/auth/me` rend `{ user: null }` juste après le mot de passe | L'identité n'est posée qu'après le 2ᵉ facteur (`authFlow.ts#AuthFlow.login`)               | Terminer le step-up                                                |
| `429` pendant la saisie du code                               | Throttle NIST dans `AuthFlow.completeMfaLogin()` (`authFlow.ts#AuthFlow.completeMfaLogin`) | Respecter `Retry-After` — attendu sous attaque                     |
| `503 2FA unavailable` sur `…/totp/*`                          | Service absent ou `isEnabled()` faux (`TotpController.ts#ITotpManager.isEnabled`)          | Vérifier `totp.enabled` + la clé + les logs de boot                |
| Utilisateur bloqué, plus aucun code                           | Codes de récupération épuisés                                                              | Reset admin via `…/users/{id}/totp/disable`, puis ré-enrôlement    |
| Même code accepté deux fois                                   | Impossible — anti-rejeu `lastUsedStep` (`totpOperations.ts#verifyTotpLogin`)               | —                                                                  |
| Code de récupération réutilisable                             | Impossible — retiré du stock à l'usage (`totpOperations.ts#verifyTotpLogin`)               | Régénérer un lot en ré-enrôlant si le stock est bas                |

## 🧪 Tests & couverture

Quatre familles couvrent la brique — les **chiffres exacts vivent dans la carte de l'aperçu**
(régénérée par `gen-counters.mjs` depuis vitest, jamais figée ici) :

- **unitaires** — `totpCrypto` (vecteurs RFC 6238 Appendix B sur SHA1/256/512, troncature, base32,
  fenêtre, format `otpauth://`, codes de récupération), `totpOperations` (enrôlement, confirmation,
  anti-rejeu, récupération, statut), `totpCipher` (round-trip AES-GCM, altération détectée,
  dérivation HKDF), `totpSecretStore` (CRUD par `userId`, snapshot/restore), `mfaStepUp` (le
  step-up de login : défi PENDING, identité non posée, throttle) ;
- **banc de contrat** — `totpPaginationContract` (`tests/support/totpPaginationContract.ts`) :
  seed déterministe de 10 enrôlements, exécuté à l'identique sur **tous** les backends. Il porte une
  exigence de **sécurité**, pas seulement de pagination : un backend qui élargirait sa projection
  (secret ou condensats) échoue ici ;
- **intégration** — `totp-store-sqlite` : le même banc branché sur `DrizzleTotpSecretStore` ;
- **E2E base réelle** — `totp-flow-e2e` rejoue le **flux complet** (enrôlement → confirmation →
  login anti-rejeu → code de récupération → désactivation) sur le store Drizzle, pas un CRUD isolé ;
  `totp-store-postgres.e2e` et `totp-store-mysql.e2e` rejouent le contrat sur PostgreSQL et
  MySQL/MariaDB réels (gatés par `NF_PG_URL` / `NF_MYSQL_URL` — sans eux, ces suites **se skippent**,
  et un skip compte comme vert).

**Ce qui manque, dit franchement** : aucun test d'**attaque** dédié (`*.attack.test.ts`) sur le
TOTP — brute-force du code sous throttle, énumération par la latence, rejeu inter-pod — et aucun
test de **charge/mémoire** propre à la brique. La coquille de boot `service/totp.ts` (I/O de
câblage) n'est pas couverte en unitaire ; c'est le banc e2e qui l'exerce indirectement.

Skills utiles : `nodefony-security-review` (mode red-team, pour combler les tests d'attaque),
`nodefony-load-test` (charge). Couverture : `npm run coverage` dans `@nodefony/security`.

## 🔗 Pour aller plus loin

- ⬆️ **Retour au hub** : [Sécurité — vue d'ensemble](index.md) · [Toute la documentation](../../../../../docs/index.md)
- Le facteur **résistant au phishing**, la suite logique → [WebAuthn / passkeys](webauthn.md)
- Où le step-up s'insère (zones, Zero Trust, `mode: "all"`) → [Firewall](firewall.md)
- Le 1ᵉʳ facteur : mot de passe, Basic, throttle NIST → [Authenticators](authenticators.md)
- Ce que l'audit enregistre du cycle 2FA → [Autorisation](authorization.md)
- Termes croisés (facteur, step-up, BFF, Zero Trust) → [Lexique](lexique.md)
