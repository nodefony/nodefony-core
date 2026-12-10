# Pièges du courriel parfait — HTML, images intégrées, pièces jointes

Chaque piège a été rencontré en vrai, sur une facture envoyée à Mailpit puis à
Gmail et Apple Mail par un vrai serveur SMTP. Forme : ce qu'on voit, pourquoi,
le geste. Les normes citées sont recopiées dans `normes.md` ; ce que chaque
messagerie lit du HTML, dans `rendu.md`.

Sommaire : Rendu du HTML · Images intégrées · Version texte · Encodage ·
Pièces jointes · Aperçu de développement · Écrire un gabarit · Preuve ·
Contrôler hors ligne · Signature DKIM · Publier la clé dans le DNS · Lire le
verdict reçu · Publicité désinscriptible · Typer un canal · Vérifier une
configuration en ligne de commande · Envoi réel · Dans l'application (`inApp`) ·
Messagerie d'équipe (`chat`) · Notification poussée (`webPush`) · Codes d'erreur.

## Rendu du HTML selon la messagerie

### Une image centrée par `margin: 0 auto` tombe à gauche dans Gmail

- **Symptôme** : le logo du bandeau s'affiche à gauche, sous le petit logo de
  la barre de marque — l'utilisateur croit voir le logo en double.
- **Cause** : Gmail ne garantit pas `margin: auto`.
- **Geste** : centrer par l'ATTRIBUT HTML d'une cellule, que toutes les
  messageries lisent, Outlook compris :
  `<table role="presentation" align="center"><tr><td align="center"><img …></td></tr></table>`.
  Le CSS peut rester en plus, jamais seul.

### Corriger un rendu en RETIRANT un élément est une régression

- **Symptôme** : le doublon disparaît, mais le design perd sa petite icône
  d'en-tête — l'utilisateur la réclame.
- **Geste** : corriger la cause (le centrage), garder le design. Un test exige
  chaque image voulue, pas seulement l'absence du défaut.

### Le « 100 % supporté » n'existe pas

- **Symptôme** : le contrôle HTML de Mailpit (données caniemail.com) ne
  descend jamais à 0 % de « partiel ».
- **Cause** : la grille compte comme partiellement prises en charge des bases
  comme `margin`, `padding`, `font-weight` ou l'élément `<body>` (Outlook
  Windows, Orange, AOL).
- **Geste** : viser zéro dégradation NON VOULUE. Retirer ce qui ne sert à rien
  (`box-shadow`, `rgba()` — ignorés par Gmail ordinateur et d'autres ; une
  `max-width` plus large que le courriel). Déclarer chaque propriété ignorée
  restante avec sa raison (coins carrés sans `border-radius`, thème sombre en
  bonus), et un test qui tombe si une propriété ignorée NON déclarée apparaît.

### Outlook Windows ignore `max-width`, et lit mal `<style>`

- **Cause** : il rend avec le moteur de Word.
- **Geste** : la largeur lui parvient par une table placée dans un commentaire
  conditionnel `<!--[if mso]>` (la mise en page par défaut du module le fait
  déjà) ; les styles sont recopiés en ligne sur chaque élément au rendu — ne
  jamais compter sur une classe seule pour une information.

### Le thème sombre est un bonus, jamais une exigence

- **Symptôme** : Gmail mobile et Thunderbird affichent la version claire.
- **Geste** : la version claire doit être lisible seule ; le sombre passe par
  `prefers-color-scheme` (Media Queries 5) et `color-scheme` (CSS Color
  Adjustment 1).

### Une marge latérale annule le centrage d'une table `align="center"`

- **Symptôme** : on ajoute un espacement `margin: 0 0 16px` sous un bloc, et
  le code à usage unique, centré jusque-là, part à gauche.
