---
name: nodefony-notification
metadata:
  version: 1.4.2
description: >
  Envoie un message depuis une application Nodefony par `@nodefony/notification` : courriel
  (gabarit généré, traduit, contrôlé), notification dans l'application (`inApp`), messagerie
  d'équipe (`chat` : Slack, Teams, Discord), notification du navigateur (`webPush`, VAPID), SMS
  et poussée vers une application mobile (`sms`, `mobilePush` : brancher un fournisseur). Porte
  la preuve avant de dire « envoyé » — `notification:check`, aperçu, Mailpit, vrai fournisseur —
  et plus de cent pièges vécus (Gmail, Outlook, SMTP, DKIM, DNS, désinscription, abonnement
  expiré, numéro E.164). À charger AVANT d'écrire un gabarit, un appel d'envoi ou un fournisseur.
  Déclencheurs : "envoyer un courriel", "mail de bienvenue", "newsletter", "mon mail arrive en
  spam", "le mail s'affiche mal dans Gmail", "configurer SMTP", "Mailpit", "DKIM", "lien de
  désinscription", "cloche de notifications", "alerter le canal Slack", "notification push",
  "service worker", "clé VAPID", "envoyer un SMS", "fournisseur SMS", "notifier le téléphone".
---

# notification — un message qui arrive, et qui s'affiche

