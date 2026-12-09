---
title: "Gabarits de courriel — écrire, voir, contrôler, envoyer"
navTitle: Gabarits
lang: fr
module: "@nodefony/notification"
topic: notification-templates
section: "Messages sortants"
audience: [developer]
tags: [notification, mail, templates, eta, i18n, preview, caniemail]
order: 20
version: "doc"
status: draft
updated: 2026-12-09
source: "src/packages/@nodefony/notification/docs/templates.md"
---

# Gabarits de courriel — écrire, voir, contrôler, envoyer

> Un courriel s'écrit une fois par langue, se voit dans l'aperçu, se contrôle hors ligne contre
> 48 messageries et part en une ligne par `sendTemplate`.

📍 [Documentation](../../../../../docs/index.md) › [Notification](index.md) › **Gabarits**

## 📖 Lexique

| Terme            | Ce que c'est                                                                                |
| ---------------- | ------------------------------------------------------------------------------------------- |
| gabarit          | dossier `nodefony/notifications/<nom>/` : sujet, texte et HTML par langue, en Eta           |
| Eta              | moteur de gabarits (`<%= %>` échappe, `<%~ %>` n'échappe pas)                               |
| `preview.json`   | données d'exemple d'un gabarit, lues par l'aperçu, le contrôle et `notification:send`       |
| layout           | mise en page commune (`@layout`) qui porte la colonne, le thème sombre et les composants    |
| recopie en ligne | le CSS des classes réécrit dans l'attribut `style`, seule forme que lisent Gmail et Outlook |
| caniemail        | données publiques de prise en charge HTML/CSS par messagerie, embarquées par le contrôle    |

## La vision Nodefony — écrire comme une page web, envoyer comme un courriel

Le composeur (`TemplateComposer.ts#TemplateComposer`) rend sujet, texte et HTML dans la langue
retenue, recopie le CSS en ligne (`inlineStyles.ts#inlineStyles`) et bâtit les liens depuis
l'adresse configurée. Le contrôle hors ligne (`checkEmail.ts#checkEmail`) juge le HTML RENDU, si
bien que l'aperçu, la commande et le test généré disent la même chose.

## 🚀 Démarrage rapide

```bash
npx nodefony create notification welcome --kind welcome
npx nodefony notification:check welcome
```

```ts
import { Controller, controller, Post } from "@nodefony/framework";
// Type `this.notifications` ; dans une application, le ré-export de
// `INotificationConfigInput` par `nodefony.config.ts` suffit.
import type {} from "@nodefony/notification";

@controller("/welcome")
export class DemoController extends Controller {
  @Post("")
  async send() {
    const messageId = await this.notifications.sendTemplate(
      "mail",
      "welcome",
      { to: "ada@example.org" },
      { locale: "fr", data: { name: "Ada" } },
    );
    return this.renderJson({ messageId });
  }
}
```

Ce qu'on observe : le gabarit dans l'aperçu, `/nodefony/notification/preview/welcome`, puis le
courriel dans Mailpit.

## Composer depuis un gabarit traduit

Un message s'écrit une fois par langue, en fichiers [Eta](https://eta.js.org), et part en une
ligne — depuis un contrôleur, `this.notifications` est le service :

```ts
await this.notifications.sendTemplate(
  "mail",
  "welcome",
  { to: user.email },
  { locale: user.locale, data: { name: user.name } },
);
```

`compose(gabarit, { locale, data })` rend seulement `{ subject, text, html }`, pour un canal qui
les assemble autrement.

## Partir d'un gabarit généré

Le générateur pose un courriel complet, déjà traduit et déjà contrôlé :

```bash
npx nodefony create notification order-shipped --kind shipping --dry-run   # ce qui serait écrit
npx nodefony create notification order-shipped --kind shipping
npx nodefony create notification monthly --kind report --module ops         # dans un module
```

Il écrit `nodefony/notifications/<nom>/` (sujet, texte et HTML en `fr` et en `en`, plus
`preview.json`) et `tests/<Nom>Notification.test.ts`, qui compose chaque langue avec ces données
et la passe au [contrôle hors ligne](#contrôler-un-courriel-hors-ligne). L'application doit
déclarer `@nodefony/notification` : sans lui, la commande refuse et nomme l'installation. Sans
`--kind`, un nom qui est une famille la désigne (`create notification receipt`) ; sinon c'est
`welcome`.

| Famille (`--kind`) | Pour                                                 | Composants                                   | Nature    |
| ------------------ | ---------------------------------------------------- | -------------------------------------------- | --------- |
| `welcome`          | accueillir après l'inscription                       | hero, étapes, colonnes, bouton               | service   |
| `verify-email`     | confirmer une adresse                                | bouton, lien en clair, durée de validité     | service   |
| `reset-password`   | réinitialiser un mot de passe (variante sans compte) | bouton, lien en clair, alerte                | service   |
| `login-code`       | se connecter par code ou lien magique                | code à usage unique, lien en clair           | service   |
| `security-alert`   | signaler une connexion ou un changement              | alerte, faits, bouton                        | service   |
| `invitation`       | inviter dans un espace                               | avatar, citation, bouton                     | service   |
| `activity`         | commentaire, mention, approbation                    | avatar, citation, bouton                     | service   |
| `receipt`          | facture ou reçu                                      | montants, fichier joint, pastilles, mentions | service   |
| `payment-failed`   | prélèvement échoué                                   | alerte, faits, bouton                        | service   |
| `shipping`         | suivi de livraison                                   | étapes, faits                                | service   |
| `report`           | rapport chiffré périodique                           | chiffres clés, barres, tableau, plage        | service   |
| `newsletter`       | lettre d'information                                 | image, vidéo, colonnes, galerie              | publicité |

- **Les fichiers sont copiés, pas rendus** : ce sont les gabarits exacts que le dépôt du framework
  compose et contrôle dans chaque langue.
- **`preview.json` est commun aux langues** : des données neutres (montants en centimes, dates
  ISO, codes), que le gabarit met en forme par `Intl` selon `locale`. Le texte qui change d'une
  langue à l'autre vit dans le gabarit, ou dans les données sous une clé par langue
  (`content.fr`, `content.en` de `newsletter`).
- **Une date sans heure** s'affiche en `timeZone: "UTC"`, sinon elle recule d'un jour à l'ouest
  de Greenwich ; une heure s'affiche dans le fuseau du destinataire (`timeZone` des données).
- **`newsletter` est publicitaire** : elle s'envoie avec `purpose: "promotional"` et un `topic`, et
  porte `unsubscribeUrl` dans le texte et le HTML — voir [Service ou
  publicité](unsubscribe.md). Ses images sont à poser dans
  `public/` de l'application.

## Où vivent les gabarits

Dans le module qui envoie — l'application est un module :

```
nodefony/notifications/
├── _layout.html.eta            ← facultatif : remplace la mise en page par défaut
├── _layout.text.eta            ← facultatif : signature du texte, par exemple
├── _layout.css                 ← facultatif : feuille de TOUS les courriels (vos couleurs)
├── welcome/                    ← sendTemplate(…, "welcome", …)
│   ├── style.css               ← facultatif : feuille de ce gabarit, toutes langues
│   ├── en.subject.eta
│   ├── en.text.eta
│   ├── en.html.eta             ← facultatif ; exige en.text.eta
│   └── fr.subject.eta …
└── security/password-reset/    ← remplace « security:password-reset », langue par langue
```

- **`"nom"`** désigne un gabarit de l'application ; **`"module:nom"`** celui d'un module, que
  l'application remplace **langue par langue** en posant `nodefony/notifications/<module>/<nom>/`.
- **La langue** suit RFC 4647 (`lookup`) : `de-CH` prend `de` ; une liste de préférences est
  essayée dans l'ordre ; une langue absente ou illisible retombe sur la langue de l'application
  (`locale` de `nodefony.config.ts`). Rien ne convient → `NOTIFICATION_TEMPLATE_NOT_FOUND`.
- **Dans le gabarit** : les valeurs de `data`, plus `locale`, `dir` (`ltr`/`rtl`) et
  `link("/chemin")`. Ces noms sont réservés, comme `subject`, `body`, `css` et `width` (lus
  par le layout).
- **Le style s'écrit en CSS, avec des classes** — comme une page web. Au rendu, le composeur
  recopie chaque règle dans l'attribut `style` des éléments qu'elle vise : c'est la seule forme
  que lisent Gmail (compte non Google) et Outlook classique. Les `@media` restent dans
  `<style>` : thème sombre et écran étroit, pour Apple Mail et Outlook récent. Ordre de la
  cascade : le layout, puis `_layout.css` de l'application, puis `style.css` du gabarit.
  - **Thème sombre** : `@media (prefers-color-scheme: dark) { .ma-boite { background-color: #111 !important; } }`
    — `!important`, sinon le style recopié en ligne l'emporte.
  - **Un raccourci ne remplace pas ses côtés** : le moteur fusionne propriété par propriété ;
    pour annuler le `border-top` du layout, écrire `border-top: 0`, pas seulement `border: 0`.
  - **`var(--x)`** est remplacé par sa valeur (Gmail et Outlook ne le lisent pas) ; pas dans un
    `@media`, où une valeur s'écrit en clair.
  - **Classes du layout** à surcharge sombre, prêtes à l'emploi : `nf-soft` (boîte), `nf-line`
    (bordure), `nf-code`, `nf-accent` (bandeau), `nf-muted`, `nf-button`, `nf-col` (colonne
    étirée sur téléphone).
- **Largeur** : 600 px par défaut ; `<% layout("@layout", { width: 960 }) %>` pour une lettre
  d'information. Les colonnes côte à côte s'écrivent en `inline-block` à `max-width` (elles se
  replient seules), doublées d'une table dans `<!--[if mso]>` pour Outlook classique — gabarit
  d'exemple : `tests/fixtures/notifications/showcase/`.
- **Images** : hébergées, par adresse absolue — `<img src="<%= link("/logo.png") %>" alt="…"
width="…" height="…">`, fichier dans `public/` de l'application. En PNG ou JPEG : Gmail et
  Outlook n'affichent pas le SVG. Jamais d'image en `data:` (refusée par Gmail), jamais de texte
  porté par une image seule (un filtre antispam le lit comme de l'obscurcissement).
- **Échappement** : `<%= x %>` échappe dans le HTML, jamais dans le sujet ni le texte ;
  `<%~ x %>` n'échappe nulle part.
- **Production** : les gabarits compilés sont gardés ; ailleurs ils sont relus à chaque envoi.
- **Une erreur de gabarit** (variable absente, syntaxe) lève `NOTIFICATION_TEMPLATE_INVALID`
  avec le fichier fautif et la ligne désignée, à l'envoi comme dans l'aperçu.

## Voir un gabarit avant de l'envoyer

En **développement**, `/nodefony/notification/preview` liste les gabarits de l'application et
des modules ; chacun s'ouvre sur sa page d'aperçu :

```
/nodefony/notification/preview/welcome?locale=fr&theme=dark
/nodefony/notification/preview/security:password-reset?locale=en
```

- **Ce qui s'affiche est ce qui part** : l'aperçu appelle `compose`. Sujet en tête, HTML dans un
  cadre isolé (`sandbox` : aucun script du gabarit ne s'exécute), version texte à côté.
- **`theme`** (`light`, `dark`, absent = celui du système) impose le thème au cadre : ses
  `@media (prefers-color-scheme: dark)` s'appliquent comme chez le destinataire. **`locale`** suit
  la règle de l'envoi.
- **Données d'exemple** : `preview.json`, posé à côté des fichiers du gabarit, est un objet passé
  en `data` :

  ```json
  { "name": "Ada" }
  ```

  Sans lui, `data` est vide : une variable que le gabarit lit s'affiche comme une erreur — code,
  fichier, ligne — plutôt que de se masquer. Pour un gabarit de module, celui du dossier de
  l'application passe devant celui du module.

- **Jamais hors développement** : la route n'est pas montée, elle répond 404. Rendre un gabarit
  avec des données choisies par le visiteur, au nom de votre domaine, ferait de la page une
  machine à courriels d'hameçonnage. Une zone du pare-feu qui protège `/nodefony` protège aussi
  l'aperçu.
- **Contrôle hors ligne** : un bandeau en tête de page donne les défauts du courriel affiché — le
  même contrôle que la commande ci-dessous.

## Envoyer un essai depuis la ligne de commande

`notification:send` envoie un courriel et dit s'il est parti — pour vérifier un fournisseur ou
recevoir un gabarit dans une vraie boîte (Mailpit en développement) :

```bash
npx nodefony notification:send --to ada@example.org --template welcome --locale fr
npx nodefony notification:send --to ada@example.org --template welcome --data '{"name":"Ada"}'
npx nodefony notification:send --to ada@example.org --subject "Essai" --text "Le fournisseur répond."
```

- **Sans `--data`**, le gabarit part avec son `preview.json` : le courriel que l'aperçu
  montre. La commande affiche le fichier lu, pour qu'un envoi aux valeurs d'exemple ne passe pas
  pour un vrai.
- **Le canal courriel doit exister** : `NF_NOTIFICATION_MAIL_URL` posée, sinon la commande le dit.
- **Code de sortie** : `0` remis, `1` échec ou refus, `75` encore en route mais rangé en base
  (une instance le remettra : ne pas le renvoyer).
- Dans le terminal de développement : `/nodefony notification:send …`.

## Contrôler un courriel hors ligne

Savoir si un courriel s'affichera chez Gmail, Outlook ou Orange ne demande ni Docker ni envoi :

```bash
npx nodefony notification:check                     # tous les gabarits, toutes leurs langues
npx nodefony notification:check welcome --locale fr # un gabarit, une langue
npx nodefony notification:check --json              # pour un script ou une CI
```

Chaque gabarit est rendu avec son `preview.json`, comme dans l'aperçu, puis confronté aux données
de [caniemail.com](https://www.caniemail.com) sur **48 messageries**, toutes versions comprises.
La commande sort en **1** au premier défaut, ou si un gabarit ne se rend pas : c'est une barrière
de CI. Elle n'ouvre ni base ni port.

Dans le code, le même contrôle est une fonction pure, qui ne lève rien
(`checkEmail.ts#checkEmail`) :

```ts
import { checkEmail } from "@nodefony/notification";

const message = await this.notifications.compose("welcome", {
  data: { name: "Ada" },
});
const verdicts = checkEmail(message); // [] = rien à redire
```

| Code                   | Ce qui est reproché                                                                      |
| ---------------------- | ---------------------------------------------------------------------------------------- |
| `unsupported-feature`  | une propriété CSS ou un élément HTML ignoré par au moins une messagerie                  |
| `unknown-property`     | une propriété que les données ne couvrent pas : à éprouver dans Mailpit                  |
| `non-hex-color`        | une couleur écrite par une fonction : Gmail retire toute la feuille sur `rgb(0 0 0 / 1)` |
| `glued-important`      | `!important` collé à sa valeur : Orange supprime la déclaration                          |
| `style-too-large`      | `<style>` de 16 Ko ou plus : Gmail sur ordinateur le jette                               |
| `message-too-large`    | HTML de 102 Ko ou plus : Gmail le tronque                                                |
| `forbidden-element`    | `<svg>`, `<video>`, `<audio>`, `<script>`                                                |
| `embedded-image`       | une image en base64 : bloquée par Gmail et Outlook                                       |
| `image-attributes`     | une image sans `alt`, `width` ou `height`                                                |
| `centred-table-margin` | une table centrée par `align` qui porte une marge latérale : le centrage saute           |
| `relative-link`        | un lien ou une image à adresse relative — `link("/chemin")` construit l'absolue          |
| `title-mismatch`       | le `<title>` du HTML diffère du sujet                                                    |
| `missing-text`         | un HTML sans partie texte                                                                |

Les propriétés se lisent dans la CSS **rendue**, styles recopiés en ligne compris — jamais dans
une liste écrite à la main. Une couleur nommée (`white`, `transparent`) n'est pas reprochée : seule
une fonction de couleur fait retirer la feuille. Le contenu d'un commentaire conditionnel d'Outlook
(`<!--[if mso]>`) n'est pas relevé : seul Outlook le lit.

**Une fonction ignorée sans conséquence se déclare.** Ignorer une propriété n'est pas toujours
grave : sans `border-radius`, les coins restent carrés. La mise en page du module déclare les
siennes (`EMAIL_DEGRADATIONS`, exportée) ; l'application ajoute les siennes, sous le nom que
donne le verdict (`feature`) et avec la raison :

```ts
use("@nodefony/notification", {
  check: {
    degradations: {
      ":hover": "le survol change la couleur du bouton ; sans lui, le bouton reste lisible",
      "system-ui, ui-serif, ui-sans-serif, ui-rounded, ui-monospace":
        "Outlook Windows prend la police suivante de la pile",
    },
  },
}),
```

Les feuilles de l'application (`_layout.css`, `style.css`) partent sans leurs commentaires : GMX,
WEB.DE et Orange les lisent mal, et ils n'ont rien à faire chez le destinataire.

**Mailpit reste la preuve en conditions réelles** : réception, MIME, SpamAssassin. Le banc Mailpit
du module vérifie que tout ce que Mailpit dit ignoré, le contrôle hors ligne l'a vu aussi. Les
données (licence MIT, © Rémi Parmentier) sont embarquées dans le paquet, réduites à ce que le
contrôle consulte.

## Liens : l'adresse configurée, jamais l'hôte de la requête

`link("/reset?t=…")` construit l'URL absolue depuis `notification.publicUrl`
(`NF_NOTIFICATION_PUBLIC_URL`). L'en-tête `Host` d'une requête est choisi par le client : un lien
de réinitialisation bâti dessus partirait vers le serveur de l'attaquant. Sans `publicUrl`, un
gabarit qui appelle `link` est refusé (`NOTIFICATION_PUBLIC_URL_MISSING`) ; un chemin qui sortirait
de l'origine (`//autre.hôte`, `https://…`, `\`) aussi (`NOTIFICATION_LINK_INVALID`).

## La mise en page par défaut, et les normes qu'elle tient

Un gabarit HTML l'appelle par `<% layout("@layout") %>` et n'écrit que son contenu ; le texte
peut faire de même avec `_layout.text.eta`.

Le texte rend ses sauts de ligne **tels qu’écrits** : la fin de ligne qui suit
une valeur (`Total : <%= total %>`) arrive dans le courriel. Une ligne qui ne
porte qu’une balise de contrôle s’efface par le modificateur `-%>` d’Eta :

```text
<% for (const line of lines) { -%>
- <%= line.label %> : <%= line.amount %>
<% } -%>

Total : <%= total %>
```

| Exigence                                                           | Source                                                         |
| ------------------------------------------------------------------ | -------------------------------------------------------------- |
| Texte toujours présent, avant le HTML (`multipart/alternative`)    | RFC 2046 §5.1.4 ; SpamAssassin `MIME_HTML_ONLY`                |
| CRLF seul, lignes de 78 caractères au plus, sujet en mot MIME      | RFC 5322 §2.1.1, §2.3 ; RFC 2047 (nodemailer)                  |
| Document HTML valide, `lang` et `dir` de la langue retenue         | WHATWG HTML — 0 erreur au Nu checker du W3C                    |
| `<title>` égal au sujet                                            | SpamAssassin `HTML_TITLE_SUBJ_DIFF`                            |
| Styles recopiés en ligne, sombre par `prefers-color-scheme`        | CSS Color Adjustment 1 ; Media Queries 5                       |
| Contraste ≥ 4,5:1 dans les deux thèmes, liens soulignés            | WCAG 2.2 §1.4.3, §1.4.1 — testé (`templateLayout.test.ts`)     |
| Colonne de 600 px (ou `width`), table fantôme pour Outlook         | relevé caniemail (`html-check` de Mailpit)                     |
| Images hébergées (PNG, `alt`, taille), aucun script ni texte caché | ce qu'un filtre antispam lit comme de l'obscurcissement        |
| Score SpamAssassin négatif ou nul                                  | `sa-check` de Mailpit (profil `mail`) — gabarit d'exemple : −1 |

Couleurs : celles des courriels Keycloak du thème `nodefony` — même identité, que le message parte
de Keycloak ou de l'application.

## ⚠️ Pièges (symptôme → cause → correction)

- **`NOTIFICATION_TEMPLATE_INVALID` dans l'aperçu** — une variable lue par le gabarit manque dans `data`, ou `preview.json` est absent → compléter `preview.json` ; le message nomme le fichier et la ligne
- **un lien du courriel pointe vers `localhost`** — `publicUrl` non posée en production → poser `NF_NOTIFICATION_PUBLIC_URL` ; `link()` ne lit jamais l'hôte de la requête
- **le thème sombre ne s'applique pas** — un style recopié en ligne l'emporte sur la règle de `@media` → écrire `!important` dans la règle sombre
- **`notification:check` sort en 1 sur une propriété sans conséquence** — une fonction ignorée par une messagerie n'est pas déclarée → la déclarer dans `check.degradations`, avec sa raison

## 🧪 Tests

Dans `src/packages/@nodefony/notification/tests/` :

- `templateComposer.test.ts`, `sendTemplate.test.ts` — langues (RFC 4647), surcharge par l'application, clés réservées
- `templateLayout.test.ts`, `inlineStyles.test.ts` — CRLF, lignes de 78, contraste WCAG dans les deux thèmes, recopie en ligne
- `checkEmail.test.ts`, `checkCommand.test.ts`, `checkCommand.cli.test.ts` — verdicts du contrôle et codes de sortie
- `preview.test.ts` — route montée en développement seulement, cadre isolé
- `sendCommand.test.ts`, `sendCommand.cli.test.ts` — `notification:send` et ses codes `0`, `1`, `75`
- `scaffoldEmails.test.ts`, `showcaseTemplate.test.ts`, `invoice.test.ts` — les douze familles générées, composées et contrôlées

## 🔗 Pour aller plus loin

- ⬆️ **Retour au hub** : [Notification — vue d'ensemble](index.md) · [Toute la documentation](../../../../../docs/index.md)
- 🧭 **Pages sœurs** : [Composants `nf-*`](email-components.md) · [Courriel](mail.md) · [Désinscription](unsubscribe.md)