- **Cause** : le navigateur (et le webmail qui l'affiche) centre une table
  `align="center"` par des marges latérales automatiques ; la forme courte
  `margin` recopiée en ligne les remet à zéro.
- **Geste** : espacer par `margin-bottom` SEULE — la classe `nf-block` sur la
  table qui enveloppe un composant ; les tables de données (`nf-amounts`,
  `nf-facts`, `nf-table`…) portent la leur. Une marge sur une cellule n'existe
  pas : c'est la table qui respire.

### Une image en `display: block` ne se centre plus par `align`

- **Symptôme** : la vignette d'une vidéo reste à gauche alors que sa cellule
  porte `align="center"`.
- **Cause** : `align` et `text-align` centrent un contenu EN LIGNE ; un bloc ne
  se centre que par `margin: auto`, que Gmail ne garantit pas.
- **Geste** : une image à centrer reste en ligne (`nf-video` le fait pour sa
  vignette) ; `nf-image` (bloc, `max-width: 100%`) sert aux images pleine
  largeur et aux galeries.

### Un défaut de mise en page ne se voit qu'à l'écran

- **Symptôme** : tous les tests sont verts — couleurs, poids, propriétés
  déclarées — et le courriel montre des blocs collés et une vignette décalée.
- **Cause** : un test lit des chaînes ; il ne voit ni un espacement, ni un
  alignement. Et la correction d'un défaut visuel en crée parfois un autre
  (l'espacement ci-dessus a décentré le code).
- **Geste** : regarder le courriel rendu dans un navigateur, en clair ET en
  sombre (aperçu `/nodefony/notification/preview/<gabarit>?theme=light`, puis
  `?theme=dark`), et en largeur de téléphone (fenêtre réduite, ou skill
  `nodefony-browser`),
  APRÈS chaque correction ; puis écrire le test qui fige ce qu'on a vu.

## Images intégrées (`cid:`)

### Une même image citée deux fois s'affiche en GRAND dans Apple Mail

- **Symptôme** : dans Mail sur Mac, deux logos géants (161 × 256, la taille du
  fichier) au lieu de 19 × 30 et 40 × 64.
- **Cause probable** (non reproduite faute de pouvoir lancer Mail) : Apple Mail
  rattache chaque image à SA partie du message ; une partie citée par deux
  `<img src="cid:…">` y perd les dimensions demandées.
- **Geste** : une partie liée PAR image, même si les octets sont identiques
  (`logo@app` et `brand@app`), ET la taille écrite aussi en CSS
  (`width: 19px; height: 30px`) en plus des attributs `width`/`height`.
  Coût : le poids de l'image une fois de plus.

### Une image distante n'est pas une image intégrée

- **Geste** : une image qui doit s'afficher sans clic part en ligne, sous son
  `cid` (RFC 2392, dans `multipart/related`, RFC 2387). Chaque `<img>` porte un
  `alt` (vide si décorative).

### Les images hébergées par l'application ne s'affichent pas

- **Symptôme** : un courriel qui cite des images de l'application
  (`link("/mail/logo.png")`) les montre cassées dans Mailpit
  (`NotSameOrigin` dans la console du navigateur) ; dans un webmail, elles
  peuvent paraître puis disparaître.
- **Cause** : les fichiers statiques partent avec
  `Cross-Origin-Resource-Policy: same-origin` ; la page de la messagerie est
  une autre origine, le navigateur refuse. En développement, `localhost` est
  de plus injoignable par le proxy d'images d'un webmail.
- **Geste** : préférer une partie liée `cid:` (aucune requête). Une image qui
  doit rester hébergée s'ouvre par PRÉFIXE :
  `use("@nodefony/security", { headers: { corpByPath: { "/mail/": "cross-origin" } } })`
  — le préfixe commence et finit par `/`, et n'ouvre que des fichiers publics ; jamais
  `security.headers.corp` pour tout le site — et se sert sous une
  `publicUrl` joignable de l'extérieur.

### Une image citée deux fois : le journal le dit

- **Symptôme** : au dépôt, un WARNING « image intégrée `cid:logo` citée N
  fois dans le HTML ».
- **Cause** : voir « Une même image citée deux fois s'affiche en GRAND dans
  Apple Mail » ; `CID:` en capitales et un identifiant encodé en URL
  (RFC 2392) désignent la même partie.
- **Geste** : lire ce WARNING plutôt que relire le gabarit ; une partie par
  image, des `cid` distincts.

## Version texte

### Un HTML sans version texte se classe plus facilement en spam

- **Cause** : règle SpamAssassin `MIME_HTML_ONLY` ; RFC 2046 place le texte
  AVANT le HTML dans `multipart/alternative`.
- **Geste** : toujours `<langue>.text.eta` à côté de `<langue>.html.eta` (le
  module le refuse sinon), et un test qui vérifie que les deux disent la même
  chose : lignes, total, nom de la pièce jointe.

### Les lignes du texte se collent

- **Symptôme** : « 49,00 €- Pods supplémentaires… », « 98,00 €TVA 20 % » dans
  l'original reçu.
- **Cause** : le réglage par défaut d'Eta mange le saut de ligne après chaque
  balise, valeurs comprises. Le module rend désormais les sauts de ligne TELS
  QU'ÉCRITS.
- **Geste** : une ligne qui ne porte qu'une balise de contrôle s'efface par
  `-%>` (`<% for (…) { -%>`, `<% } -%>`) ; ne pas ajouter de lignes vides « pour
  compenser ». Test : chaque article et chaque total sur SA ligne.

### Eta n'a pas la syntaxe de commentaire `<%#` d'EJS

- **Geste** : `<% /* commentaire */ %>`.

### Une apostrophe dans un commentaire `<% %>` fait refuser le gabarit

- **Symptôme** : `EtaParser Error: Bad template syntax`,
  `Unexpected token '%'` ou `unclosed string at line N col M`, alors qu'on
  n'a ajouté qu'un commentaire.
- **Cause** : Eta lit l'intérieur d'un bloc `<% … %>` comme du JavaScript :
  une apostrophe droite, un guillemet ou un accent grave isolé dans un
  commentaire `//` (« qu'un », « l'image ») ouvre une chaîne jamais fermée.
- **Geste** : dans un bloc `<% %>`, écrire les commentaires avec `’` et
  « », jamais `'`, `"` ni un accent grave isolé. Hors bloc, ces caractères
  sont sans danger.

## Encodage

### L'espace insécable sort en `&nbsp;` dans le HTML

- **Symptôme** : une assertion sur « 117,60 € » passe sur le texte, échoue sur
  le HTML.
- **Geste** : comparer le HTML avec l'insécable écrite `&nbsp;`. Montants à la
  française : U+00A0 avant `€` et `%`, jamais l'espace fine d'`Intl`
  (U+202F), absente de nombreuses polices et des PDF simples.

## Pièces jointes

### Les bornes du module, à connaître avant d'envoyer

- 256 Kio d'octets en ligne (pièces passées directement), 13 Mio au total,
  20 pièces au plus — réglables dans la config du module.
- Nom de fichier refusé s'il contient un caractère de contrôle, `/` ou `\`,
  ou dépasse 255 octets ; accents et `—` autorisés (encodés RFC 2231).
- `contentType` à la syntaxe RFC 2045 ; `cid` à la syntaxe RFC 2392.
- Une pièce sans `content` ni `source` est REFUSÉE, même si elle porte un
  champ de nodemailer (`{ filename, path: "/etc/hosts" }` →
  `NOTIFICATION_MAIL_INVALID`). Un champ en trop À CÔTÉ de `content` n'est pas
  refusé : il est écarté au dépôt et n'atteint jamais le transport.
- Le total (13 Mio) se constate à l'ENVOI, quand les pièces `source` sont
  lues : dépassé, le message échoue définitivement, cause au journal — aucun
  refus au dépôt.

### Un gros fichier se lit par un lecteur, jamais en octets dans la file

- **Geste** : le lecteur `disk` lit sous une racine DÉCLARÉE ; une clé `../`
  ou absolue est refusée dès l'envoi ; un lien symbolique qui sort de la
  racine ou une clé qui désigne un dossier se lit comme une pièce ABSENTE. Le
  journal ne porte que le code d'erreur (`EACCES`), jamais le chemin.

### Le HTML coupé par Gmail

- **Cause** : Gmail tronque l'affichage au-delà d'environ 102 Ko de HTML, et Gmail ordinateur jette un `<style>` de plus de 16 Ko (caniemail, voir `rendu.md`).
- **Geste** : garder le `<style>` sous 16 Ko et le corps léger ; les images en pièces
  liées, jamais en `data:` dans le HTML.

### Une pièce jointe refusée au dépôt : lire le code

- **Symptôme** : `send` lève avant tout envoi.
- **Cause**, code par code :
  - `NOTIFICATION_MAIL_HEADER_INJECTION` : fin de ligne dans le nom ou le type ;
  - `NOTIFICATION_MAIL_INVALID` (le champ est nommé) : nom absent, avec `/`,
    `\`, un caractère de contrôle ou plus de 255 octets ; `contentType` sans
    sous-type ; `cid` avec chevrons ; `content` ET `source` (ou aucun des
    deux) — un champ de nodemailer (`path`, `href`, `raw`) ne remplace pas
    `content` ; un `content` donné en objet ;
  - `NOTIFICATION_ATTACHMENT_TOO_LARGE` / `_TOO_MANY` : au-delà de
    `maxInlineBytes` / `maxCount` ;
  - `NOTIFICATION_ATTACHMENT_SOURCE_UNKNOWN` : lecteur non inscrit
    (`source: "s3"` sans lecteur, `disk` sans `attachments.root`) ;
  - `NOTIFICATION_ATTACHMENT_KEY_REFUSED` : clé qui sort de la racine ;
  - `NOTIFICATION_ATTACHMENT_SOURCE_TAKEN` : deux lecteurs de pièces sous le
    même nom (`disk` est pris dès que `mail.attachments.root` est posé).
- **Geste** : un nom court sans chemin ; `type/sous-type` ; `content` (octets
  ou texte) OU `{ source, key }`, jamais les deux.

### Une pièce `disk` introuvable : échec définitif ou réessai ?

- **Symptôme** : le message échoue sans réessai sur une pièce absente, mais
  se réessaie quand la racine manque.
- **Cause** : pièce absente, clé qui désigne un dossier ou lien qui sort de
  la racine → échec définitif. Racine introuvable (volume non monté) →
  réessai.
- **Geste** : monter la racine avant le démarrage ; sur plusieurs instances,
  un volume partagé ou un lecteur propre à l'application.

## Voir un gabarit avant de l'envoyer (aperçu de développement)

### Une variable absente ne se voit qu'à l'envoi

- **Symptôme** : `NOTIFICATION_TEMPLATE_INVALID` « name is not defined » au premier
  envoi réel — parfois seulement en production, pour le chemin de code qui
  oublie une clé de `data`.
- **Cause** : le gabarit lit une variable que l'appel ne fournit pas ; Eta lève.
- **Geste** : ouvrir `/nodefony/notification/preview/<gabarit>` en développement
  SANS `preview.json` : la PREMIÈRE variable absente s'y affiche comme une
  erreur, fichier et ligne compris — corriger, recharger, jusqu'à ce que la
  page se rende. Puis poser à côté du gabarit un `preview.json` (objet JSON)
  portant les MÊMES clés que l'appel réel — il sert de liste des données exigées.

### L'aperçu répond 404

- **Symptôme** : `/nodefony/notification/preview` rend 404.
- **Cause** : la route n'est montée qu'en développement (`nodefony development`) ;
  en production elle n'existe pas — voulu : rendre un gabarit avec des données
  choisies par le visiteur, au nom du domaine, ferait une page d'hameçonnage.
- **Geste** : lancer l'application en développement. Ne jamais chercher à
  l'exposer ailleurs.

### L'aperçu renvoie vers l'écran de connexion

- **Cause** : une zone du pare-feu protège `/nodefony` ; l'aperçu y est soumis.
- **Geste** : se connecter avec un compte qui passe cette zone.

### `link()` est refusé dans l'aperçu aussi

- **Symptôme** : `NOTIFICATION_PUBLIC_URL_MISSING` sur la page d'aperçu.
- **Cause** : même règle qu'à l'envoi — un lien part de `publicUrl`, jamais de
  l'hôte de la requête.
- **Geste** : poser `NF_NOTIFICATION_PUBLIC_URL` dans le `.env` du poste.

### Le thème sombre mesuré au navigateur piloté reste clair

- **Symptôme** : capture ou mesure Playwright de `?theme=dark` : couleurs claires.
- **Cause** : Playwright émule `prefers-color-scheme: light` sur tous les cadres
  par défaut, ce qui écrase le `color-scheme` que le cadre du courriel hérite.
- **Geste** : contexte en `colorScheme: null` (la sonde `nodefony see` le fait),
  et mesurer DANS le cadre : `NF_BROWSER_FRAME=iframe`.

## Écrire un gabarit — données et mise en forme

### Partir d'un gabarit généré plutôt que d'une page blanche

- **Geste** : `npx nodefony create notification <nom> --kind <famille> --dry-run`, puis
  sans `--dry-run`. Douze familles (`--help` les liste) : chacune pose sujet, texte et
  HTML en `fr` et `en`, un `preview.json` et un test qui compose chaque langue et la
  passe à `checkEmail`. Ces fichiers sont ceux que le framework contrôle lui-même.
- **Symptôme** : `@nodefony/notification absent de l'application`.
- **Cause** : le générateur refuse tant que l'application ne déclare pas le paquet —
  le gabarit ne serait lu par rien, et son test n'importerait pas.
- **Geste** : `npm install @nodefony/notification`, puis `use("@nodefony/notification", { … })`
  dans `nodefony.config.ts`.

### Une date s'affiche la veille

- **Symptôme** : « Livraison prévue le 8 décembre » pour une donnée `2026-12-09`, chez
  un destinataire ou un serveur à l'ouest de Greenwich.
- **Cause** : `new Date("2026-12-09")` vaut minuit UTC ; formatée dans le fuseau du
  serveur, elle recule d'un jour.
- **Geste** : une date SANS heure se formate en `timeZone: "UTC"` ; une heure (alerte de
  connexion) dans le fuseau du DESTINATAIRE, passé dans les données (`timeZone`).

### Un total faux d'un centime

- **Cause** : un montant en flottant (`0.1 + 0.2`) ne tombe pas juste.
- **Geste** : montants en CENTIMES entiers dans les données, plus `currency` ; le
  gabarit divise par 100 au seul moment de formater (`Intl.NumberFormat` style
  `currency`). La TVA se calcule en centimes, arrondie une fois.

### `preview.json` est commun à toutes les langues

- **Symptôme** : l'aperçu `en` affiche un titre français.
- **Cause** : il n'existe qu'un `preview.json` par gabarit, lu pour chaque langue.
- **Geste** : des données NEUTRES (codes, nombres, dates ISO), mises en forme par
  `Intl` selon `locale` dans le gabarit ; un libellé vient d'une table du gabarit
  (`{ shipped: "Expédiée" }[status]`), ou des données sous une clé par langue
  (`content.fr`, `content.en`).

### Un verdict dit par la couleur seule

- **Symptôme** : « + 9 ms » en rouge ; en texte seul, dans un lecteur d'écran ou pour
  un daltonien, plus rien ne dit que c'est une mauvaise nouvelle.
- **Geste** : écrire le sens en mots (« en hausse », « au-dessus de la plage ») à côté
  de la couleur, et décider bon/mauvais selon le sens de la mesure (plus de requêtes
  est bon, plus de latence ne l'est pas).

### Une donnée nommée `link` ou `width` fait refuser le gabarit

- **Symptôme** : `NOTIFICATION_TEMPLATE_INVALID` à la composition, gabarit
  pourtant juste.
- **Cause** : `locale`, `dir`, `link`, `css`, `width`, `subject` et
  `body` sont fournis par le module ou lus par le layout — une donnée de ce
  nom changerait le courriel. Un nom de gabarit qui remonte (`../welcome`) est
  refusé aussi.
- **Geste** : renommer la donnée (`productLink`, `imageWidth`) ; un nom de
  gabarit est `nom` ou `module:nom`.

### `link()` refuse une adresse vers un site tiers

- **Symptôme** : `NOTIFICATION_LINK_INVALID` sur `link("https://…")` ou
  `link("//cdn…")`.
- **Cause** : `link()` ne fabrique que des liens vers l'application, sur
  `notification.publicUrl` ; une adresse absolue, `//` ou `\` sortirait de
  l'origine.
- **Geste** : `link("/chemin")` pour l'application ; un site tiers s'écrit en
  `href` HTTPS littéral dans le gabarit, ou arrive par `data` — jamais d'une
  saisie de visiteur.

### Un sujet bâti sur une saisie est refusé au dépôt

- **Symptôme** : `NOTIFICATION_MAIL_HEADER_INJECTION` à l'envoi.
- **Cause** : la donnée (nom, titre) contient un retour à la ligne ;
  nodemailer l'aurait remplacé par une espace sans prévenir, ce qui masquerait
  une injection d'en-tête. Vaut pour le sujet, les adresses, `replyTo` et les
  noms de pièces.
- **Geste** : nettoyer la donnée AVANT de composer ; ne jamais contourner le
  refus.

### Le gabarit « conforme » ressemble à un courriel des années 90

- **Symptôme** : 0 défaut au contrôle, score propre — et un message sans
  couleur ni image que l'auteur refuse.
- **Cause** : lecture trop littérale des interdits. Sont refusés : toute
  fonction de couleur (`rgb()`, `hsl()`… — écrire `#rrggbb`), `<svg>`,
  `<video>`, `<audio>`, `<script>`, une image en `data:` — pas la couleur ni
  l'image.
- **Geste** : composer avec les composants `nf-*` (le module recopie leurs
  styles en ligne), des couleurs en hexadécimal, des images PNG avec `alt`,
  `width` et `height` ; juger à l'écran, en clair ET en sombre.

### Un jeton d'exemple fait rougir le contrôle de secrets

- **Symptôme** : la CI échoue sur un scanner de secrets à cause d'un gabarit
  ou d'un `preview.json`.
- **Cause** : une URL d'exemple `…?token=<longue chaîne aléatoire>`
  ressemble à une clé d'API ; le scanner lit l'historique, corriger le dernier
  commit ne suffit pas.
- **Geste** : un jeton d'exemple visiblement faux et court
  (`jeton-de-demonstration`), dès le premier commit.

## Preuve — avant de dire « envoyé »

### Un test Mailpit sauté compte comme VERT

- **Symptôme** : suite verte, mais les tests qui lisent Mailpit n'ont pas
  tourné ; une garde cassée exprès reste verte.
- **Cause** : le test saute quand sa variable (l'adresse de Mailpit) manque,
  et un test sauté ne fait pas rougir la suite.
- **Geste** : lire le nombre de tests SAUTÉS dans le résumé, et voir chaque
  garde TOMBER une fois en la débranchant.

### Un test qui compare la sortie à elle-même ne prouve rien

- **Geste** : vérifier sur le message REÇU (API Mailpit :
  `/api/v1/message/{id}` pour les parties `Inline` et `Attachments`,
  `/part/{id}` pour comparer les octets à l'original) et sur des témoins
  indépendants du code testé.

### Une preuve périmée « confirme » une correction

- **Symptôme** : le score Mailpit ne bouge pas après la correction.
- **Cause** : on relisait un ANCIEN message, ou l'application n'avait pas
  redémarré sur le gabarit corrigé.
- **Geste** : relire le dernier message reçu (`/api/v1/messages?limit=1`),
  reconstruire avant d'envoyer, vérifier dans le HTML reçu que la correction
  y est.

### Le −1 de SpamAssassin dans Mailpit vient du décor

- **Cause** : règle `ALL_TRUSTED` — le message n'a traversé que la machine
  locale. Envoyé pour de vrai, ce bonus disparaît.
- **Geste** : la délivrabilité se lit dans l'ORIGINAL reçu (Gmail : ⋮ →
  « Afficher l'original ») : SPF (RFC 7208), DKIM (RFC 6376) et DMARC
  (RFC 9989) doivent dire `pass`.

### Mailpit dans Chrome n'est pas Gmail, ni Apple Mail

- **Geste** : l'aperçu Mailpit vérifie la structure ; le rendu d'une messagerie
  ne se juge que dans cette messagerie. Le dire dans le compte rendu
  (« vu dans Mailpit, pas dans Gmail ») tant que l'utilisateur n'a pas regardé.

### Le contrôle hors ligne et Mailpit jugent sur le même périmètre

- **Geste** : rien à réduire. `npx nodefony notification:check` juge, comme
  Mailpit, sur les 48 plateformes relevées et la PIRE version de chacune
  (Outlook 2007 à 2019 ignorent `max-width`, SFR et Proton sur iOS retirent le
  soulignement). Une propriété ignorée quelque part se déclare avec sa
  raison ; elle ne se cache pas en réduisant la grille.

### SpamAssassin liste des règles à 0 point

- **Symptôme** : `/sa-check` nomme `HTML_FONT_SIZE_LARGE`, `HTML_MESSAGE` ;
  on croit devoir corriger le titre.
- **Cause** : SpamAssassin additionne des points (spam à partir de 5) ; une
  règle à 0 est un constat.
- **Geste** : lire le total et les règles qui PÈSENT (`MIME_HTML_ONLY`,
  `HTML_TITLE_SUBJ_DIFF`) ; ne pas dégrader le design pour une règle à 0.

### `/sa-check` répond « File not found » ou « i/o timeout »

- **Cause** : Mailpit lancé sans `MP_ENABLE_SPAMASSASSIN=<hôte>:783` ; ou
  spamd fait ses contrôles réseau (7 à 14 s), plus que le délai de Mailpit.
- **Geste** : spamd avec `--local` (0,1 à 0,5 s, il attrape toujours les
  défauts de gabarit). Ce score ne dit rien de la réputation réelle : celle-ci
  se lit dans l'original reçu. Pour s'assurer qu'il mord, envoyer un témoin
  fautif (HTML seul, sujet en capitales) et voir le score monter.

### Mailpit est vide, alors que l'envoi a réussi

- **Cause** : Mailpit garde ses messages en mémoire ; un redémarrage du
  conteneur les efface.
- **Geste** : renvoyer, ou `MP_DATABASE` sur un volume ; avant de conclure à
  un échec, lire `/api/v1/messages?limit=1` et le journal du canal.

### La route rend 500 en e2e, alors qu'elle envoie en développement

- **Symptôme** : le test e2e d'une route qui appelle `sendTemplate` reçoit 500 ;
  la même route répond 202 sous `nodefony development`. Corriger une cause en
  révèle une autre : `NOTIFICATION_PUBLIC_URL_MISSING`, puis « from manque »,
  puis `NOTIFICATION_UNKNOWN_CHANNEL`.
- **Cause** : `tests/e2e.setup.ts` démarre l'application en PRODUCTION, et la
  production ne lit aucun fichier : les `NF_NOTIFICATION_*` du `.env` n'y sont
  pas. Le serveur de test n'a ni canal courriel, ni expéditeur, ni adresse
  publique — le démarrage ne le dit qu'en INFO.
- **Geste** : les poser dans l'`env` du démarrage de production de
  `tests/e2e.setup.ts`, avec un défaut local :
  `NF_NOTIFICATION_MAIL_URL: process.env.NF_NOTIFICATION_MAIL_URL ?? "smtp://127.0.0.1:1025"`,
  de même `NF_NOTIFICATION_MAIL_FROM` et `NF_NOTIFICATION_PUBLIC_URL`. Le dépôt
  rend alors 202 sans Mailpit — la remise part en arrière-plan et réessaie ;
  Mailpit ne sert qu'à LIRE le courriel reçu.
- **Jamais** : attraper l'erreur de `sendTemplate` pour répondre quand même,
  inventer un identifiant de message, ou écrire un test qui accepte l'échec
  (`expect([202, 503])`). La route ment alors à son appelant, et le test est
  vert sur une panne. Vécu au banc : route verte, aucun envoi.

## Contrôler hors ligne (`notification:check`)

La commande rend chaque gabarit dans chacune de ses langues, avec son
`preview.json`, puis le confronte aux 48 plateformes relevées (une messagerie
sur un support : Gmail Android, Outlook Windows…). Elle n'ouvre ni base ni
port, et sort en 1 dès qu'un courriel a un défaut, après les avoir tous
contrôlés.

| Verdict (`.verdicts[].code`) | Geste                                                         |
| ---------------------------- | ------------------------------------------------------------- |
| `unsupported-feature`        | retirer, ou déclarer dans `check.degradations` avec la raison |
| `unknown-property`           | éprouver dans Mailpit, puis déclarer sous son nom             |
| `non-hex-color`              | `#rrggbb` — une fonction de couleur fait retirer la feuille   |
| `glued-important`            | une espace avant `!important`                                 |
| `style-too-large`            | `<style>` sous 16 Ko                                          |
| `message-too-large`          | HTML sous 102 Ko                                              |
| `forbidden-element`          | ni `<svg>`, ni `<video>`, ni `<audio>`, ni `<script>`         |
| `embedded-image`             | une partie liée `cid:` ou une image hébergée, jamais `data:`  |
| `image-attributes`           | `alt`, `width` et `height` sur chaque image                   |
| `centred-table-margin`       | `margin-bottom` seule sur une table centrée                   |
| `relative-link`              | `link("/chemin")` construit l'adresse absolue                 |
| `title-mismatch`             | `<title>` égal au sujet                                       |
| `missing-text`               | ajouter `<langue>.text.eta`                                   |

### Vert sur le poste, rouge en CI sur `NOTIFICATION_PUBLIC_URL_MISSING`

- **Cause** : sur le poste, `NF_NOTIFICATION_PUBLIC_URL` vient du `.env`. En
  production, aucun fichier n'est lu, et un gabarit qui appelle `link()` ne se
  rend plus.
- **Geste** : poser `NF_NOTIFICATION_PUBLIC_URL` dans l'environnement du job de
  CI, avec la vraie adresse publique. Le contrôle n'envoie rien, mais il vérifie
  aussi les liens absolus qu'il rend.

### « ne se rend pas » sur un gabarit qui part très bien

- **Cause** : le contrôle rend avec `preview.json`, pas avec les données de
  l'appel. Sans ce fichier, une variable lue par le gabarit lève, comme à
  l'aperçu. Un `preview.json` qui contient autre chose qu'un objet (un tableau,
  du JSON invalide) est refusé, avec le fichier nommé.
- **Geste** : écrire `preview.json` à côté du gabarit, sous la forme d'un objet
  qui porte TOUTES les variables qu'il lit. C'est le même fichier qui sert
  l'aperçu.

### `--locale xx` met tous les gabarits en échec

- **Cause** : `--locale` contrôle ce que recevrait un destinataire de cette
  langue. Sans version `xx` ni version dans la langue de l'application, l'envoi
  échouerait de même (`NOTIFICATION_TEMPLATE_NOT_FOUND`, qui liste les langues
  disponibles). Une langue régionale retombe sur sa langue (`fr-CA` → `fr`).
- **Geste** : sans `--locale`, chaque gabarit est contrôlé dans SES langues.
  N'employer `--locale` que pour une langue que l'application sert vraiment.

### Un gabarit sans `<langue>.subject.eta` passe le contrôle

- **Cause** : le sujet peut venir de l'appelant — mais pas par `sendTemplate`,
  dont le message n'accepte ni `subject` ni `text` ni `html` : par `compose`
  puis `send` (`const mail = await this.notifications.compose("x", { data });
await this.notifications.send("mail", { to, subject, ...mail });`). Le
  contrôle ne peut pas le savoir. Sans sujet, le canal refuse le message au
  dépôt, en le nommant.
- **Geste** : un sujet fixe ou calculé depuis les données va dans
  `<langue>.subject.eta`. Le sujet à l'appel reste réservé au cas où l'appelant
  le compose lui-même.

### Déclarer une dégradation sous le mauvais nom ne l'excuse pas

- **Symptôme** : on ajoute `"height": "…"` à `notification.check.degradations`,
  et le verdict reste.
- **Cause** : la clé est le `feature` du verdict, c'est-à-dire le TITRE
  caniemail (`height property`, `height attribute`, `:hover`, `<style>
element`), pas le nom de la propriété. Seule une propriété inconnue des
  données (`unknown-property`) se déclare par son propre nom.
- **Geste** : recopier `feature` depuis `npx nodefony notification:check --json`,
  et écrire la raison, c'est-à-dire ce qui reste lisible quand la messagerie
  l'ignore. Une propriété inconnue s'éprouve d'abord dans Mailpit.

### Une couleur `rgb()` fait retirer toute la feuille

- **Cause** : Gmail jette la feuille entière devant la syntaxe à espaces
  (`rgb(0 0 0 / 1)`). Le contrôle refuse donc toute fonction de couleur
  (`non-hex-color`). Une couleur nommée (`white`, `transparent`) passe.
- **Geste** : écrire `#rrggbb`.

### Contrôler le message COMPOSÉ, jamais la source du gabarit

- **Cause** : `checkEmail` lit la CSS RENDUE, styles recopiés en ligne compris.
  Sur la source `.eta`, il ne verrait ni la feuille du layout ni les styles en
  ligne, et prendrait les balises Eta pour du HTML.
- **Geste** : `checkEmail(await this.notifications.compose("x", { data }))`. En
  CI, la commande fait ce geste pour chaque gabarit.

### Les codes de sortie, pour une CI

- **Geste** :
  - `0` : rien à redire, ou aucun gabarit (la sortie le dit) ;
  - `1` : au moins un défaut, ou un gabarit qui ne se rend pas ;
  - `64` : la commande est mal écrite (option inconnue, deux gabarits nommés).

  Avec `--json`, la sortie standard ne porte que le JSON : lire `.ok` et
  `.results[].verdicts[].code`.

## Signature DKIM par l'application

### Le relais signe `List-Unsubscribe`, mais pas `List-Unsubscribe-Post`

- **Symptôme** : Gmail affiche bien « Se désabonner », mais le `h=` de la
  signature du relais (Free) vaut `List-Unsubscribe:From:To:Subject:Date:From`,
  sans `-Post`.
- **Cause** : RFC 8058 §4 exige que la signature couvre les DEUX en-têtes ; le
  relais choisit seul sa liste, et un compte grand public ne peut pas signer
  pour le domaine du fournisseur.
- **Geste** : lire le `h=` du relais dans l'original reçu. S'il manque un des
  deux, l'application signe elle-même (`notification.mail.dkim`, domaine
  qu'elle possède). Constaté : avec les deux signatures, seule celle de
  l'application couvre `-Post`.

### Une clé illisible part NON signée, sans erreur

- **Cause** : nodemailer avale l'échec de signature (`dkim/sign.js`,
  `catch → return false`).
- **Geste** : le module contrôle la clé au démarrage. Lire au journal
  « courriel signé DKIM → d=…; s=… » (INFO) ; une ERROR veut dire « canal non
  signé ». RSA seul (nodemailer ne signe pas en Ed25519), 1024 bits au moins
  (RFC 8301), 2048 recommandé.

## Publier la clé publique dans le DNS

### Ne pas envoyer avant que la clé réponde

- **Cause** : le destinataire lit la clé au moment de la réception ; absente,
  c'est `dkim=fail` garanti et un message perdu pour la preuve.
- **Geste** : vérifier l'enregistrement TXT AVANT d'envoyer, et comparer sa
  valeur `p=` à la clé publique générée — un envoi de test refuse de partir
  sinon.

### Le nom saisi en entier est doublé par la console

- **Symptôme** : la console accepte, mais rien ne répond ; la zone servie porte
  `app2026._domainkey.example.org.example.org`.
- **Cause** : la colonne « Sous-domaine » attend le nom COURT ; la console
  ajoute le domaine. Les autres lignes de la zone le montrent (`www`, `static`).
- **Geste** : saisir `app2026._domainkey`, jamais le nom complet.

### « Réglage non-valide » sur une valeur de 410 caractères

- **Cause** : une chaîne TXT fait 255 caractères au plus ; une clé RSA 2048 en
  base64 dépasse. Certaines consoles exigent aussi les guillemets.
- **Geste** : valeur entre guillemets. Si la console ne découpe pas seule,
  deux chaînes `"…" "…"` séparées par une espace, que le destinataire recolle
  (RFC 6376 §3.6.2.2). Vécu chez Online : deux chaînes refusées, une seule
  chaîne entre guillemets acceptée et découpée par la console.

### Le `%` en fin de clé copiée depuis le terminal

- **Cause** : zsh affiche `%` quand un fichier ne finit pas par un saut de
  ligne ; il ne fait pas partie de la clé.
- **Geste** : le retirer, ou générer la valeur avec un outil qui l'affiche
  prête à coller.

### La réponse est un `CNAME` vers une page de parking

- **Cause** : un joker `*.example.org CNAME parking…` répond pour tout nom qui
  n'existe pas : l'enregistrement n'est PAS en ligne.
- **Geste** : ne pas toucher au joker — un nom qui a son propre enregistrement
  l'emporte (RFC 4592). Chercher pourquoi le TXT n'est pas servi.

### « La version de zone est activée », mais rien ne change

- **Geste** : interroger les serveurs qui font AUTORITÉ (`dig NS`, puis
  `dig @ns…`) et lire le numéro de série du SOA : inchangé = zone inchangée.
  Si le transfert de zone est permis (`dig AXFR`), lire la zone servie : c'est
  ainsi qu'est apparu le nom doublé.

### Le poste voit encore l'ancienne réponse

- **Cause** : le résolveur local garde le `CNAME` de parking jusqu'à son TTL
  (24 h). Un contrôle qui passe par le résolveur du système conclut « pas
  publié » à tort (vécu : `resolveTxt` rendait un tableau vide).
- **Geste** : vérifier sur des résolveurs publics (`@8.8.8.8`, `@1.1.1.1`) —
  ce sont eux, pas le poste, qui ressemblent aux destinataires.

## Lire le verdict dans l'original reçu

### Deux signatures, deux verdicts

- Le relais ajoute la sienne (`d=free.fr`), l'application la sienne
  (`d=example.org`) : `Authentication-Results` porte un `dkim=pass` par
  signature. `h=` ne liste que les en-têtes PRÉSENTS dans le message.

### DMARC passe, mais pas grâce à votre signature

- **Cause** : DMARC ne compte qu'une signature ALIGNÉE sur le domaine du
  `From:` (RFC 9989). `From: …@free.fr` signé `d=example.org` n'est pas aligné ;
  le `dmarc=pass` vient de la signature du relais.
- **Geste** : pour aligner, envoyer `From: …@example.org` par un relais qui
  accepte cet expéditeur (pas un compte grand public), et publier
  `_dmarc.example.org`.

### Toutes les messageries n'écrivent pas de verdict DKIM

- **Symptôme** : à l'arrivée chez Free, aucun `Authentication-Results` du
  serveur de réception ; seul celui du relais d'envoi, et un classement
  `X-ProXaD-SC: state=HAM`.
- **Geste** : prendre Gmail comme vérificateur tiers (⋮ → « Afficher
  l'original ») ; ailleurs, dire ce qui a été lu et par qui.

### Le lien lu dans la source est coupé (`=3D`, `=` en fin de ligne)

- **Symptôme** : dans « Afficher l'original » ou la source Mailpit, l'URL du
  corps est coupée (`href=3D"https://…/unsubscribe/gcm1.=`) ; une comparaison
  de texte échoue.
- **Cause** : le corps est en `quoted-printable` : lignes repliées à 76
  caractères, `=` écrit `=3D`. L'URL n'est pas cassée.
- **Geste** : décoder avant de comparer, ou lire la partie par l'API Mailpit
  (`/part/{id}`). À distinguer du pli de `List-Unsubscribe` (en-tête).

## Publicité désinscriptible

### Un envoi promotionnel refusé alors que « tout est configuré »

- **Cause** : il lui faut une clé de désinscription (32 caractères au moins,
  la même sur tous les exemplaires), une `publicUrl` en HTTPS ET une base : la
  mémoire n'est pas un repli, un refus effacé au redémarrage réécrirait à qui a
  dit non.
- **Geste** : lire la cause nommée par `NOTIFICATION_UNSUBSCRIBE_UNAVAILABLE` ;
  un message de service, lui, part toujours.

### Le lien du corps et celui de l'en-tête diffèrent

- **Cause** : jeton chiffré à vecteur aléatoire ; les deux sont valides.
- **Geste** : vérifier la PRÉSENCE d'un lien vers la route, jamais l'égalité.

### Une désinscription au simple affichage

- **Geste** : seul le `POST` enregistre ; le `GET` affiche une confirmation —
  antivirus et aperçus ouvrent les liens tout seuls.

### Le bouton « Se désabonner » n'apparaît pas partout

- **Symptôme** : Gmail l'affiche à côté de l'expéditeur ; Apple Mail (compte
  Free en IMAP) n'affiche rien, en-têtes pourtant intacts.
- **Geste** : c'est la messagerie qui décide. La preuve est l'en-tête REÇU
  (`List-Unsubscribe` + `List-Unsubscribe-Post`, un seul champ chacun) et le
  lien visible dans le corps — jamais la seule présence du bouton.

### `List-Unsubscribe` arrive plié sur deux lignes

- **Cause** : nodemailer plie l'en-tête après `:` et `,` — pli RFC 5322
  légitime, jamais au milieu du lien.
- **Geste** : déplier avant de comparer ; ce n'est pas une casse.

### Un lien de désinscription vers `localhost`

- **Symptôme** : le lien reçu ne s'ouvre que sur le poste du développeur.
- **Cause** : `publicUrl` vaut l'adresse de développement.
- **Geste** : `publicUrl` est l'adresse que le DESTINATAIRE joint, en HTTPS ;
  pour une démo, une instance servie le temps du contrôle.

### Écrire sa propre route de désinscription

- **Symptôme** : le clic de Gmail reçoit 403, ou une page de connexion.
- **Cause** : la défense CSRF globale refuse le `POST` cross-site d'un
  webmail, et une route sous une zone du pare-feu exige une session.
- **Geste** : ne pas la réécrire — le module monte la sienne, exemptée de CSRF
  et hors pare-feu, dès que `unsubscribe.secret` est posée.

### Un message différé n'est pas revérifié

- **Cause** : les refus sont consultés au DÉPÔT ; un envoi `delayMs`, ou repris
  après un redémarrage, part même si le destinataire s'est désinscrit entre-temps.
- **Geste** : garder les délais d'un envoi promotionnel courts (Yahoo accorde
  deux jours pour honorer un refus).

### Votre table d'inscriptions confond `Ada@x.fr` et `ada@x.fr`

- **Cause** : MySQL et MariaDB comparent par défaut sans casse NI accents.
- **Geste** : une table qui garde le consentement (la preuve appartient à
  l'application) compare en interclassement binaire, ou sur une empreinte de
  la clé — c'est ce que fait le registre des refus du module.

### Changer la clé de désinscription

- **Conséquence** : les liens des courriels déjà envoyés deviennent illisibles
  (404). La garder stable, et la même sur tous les exemplaires.

### Une publicité à plusieurs destinataires est refusée

- **Symptôme** : `NOTIFICATION_PROMOTIONAL_RECIPIENT` avec deux `to`, une
  chaîne qui contient deux adresses, un `cc` ou un `bcc`.
- **Cause** : le lien de désinscription désigne UNE adresse (RFC 8058) ; un
  message à plusieurs ferait désinscrire la mauvaise personne.
- **Geste** : un envoi par destinataire, dans une boucle.

### `NOTIFICATION_RECIPIENT_UNSUBSCRIBED` n'est pas une panne

- **Symptôme** : l'envoi promotionnel lève ce code ; l'erreur nomme le canal
  et le sujet, jamais l'adresse.
- **Cause** : le destinataire a refusé ce sujet, ou tout (`*`). Une
  notification routée dont UN destinataire est désinscrit est refusée entière.
- **Geste** : l'attraper dans la boucle d'envoi sans interrompre le lot, et ne
  pas réessayer.

### Un nouveau consentement ne lève pas le refus global

- **Symptôme** : la personne recoche « recevoir la lettre », et ne reçoit
  toujours rien.
- **Cause** : `notifications.unsubscribes.remove(adresse, "newsletter")` ne
  lève que le refus de CE sujet ; un refus de tout (`*`) reste en place.
- **Geste** : ne lever `*` (`remove(adresse, "*")`) que si la personne l'a
  demandé : c'est à l'application de dire à quoi elle consent.

### Un envoi promotionnel refusé pour sa forme

- `NOTIFICATION_INVALID_TOPIC` : sujet vide, de plus de 64 caractères, avec
  un blanc ou une apostrophe (« lettre d'info »), ou posé sans
  `purpose: "promotional"`. Alphabet : lettres, chiffres, `. _ : -`.
- `NOTIFICATION_INVALID_PURPOSE` : autre chose que `transactional` ou
  `promotional`.
- `NOTIFICATION_MAIL_INVALID` (champ `unsubscribe`) ou
  `NOTIFICATION_TEMPLATE_INVALID` (`data.unsubscribeUrl`) : l'appelant a
  posé ce que le module construit seul. Ne jamais les passer.

### La base ne répond pas : la publicité est refusée, le service part

- **Symptôme** : l'erreur reçue est celle de la base, pas un code
  `NOTIFICATION_*`.
- **Cause** : les refus se consultent au dépôt ; dans le doute, on n'écrit
  pas.
- **Geste** : erreur transitoire, réessayer la publicité plus tard ; ne JAMAIS
  la redéclarer « service » pour qu'elle passe.

### Le clic de désinscription répond 404, 400 ou 503

- 404 : jeton altéré, vide, ou scellé par une autre clé (voir « Changer la
  clé de désinscription »).
- 400 : formulaire illisible ; rien n'est rangé.
- 503 : pas de registre (aucune base) — y compris au GET.
- Un POST répété répond 200 et ne range qu'un refus.

### Configuration de désinscription refusée au démarrage

- **Cause** : `unsubscribe.secret` de moins de 32 caractères ; un `path` qui
  ne commence pas par `/`, finit par `/` ou contient `?` ; un `mailto` qui
  n'est pas une adresse nue (`"Nom <x@y>"`).
- **Geste** : le démarrage nomme la clé ; corriger celle-là.

## Typer un canal de l'application

### `NotificationService` « n'existe plus » après avoir déclaré un canal (TS2305)

- **Symptôme** : `Module '"@nodefony/notification"' has no exported member 'NotificationService'`,
  et de même pour `MailChannel`, juste après avoir ajouté `sms` au registre des canaux.
- **Cause** : le fichier qui porte `declare module "@nodefony/notification" { … }` n'a ni
  `import` ni `export`. TypeScript le lit alors comme une déclaration qui REMPLACE le paquet,
  pas comme un complément.
- **Geste** : un `import type { … } from "@nodefony/notification"` en tête du même fichier
  (exemple de la doc du module, « Démarrage rapide »).

### `registerChannel` refuse un canal pourtant conforme

- **Cause** : le nom du canal est typé `string` (`const c: INotificationChannel<ISms> = { name:
"sms", … }`) ; le service le veut LITTÉRAL pour le relier au registre.
- **Geste** : une classe avec `readonly name = "sms"`, ou `name: "sms" as const`.

### Un nom de canal refusé à `registerChannel`

- **Symptôme** : `NOTIFICATION_INVALID_CHANNEL` ou
  `NOTIFICATION_CHANNEL_TAKEN`.
- **Cause** : 1 à 32 caractères parmi lettres, chiffres, `. _ : -` ; un seul
  canal par nom. Un canal inscrit après `onReady` est ignoré par la reprise
  des messages rangés.
- **Geste** : un nom court, inscrit au démarrage du module qui l'apporte.

## Vérifier une configuration en ligne de commande

### `notification:send` sort en 75 « pas encore remis »

- **Symptôme** : la commande attend, puis rend le code 75 sans dire pourquoi.
- **Cause** : le fournisseur n'a pas répondu dans le délai (`--timeout`, 30 s
  par défaut) ; la console d'une commande tait les WARNING, donc la cause de
  chaque essai.
- **Geste** : relancer avec `-d` pour lire la cause (connexion refusée,
  authentification, TLS). Ne PAS renvoyer : le message est rangé en base.

### Le message rangé ne part jamais après le 75

- **Symptôme** : 75, la configuration est corrigée, et le premier message
  n'arrive toujours pas.
- **Cause** : une commande ponctuelle ne reprend pas les messages en attente —
  seuls un serveur ou un démon de l'application le font, à leur démarrage.
- **Geste** : démarrer l'application pour qu'il parte ; sinon, le laisser et
  renvoyer un essai neuf. Ne pas conclure à une perte.

### `no such table: delivery_outbox` (code 70)

- **Symptôme** : la commande échoue avant tout envoi, sur une base neuve.
- **Cause** : la base n'est pas migrée.
- **Geste** : `npx nodefony orm:generate` si aucune migration ne porte
  `delivery_outbox`, puis `npx nodefony orm:migrate` (skill
  `nodefony-migrate-schema`).

### Un `&&` après la commande

- **Geste** : 0 = remis ; 1 = échec, refus, combinaison d'options fautive, ou
  pas remis à temps SANS base (le message meurt avec la commande : allonger
  `--timeout`) ; 75 = rangé en base, pas encore remis (`EX_TEMPFAIL`) ;
  64 = option inconnue. Seul 0 prouve que le fournisseur répond ;
  un script qui accepte 75 comme succès ne prouve rien.

### Attendre l'issue depuis un test d'application

- **Geste** : `notifications.sendAndWait("mail", message, { timeoutMs })` rend
  `{ messageId, outcome }`. `pending` n'est pas un échec : le message continue
  sa route, seul l'appelant cesse d'attendre. Une application qui sert du
  trafic dépose (`send`) et passe à la suite.

### `--template` sans `--data` : l'essai part avec les valeurs d'exemple

- **Symptôme** : le courriel arrive sous « Bienvenue sur Nodefony, Ada » ; on
  le prend pour un vrai, ou pour un défaut.
- **Cause** : sans `--data`, la commande compose avec le `preview.json` du
  gabarit — le courriel que montre l'aperçu ; elle affiche le fichier lu.
- **Geste** : écrire `preview.json` (toutes les variables lues), puis
  `npx nodefony notification:send --to <adresse d'essai> --template <nom>
--locale fr` ; de vraies valeurs passent par `--data '{"name":"…"}'` (un
  objet JSON).

### `notification:send` refuse une combinaison d'options (code 1)

- Soit `--subject` + `--text`, soit `--template` (+ `--locale`, `--data`) —
  jamais les deux. `--locale` et `--data` n'existent qu'avec `--template` ;
  `--data` est un objet JSON ; `--timeout` un nombre de secondes > 0 ;
  `--channel` vaut `mail` (défaut) ou `sms`. Un SMS prend `--text` seul ou
  `--template` (sa partie texte) : `--subject` et `--html` sont refusés. Le
  refus nomme l'option, rien n'est envoyé.

### `sendAndWait` refusé avant tout dépôt

- `NOTIFICATION_INVALID_TIMEOUT` : `timeoutMs` doit être un nombre fini,
  > 0 et < 2^31 (0, -1, `NaN`, `Infinity` refusés).

## Envoi réel

### Un fournisseur SMTP impose son expéditeur

- **Symptôme** : l'envoi passe, mais l'expéditeur est l'identifiant du compte.
- **Cause** : le fournisseur refuse d'envoyer sous une autre identité — c'est
  aussi ce qui fait passer DMARC.
- **Geste** : `from` dans le domaine du compte SMTP ; un autre domaine exige
  ses propres SPF/DKIM.

### Un banc qui écrit dans une vraie boîte à chaque `npm test`

- **Symptôme** : des courriels de test arrivent dans la messagerie personnelle
  à chaque passe de suite (vécu : environ six en une session).
- **Cause** : le banc réel se déclenchait sur la seule PRÉSENCE des
  identifiants SMTP dans `.env`.
- **Geste** : dans les tests de l'application, un envoi vers une vraie boîte
  se garde derrière un interrupteur que le test lit lui-même dans
  l'environnement du processus (jamais dans `.env`) ; l'automatique passe par
  Mailpit ou `MemoryChannel`.

### Rien ne part à l'extérieur sans accord

- **Geste** : un envoi vers une vraie adresse se fait sur demande explicite ;
  l'URL SMTP (identifiant et mot de passe) se lit depuis l'environnement et ne
  s'affiche jamais, journal compris.

### `NOTIFICATION_UNKNOWN_CHANNEL` au premier envoi

- **Cause** : sans `NF_NOTIFICATION_MAIL_URL`, le canal courriel n'est pas
  inscrit — le démarrage ne le dit qu'en INFO. Une URL au bon schéma mais
  illisible (mot de passe non encodé) laisse démarrer : ERROR « canal
  courriel non inscrit : notification.mail.url illisible », puis ce code au
  premier envoi. Une valeur qui ne commence pas par `smtp://` ou `smtps://`,
  elle, interrompt le démarrage en nommant `mail.url`.
- **Geste** : poser la variable (en développement `smtp://127.0.0.1:1025`,
  Mailpit) et lire le journal de démarrage.

### Refus « from manquant »

- **Cause** : sans `from` dans le message, le canal prend
  `notification.mail.from` (`NF_NOTIFICATION_MAIL_FROM`) ; absent, le message
  est refusé. Un `from` sans domaine aussi (`NOTIFICATION_MAIL_INVALID`).
- **Geste** : `NF_NOTIFICATION_MAIL_FROM="Nom <noreply@domaine>"` ; un `from`
  donné à l'appel l'emporte.

### Un mot de passe SMTP avec `@`, `:`, `/` ou `%`

- **Cause** : `NF_NOTIFICATION_MAIL_URL` se lit comme une URL ; identifiant et
  mot de passe y sont décodés.
- **Geste** : les encoder (`@` → `%40`, `:` → `%3A`, `/` → `%2F`,
  `%` → `%25`). `.env` n'alimente que l'application : un script lancé à la
  main prend `node --env-file=.env`.

### Un relais qui n'offre pas STARTTLS fait échouer l'envoi

- **Symptôme** : chaque essai échoue, la cause (avec `-d`) parle de STARTTLS.
- **Cause** : dès que l'URL `smtp://` porte un identifiant, le module impose
  le chiffrement (`requireTLS`) — sinon un tiers sur le trajet retire
  STARTTLS et le mot de passe part en clair (RFC 3207 §6). Mailpit n'a pas
  d'identifiant : le piège n'apparaît qu'avec un vrai relais.
- **Geste** : port 587 avec STARTTLS, ou `smtps://…:465`. `requireTLS=false`
  dans l'URL seulement pour un relais interne de confiance (avertissement au
  démarrage).

### Une option ajoutée à l'URL SMTP « ne fait rien »

- **Symptôme** : `?debug=true` ou `?streamTransport=true` sans effet, et un
  avertissement au démarrage.
- **Cause** : le module retire de l'URL les clés qui écriraient le corps au
  journal ou détourneraient l'envoi (`debug`, `logger`, `transactionLog`,
  `sendmail`, `streamTransport`, `jsonTransport`, `SES`…). `pool` et
  `tls.*` restent permis.
- **Geste** : voir ce qui part par Mailpit, l'aperçu ou
  `checkEmail(await this.notifications.compose(…))`.

### Un courriel envoyé à soi-même « n'arrive pas »

- **Symptôme** : envoi depuis une boîte vers une adresse du domaine redirigée
  vers cette même boîte : rien en réception.
- **Cause** : la messagerie (Gmail) range un message de soi à soi dans
  « Envoyés » seulement.
- **Geste** : juger une réception ou une redirection depuis une AUTRE adresse.

### Un identifiant rendu ne prouve pas la remise

- **Symptôme** : `send` rend un identifiant, aucune erreur, rien n'arrive.
- **Cause** : sans base (`store: "memory"`), une file pleine (`maxQueue`,
  1000 par défaut) jette le message : compté dans `droppedTotal`, WARNING
  avec son identifiant. Avec une base, il reste rangé.
- **Geste** : en production, une base (Drizzle ou Mongoose) ; sinon surveiller
  `droppedTotal`. Une preuve de remise passe par `sendAndWait`.

### Un rangement nommé qui ne s'ouvre pas

- **Symptôme** : en production, le démarrage s'interrompt sur
  `NOTIFICATION_STORE_UNAVAILABLE` ; ailleurs, un CRITIC et un repli en
  mémoire — et la publicité devient refusée faute de registre.
- **Cause** : `store: "drizzle"` ou `"mongoose"` sans la base déclarée ; un
  `store` inconnu suit le même chemin, message « inconnu (enregistrés : …) ».
- **Geste** : déclarer la base avant le module, ou `store: "auto"`.

### Une adresse refusée par le serveur se réessaie cinq fois

- **Symptôme** : journal « courriel <id> essai N : ECONNECTION … → retry »,
  sans code 550 ; `notification:send` sort en 75 au lieu de 1.
- **Cause** : quand le serveur refuse le destinataire en fermant la
  connexion au lieu de répondre, nodemailer (transport sans `pool`) rend
  une erreur de RÉSEAU, que le module réessaie — défaut amont
  https://github.com/nodemailer/nodemailer/issues/1942.
- **Geste** : lire la cause avec `-d` ; ne pas renvoyer le message. Après
  le dernier essai (`maxRetries`, 5 par défaut) il finit en échec
  définitif. Vérifier l'adresse du destinataire avant tout.

### Envoyer trop tôt, ou dans une transaction

- `NOTIFICATION_NOT_STARTED` : `send` (et `unsubscribes`) n'existent
  qu'entre le démarrage du Kernel et son arrêt — envoyer depuis un contrôleur,
  un service ou `onReady`, jamais à l'import.
- `NOTIFICATION_TRANSACTION_WITHOUT_COMMIT_HOOK` : `{ transaction: tx }` exige
  un `tx` qui sait dire sa validation (`afterCommit`). Annulée, rien ne part ;
  validée, le message part après.
- `NOTIFICATION_INVALID_DELAY` : `delayMs` ≥ 0 et fini.

## Dans l'application (`inApp`)

### `NOTIFICATION_CHANNEL_UNAVAILABLE` au premier envoi

- **Cause** : aucun service temps réel — `@nodefony/realtime` n'est pas installé, ou pas
  déclaré par `use()`. Le canal existe toujours ; c'est le dépôt qui refuse, en le nommant,
  et rien n'est rangé.
- **Geste** : `npm install @nodefony/realtime` puis `use("@nodefony/realtime", {})`. Le
  service est cherché au premier envoi : l'ordre des `use()` n'importe pas.

### `sent`, mais rien ne s'affiche

- **Cause** : livré veut dire DIFFUSÉ, pas lu. Sans onglet ouvert sur ce compte, la
  diffusion part dans le vide, et le verdict reste `sent` — le canal ne connaît pas la
  présence.
- **Geste** : choisir le canal sur la présence, dans le code de l'application, avant
  `notify` : `inApp` si en ligne, `mail` sinon. Ce qui doit survivre à l'absence ne part
  jamais par `inApp` seul.

### Le destinataire ne reçoit rien, l'autre compte non plus

- **Cause** : `to` porte le login ou l'adresse au lieu de l'`id` STABLE du compte — le
  canal personnel est `user:<id>`, celui que le pare-feu attribue à la connexion.
- **Geste** : `to: this.user.id` (ou l'`id` de l'entité), jamais `identifier`.

### Le client reçoit des charges qu'il ne sait pas lire

- **Cause** : le canal personnel est PARTAGÉ avec les messages propres de l'application.
- **Geste** : déclarer ``[channel: `user:${string}`]: IInAppNotification | MesMessages``
  dans le contrat et trier par `payload.kind === IN_APP_NOTIFICATION_KIND`
  (`nodefony/client`).

### La même notification s'affiche deux fois

- **Cause** : la file réessaie une panne passagère ; une diffusion déjà partie peut
  repartir.
- **Geste** : dédupliquer côté client par `messageId`, qui ne change pas d'un essai à
  l'autre.

### `NOTIFICATION_INVALID_DATA` sur `data`

- **Cause** : `data` doit être un objet JSON SIMPLE, fidèle une fois relu de la base :
  `Date`, octets, `NaN`, `bigint`, instance de classe, profondeur > 32 ou plus de 16 Kio
  sérialisés sont refusés. L'erreur nomme le champ, jamais la valeur.
- **Geste** : convertir à l'appel (`date.toISOString()`, un identifiant plutôt que l'objet
  entier) ; le client relit ce qu'il lui faut.

### Envoyé depuis une commande ou un autre pod : personne ne reçoit

- **Cause** : une commande ponctuelle (`notification:send`) tourne dans un processus où
  aucun navigateur n'est connecté ; à plusieurs pods, la diffusion ne traverse que si un
  bus est branché.
- **Geste** : brancher le bus du temps réel (Redis) dès qu'il y a plus d'un processus ;
  `inApp` depuis une commande n'a de sens qu'avec lui.

### Un message promotionnel refusé

- `NOTIFICATION_PROMOTIONAL_UNSUPPORTED` : `inApp` est un canal de SERVICE. La publicité
  passe par `mail`, qui porte la désinscription.

## Messagerie d'équipe (`chat`)

### `NOTIFICATION_UNKNOWN_CHANNEL` sur `chat`

- **Cause** : `@nodefony/security` n'est pas installé — sa garde des adresses internes
  est la seule voie de sortie, le canal n'est donc pas inscrit. Le démarrage le dit en
  INFO : « canal « chat » non inscrit ».
- **Geste** : `npm install @nodefony/security` (déclarer le module n'est pas exigé).

### `NOTIFICATION_INVALID_MESSAGE` sans adresse

- **Cause** : ni `url` dans le message, ni `notification.chat.url` en configuration ;
  l'erreur nomme `notification.chat.url`.
- **Geste** : `NF_NOTIFICATION_CHAT_URL` dans l'environnement, et
  `chat: { url: env.NF_NOTIFICATION_CHAT_URL }` dans `use()`.

### L'adresse du webhook dans un ticket, un journal, une capture

- **Cause** : l'adresse PORTE le jeton (dans le chemin, ou en `?key=…&token=…` chez
  Google Chat) — qui la lit peut poster dans le canal.
- **Geste** : la tenir pour un mot de passe. Le module ne la journalise jamais, ni dans
  une erreur ; une adresse passée dans le MESSAGE est en revanche rangée en base avec lui
  — la préférer en configuration.

### La messagerie auto-hébergée est refusée (`failed`)

- **Cause** : son adresse vise un réseau privé, ou `http:` ; la garde la refuse, c'est ce
  qui empêche une adresse fournie par un utilisateur de viser `169.254.169.254`.
- **Geste** : la déclarer en configuration avec `allowPrivate: true` — elle seule en
  bénéficie (WARNING au démarrage), jamais l'adresse d'un message. Une `chat.url` en
  `http:` sans `allowPrivate` est annoncée en WARNING et refusée à chaque envoi.

### Discord ou Teams répond 400

- **Cause** : `{ text }` est la forme de Slack, Mattermost, Rocket.Chat et Google Chat.
  Discord attend `content` ; un flux Teams (Workflows) attend sa carte.
- **Geste** : `send("chat", { body: { content: "…" } })` — `body` part TEL QUEL, sans
  `text`. 400 est définitif (`failed`) : corriger le corps, pas réessayer.

### `failed` sur un 3xx

- **Cause** : aucune redirection n'est suivie (elle pourrait mener vers une adresse
  interne) ; un webhook qui redirige a été déplacé ou révoqué.
- **Geste** : régénérer le webhook dans la messagerie et poser la nouvelle adresse.

### 429 réessayé trop tôt

- **Cause** : le `Retry-After` n'est pas lu ; la file suit son délai croissant
  (5 essais).
- **Geste** : ne pas déverser une rafale d'alertes dans un webhook ; regrouper côté
  application.

### Une panne DNS de nuit

- `retry`, pas `failed` : un hôte qui ne se résout pas est réessayé, une adresse interne
  ne l'est jamais. Le journal donne la raison (`unresolvable`, `timeout`, `network`) et
  le statut HTTP, jamais l'adresse ni le corps.

## Notification poussée (`webPush`)

### `NOTIFICATION_UNKNOWN_CHANNEL` sur `webPush`

- **Cause** : pas de `webPush.privateKey` (silence), `@nodefony/security` absent (INFO
  « canal « webPush » non inscrit »), ou clé hors de la courbe P-256 (ERROR nommant
  `notification.webPush.privateKey`). Une clé mal encodée, elle, arrête le démarrage.
- **Geste** : générer la clé par la commande du §2.10 (43 caractères base64url), installer
  `@nodefony/security`. `webPushPublicKey` vaut `null` tant que le canal manque.

### `NOTIFICATION_INVALID_DATA` : charge trop grosse

- **Cause** : un service de poussée n'est tenu d'accepter que 4 096 octets ; il reste 3 993
  octets de clair (RFC 8291 §4) pour `title`, `body`, `data` et l'enveloppe JSON.
- **Geste** : envoyer un identifiant dans `data`, que le service worker résout en ouvrant la
  page — jamais l'objet entier.

### `NOTIFICATION_INVALID_MESSAGE` sur `subscription`

- **Cause** : l'application n'a rangé que `endpoint`, ou a réencodé les clés. Le canal exige
  `PushSubscription.toJSON()` entier : `endpoint` en `https:` sans identifiants (≤ 4 096
  caractères), `keys.p256dh` (65 octets, base64url) et `keys.auth` (16 octets, base64url).
  `context.field` nomme le champ ; la valeur n'est jamais citée (l'adresse est un jeton d'envoi).
- **Geste** : ranger l'objet tel que le navigateur le rend, avec `endpoint` en clé unique.

### L'abonnement échoue : « Registration failed - permission denied »

- **Symptôme** : `pushManager.subscribe` rejette, alors que `Notification.permission` vaut
  `granted`.
- **Cause** : Chrome refuse l'abonnement push en navigation privée et dans un profil éphémère —
  celui d'un navigateur piloté par défaut — permission accordée ou non.
- **Geste** : essayer dans un profil ordinaire ; un navigateur piloté s'ouvre sur un profil SUR
  DISQUE (la sonde de `nodefony-browser`, famille `notifications`, le fait). Dans l'application :
  attraper le rejet et le dire à l'utilisateur, ne jamais le laisser muet.

### Canal « webPush » sans contact, au démarrage

- **Symptôme** : WARNING « canal « webPush » sans contact (sub, RFC 8292 §2.1) ».
- **Cause** : ni `webPush.subject`, ni `publicUrl` en https (en développement,
  `http://localhost`). Le canal est inscrit, mais un service de poussée peut refuser un jeton
  sans contact.
- **Geste** : poser `NF_NOTIFICATION_WEB_PUSH_SUBJECT=mailto:…`, et le câbler dans `use()`.

### Un message promotionnel refusé sur `webPush`

- `NOTIFICATION_PROMOTIONAL_UNSUPPORTED` : `webPush` est un canal de SERVICE, comme `inApp`.
  La publicité passe par `mail`, qui porte la désinscription.

### Plus rien n'arrive après un changement de clé (403)

- **Cause** : chaque abonnement est LIÉ à la clé publique VAPID d'alors ; le service de
  poussée refuse un jeton signé par une autre clé (RFC 8292 §4.2, 401/403) — `failed`.
- **Geste** : ne pas changer la clé ; si elle a fui, la changer ET faire réabonner les
  navigateurs (la page rappelle `pushManager.subscribe` avec la nouvelle clé).

### Les abonnements morts s'accumulent

- **Cause** : aucun écouteur `onWebPushExpired` — le 404/410 est `failed`, et un WARNING
  « aucun écouteur onWebPushExpired » le dit à chaque fois.
- **Geste** : s'y inscrire à l'activation du module, dans CHAQUE instance : le signal part du
  processus qui a tenté la remise.

### Un abonnement vers le réseau interne

- `failed`, « adresse interne refusée », avant toute connexion : l'adresse vient du
  navigateur, donc d'un utilisateur — elle ne sort que par `fetchPublic`. Le journal ne cite
  jamais l'adresse ni les clés de l'abonnement.
- La garde arrête le réseau INTERNE, pas un hôte public quelconque : un abonnement forgé fait
  poster le serveur (≤ 4 Ko chiffrés, adresse ≤ 4 096 caractères) vers l'hôte de son choix.
  **Geste** : n'accepter un abonnement que d'un utilisateur connecté, et, au besoin, n'admettre
  que les hôtes des services connus (`fcm.googleapis.com`, `*.push.services.mozilla.com`,
  `*.push.apple.com`, `*.notify.windows.com`) avant de le ranger.

### `sent`, le service worker reçoit, et rien ne s'affiche

- **Cause** : le SYSTÈME bloque les notifications du navigateur (macOS : Réglages Système →
  Notifications → le navigateur ; Windows : Paramètres → Système → Notifications), ou un mode
  Concentration / Ne pas déranger est actif. Le service de poussée a accepté (201), le
  navigateur a déchiffré, `showNotification` a réussi — l'affichage seul est refusé, sans erreur.
- **Geste** : autoriser le navigateur dans les réglages du système, couper la concentration,
  renvoyer. Pour départager : `registration.getNotifications()` liste ce que le navigateur tient
  pour affiché, et le service worker peut `postMessage` à la page ce qu'il reçoit. Un `sent` (201)
  dit seulement que le service de poussée a ACCEPTÉ.

### Un `410` dans le journal, et l'abonnement n'est pas signalé

- **Cause** : voulu. FCM rend parfois `410` sur un abonnement NEUF, puis `201` (constaté sur
  Chrome). Le canal répond `retry` au premier `410` (INFO « réessai pour confirmer ») et ne
  signale l'expiration (`onWebPushExpired`) qu'au second `410` CONSÉCUTIF du même message ;
  404 (RFC 8030 §7.3) est signalé dès le premier.
- **Geste** : rien. Un abonnement réellement mort est signalé au réessai suivant (5 s). Ne pas
  ajouter de second compteur côté application : il retarderait d'autant le retrait.

## SMS et poussée mobile (`sms`, `mobilePush`)

### `NOTIFICATION_UNKNOWN_CHANNEL` sur `sms` ou `mobilePush`

- **Cause** : le module DÉCLARE le type des deux canaux, pas leur canal : aucun fournisseur n'est
  inscrit.
- **Geste** : installer le paquet du fournisseur, ou inscrire le sien —
  `registerChannel(new SmsChannel(fournisseur))` à `onKernelBoot` du module qui l'apporte.

### `NOTIFICATION_INVALID_MESSAGE` sur `to`

- **Cause** : numéro national (`0612…`), espaces, tirets, chiffres non latins (pleine chasse,
  arabes-indiens), fin de ligne. Le canal n'accepte que l'E.164 : `+`, indicatif du pays (jamais
  `0`), 15 chiffres au plus.
- **Geste** : normaliser à la SAISIE (formulaire, profil), pas à l'envoi — un numéro rangé en E.164
  part tel quel chez tous les fournisseurs.

### `NOTIFICATION_SMS_RECIPIENT_REFUSED`

- **Cause** : le fournisseur déclare `fixedRecipient` (il n'écrit qu'à la ligne de son titulaire,
  comme l'envoi gratuit de certains opérateurs) et le message vise un autre numéro. Refus AU DÉPÔT,
  rien n'est rangé ; le contexte nomme le fournisseur, jamais le numéro.
- **Geste** : c'est une alerte d'exploitant, pas un envoi à des clients : prendre un fournisseur
  qui choisit son destinataire.

### TS2717 en déclarant `sms` au registre

- **Cause** : l'application (ou un ancien exemple) augmente `INotificationChannelRegistry` avec
  `sms` ou `mobilePush`, que le module déclare déjà.
- **Geste** : retirer la déclaration ; `ISmsMessage` et `IMobilePushMessage` sont les types. Un
  canal que le module ne connaît pas prend un nom libre.

### `failed` au premier 503 de l'opérateur

- **Cause** : le fournisseur LÈVE une exception sur une erreur HTTP ; la file compte une exception
  comme un échec définitif.
- **Geste** : rendre `"retry"` sur 429, 5xx, délai et coupure réseau ; `"failed"` sur un refus
  définitif ; ne lever que sur un défaut de programmation.

### Deux SMS facturés pour un message

- **Cause** : réponse perdue après l'envoi, la file réessaie, l'opérateur envoie une seconde fois.
- **Geste** : transmettre `delivery.messageId` (le même à chaque essai) en clé d'idempotence de
  l'opérateur ; côté APNs, en `apns-collapse-id` (64 octets au plus). Ne jamais ajouter de réessai
  DANS le fournisseur : il doublerait ceux de la file.

### `NOTIFICATION_INVALID_DATA` sur un `data` pourtant petit

- **Cause** : la borne de 4 096 octets UTF-8 porte sur `title` + `body` + `data` sérialisé
  ENSEMBLE (plafond d'APNs et de FCM) ; les textes ont pris la place. Un « é » pèse deux octets,
  un émoji quatre.
- **Geste** : raccourcir les textes, ou ne passer qu'un identifiant dans `data`, que l'application
  résout en s'ouvrant.

### Un `maxTextLength` plus grand ne relève pas la borne

- **Symptôme** : un fournisseur déclare `maxTextLength: 5000`, un texte de 2 000 caractères est
  refusé.
- **Cause** : la borne du module (1 600 unités UTF-16, une dizaine de segments) est un plafond ; le
  fournisseur ne peut que la RÉDUIRE.
- **Geste** : un texte plus long n'est pas un SMS — courriel ou `inApp`.

### La clé de l'opérateur dans les journaux d'un proxy

- **Cause** : le fournisseur passe identifiant et clé en paramètres d'URL (`?user=…&pass=…`),
  la forme que montrent beaucoup d'API SMS ; une adresse est journalisée par tout proxy, pare-feu
  sortant ou outil de trace sur le chemin. Une redirection suivie renvoie la même requête, clé
  comprise, vers un autre hôte.
- **Geste** : la clé dans le CORPS d'un `POST` (ou un en-tête `Authorization`) quand l'API
  l'accepte ; `redirect: "manual"` et un 3xx rendu `"failed"` ; le journal du fournisseur ne porte
  ni la clé, ni l'adresse, ni le corps — seulement le statut et le code d'erreur réseau. Exemple
  éprouvé : `src/modules/sms-free-mobile` du dépôt du framework.

## Codes d'erreur — que faire

| Code                                              | Que faire                                                                                                                                                                                                                                                                                |
| ------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `NOTIFICATION_UNKNOWN_CHANNEL`                    | `mail` : poser `NF_NOTIFICATION_MAIL_URL` ; `chat` : installer `@nodefony/security` ; `webPush` : poser la clé VAPID ET installer `@nodefony/security` ; `sms`/`mobilePush` : inscrire un fournisseur (`registerChannel(new SmsChannel(f))`) ; un canal maison s'inscrit avant `onReady` |
| `NOTIFICATION_CHANNEL_UNAVAILABLE`                | `inApp` : installer et déclarer `@nodefony/realtime`                                                                                                                                                                                                                                     |
| `NOTIFICATION_INVALID_MESSAGE`                    | message `inApp`, `chat` ou `webPush` : corriger le champ nommé (`context.field`) ; `chat` sans adresse → `NF_NOTIFICATION_CHAT_URL` ; `webPush` → `subscription.toJSON()` entier ; `sms` → `to` en E.164 ; `mobilePush` → textes ≤ 4 096 octets                                          |
| `NOTIFICATION_INVALID_DATA`                       | `data` / `body` : objet JSON simple (ni `Date`, ni octets, ni classe), sous la taille nommée                                                                                                                                                                                             |
| `NOTIFICATION_SMS_RECIPIENT_REFUSED`              | le fournisseur n'écrit qu'à son titulaire (`fixedRecipient`) : en prendre un qui choisit son destinataire                                                                                                                                                                                |
| `NOTIFICATION_INVALID_PROVIDER`                   | déclaration du fournisseur fautive (`context.field`) : `name` vide, `fixedRecipient` hors E.164, `maxTextLength` non entier ≥ 1                                                                                                                                                          |
| `NOTIFICATION_MAIL_INVALID`                       | corriger le champ nommé (`context.field`)                                                                                                                                                                                                                                                |
| `NOTIFICATION_MAIL_HEADER_INJECTION`              | retirer la fin de ligne du sujet, de l'adresse ou du nom de pièce                                                                                                                                                                                                                        |
| `NOTIFICATION_TEMPLATE_NOT_FOUND`                 | nom, module ou langue (`--locale`)                                                                                                                                                                                                                                                       |
| `NOTIFICATION_TEMPLATE_INVALID`                   | ouvrir l'aperçu ; clé de `data` réservée ; sujet sur une ligne                                                                                                                                                                                                                           |
| `NOTIFICATION_PUBLIC_URL_MISSING`                 | `NF_NOTIFICATION_PUBLIC_URL`, CI comprise                                                                                                                                                                                                                                                |
| `NOTIFICATION_LINK_INVALID`                       | `link("/chemin")` ; un site tiers en `href` littéral                                                                                                                                                                                                                                     |
| `NOTIFICATION_INLINER_UNAVAILABLE`                | le moteur de styles en ligne ne charge pas : lire le journal, signaler la plateforme                                                                                                                                                                                                     |
| `NOTIFICATION_ATTACHMENT_*`                       | voir « Une pièce jointe refusée au dépôt »                                                                                                                                                                                                                                               |
| `NOTIFICATION_INVALID_PURPOSE` / `_INVALID_TOPIC` | `transactional` ou `promotional` ; sujet de 1 à 64 caractères `[A-Za-z0-9._:-]`                                                                                                                                                                                                          |
| `NOTIFICATION_PROMOTIONAL_RECIPIENT`              | un seul destinataire, ni `cc` ni `bcc`                                                                                                                                                                                                                                                   |
| `NOTIFICATION_PROMOTIONAL_UNSUPPORTED`            | le canal ne fournit pas `recipientOf` et `prepare` : il ne porte pas de publicité                                                                                                                                                                                                        |
| `NOTIFICATION_UNSUBSCRIBE_UNAVAILABLE`            | clé ≥ 32 caractères, `publicUrl` HTTPS, une base                                                                                                                                                                                                                                         |
| `NOTIFICATION_RECIPIENT_UNSUBSCRIBED`             | normal : ne pas réessayer                                                                                                                                                                                                                                                                |
| `NOTIFICATION_INVALID_CHANNEL` / `_CHANNEL_TAKEN` | nom `[A-Za-z0-9._:-]{1,32}`, un canal par nom                                                                                                                                                                                                                                            |
| `NOTIFICATION_INVALID_DELAY` / `_INVALID_TIMEOUT` | nombres finis, bornés (voir plus haut)                                                                                                                                                                                                                                                   |
| `NOTIFICATION_NOT_STARTED`                        | envoyer après le démarrage du Kernel                                                                                                                                                                                                                                                     |
| `NOTIFICATION_TRANSACTION_WITHOUT_COMMIT_HOOK`    | transaction qui expose `afterCommit`                                                                                                                                                                                                                                                     |
| `NOTIFICATION_STORE_UNAVAILABLE`                  | production seulement : le `store` nommé ne s'ouvre pas, ou n'existe pas (le message dit alors « inconnu » et liste les rangements) ; `auto`, `memory`, `drizzle`, `mongoose`                                                                                                             |
| `NOTIFICATION_ATTACHMENT_SOURCE_TAKEN`            | deux lecteurs de pièces sous le même nom : nommer le sien autrement                                                                                                                                                                                                                      |
