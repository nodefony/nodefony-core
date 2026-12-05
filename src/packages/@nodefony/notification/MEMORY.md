# MEMORY.md — @nodefony/notification

> Internals pour une IA en cours de session. Ultra-concis, zéro prose, zéro
> date : ce fichier décrit la vérité COURANTE du code — l'historique est dans
> `git log`. Mettre à jour = éditer la section concernée EN PLACE.

## Purpose

Joindre un utilisateur — envoi direct par canal ou notification routée, rangée en base avant l'envoi. ADR-0031 N2-N4.

## Core Components

| Symbole                                          | Fichier                                            | Rôle                                                                                                    |
| ------------------------------------------------ | -------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `NotificationModule`                             | `index.ts`                                         | classe Module — `@services`, valide la config                                                           |
| `NotificationService`                            | `nodefony/service/NotificationService.ts`          | clé conteneur `notification` ; cycle de vie + résolution du store                                       |
| `Notifier`                                       | `nodefony/src/Notifier.ts`                         | moteur PUR (horloge/minuteur/ids/journal injectés) — testé sans Kernel                                  |
| `OutboxWriter`                                   | `nodefony/src/OutboxWriter.ts`                     | crochets SYNC `put`/`remove` de la file → écritures async ordonnées                                     |
| `MemoryChannel`                                  | `nodefony/src/channels/MemoryChannel.ts`           | faux canal public (tests d'app), `deliveries` + verdict dicté                                           |
| `MailChannel`                                    | `nodefony/src/channels/MailChannel.ts`             | canal `mail` SMTP ; transport fabriqué au 1ᵉʳ `deliver`, une fois                                       |
| `checkMailMessage`                               | idem                                               | forme + CR/LF d'en-tête refusés ; rend l'expéditeur résolu                                              |
| `classifyMailError`                              | idem                                               | `permanent` true→failed / false→retry ; sinon code réseau→retry                                         |
| `checkAttachments`                               | `nodefony/src/channels/mailAttachments.ts`         | pièces : forme `deposit` (content                                                                       | source+key) ou `stored` (base64 | source+key), D2+D4 |
| `findRepeatedInlineReferences`                   | idem                                               | `cid` déclarés cités ≥ 2× dans le HTML → paires à plat `[cid, n…]` ; `validate` → WARNING, jamais refus |
| `prepareMailMessage`                             | idem                                               | forme rangée : octets → base64 UNE fois ; sans pièce = même référence                                   |
| `resolveAttachments`                             | idem                                               | à l’envoi : base64 décodé, références lues avec `maxBytes` restant, recompte                            |
| `DiskAttachmentSource`                           | `nodefony/src/attachments/DiskAttachmentSource.ts` | lecteur `disk` : `check` lexical, `realpath` racine+cible, lecture ≤ maxBytes+1                         |
| `isInsideRoot`                                   | idem                                               | appartenance stricte, grammaire injectable (`path.win32`)                                               |
| `IAttachmentSource`, `IAttachmentSourceRegistry` | `nodefony/interfaces/IAttachmentSource.ts`         | `check?(key)` + `read(key,{maxBytes})` ; registre nom → type de clé (`disk`)                            |
| `readMailConnection`                             | idem                                               | URL nettoyée (`FORBIDDEN_URL_KEYS`) + `display` sans identifiants                                       |
| `IMailMessage`                                   | `nodefony/interfaces/IMailMessage.ts`              | entrée `mail` du registre ; `IMailTransport` = seam de test                                             |
| `INotificationChannel`                           | `nodefony/interfaces/INotificationChannel.ts`      | `name` + `deliver(message, IChannelDelivery)` → `DeliveryOutcome`                                       |
| `INotificationChannelRegistry`                   | idem                                               | registre AUGMENTABLE nom → type de message (typage de `send`)                                           |
| `notificationConfigSchema`                       | `nodefony/config/config.ts`                        | source unique des défauts                                                                               |
| `TemplateComposer`                               | `nodefony/src/templates/TemplateComposer.ts`       | PUR : gabarit Eta par langue → `{subject,text,html}` ; 2 moteurs Eta                                    |
| `createLinkBuilder`                              | idem                                               | `link("/x")` depuis `publicUrl`, jamais `Host` ; refuse hors origine                                    |
| `DEFAULT_HTML_LAYOUT`                            | `nodefony/src/templates/defaultLayout.ts`          | mise en page `@layout` ; `LAYOUT_PALETTE` = couleurs Keycloak `nodefony`                                |
| `IComposedMessage`, `TemplateMessage`            | `nodefony/interfaces/IComposedMessage.ts`          | `sendTemplate` : message SANS subject/text/html (venus du gabarit)                                      |

## Config

`publicUrl` (null, http(s) sans requête/fragment/identifiants, env `NF_NOTIFICATION_PUBLIC_URL`) · `enabled` · `mail.url` (null, `smtp://`|`smtps://`, secret, env `NF_NOTIFICATION_MAIL_URL`) · `mail.from` (null, env `NF_NOTIFICATION_MAIL_FROM`) · `mail.attachments.{maxInlineBytes 262144, maxTotalBytes 13631488, maxCount 20, root null}` (refine inline ≤ total) · `store` (`auto`|`memory`|`drizzle`|`mongoose`, env `NF_NOTIFICATION_STORE`) · `maxQueue` 1000 · `maxConcurrent` 4 · `maxRetries` 5 · `leaseMs` 300000 · `sweepIntervalMs` 60000. `refine` : `leaseMs >= 2*sweepIntervalMs`. Surcharge env : `NF__NOTIFICATION__<CHEMIN>`.

## Behaviors

- Cycle : `onBoot` → `#open()` résout le store (`resolveAutoStore("durable", …)`, `registerStoreResolution`) puis `Notifier.start(outbox|null)` ; `onReady` → `recover()` (1ᵉʳ balayage + périodique) ; `onTerminate` → `stop()`. `enabled:false` → aucun écouteur.
- Store : prod + store nommé introuvable → throw `NOTIFICATION_STORE_UNAVAILABLE` ; ailleurs CRITIC + repli mémoire. `memory` en prod → WARNING `durableStoreRemedy`.
- Dépôt mémoire : `queue.enqueue(msg, channel, {messageId, delayMs})`, dans `afterCommit` si transaction.
- Dépôt durable : `outbox.insert({… queue:"notification", formatVersion:1, body:{channel,message}, claimedBy: instanceId, leaseUntil: now+leaseMs}, tx)` puis, après commit, `queue.restore([record])`. Ce que `restore` refuse (file pleine) → `releaseOne` + WARNING, repris au balayage.
- Balayage : `renew(Q, owner, now+lease)` → `room = maxQueue - pending` → `claimExpired(…, room)` → `#readRow` → `#load`. Pas de chevauchement (`#sweeping`), reprogrammé en fin.
- Ligne illisible (format ≠ 1, corps invalide, canal absent) : jamais jetée, ERROR une fois par `messageId` (Set paresseux), reste sous notre bail jusqu'à l'arrêt.
- `send` de la file : `writer.isLost(id)` → `cancelled` (bail repris par une autre instance) ; le job EST l'`IChannelDelivery` (zéro alloc).
- `notify` : valide TOUS les canaux avant le premier dépôt ; dépôts séquentiels (même transaction).
- Dépôt : `#assertMessage` = canal inscrit + `channel.validate?.(message)` — refus AVANT tout rangement. Puis `#deposit` range `channel.prepare?.(message)` (forme rangée) en file ET en base : `deliver` reçoit toujours cette forme (`INotificationChannel<TMessage, TStored>`).
- Pièces jointes (`mail`) : `validate` = `checkAttachments(deposit)` (lecteur inscrit + `check`) puis `findRepeatedInlineReferences` → WARNING par `cid` cité ≥ 2× (Apple Mail perd les dimensions ; au dépôt seul, jamais à l’essai) ; `deliver` = `checkAttachments(stored)` puis `resolveAttachments` AVANT le transport — null/trop gros → failed, lecteur qui lève → retry, lecteur non inscrit → failed. Journal : index de la pièce + nom du lecteur, jamais clé ni nom de fichier. Lecteurs : `#sources` Map paresseuse du service, passée au canal en fonction de recherche ; `disk` inscrit au ctor si `mail.attachments.root` (résolue sur `kernel.path`).
- Canal `mail` : inscrit dans le ctor du service SI `mail.url` (sinon INFO) ; URL illisible = ERROR, boot continu ; clé interdite de la requête = WARNING + retirée. `onTerminate` : `notifier.stop()` puis `mail.close()`.
- `MailChannel.deliver` : revalide (ligne relue en base) → `failed` ; fabrique en échec → `retry` + fabrique retentée ; `Message-ID` = `<messageId@domaine de from>`.
- Gabarits : `<module>/nodefony/notifications/<nom>/<langue>.{subject,text,html}.eta`. `"nom"` = app ; `"module:nom"` = dossier du module puis `app/…/notifications/<module>/<nom>/` (la langue ENTIÈRE du plus prioritaire gagne). Langue : `createLocaleLookup(available, "")` (RFC 4647) puis langue de l’app (`options.locale` du module `isApp`) ; sinon NOT_FOUND. Composeur paresseux au 1ᵉʳ `compose` ; cache des compilés seulement en `production`.
- `compose` : clés réservées (`locale dir link css width subject body`) refusées dans `data` — Eta passe au layout `{...it, body, ...layoutData}`, une clé de l'appelant l'atteindrait ; sujet rendu SANS échappement, une ligne non vide ; texte CRLF→LF + une fin de ligne ; HTML sans texte = INVALID (RFC 2046). HTML → `inlineStyles` (`templates/inlineStyles.ts`) : CSS recopiée en ligne par `@css-inline/css-inline` `inlineAsync` (pool libuv, ~0,1 ms de boucle / 18 Ko ; import paresseux, sauté sans `<style>`), `@media` gardées dans le `<style>` en place, puis `<`/`>` rééchappés dans les attributs. Feuilles : layout < `_layout.css` (app) < `style.css` (gabarit, dossier le plus prioritaire) — passées au layout en `css`. Largeur : `layout("@layout", { width })`, 600 par défaut.
- `Controller.notifications` (framework) lit le service `notification` ; typé par l’augmentation `IControllerNotifications extends INotificationService` posée dans `index.ts`.
- `stop()` : annule le balayage, attend celui en cours, `queue.shutdown()`, `writer.flush()`, `outbox.release(Q, owner)`.

## Gotchas

- La clé de CONTENEUR (`super("notification", …)`) n'est pas le nom de la CLASSE.
- `nodemailer` REMPLACE une fin de ligne d'en-tête par une espace (`MimeNode.encodeHeaderValue`) : sans `checkMailMessage`, l'appelant ne saurait jamais. Garder le refus.
- `nodemailer` : la requête de l'URL passe DEVANT l'objet d'options (`shared.parseConnectionUrl`) — `?debug=true` journaliserait les corps. D'où `FORBIDDEN_URL_KEYS`.
- `nodemailer` envoie AUTH EN CLAIR si STARTTLS manque et que `requireTLS` n'est pas posé (vu sur le fil). `readMailConnection` pose `requireTLS=true` dès qu'il y a des identifiants sur `smtp://` ; `requireTLS=false` / `tls.rejectUnauthorized=false` explicites = `warnings`. Avec `requireTLS`, nodemailer émet STARTTLS même non annoncé → 454 = `retry`.
- `openMailChannel` (pur) porte toute la décision d'inscription et le journal de démarrage ; le service ne fait qu'inscrire. Banc d'attaque sur fil SMTP réel (`node:net`) : `tests/mailChannel.attack.test.ts`.
- `MemoryDeliveryOutbox` du cœur garde le corps en JSON (comme les bases) : un `Uint8Array` sans `prepare` y devient `{"0":…}` — c’est ce qui fait rougir S-notif-31 (`tests/mailAttachments.test.ts`). Banc des 5 moteurs : cas « pièce de 256 Kio en base64 » de `deliveryOutboxContract.ts`.
- `prepare` absent mais `TStored` ≠ `TMessage` : `deliver` reçoit le message brut — un canal qui déclare une forme rangée DOIT fournir `prepare`.
- Pièce `{ path }`, `{ href }`, `content` objet : refusées (nodemailer lirait un fichier / une URL) — `disableFileAccess`/`disableUrlAccess` restent posés en plus.
- Aucun `import … from "nodemailer"` hors `import type` : seul `import("nodemailer")` de `MailChannel.ts` (garde dans `tests/mailChannel.test.ts`).
- `mail` est déclaré au registre PAR le module : un test/une app qui redéclare `mail` avec un autre type → conflit TS.
- Banc réel `tests/mailpit.test.ts` (`MAILPIT_GATE`) : Mailpit range `MessageID` SANS chevrons ; recherche `message-id:<id>`.
- `INotifierOptions` : fonctions en PROPRIÉTÉS (appelées détachées) — une méthode y déclenche `unbound-method`.
- `releaseOne` VIDE `claimedBy` (pas seulement `leaseUntil`) : sinon le `renew` suivant du détenteur reprend le bail, et le message n'est jamais repris.
- Tests hors `tsconfig.json` : les `@ts-expect-error` de typage par canal ne mordent que via `tsconfig.tests.json` (`npm run typecheck` lance les deux).
- Le module lit le `dist` du cœur et d'orm-core : `releaseOne is not a function` / `messageId` inconnu dans `IEnqueueOptions` = dist périmé → rebuild.
- css-inline fusionne PROPRIÉTÉ par propriété sans développer les raccourcis : `border: 0` laisse le `border-top` d'une règle antérieure. Sérialiseur html5ever : `&#39;` → `'` en texte, `<`/`>` CLAIRS en attribut (d'où le rééchappement). Eta : dans un bloc `<% %>`, ni accent grave ni apostrophe DROITE, même en COMMENTAIRE (le lexer d’Eta y ouvre une chaîne) → « Unexpected token % » ; apostrophe typographique ’ et « » dans les commentaires.
- Eta lit `autoEscape` sur l’INSTANCE à la compilation (l’option par appel est ignorée) : d’où `#html` (échappe) et `#plain` (sujet, texte). `#plain` porte `autoTrim: false` : le défaut d’Eta (`[false, "nl"]`) mange le saut de ligne après TOUTE balise, `<%= %>` compris — les lignes du texte se collaient. Ligne de contrôle seule → `-%>` ; sauts de ligne de tête retirés au rendu. Le HTML garde le défaut (blanc sans effet).
- `streamTransport` de nodemailer garde les LF : pour mesurer le fil (CRLF, ≤ 78), `newline: "windows"` (le transport SMTP réécrit en CRLF).
- Outlook classique n’applique `padding` qu’aux cellules : la table fantôme `[if mso]` porte fond, bordure et marges de la carte. Preuves de norme : `templateLayout.test.ts` (WCAG, MIME brut) ; HTML au Nu checker W3C, `html-check` et `sa-check` Mailpit faits à la main (spamd = service `spamassassin` du profil `mail`, réseau interne seul ; Mailpit démarre sans lui). Banc compte réel : `tests/realSmtp.test.ts`, `NF_NOTIFICATION_REAL_SMTP_URL` + `NF_NOTIFICATION_REAL_TO` (env ou `.env` lu par `util.parseEnv`, sans l'appliquer ; lus en `process.env.NF_…` LITTÉRAL, sinon `env:snapshot` ne les relève pas) ; décrites au catalogue `scripts/generate/env-catalog.ts#BENCH_DECOR`, hors attentes de décor (compte personnel, jamais en CI) ; expéditeur = identifiant de l'URL. Gros gabarit `showcase` (fixture, page d'accueil en publicité, images `public/mail/showcase/*.png` + logo) : `showcaseTemplate.test.ts` — < 102 Ko (troncature Gmail), aucun lien/script, images hébergées PNG + alt + width/height, AUCUN `style=` dans la source (tout dans `style.css`), styles en ligne en sortie, `<style>` = @media seuls, MIME conforme. ⚠️ Images d'un courriel = ressource incluse par la page du webmail : `security.headers.corp: "same-origin"` les bloque ; les servir sous un préfixe ouvert par `security.headers.corpByPath` (app de dev : `/mail/` → `cross-origin`, `nodefony/config/security.ts`). spamd en `--local` : réseau = 7-14 s/message > délai de Mailpit (pas d'option pour l'allonger).