> 🧭 **Tu es arrivé ici directement ? Charge aussi `nodefony-dev`** — il porte la conduite
> commune (par où commencer, comment prouver que c'est fait). Cette page-ci ne couvre QUE l'envoi
> d'un message : courriel (§2.1 à §2.8), dans l'application et vers une messagerie d'équipe (§2.9),
> notification du navigateur application fermée (§2.10), SMS et poussée mobile (§2.11).
>
> Les briques du navigateur — quelle entrée importer, le noyau client, les liaisons React, Vue,
> Svelte et Angular, ce qui rate sans un message : `nodefony-client`.
>
> La documentation complète du module est INSTALLÉE avec lui, et `rg` ne descend pas dans
> `node_modules`. Une commande la lit, avec la ligne exacte :
> `node node_modules/@nodefony/devkit/skills/nodefony-dev/scripts/docs.mjs notification sendTemplate`.

> ⚖️ **La confiance n'exclut pas le contrôle.** Un identifiant de message rendu ne prouve pas la
> remise, et un courriel « parti » ne prouve pas qu'il s'affiche. Le seul juge est la boîte qui
> le reçoit.

> **Maintenance** : vérité courante, jamais un journal. Éditer en place ; historique = `git log`.

## 1. Quand m'utiliser — et quand passer la main

| Besoin                                                                  | Skill                           |
| ----------------------------------------------------------------------- | ------------------------------- |
| Envoyer un courriel, écrire son gabarit, le prouver, le signer          | **celui-ci**                    |
| Notifier un compte DANS l'application ouverte (cloche, toast) — `inApp` | **celui-ci** (§2.9)             |
| Alerter une messagerie d'équipe (Slack, Mattermost, Teams) — `chat`     | **celui-ci** (§2.9)             |
| Notifier le navigateur, application fermée — `webPush`                  | **celui-ci** (§2.10)            |
| SMS, poussée vers une application mobile — `sms`, `mobilePush`          | **celui-ci** (§2.11)            |
| Un canal temps réel PROPRE à l'application (salon, flux, présence)      | `nodefony-add-realtime-channel` |
| Appeler l'envoi depuis un service métier (injection, durée de vie)      | `nodefony-add-service`          |
| Réserver la route qui déclenche l'envoi                                 | `nodefony-protect-route`        |
| Voir et mesurer l'aperçu à l'écran (thème sombre, contraste)            | `nodefony-browser`              |
| Variables SMTP en production, conteneur, plusieurs instances            | `nodefony-devops`               |
| Le démarrage échoue, une route répond 404, le journal parle             | `nodefony-troubleshoot`         |

## 2. Le geste

### 2.1 Installer et déclarer le module

```bash
npm install @nodefony/notification
```

Puis, dans `nodefony.config.ts`, deux lignes :

```ts
// nodefony.config.ts — à côté des autres ré-exports, et dans `modules`
export type { INotificationConfigInput } from "@nodefony/notification";

export default defineConfig<typeof env>((ctx) => ({
  modules: [
    // …
    use("@nodefony/notification", {}),
  ],
}));
```

Sans le `use()`, `nodefony create notification` refuse et nomme l'installation. Le ré-export
fait entrer les types du module dans toute l'application : les clés de `use()` sont vérifiées
dans l'éditeur, et `this.notifications` est typé dans chaque contrôleur. Aucun import n'est
donc à écrire dans un contrôleur — ni `import type {}` ni `import "@nodefony/notification"`,
que le lint de l'application refuse tous deux. Une clé inconnue dans `use()` interrompt le
démarrage en la nommant.

Le reste se règle par variables — `.env` du poste en développement, environnement du processus
en production :

| Variable                                                        | Rôle                                                                |
| --------------------------------------------------------------- | ------------------------------------------------------------------- |
| `NF_NOTIFICATION_MAIL_URL`                                      | `smtp://…:587` ou `smtps://…:465` ; absente = pas de canal courriel |
| `NF_NOTIFICATION_MAIL_FROM`                                     | `"Nom <noreply@domaine>"`                                           |
| `NF_NOTIFICATION_PUBLIC_URL`                                    | base des liens `link()` ; HTTPS pour la publicité                   |
| `NF_NOTIFICATION_STORE`                                         | rangement des messages : `auto`, `memory`, `drizzle`, `mongoose`    |
| `NF_NOTIFICATION_UNSUBSCRIBE_SECRET`                            | clé de désinscription, 32 caractères au moins                       |
| `NF_NOTIFICATION_MAIL_DKIM_DOMAIN`, `_SELECTOR`, `_PRIVATE_KEY` | signature DKIM par l'application                                    |
| `NF_NOTIFICATION_CHAT_URL`                                      | webhook entrant du canal `chat` ; SECRET (l'adresse porte le jeton) |
| `NF_NOTIFICATION_WEB_PUSH_PRIVATE_KEY`                          | clé VAPID du canal `webPush` (43 car. base64url) ; SECRET           |
| `NF_NOTIFICATION_WEB_PUSH_SUBJECT`                              | contact `mailto:`/`https:` des services de poussée                  |

Dans l'URL SMTP, `@ : / %` d'un identifiant ou d'un mot de passe s'écrivent `%40 %3A %2F %25`.

### 2.2 Recevoir en développement : Mailpit

Mailpit attrape tout ce qui part, et le montre comme une messagerie :

```bash
docker run -d --name mailpit -p 127.0.0.1:1025:1025 -p 127.0.0.1:8025:8025 axllent/mailpit
```

Dans `.env` (valeurs du poste, jamais commité) :

```bash
NF_NOTIFICATION_MAIL_URL=smtp://127.0.0.1:1025
NF_NOTIFICATION_MAIL_FROM="Mon application <noreply@example.org>"
```

La boîte se lit sur `http://localhost:8025`. Sans `NF_NOTIFICATION_MAIL_URL`, le canal `mail`
n'existe pas : `NOTIFICATION_UNKNOWN_CHANNEL` au premier envoi.

### 2.3 Générer le gabarit — jamais une page blanche

```bash
npx nodefony create notification order-shipped --kind shipping --dry-run   # ce qui serait écrit
npx nodefony create notification order-shipped --kind shipping
```

Familles : `welcome`, `verify-email`, `reset-password`, `login-code`, `security-alert`,
`invitation`, `activity`, `receipt`, `payment-failed`, `shipping`, `report`, `newsletter`
(publicitaire). Il écrit `nodefony/notifications/<nom>/` — sujet, texte et HTML en `fr` et `en`,
plus `preview.json` (données d'exemple communes aux langues) — et un test qui compose chaque
langue et la passe au contrôle hors ligne. Les composants `nf-*` et la mise en page par défaut
tiennent déjà Gmail, Outlook et Apple Mail : on compose, on n'écrit pas de CSS de mise en page.

### 2.4 Envoyer — une ligne

Dans un contrôleur, le service est `this.notifications` :

```ts
const messageId = await this.notifications.sendTemplate(
  "mail",
  "order-shipped",
  { to: user.email },
  { locale: user.locale, data: { order } },
);
```

Depuis un service : `@Inject("NotificationService")` au constructeur (nom de la CLASSE), ou
`this.get("notification")` (nom de l'INSTANCE) — la différence entre les deux noms est le piège
n°1 de `nodefony-add-service`.

Signature : `sendTemplate(canal, gabarit, message, options)`. Le message porte les
destinataires, jamais `subject`, `text` ni `html` — ils viennent du gabarit ; un sujet composé
par l'appelant passe par `compose(gabarit, { locale, data })` puis `send("mail", …)`. Options :
`locale` (la langue du DESTINATAIRE ; sans version, celle de l'application), `data`, `delayMs`,
`transaction`, `purpose`, `topic`.

### 2.5 Après l'envoi : où lire l'issue

`send` et `sendTemplate` DÉPOSENT et rendent la main : l'identifiant rendu ne dit pas que le
message est parti. Un refus temporaire (4xx) ou une coupure réseau se réessaie (5 fois, délai
croissant) ; un refus définitif (5xx) ne se réessaie pas. L'issue se lit au journal (WARNING
« échec définitif après N essai(s) ») et dans `this.notifications.status()` (`sentTotal`,
`failedTotal`, `droppedTotal`, `pending`). Qui doit connaître l'issue avant de répondre emploie
`sendAndWait`.

- **Pièces jointes** — à l'appel, jamais dans un gabarit :
  `attachments: [{ filename, content, contentType }, { filename, source: "disk", key: "cgv.pdf" }]`
  ; `disk` lit sous la racine `mail.attachments.root`. Bornes : 256 Kio en ligne, 13 Mio au
  total, 20 pièces.
- **Dans une transaction** — `{ transaction: tx }` : le message ne part qu'après la validation,
  et rien ne part si elle est annulée.
- **Dans l'application, vers une messagerie d'équipe** : §2.9.
- **Notification du navigateur, application fermée** : §2.10.
- **SMS, poussée vers une application mobile** : §2.11.
- **Un canal que le module ne connaît pas** : il se déclare au registre `INotificationChannelRegistry`
  et s'inscrit par `registerChannel` avant `onReady` — documentation du module, « Écrire un canal ».

### 2.6 Publicité — désinscription en un clic

```ts
await this.notifications.sendTemplate(
  "mail",
  "newsletter",
  { to: abonne.email }, // UN destinataire par appel
  { data, purpose: "promotional", topic: "newsletter" },
);
```

Le module consulte les refus avant l'envoi, pose `List-Unsubscribe` et `List-Unsubscribe-Post`
(RFC 8058), et fournit `unsubscribeUrl` au gabarit : l'afficher dans le texte ET le HTML. La
route `/notification/unsubscribe/{token}` est montée par le module. Il faut
`NF_NOTIFICATION_UNSUBSCRIBE_SECRET`, une `NF_NOTIFICATION_PUBLIC_URL` en HTTPS et une base
migrée — sinon AUCUN message publicitaire ne part. Consentement :
`this.notifications.unsubscribes.add(adresse, sujet)`, `.remove(…)`, `.has(…)`.

### 2.7 Prouver — dans cet ordre, du moins cher au plus réel

1. **Le test généré** : `npx vitest run tests/<Nom>Notification.test.ts` — chaque langue se
   compose et passe le contrôle.
2. **Le contrôle hors ligne** — 48 messageries, sans Docker ni envoi ; sort en `1` au premier
   défaut, c'est une barrière de CI :
   ```bash
   npx nodefony notification:check order-shipped --locale fr
   ```
3. **L'aperçu** (développement seulement) : `/nodefony/notification/preview/order-shipped?locale=fr&theme=dark`
   — ce qui s'affiche est ce qui part. Le juger à l'écran → `nodefony-browser`.
4. **Mailpit** — la réception réelle, MIME et score anti-spam :
   ```bash
   npx nodefony notification:send --to ada@example.org --template order-shipped --locale fr
   ```
   Code de sortie : `0` remis, `1` échec ou refus, `75` rangé en base et encore en route (ne pas
   renvoyer). Puis lire l'API de Mailpit : `/api/v1/messages` pour l'identifiant,
   `/api/v1/message/<id>/html-check` (ce que chaque messagerie ignorera),
   `/api/v1/message/<id>/sa-check` (score SpamAssassin, si Mailpit est relié à un SpamAssassin).
   Un test qui lit Mailpit et saute sans son adresse compte comme vert : lire les SAUTÉS.
5. **Un vrai fournisseur**, UNIQUEMENT avec l'accord explicite de l'utilisateur : un envoi réel
   part chez quelqu'un. Puis lire SPF, DKIM et DMARC dans l'original reçu (`pieges.md`,
   « Lire le verdict dans l'original reçu »).

Ne dire « envoyé » qu'après l'étape 4 au moins, et nommer celles qui n'ont pas été faites.

Dans les tests de l'application, sans réseau : `MemoryChannel` (exporté) remplace le canal
courriel et rend réessais et échecs déterministes ; `checkEmail(message)` est le contrôle hors
ligne en fonction pure.

**Tester la route de bout en bout** : le serveur de `tests/e2e.setup.ts` démarre en
PRODUCTION, sans `.env` — il n'a ni canal, ni expéditeur, ni adresse publique, et la route rend 500. Poser `NF_NOTIFICATION_MAIL_URL`, `_MAIL_FROM` et `_PUBLIC_URL` dans l'`env` de ce
démarrage (`process.env.X ?? "smtp://127.0.0.1:1025"`…) : le dépôt rend alors 202, Mailpit ou
non. Une route qui avale l'erreur de `sendTemplate`, ou un test qui accepte un 5xx, est vert sur
une panne (`pieges.md`, « La route rend 500 en e2e »).

### 2.8 Avant la production

- Une base déclarée et MIGRÉE (`delivery_outbox`, `delivery_unsubscribe` — noms réservés) : en
  mémoire, un message en attente meurt à l'arrêt, et la publicité est refusée.
- `NF_NOTIFICATION_PUBLIC_URL` joignable par le DESTINATAIRE (pas `localhost`).
- Les variables dans l'environnement du processus : aucun `.env` n'est lu en production.
- L'aperçu n'existe pas en production (404) : c'est voulu.
- SPF, DKIM et DMARC publiés pour le domaine de `from`, et lus `pass` dans un original reçu.

### 2.9 Dans l'application (`inApp`), vers une messagerie d'équipe (`chat`)

`inApp` diffuse sur le canal personnel `user:<id>` de `@nodefony/realtime` : chaque onglet
ouvert de ce compte la reçoit. Sans le module temps réel installé ET déclaré, le dépôt refuse
(`NOTIFICATION_CHANNEL_UNAVAILABLE`).

```ts
await this.notifications.send("inApp", {
  to: this.user.id, // id STABLE du compte, jamais le login
  title: "Nouveau message",
  body: "Bob vous a écrit",
  data: { conversation: "c42" }, // objet JSON simple, 16 Kio au plus
});
```

Livré veut dire DIFFUSÉ, pas lu : hors ligne, le verdict reste `sent` et personne ne voit rien.
Le choix se fait donc sur la présence, dans le code de l'application, avant `notify` :
`online ? { inApp: … } : { mail: … }`. Côté navigateur, la charge est `IInAppNotification`
(`nodefony/client`), reconnue par `kind === IN_APP_NOTIFICATION_KIND` — le canal personnel
est partagé avec les messages propres de l'application ; dédupliquer par `messageId`.

`chat` poste du JSON vers un webhook entrant, TOUJOURS par `fetchPublic` de
`@nodefony/security` (installé, sinon le canal n'est pas inscrit) :

```ts
await this.notifications.send("chat", {
  text: "Sonde 12 : seuil dépassé (92 °C)",
});
await this.notifications.send("chat", { body: { content: "…" } }); // Discord : corps tel quel
```

L'adresse vient de `NF_NOTIFICATION_CHAT_URL` (`chat: { url: env.NF_NOTIFICATION_CHAT_URL }`
dans `use()`), ou du message (`url`) — mais celle-ci est rangée en base avec lui, et elle porte
le jeton : préférer la configuration. Adresse interne refusée (`failed`) ; une messagerie
auto-hébergée se déclare par `chat.allowPrivate: true`, pour l'adresse de configuration seule.
Verdicts : 2xx `sent` ; 408, 429, 5xx, délai, réseau, panne DNS `retry` ; 3xx et autre 4xx
`failed`.

### 2.10 Notification du navigateur, application fermée (`webPush`)

Une clé VAPID, générée UNE fois et rangée en secret (`NF_NOTIFICATION_WEB_PUSH_PRIVATE_KEY`,
`webPush: { privateKey, subject }` dans `use()`) — la changer invalide TOUS les abonnements :

```bash
node --input-type=module -e 'import { generateKeyPairSync } from "node:crypto"; console.log(generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey.export({ format: "jwk" }).d)'
```

Abonnement, dans la page : la clé PUBLIQUE se lit sur le service
(`this.notifications.webPushPublicKey`, base64url, `null` sans canal) et une route de l'application
la rend à la page. Puis, dans le gestionnaire d'un CLIC (jamais au chargement), en HTTPS ou sur
`localhost`, hors navigation privée : `pushManager.subscribe({ userVisibleOnly: true,
applicationServerKey: webPushPublicKey })` — la clé passe telle quelle — et
`subscription.toJSON()` ENTIER (`endpoint` + `keys`) est RANGÉ avec le compte, par une route réservée
à un utilisateur connecté. Le service worker affiche la charge d'`inApp` (`IInAppNotification`,
`tag: messageId` : un réessai ne s'affiche pas deux fois) — doc du module § `webPush`.

```ts
await this.notifications.send("webPush", {
  subscription,
  title: "Expédiée",
  body: "…",
});
// À l'activation du module, dans CHAQUE instance (404/410 du service de poussée) :
notifications.onWebPushExpired(({ endpoint }) => subs.delete(endpoint));
```

2xx `sent` (201 = ACCEPTÉ par le service de poussée, pas affiché) ; 404 `failed` + `onWebPushExpired`
dès le premier ; 410 `retry` au premier, `failed` + signal au second CONSÉCUTIF (ou au dernier
essai) ; 408, 429, 5xx, délai, réseau, panne DNS `retry` ; adresse interne, 3xx, 401/403, autre 4xx
`failed`. Charge ≤ 3 993 octets (refus au dépôt) ; `topic` (32 car. base64url) et `urgency` voyagent
en clair ; `ttl` en secondes, défaut un jour. Message de service seulement : `purpose:
"promotional"` est refusé. Sans `webPush.subject`, le contact est `publicUrl` si elle est en https —
sinon WARNING au démarrage, et un service peut refuser le jeton.

Prouver l'AFFICHAGE, pas le 201 : `registration.getNotifications()` dans le service worker (la sonde
de `nodefony-browser`, famille `notifications`, le relève), ou l'œil de l'utilisateur.

### 2.11 SMS et poussée vers une application mobile (`sms`, `mobilePush`)

Le module DÉCLARE les deux canaux et porte leurs gardes ; il ne livre AUCUN fournisseur
(ADR-0031 N9) : l'appel à l'API d'un opérateur SMS, d'APNs ou de FCM s'écrit dans un MODULE DE
L'APPLICATION (ou vient d'un paquet tiers). Sans fournisseur inscrit, l'envoi rend
`NOTIFICATION_UNKNOWN_CHANNEL`. Ne jamais redéclarer `sms` ni `mobilePush` au registre
(TS2717) : `ISmsMessage` et `IMobilePushMessage` sont les types.

**Écrire un fournisseur — le geste, dans l'ordre :**

1. Le module, par le générateur (jamais à la main) :
   `npx nodefony create module sms-operator --controller none --no-service`. Le module importe
   `@nodefony/notification` : le déclarer dans `nodefony.config.ts` (l'ordre est libre — les services
   de tous les modules naissent avant le premier `onKernelBoot`) ET en `peerDependencies` du
   module, sinon `nodefony doctor` signale un import non déclaré.
2. Les identifiants dans SON schéma (`nodefony/config/config.ts`), jamais lus dans `process.env` :
   `.meta({ env: "NF_SMS_OPERATOR_KEY", secret: true })` en DERNIER de la chaîne — le noyau
   applique la variable, `.env.example` et `nodefony env` la montrent, Studio la masque. Absents :
   le module reste inerte et le dit ; à moitié posés : `BootConfigurationError` qui les nomme.
3. Le fournisseur et son inscription à `onKernelBoot` — AVANT `onReady`, où la file reprend les
   messages rangés en base :

```ts
// Le type du verdict vient du CŒUR, les canaux et leurs contrats du module notification.
import { Module, type DeliveryOutcome } from "nodefony";
import {
  SmsChannel,
  type IChannelDelivery,
  type INotificationService,
  type ISmsMessage,
  type ISmsProvider,
} from "@nodefony/notification";

class OperatorSms implements ISmsProvider {
  readonly name = "operator";
  constructor(private readonly key: string) {}
  async deliver(
    message: ISmsMessage,
    delivery: IChannelDelivery,
  ): Promise<DeliveryOutcome> {
    let status: number;
    try {
      const res = await fetch("https://sms.example.org/v1/messages", {
        method: "POST",
        headers: {
          authorization: `Bearer ${this.key}`, // la clé : en-tête ou corps, JAMAIS l'URL
          "content-type": "application/json",
          "idempotency-key": delivery.messageId, // le même à chaque essai
        },
        body: JSON.stringify({ to: message.to, text: message.text }),
        redirect: "manual", // une redirection renverrait la clé ailleurs
        signal: AbortSignal.timeout(10_000),
      });
      status = res.status;
      await res.body?.cancel();
    } catch {
      return "retry"; // réseau coupé, délai dépassé : passager
    }
    if (status >= 200 && status < 300) return "sent";
    return status === 429 || status >= 500 ? "retry" : "failed"; // 3xx, 4xx : définitif
  }
}

// index.ts du module : ajouter le hook à la classe GÉNÉRÉE, et la typer `Module<…>` —
// sinon `this.config` vaut `Record<string, unknown>` et `this.config.key` ne compile pas.
class SmsOperatorModule extends Module<ISmsOperatorConfig> {
  override async onKernelBoot(): Promise<this> {
    const { key } = this.config;
    if (key === undefined) return this; // aucune clé posée : inerte
    this.kernel?.container
      ?.get<INotificationService>("notification")
      ?.registerChannel(new SmsChannel(new OperatorSms(key)));
    return this;
  }
}

// L'application, partout :
await this.notifications.send("sms", {
  to: "+33612345678",
  text: "Code : 482913",
});
await this.notifications.send("mobilePush", { token, title, body, data, ttl });
```

4. Le banc, sans secret ni réseau sortant : un faux serveur `node:http` sur le port 0 rend chaque
   code de l'API ; on vérifie ce qui PART (méthode, adresse SANS la clé, corps), le verdict, et
   que le journal ne contient jamais la clé. L'envoi réel vit dans un test à part, derrière un
   interrupteur lu dans l'environnement du processus seulement (`NF_RUN_REAL_SMS=1`) — sinon
   chaque `npm test` fait sonner un téléphone.

Exemple complet de ces quatre étapes, branché sur une vraie API (Free Mobile, qui n'écrit qu'à
son abonné) : `src/modules/sms-free-mobile` du dépôt du framework —
<https://github.com/nodefony/nodefony-core/tree/dev/src/modules/sms-free-mobile>.

**Gardes du canal**, au dépôt ET avant chaque remise : `to` en E.164 (`+33…` — ni `0612…`, ni
espace) ; `text` non vide, 1 600 unités UTF-16 au plus (un émoji en vaut deux), ou le
`maxTextLength` du fournisseur, qui RÉDUIT la borne sans jamais la relever. `mobilePush` : jeton
ASCII visible, `ttl` de 0 à 2 419 200 s, et `title` + `body` + `data` sérialisé ≤ 4 096 octets
UTF-8 ENSEMBLE — le plafond d'APNs comme de FCM. Un fournisseur qui n'écrit qu'à son titulaire le
déclare (`readonly fixedRecipient = "+33…"`) : tout autre numéro est refusé
(`NOTIFICATION_SMS_RECIPIENT_REFUSED`, numéro jamais cité). Pas de publicité : aucune
désinscription SMS. Le fournisseur ne réessaie JAMAIS lui-même, et une exception vaut `failed` :
un incident passager se rend `"retry"`.

Tests de l'application qui ENVOIE : `new SmsChannel(new MemorySmsProvider())` (et
`MemoryMobilePushProvider`) — le VRAI canal, donc les vraies gardes ; `deliveries` rend chaque
remise. Doc du module : « SMS et poussée mobile ».

## 3. Pièges — l'index

Chaque piège a été rencontré en vrai. Le détail — symptôme, cause, geste — est dans
[`references/pieges.md`](references/pieges.md), sous le même titre ; les normes citées sont dans
[`references/normes.md`](references/normes.md).

**Rendu du HTML selon la messagerie** — Une image centrée par `margin: 0 auto` tombe à gauche dans Gmail · Corriger un rendu en RETIRANT un élément est une régression · Le « 100 % supporté » n'existe pas · Outlook Windows ignore `max-width`, et lit mal `<style>` · Le thème sombre est un bonus, jamais une exigence · Une marge latérale annule le centrage d'une table `align="center"` · Une image en `display: block` ne se centre plus par `align` · Un défaut de mise en page ne se voit qu'à l'écran

**Images intégrées (`cid:`)** — Une même image citée deux fois s'affiche en GRAND dans Apple Mail · Une image distante n'est pas une image intégrée · Les images hébergées par l'application ne s'affichent pas · Une image citée deux fois : le journal le dit

**Version texte** — Un HTML sans version texte se classe plus facilement en spam · Les lignes du texte se collent · Eta n'a pas la syntaxe de commentaire `<%#` d'EJS · Une apostrophe dans un commentaire `<% %>` fait refuser le gabarit

**Encodage** — L'espace insécable sort en `&nbsp;` dans le HTML

**Pièces jointes** — Les bornes du module, à connaître avant d'envoyer · Un gros fichier se lit par un lecteur, jamais en octets dans la file · Le HTML coupé par Gmail · Une pièce jointe refusée au dépôt : lire le code · Une pièce `disk` introuvable : échec définitif ou réessai ?

**Voir un gabarit avant de l'envoyer (aperçu de développement)** — Une variable absente ne se voit qu'à l'envoi · L'aperçu répond 404 · L'aperçu renvoie vers l'écran de connexion · `link()` est refusé dans l'aperçu aussi · Le thème sombre mesuré au navigateur piloté reste clair

**Écrire un gabarit — données et mise en forme** — Partir d'un gabarit généré plutôt que d'une page blanche · Une date s'affiche la veille · Un total faux d'un centime · `preview.json` est commun à toutes les langues · Un verdict dit par la couleur seule · Une donnée nommée `link` ou `width` fait refuser le gabarit · `link()` refuse une adresse vers un site tiers · Un sujet bâti sur une saisie est refusé au dépôt · Le gabarit « conforme » ressemble à un courriel des années 90 · Un jeton d'exemple fait rougir le contrôle de secrets

**Preuve — avant de dire « envoyé »** — Un test Mailpit sauté compte comme VERT · Un test qui compare la sortie à elle-même ne prouve rien · Une preuve périmée « confirme » une correction · Le −1 de SpamAssassin dans Mailpit vient du décor · Mailpit dans Chrome n'est pas Gmail, ni Apple Mail · Le contrôle hors ligne et Mailpit jugent sur le même périmètre · SpamAssassin liste des règles à 0 point · `/sa-check` répond « File not found » ou « i/o timeout » · Mailpit est vide, alors que l'envoi a réussi · La route rend 500 en e2e, alors qu'elle envoie en développement

**Contrôler hors ligne (`notification:check`)** — Vert sur le poste, rouge en CI sur `NOTIFICATION_PUBLIC_URL_MISSING` · « ne se rend pas » sur un gabarit qui part très bien · `--locale xx` met tous les gabarits en échec · Un gabarit sans `<langue>.subject.eta` passe le contrôle · Déclarer une dégradation sous le mauvais nom ne l'excuse pas · Une couleur `rgb()` fait retirer toute la feuille · Contrôler le message COMPOSÉ, jamais la source du gabarit · Les codes de sortie, pour une CI

**Signature DKIM par l'application** — Le relais signe `List-Unsubscribe`, mais pas `List-Unsubscribe-Post` · Une clé illisible part NON signée, sans erreur

**Publier la clé publique dans le DNS** — Ne pas envoyer avant que la clé réponde · Le nom saisi en entier est doublé par la console · « Réglage non-valide » sur une valeur de 410 caractères · Le `%` en fin de clé copiée depuis le terminal · La réponse est un `CNAME` vers une page de parking · « La version de zone est activée », mais rien ne change · Le poste voit encore l'ancienne réponse

**Lire le verdict dans l'original reçu** — Deux signatures, deux verdicts · DMARC passe, mais pas grâce à votre signature · Toutes les messageries n'écrivent pas de verdict DKIM · Le lien lu dans la source est coupé (`=3D`, `=` en fin de ligne)

**Publicité désinscriptible** — Un envoi promotionnel refusé alors que « tout est configuré » · Le lien du corps et celui de l'en-tête diffèrent · Une désinscription au simple affichage · Le bouton « Se désabonner » n'apparaît pas partout · `List-Unsubscribe` arrive plié sur deux lignes · Un lien de désinscription vers `localhost` · Écrire sa propre route de désinscription · Un message différé n'est pas revérifié · Votre table d'inscriptions confond `Ada@x.fr` et `ada@x.fr` · Changer la clé de désinscription · Une publicité à plusieurs destinataires est refusée · `NOTIFICATION_RECIPIENT_UNSUBSCRIBED` n'est pas une panne · Un nouveau consentement ne lève pas le refus global · Un envoi promotionnel refusé pour sa forme · La base ne répond pas : la publicité est refusée, le service part · Le clic de désinscription répond 404, 400 ou 503 · Configuration de désinscription refusée au démarrage

**Typer un canal de l'application** — `NotificationService` « n'existe plus » après avoir déclaré un canal (TS2305) · `registerChannel` refuse un canal pourtant conforme · Un nom de canal refusé à `registerChannel`

**Vérifier une configuration en ligne de commande** — `notification:send` sort en 75 « pas encore remis » · Le message rangé ne part jamais après le 75 · `no such table: delivery_outbox` (code 70) · Un `&&` après la commande · Attendre l'issue depuis un test d'application · `--template` sans `--data` : l'essai part avec les valeurs d'exemple · `notification:send` refuse une combinaison d'options (code 1) · `sendAndWait` refusé avant tout dépôt

**Envoi réel** — Un fournisseur SMTP impose son expéditeur · Un banc qui écrit dans une vraie boîte à chaque `npm test` · Rien ne part à l'extérieur sans accord · `NOTIFICATION_UNKNOWN_CHANNEL` au premier envoi · Refus « from manquant » · Un mot de passe SMTP avec `@`, `:`, `/` ou `%` · Un relais qui n'offre pas STARTTLS fait échouer l'envoi · Une option ajoutée à l'URL SMTP « ne fait rien » · Un courriel envoyé à soi-même « n'arrive pas » · Un identifiant rendu ne prouve pas la remise · Un rangement nommé qui ne s'ouvre pas · Une adresse refusée par le serveur se réessaie cinq fois · Envoyer trop tôt, ou dans une transaction

**Dans l'application (`inApp`)** — `NOTIFICATION_CHANNEL_UNAVAILABLE` au premier envoi · `sent`, mais rien ne s'affiche · Le destinataire ne reçoit rien, l'autre compte non plus · Le client reçoit des charges qu'il ne sait pas lire · La même notification s'affiche deux fois · `NOTIFICATION_INVALID_DATA` sur `data` · Envoyé depuis une commande ou un autre pod : personne ne reçoit · Un message promotionnel refusé

**Messagerie d'équipe (`chat`)** — `NOTIFICATION_UNKNOWN_CHANNEL` sur `chat` · `NOTIFICATION_INVALID_MESSAGE` sans adresse · L'adresse du webhook dans un ticket, un journal, une capture · La messagerie auto-hébergée est refusée (`failed`) · Discord ou Teams répond 400 · `failed` sur un 3xx · 429 réessayé trop tôt · Une panne DNS de nuit

**Notification poussée (`webPush`)** — `NOTIFICATION_UNKNOWN_CHANNEL` sur `webPush` · `NOTIFICATION_INVALID_DATA` : charge trop grosse · `NOTIFICATION_INVALID_MESSAGE` sur `subscription` · L'abonnement échoue : « Registration failed - permission denied » · Canal « webPush » sans contact, au démarrage · Plus rien n'arrive après un changement de clé (403) · Les abonnements morts s'accumulent · Un abonnement vers le réseau interne · `sent`, le service worker reçoit, et rien ne s'affiche · Un `410` dans le journal, et l'abonnement n'est pas signalé · Un message promotionnel refusé sur `webPush`

**SMS et poussée mobile (`sms`, `mobilePush`)** — `NOTIFICATION_UNKNOWN_CHANNEL` sur `sms` ou `mobilePush` · `NOTIFICATION_INVALID_MESSAGE` sur `to` · `NOTIFICATION_SMS_RECIPIENT_REFUSED` · TS2717 en déclarant `sms` au registre · `failed` au premier 503 de l'opérateur · Deux SMS facturés pour un message · `NOTIFICATION_INVALID_DATA` sur un `data` pourtant petit · Un `maxTextLength` plus grand ne relève pas la borne · La clé de l'opérateur dans les journaux d'un proxy

**Codes d'erreur — que faire**

## 4. Références et outils

| Fichier                                                    | Ce qu'il porte                                                                                                                               |
| ---------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| [`references/pieges.md`](references/pieges.md)             | les pièges indexés ci-dessus, et la table « Codes d'erreur — que faire » des codes `NOTIFICATION_*`                                          |
| [`references/normes.md`](references/normes.md)             | les phrases normatives (RFC 5322, 5321, 2045-2047, 6376, 8058, 9989, 8259, Web Push 8030/8291/8292, E.164, APNs, FCM…) et la règle appliquée |
| [`references/rendu.md`](references/rendu.md)               | ce que chaque messagerie lit du HTML et du CSS (grille caniemail), les patrons empruntés                                                     |
| [`scripts/caniemail-grid.mjs`](scripts/caniemail-grid.mjs) | régénère la grille de `rendu.md` depuis les données publiques de caniemail.com                                                               |

```bash
node node_modules/@nodefony/devkit/skills/nodefony-notification/scripts/caniemail-grid.mjs
```

## 5. Fait quand

- Le gabarit vient de `nodefony create notification`, ou il en suit la forme (sujet, texte ET
  HTML par langue, `preview.json`).
- Son test et `notification:check` sont verts.
- Le message a été reçu dans Mailpit, et son `html-check` ne relève aucune propriété ignorée qui
  ne soit déclarée (`check.degradations`, avec sa raison).
- `inApp` : reçu par un VRAI onglet connecté sous ce compte (et pas par un autre) ; le choix
  `inApp`/`mail` repose sur la présence, dans le code de l'application.
- `chat` : le message est arrivé dans le canal de la messagerie ; l'adresse n'apparaît dans
  aucun fichier commité, journal ni ticket.
- `webPush` : la clé VAPID est un secret d'environnement, jamais commitée ; un abonnement pris dans
  un VRAI navigateur (profil ordinaire, pas la navigation privée) a reçu le message, et l'affichage
  est PROUVÉ (`getNotifications()` ou l'œil) — un `sent` seul ne le prouve pas ; un écouteur
  `onWebPushExpired` retire l'abonnement dans chaque instance.
- `sms` / `mobilePush` : le test de l'application passe par le VRAI canal autour d'un faux
  fournisseur ; un envoi réel n'a lieu qu'avec l'accord de l'utilisateur, et la réception est vue
  sur l'appareil — un `sent` dit que l'opérateur a ACCEPTÉ, pas que le téléphone l'a reçu.
- La réponse à l'utilisateur dit ce qui n'a PAS été prouvé — un envoi réel non fait, une
  messagerie non vue.
