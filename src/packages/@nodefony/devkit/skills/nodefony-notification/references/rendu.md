# Rendu selon la messagerie — ce que chaque client lit vraiment

Source : caniemail.com (données sous MIT), dernier verdict publié client par
client, relevé du 16 septembre 2026. Une cellule peut dater (Outlook Windows :
version 2019 ; Thunderbird : 102) : un verdict ancien n'est pas faux, il se
re-éprouve sur un envoi réel. Régénérer (une requête vers caniemail.com ;
hors ligne : `--data data.json`) :
`node node_modules/@nodefony/devkit/skills/nodefony-notification/scripts/caniemail-grid.mjs`.

## Les règles qui tiennent PARTOUT

1. **Tout ce qui porte une information est en style EN LIGNE.** SFR et La Poste
   ignorent `<style>` entièrement (webmail, iOS, Android). Le module recopie
   les styles en ligne au rendu (`inlineStyles`) : écrire des classes suffit,
   mais le `<style>` ne doit porter que des bonus — thème sombre, repli étroit.
2. **`<style>` sous 16 Ko, message sous 102 Ko.** Gmail ordinateur jette un
   `<style>` de plus de 16 Ko ; Gmail coupe l'affichage d'un message au-delà
   d'environ 102 Ko.
3. **Couleurs en hexadécimal.** `rgb(0 128 0 / 1)` (syntaxe à espaces) : Gmail
   retire TOUT l'attribut `style`, ou TOUT le bloc `<style>` — un caractère
   efface la feuille entière. `rgba()` est ignoré par Outlook Windows et Orange.
4. **Mise en page par tables.** `<table role="presentation">` avec les attributs
   `align`, `valign`, `width`, `cellpadding` (lus partout). Jamais flex, grid,
   `float` ni `position` : Outlook Windows et Orange les ignorent.
5. **Espacer par les cellules.** `padding` est fiable sur `<td>` partout ;
   `margin` jamais `auto` (centrer par `align` d'une cellule), jamais négatif
   (Gmail, Outlook, Yahoo), jamais sur `<span>` (Outlook Windows).
6. **Unités en `px`.** `rem` est ignoré par Outlook Windows, Yahoo et Orange.
   `height` devient `min-height` dans Yahoo : ne jamais s'en servir pour couper.
7. **Clair d'abord.** La version claire en ligne doit être lisible seule : c'est
   celle que voient Gmail (toutes plateformes), Outlook Windows, Yahoo, SFR,
   La Poste, Proton et Thunderbird. Le sombre est une surcouche
   `@media (prefers-color-scheme: dark)` en `!important` — en minuscules et
   précédé d'une espace (Orange SUPPRIME une déclaration à `!important` collé).
8. **Le décor peut disparaître sans rien casser.** Coins arrondis, ombres,
   dégradés, image de fond, opacité, police web : chacun est ignoré quelque
   part. Aucun ne porte une information ; chacun se déclare dans
   `notification.check.degradations` (titre de la fonction → raison), en plus
   de ce que le module déclare déjà (`EMAIL_DEGRADATIONS`).

## La grille

✅ pris · 🟡 partiel (voir les notes plus bas) · ❌ ignoré · · non relevé.
« Outlook Windows » = le moteur de Word (2007 à 2019, et Microsoft 365
classique).

| Propriété                           | Gmail web | Gmail Android | Gmail iOS | Apple iOS | Apple macOS | Outlook Windows | Outlook.com | Yahoo | Samsung | Thunderbird | Orange | Free | SFR | La Poste | Proton |
| ----------------------------------- | :-------: | :-----------: | :-------: | :-------: | :---------: | :-------------: | :---------: | :---: | :-----: | :---------: | :----: | :--: | :-: | :------: | :----: |
| `<style> element`                   |    🟡     |      🟡       |    🟡     |    ✅     |     ✅      |       🟡        |     ✅      |  ✅   |   ✅    |     ✅      |   ✅   |  ·   | ❌  |    ❌    |   ✅   |
| `@media`                            |    🟡     |      🟡       |    🟡     |    ✅     |     ✅      |       ❌        |     🟡      |  🟡   |   🟡    |     ❌      |   ✅   |  ·   | ❌  |    ❌    |   🟡   |
| `@media (prefers-color-scheme)`     |    ❌     |      ❌       |    ❌     |    ✅     |     ✅      |       ❌        |     ✅      |  ❌   |   ✅    |     ❌      |   ✅   |  ✅  | ❌  |    ❌    |   ❌   |
| `color-scheme CSS property`         |    ❌     |      ❌       |    ❌     |    ✅     |     ✅      |       ❌        |     ❌      |  ❌   |   ✅    |     ✅      |   ?    |  ?   | 🟡  |    ?     |   ✅   |
| `color-scheme meta tag`             |    ❌     |      🟡       |    🟡     |    ❌     |     ✅      |       ❌        |     ❌      |  ❌   |   ❌    |     ✅      |   ?    |  ·   | ❌  |    ?     |   ❌   |
| `!important keyword`                |    🟡     |      🟡       |    🟡     |    ✅     |     ✅      |       🟡        |     ✅      |  🟡   |   ✅    |     ✅      |   ❌   |  ·   | ✅  |    ✅    |   🟡   |
| `padding`                           |    ✅     |      ✅       |    ✅     |    ✅     |     ✅      |       🟡        |     ✅      |  ✅   |   ✅    |     ✅      |   ✅   |  ·   | ✅  |    ✅    |   ✅   |
| `margin`                            |    🟡     |      🟡       |    🟡     |    ✅     |     ✅      |       🟡        |     🟡      |  🟡   |   ✅    |     ✅      |   ✅   |  ·   | ✅  |    ✅    |   ✅   |
| `width property`                    |    ✅     |      ✅       |    ✅     |    ✅     |     ✅      |       🟡        |     ✅      |  ✅   |   ✅    |     ✅      |   ✅   |  ·   | ✅  |    🟡    |   ✅   |
| `max-width`                         |    ✅     |      ✅       |    ✅     |    ✅     |     ✅      |       🟡        |     ✅      |  ✅   |   ✅    |     ✅      |   ✅   |  ·   | ✅  |    ✅    |   ✅   |
| `height property`                   |    ✅     |      ✅       |    ✅     |    ✅     |     ✅      |       🟡        |     ✅      |  ❌   |   ✅    |     ✅      |   ✅   |  ·   | ✅  |    ✅    |   ✅   |
| `border`                            |    ✅     |      ✅       |    ✅     |    ✅     |     ✅      |       🟡        |     ✅      |  ✅   |   ✅    |     ✅      |   ✅   |  ·   | ✅  |    ✅    |   ✅   |
| `border-radius`                     |    ✅     |      ✅       |    ✅     |    ✅     |     ✅      |       ❌        |     ✅      |  🟡   |   ✅    |     ✅      |   ❌   |  ·   | ✅  |    ✅    |   ✅   |
| `background-color`                  |    ✅     |      ✅       |    ✅     |    ✅     |     ✅      |       ✅        |     ✅      |  ✅   |   ✅    |     ✅      |   🟡   |  ·   | ✅  |    ✅    |   ✅   |
| `background-image`                  |    ✅     |      ✅       |    ✅     |    ✅     |     ✅      |       ❌        |     ✅      |  🟡   |   ✅    |     ✅      |   ✅   |  ❌  | ✅  |    ✅    |   ✅   |
| `linear-gradient()`                 |    ✅     |      🟡       |    ✅     |    ✅     |     ✅      |       ❌        |     ❌      |  ❌   |   🟡    |     ✅      |   ❌   |  ✅  | ✅  |    ✅    |   ✅   |
| `box-shadow`                        |    ❌     |      🟡       |    🟡     |    ✅     |     ✅      |       ❌        |     ✅      |  ❌   |   ✅    |     ✅      |   ❌   |  ·   | ✅  |    ✅    |   ✅   |
| `rgb()`                             |    🟡     |      🟡       |    🟡     |    ✅     |     ✅      |       🟡        |     ✅      |  🟡   |   ✅    |     ✅      |   🟡   |  ·   | ✅  |    ✅    |   ✅   |
| `rgba()`                            |    🟡     |      🟡       |    🟡     |    ✅     |     ✅      |       ❌        |     ✅      |  🟡   |   ✅    |     ✅      |   ❌   |  ·   | ✅  |    ✅    |   ✅   |
| `opacity`                           |    ✅     |      ✅       |    ✅     |    ✅     |     ✅      |       ❌        |     ✅      |  ✅   |   ✅    |     ✅      |   ❌   |  ·   | ✅  |    ✅    |   ✅   |
| `CSS Variables (Custom Properties)` |    ❌     |      ❌       |    ❌     |    ✅     |     ✅      |       ❌        |     ❌      |  ❌   |   ✅    |     ✅      |   ❌   |  ·   | ✅  |    ✅    |   ✅   |
| `rem unit`                          |    ✅     |      ✅       |    ✅     |    ✅     |     ✅      |       ❌        |     ✅      |  ❌   |   ✅    |     ✅      |   ❌   |  ·   | ✅  |    ✅    |   ✅   |
| `display`                           |    ✅     |      🟡       |    🟡     |    ✅     |     ✅      |       🟡        |     ✅      |  🟡   |   ✅    |     ✅      |   🟡   |  ·   | ✅  |    ✅    |   ✅   |
| `display:flex`                      |    ✅     |      🟡       |    🟡     |    ✅     |     ✅      |       ❌        |     ✅      |  ✅   |   ✅    |     ✅      |   ❌   |  ·   | ✅  |    ✅    |   ✅   |
| `display:grid`                      |    ✅     |      🟡       |    🟡     |    ✅     |     ✅      |       ❌        |     ✅      |  ✅   |   ✅    |     ✅      |   ❌   |  ·   | ✅  |    ✅    |   ✅   |
| `float`                             |    ✅     |      🟡       |    🟡     |    ✅     |     ✅      |       ❌        |     ✅      |  🟡   |   ✅    |     ✅      |   ✅   |  ·   | ✅  |    ✅    |   ✅   |
| `position`                          |    ❌     |      ❌       |    ❌     |    🟡     |     🟡      |       ❌        |     🟡      |  🟡   |   🟡    |     ✅      |   🟡   |  ·   | 🟡  |    🟡    |   ✅   |
| `text-align`                        |    ✅     |      🟡       |    ✅     |    ✅     |     ✅      |       🟡        |     ✅      |  🟡   |   🟡    |     ✅      |   🟡   |  ·   | ✅  |    ✅    |   ✅   |
| `vertical-align`                    |    ✅     |      ✅       |    ✅     |    ✅     |     ✅      |       ✅        |     ✅      |  ✅   |   ✅    |     ✅      |   ✅   |  ·   | ✅  |    ✅    |   ✅   |
| `line-height`                       |    ✅     |      ✅       |    ✅     |    ✅     |     ✅      |       🟡        |     ✅      |  ✅   |   ✅    |     ✅      |   ✅   |  ·   | ✅  |    ✅    |   ✅   |
| `letter-spacing`                    |    ✅     |      ✅       |    ✅     |    ✅     |     ✅      |       🟡        |     ✅      |  ✅   |   ✅    |     ✅      |   ✅   |  ·   | ✅  |    ✅    |   ✅   |
| `text-transform`                    |    ✅     |      ✅       |    ✅     |    ✅     |     ✅      |       🟡        |     ✅      |  ✅   |   ✅    |     ✅      |   ✅   |  ·   | ✅  |    ✅    |   ✅   |
| `white-space`                       |    ✅     |      🟡       |    🟡     |    ✅     |     ✅      |       ❌        |     ✅      |  ✅   |   ❌    |     ✅      |   ✅   |  ·   | ✅  |    ✅    |   ✅   |
| `@font-face`                        |    ❌     |      ❌       |    ❌     |    ✅     |     ✅      |       🟡        |     ❌      |  ❌   |   ✅    |     ✅      |   ❌   |  ·   | ❌  |    ❌    |   ❌   |
| `:hover`                            |    ✅     |      🟡       |    ❌     |    ✅     |     ✅      |       ❌        |     🟡      |  ✅   |   ✅    |     ✅      |   ✅   |  ·   | ❌  |    ❌    |   ✅   |
| `align attribute`                   |    ✅     |      ✅       |    ✅     |    ✅     |     ✅      |       ✅        |     ✅      |  ✅   |   ✅    |     ✅      |   ✅   |  ·   | ✅  |    ✅    |   🟡   |
| `valign attribute`                  |    ✅     |      ✅       |    ✅     |    ✅     |     ✅      |       ✅        |     ✅      |  ✅   |   ✅    |     ✅      |   ✅   |  ·   | ✅  |    ✅    |   ✅   |
| `width attribute`                   |    ✅     |      ✅       |    ✅     |    ✅     |     ✅      |       🟡        |     ✅      |  ✅   |   ✅    |     ✅      |   ✅   |  ·   | ✅  |    ✅    |   ✅   |
| `cellpadding attribute`             |    ✅     |      ✅       |    ✅     |    ✅     |     ✅      |       ✅        |     ✅      |  ✅   |   ✅    |     ✅      |   ?    |  ·   |  ?  |    ?     |   ✅   |
| `role attribute`                    |    ✅     |      ✅       |    ✅     |    ✅     |     ✅      |       ✅        |     ✅      |  🟡   |   ✅    |     ✅      |   ❌   |  ·   | ✅  |    ✅    |   ✅   |
| `aria-hidden attribute`             |    ✅     |      ✅       |    ✅     |    ✅     |     ✅      |       ✅        |     ✅      |  ❌   |   ✅    |     ❌      |   ❌   |  ·   | ✅  |    ✅    |   ✅   |
| `SVG image format`                  |    🟡     |      🟡       |    🟡     |    ✅     |     ✅      |       ✅        |     ✅      |  ✅   |   ✅    |     ✅      |   ✅   |  ·   | ✅  |    ✅    |   ✅   |
| `webP image format`                 |    🟡     |      🟡       |    🟡     |    ✅     |     ✅      |       ❌        |     ✅      |  ✅   |   ✅    |     ✅      |   ✅   |  ·   | ✅  |    ✅    |   ✅   |

## Les notes qui changent un geste

- **`<style>`** — Gmail : jamais dans `<body>` ; 16 Ko au plus (ordinateur) ;
  dans l'application Gmail avec un compte NON Google (IMAP), ni `<style>` ni
  `@media`. Outlook Windows : un `<style>` doit être déclaré AVANT l'élément
  qui s'en sert.
- **`@media`** — Gmail : pas de requête sur la hauteur. Yahoo : seulement
  `screen`, `min-width`, `max-width`, `min-height`, `max-height` (donc pas
  `prefers-color-scheme`, réécrit en `@media ()`). Outlook.com et macOS : pas de
  requêtes imbriquées (retirées). Samsung : pas avec un compte Hotmail/Outlook.
  Proton : pas `orientation: landscape`.
- **Thème sombre** — Outlook.com, macOS et mobile appliquent
  `prefers-color-scheme` et ajoutent en plus des attributs `data-ogsc`,
  `data-ogac`, `data-ogsb`, `data-ogab` : un sélecteur `[data-ogsc] .x` vise
  leur mode sombre. Gmail n'applique jamais la requête, et inverse lui-même les
  couleurs de la version claire (constat déjà écrit au module, `LAYOUT_PALETTE`).
- **`!important`** — Gmail : en minuscules seulement. Orange : sans espace
  avant, la déclaration est SUPPRIMÉE. Outlook Windows : exige l'espace, et
  n'est pas lu en ligne. Yahoo : avec `background-image`, retiré sans espace.
- **`margin`** — valeurs négatives ignorées (Gmail, Outlook, Yahoo). Outlook
  Windows : ni `auto`, ni sur `<span>` ou `<body>`, et la couleur de fond
  déborde dans la marge.
- **`text-align`** — `start` et `end` ignorés (Outlook Windows, Orange, Yahoo) :
  écrire `left` / `right`.
- **`height`** — Yahoo la remplace par `min-height` ; Outlook Windows l'ignore
  sur `<body>`, `<span>`, `<div>` et `<p>` (la mettre sur la cellule ou l'image).
- **`border-radius`** — Outlook Windows : repli possible en VML `roundrect`
  (patron de buttons.cm). Yahoo : pas la forme elliptique (`a / b`).
- **`margin: auto` sous Gmail** — caniemail ne le dit pas, mais un envoi réel l'a montré
  (une image centrée tombe à gauche) : centrer par l'attribut `align`, partout.

## Médias et schémas

| Besoin                          | Ce que la grille dit                                                                                                            | Geste                                                        |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| `<svg>` écrit dans le HTML      | SUPPRIMÉ par Gmail, Outlook (toutes plateformes), Yahoo ; pris par Apple Mail, Samsung, Thunderbird, SFR, La Poste, Proton      | jamais                                                       |
| image SVG (`<img src="cid:…">`) | Gmail l'affiche convertie en PNG ; prise ailleurs                                                                               | possible ; PNG reste le choix sûr                            |
| image en base64 (`data:`)       | refusée par Gmail (le `src` devient `nosrc`), SFR, La Poste                                                                     | toujours une partie liée `cid:`                              |
| WebP, AVIF                      | ignorés par Outlook Windows ; partiels dans Gmail                                                                               | PNG ou JPEG                                                  |
| GIF animé                       | Outlook Windows n'affiche que la première image (Office 365 : trois boucles puis un bouton)                                     | la première image se suffit à elle-même                      |
| `<video>`, `<audio>`            | supprimés par Gmail, Outlook (Windows et .com), Yahoo, Orange, La Poste, Proton                                                 | une vignette image liée à la page de lecture                 |
| `<picture>`, `srcset`           | ignorés par Gmail, Outlook, Yahoo, Orange, Proton                                                                               | une seule image, `width`/`height` en attributs et en CSS     |
| `background-image`              | ignorée par Outlook Windows et Free                                                                                             | décor seulement ; jamais de texte posé sur une image de fond |
| `<progress>`, `<meter>`         | ignorés par Gmail (web, iOS), Outlook Windows, Yahoo, Orange                                                                    | barres dessinées en cellules de table, valeur écrite à côté  |
| `aspect-ratio`, `object-fit`    | `aspect-ratio` ignoré par Gmail, Outlook, Yahoo, Samsung, Thunderbird, Orange ; `object-fit` par Outlook Windows, Yahoo, Orange | dimensions en attributs, image recadrée AVANT l'envoi        |

- **Graphique simple** (barres, répartition) : des cellules de table dont la
  largeur est la valeur, et la valeur écrite en clair à côté — lisible partout,
  lu par un lecteur d'écran, aucune dépendance.
- **Schéma complexe** (courbe, diagramme) : une image PNG produite côté serveur,
  jointe en `cid:`, dont le `alt` ÉNONCE la conclusion (« la latence a pris
  9 ms depuis le 3 décembre »), et les valeurs en tableau dessous.
- **Vidéo** : vignette jointe en `cid:` avec un bouton de lecture dessiné, le
  tout lié à la page qui joue la vidéo. Jamais `<video>`.
- **Donnée de santé** (résultat médical) : catégorie particulière (RGPD,
  art. 9) ; l'usage est d'envoyer un lien vers un espace authentifié plutôt
  que les valeurs. Un résultat TECHNIQUE (analyse d'eau, capteur) peut porter
  ses valeurs.

## Ce que font les autres (antériorités, toutes libres)

| Outil                           | Principe                                                       | Ce qu'on en retient                                                      |
| ------------------------------- | -------------------------------------------------------------- | ------------------------------------------------------------------------ |
| MJML                            | balisage XML compilé en tables                                 | ses patrons et son tableau de support par composant                      |
| React Email (Resend)            | composants React                                               | rien à l'exécution : impose React                                        |
| Maizzle                         | Tailwind et une passe de build (en ligne, purge, minification) | le principe « classes, puis styles recopiés en ligne » — celui du module |
| Cerberus, Foundation for Emails | patrons HTML à recopier                                        | bouton à l'épreuve d'Outlook, colonnes hybrides                          |

Nodefony n'en embarque aucun : ce sont des LANGAGES de rédaction, qui
remplaceraient Eta. Les composants `nf-*` du module appliquent leurs
patrons ; une application les compose, elle n'écrit pas de CSS de mise en page.

## Les patrons empruntés

- **Centrer** : `<table role="presentation" align="center"><tr><td align="center">…`
  — jamais `margin: 0 auto` seul.
- **Bouton** : le fond et le `padding` sur la CELLULE, le lien en
  `display: inline-block` dedans — le bouton reste cliquable et coloré dans
  Outlook Windows, aux coins carrés.
- **Colonnes qui se replient** : blocs `display: inline-block` à
  `max-width`, plus une table dans un commentaire conditionnel `<!--[if mso]>`
  pour Outlook Windows, qui ignore `max-width`.
- **Image** : `width` et `height` en ATTRIBUTS et en CSS (Apple Mail lit le
  CSS quand il ignore l'attribut), `border: 0`, `alt` toujours présent.

## Prouver

- Le contrôle HTML de Mailpit (`/api/v1/message/{id}/html-check`) lit la même
  grille : zéro propriété ignorée NON déclarée, c'est le seuil.
- Mailpit dans Chrome n'est ni Gmail ni Apple Mail : la grille dit ce qui est
  pris, un envoi réel montre ce qui s'affiche (voir `pieges.md`).
