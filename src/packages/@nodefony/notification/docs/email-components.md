---
title: "Composants de courriel `nf-*` — la feuille du layout"
navTitle: Composants nf-*
lang: fr
module: "@nodefony/notification"
topic: notification-email-components
section: "Messages sortants"
audience: [developer]
tags: [notification, mail, html, css, components, dark-mode]
order: 30
version: "doc"
status: draft
updated: 2026-12-09
source: "src/packages/@nodefony/notification/docs/email-components.md"
---

# Composants de courriel `nf-*` — la feuille du layout

> Des classes prêtes à poser dans un gabarit HTML — bouton, montants, alerte, étapes, colonnes —
> qui tiennent dans Gmail, Outlook et Orange, en clair comme en sombre.

📍 [Documentation](../../../../../docs/index.md) › [Notification](index.md) › **Composants nf-***

## 📖 Lexique

| Terme                 | Ce que c'est                                                                                  |
| --------------------- | --------------------------------------------------------------------------------------------- |
| `nf-*`                | classes de la feuille du layout (`defaultLayout.ts#LAYOUT_STYLESHEET`)                        |
| table de présentation | `<table role="presentation">` : mise en page par tables, la seule qu'Outlook Windows respecte |
| `<!--[if mso]>`       | commentaire conditionnel lu par le seul Outlook Windows                                       |
| `cid:`                | image jointe au message et citée par son identifiant (RFC 2392)                               |

## La vision Nodefony — une classe, et les attributs qu'elle ne pose pas

Le layout porte une feuille de composants (`LAYOUT_STYLESHEET`) : un gabarit pose des classes, le
composeur recopie leurs styles en ligne au rendu, et chaque composant a sa version sombre. Il n'y a
aucune fonction à appeler, mais un composant n'est pas qu'une classe : centrer, aligner un montant
ou donner sa taille à une image passe par des **attributs HTML** (`align`, `width`, `height`)
qu'une classe ne pose pas. Les extraits ci-dessous les portent ; les recopier tels quels.

Ce que la feuille respecte, relevé dans les données de [caniemail.com](https://www.caniemail.com)
et vérifié par le [contrôle hors ligne](templates.md#contrôler-un-courriel-hors-ligne) :

- **tout tient en ligne** : SFR et La Poste ignorent `<style>` ; il ne porte que le thème sombre
  et l'écran étroit, et reste sous **16 Ko** (Gmail ordinateur jette un `<style>` plus gros) ;
- **couleurs en hexadécimal** : devant `rgb(0 128 0 / 1)`, Gmail retire toute la feuille ;
- **mise en page par tables** et espacements portés par des **cellules** (Outlook Windows ignore
  `padding` sur un `div`), unités en `px`, centrage par `align` — jamais `margin: auto` ;
- **le décor peut disparaître sans rien casser** : coins arrondis carrés dans Outlook Windows et
  Orange, thème sombre ignoré par Gmail, Yahoo, Outlook Windows, SFR et La Poste — la version claire
  se lit seule, contrastes WCAG mesurés dans les deux thèmes ; soulignement des liens retiré par
  SFR et ProtonMail sur iOS — le lien garde sa couleur ;
- **le sens n'est jamais porté par la couleur seule** : une alerte commence par un mot (« Action
  requise »), une variation dit « en hausse ».

Une application qui remplace `_layout.html.eta` perd ces composants, sauf à recopier
`LAYOUT_STYLESHEET` (exporté par le module) dans son `<style>`.

## Le catalogue

Les couleurs viennent de `defaultLayout.ts#LAYOUT_PALETTE` ; chaque paire texte/fond est mesurée dans les deux thèmes (`defaultLayout.ts#LAYOUT_CONTRAST_PAIRS`), et les fonctions qu'une messagerie ignore sans dommage sont déclarées dans `checkEmail.ts#EMAIL_DEGRADATIONS`.

| Composant                | Classes                                                                                                                     | Porté par                       |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------------- | ------------------------------- |
| Espacement               | `nf-block` (marge basse de la table qui enveloppe un composant ; les tables de données l'ont d'elles-mêmes)                 | `<table>`                       |
| Page et carte (layout)   | `nf-page`, `nf-card`, `nf-col`                                                                                              | posées par le layout            |
| Utilitaires              | `nf-muted`, `nf-soft`, `nf-line`, `nf-code`, `nf-accent`, `nf-positive`, `nf-negative`                                      | tout élément                    |
| Barre de marque          | `nf-brand`                                                                                                                  | `<td>`                          |
| Bandeau                  | `nf-hero`                                                                                                                   | `<td align="center">`           |
| Surtitre                 | `nf-kicker`                                                                                                                 | `<p>`                           |
| Carte à fond propre      | `nf-panel`                                                                                                                  | `<td>`                          |
| Colonnes qui se replient | `nf-column`                                                                                                                 | `<td width="50%">`              |
| Mentions, désinscription | `nf-legal`                                                                                                                  | `<td>`                          |
| Bouton                   | `nf-button-cell` (la cellule), `nf-button` (le lien)                                                                        | `<td>` + `<a>`                  |
| Lien de secours en clair | `nf-url`                                                                                                                    | `<p>`                           |
| Tableau de montants      | `nf-amounts`, `nf-th`, `nf-td`, `nf-num`, `nf-subtotal`, `nf-total`                                                         | `<table>`, `<td align="right">` |
| Tableau technique        | `nf-table` (mêmes cellules ; `nf-soft` sur une ligne sur deux)                                                              | `<table>`                       |
| Liste clé-valeur         | `nf-facts`, `nf-fact-key`, `nf-fact-value`                                                                                  | `<table>`, `<td>`               |
| Chiffre clé              | `nf-metric`, `nf-metric-label`, `nf-metric-value` (+ `nf-positive` / `nf-negative`)                                         | `<td>`, `<p>`                   |
| Graphique en barres      | `nf-bars`, `nf-bar`                                                                                                         | `<table>`, `<td>`               |
| Valeur et plage          | `nf-range`, `nf-range-segment`, `nf-range-in`, `nf-range-out`                                                               | `<table>`, `<td width="…%">`    |
| Code à usage unique      | `nf-otp`                                                                                                                    | `<td align="center">`           |
| Alerte                   | `nf-alert` (information), `nf-alert-success`, `nf-alert-warning`, `nf-alert-danger`                                         | `<td>`                          |
| Avatar                   | `nf-avatar` (initiales)                                                                                                     | `<span>`                        |
| Citation                 | `nf-quote`                                                                                                                  | `<td>`                          |
| Pastille                 | `nf-chip`                                                                                                                   | `<span>`                        |
| Étapes, progression      | `nf-steps`, `nf-step-mark`, `nf-step-done`                                                                                  | `<table>`, `<span>`             |
| Image                    | `nf-image`                                                                                                                  | `<img width height>`            |
| Vidéo                    | `nf-video` (une vignette liée, image EN LIGNE pour rester centrée — jamais `<video>`, supprimé par Gmail, Outlook et Yahoo) | `<td align="center">`           |
| Galerie                  | `nf-gallery`                                                                                                                | `<table>`                       |
| Pièce jointe             | `nf-file-type`                                                                                                              | `<span>`                        |

## 🚀 Démarrage rapide — barre de marque, bandeau et bouton

```html
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>
  <td class="nf-brand"><img src="cid:brand" alt="" width="19" height="30"
    style="width: 19px; height: 30px;"> Nodefony Cloud <span class="nf-chip">Facture</span></td>
</tr></table>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>
  <td class="nf-hero" align="center">
    <h1>Votre facture est disponible</h1>
    <p>Facture n°2026-1042 · décembre 2026</p>
    <table role="presentation" align="center" cellpadding="0" cellspacing="0" border="0"><tr>
      <td class="nf-button-cell"><a class="nf-button" href="<%= link("/factures/2026-1042") %>">Voir la facture</a></td>
    </tr></table>
  </td>
</tr></table>
```

## Les autres familles

Données — montants alignés à droite, liste clé-valeur :

```html
<table
  role="presentation"
  class="nf-amounts"
  width="100%"
  cellpadding="0"
  cellspacing="0"
  border="0"
>
  <tr>
    <td class="nf-th">Désignation</td>
    <td class="nf-th nf-num" align="right">Montant HT</td>
  </tr>
  <tr>
    <td class="nf-td">
      <b>Offre Pro</b><br /><span class="nf-muted">Abonnement mensuel</span>
    </td>
    <td class="nf-td nf-num" align="right">49,00 €</td>
  </tr>
  <tr>
    <td class="nf-subtotal">TVA 20 %</td>
    <td class="nf-subtotal nf-num" align="right">9,80 €</td>
  </tr>
  <tr>
    <td class="nf-total">Total TTC</td>
    <td class="nf-total nf-num" align="right">58,80 €</td>
  </tr>
</table>
<table
  role="presentation"
  class="nf-facts"
  width="100%"
  cellpadding="0"
  cellspacing="0"
  border="0"
>
  <tr>
    <td class="nf-fact-key" width="150">Appareil</td>
    <td class="nf-fact-value">Firefox sur macOS</td>
  </tr>
</table>
```

Mesures — chiffre clé, barre (la largeur de la table interne EST la valeur, écrite aussi en clair),
plage de référence (le verdict s'écrit en mots) :

```html
<td class="nf-metric">
  <p class="nf-metric-label">Latence p99</p>
  <p class="nf-metric-value">48 ms</p>
  <p class="nf-muted nf-negative">+ 9 ms : en hausse</p>
</td>

<table
  role="presentation"
  class="nf-bars"
  width="100%"
  cellpadding="0"
  cellspacing="0"
  border="0"
>
  <tr>
    <td width="44" class="nf-muted">mer.</td>
    <td>
      <table
        role="presentation"
        width="62%"
        cellpadding="0"
        cellspacing="0"
        border="0"
      >
        <tr>
          <td class="nf-bar">&nbsp;</td>
        </tr>
      </table>
    </td>
    <td class="nf-num" width="70" align="right">168 k</td>
  </tr>
</table>

<p>
  Turbidité : 2,8 NFU (plage &lt; 1,0) — <b class="nf-negative">au-dessus</b>
</p>
<table
  role="presentation"
  class="nf-range"
  width="100%"
  cellpadding="0"
  cellspacing="0"
  border="0"
>
  <tr>
    <td class="nf-range-segment" width="25%">&nbsp;</td>
    <td class="nf-range-segment" width="50%">&nbsp;</td>
    <td class="nf-range-segment nf-range-out" width="25%">&nbsp;</td>
  </tr>
</table>
```

Un schéma plus riche qu'une barre (courbe, diagramme) part en **image PNG jointe** (`cid:`), dont
le `alt` énonce la conclusion, avec les valeurs en tableau dessous : un `<svg>` écrit dans le HTML
est supprimé par Gmail, Outlook et Yahoo, et Gmail refuse les images en base64.

Messages — alerte, code à usage unique et son lien de secours, citation :

```html
<table
  role="presentation"
  class="nf-block"
  width="100%"
  cellpadding="0"
  cellspacing="0"
  border="0"
>
  <tr>
    <td class="nf-alert nf-alert-warning">
      <b>Action requise</b> — le prélèvement a échoué.
    </td>
  </tr>
</table>
<table
  role="presentation"
  align="center"
  cellpadding="0"
  cellspacing="0"
  border="0"
>
  <tr>
    <td class="nf-otp" align="center">482 913</td>
  </tr>
</table>
<p class="nf-url"><%= link("/login/verify?token=…") %></p>
<table role="presentation" cellpadding="0" cellspacing="0" border="0">
  <tr>
    <td valign="top" width="52"><span class="nf-avatar">AL</span></td>
    <td>
      <table
        role="presentation"
        width="100%"
        cellpadding="0"
        cellspacing="0"
        border="0"
      >
        <tr>
          <td class="nf-quote">Peut-on regrouper les deux pods ?</td>
        </tr>
      </table>
    </td>
  </tr>
</table>
```

Étapes et médias — une vidéo est une vignette liée à sa page de lecture :

```html
<table role="presentation" class="nf-steps" width="100%" cellpadding="0" cellspacing="0" border="0">
  <tr><td width="34"><span class="nf-step-mark nf-step-done">1</span></td><td><b>Commande reçue</b></td></tr>
  <tr><td width="34"><span class="nf-step-mark">2</span></td><td><b>En transit</b></td></tr>
</table>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>
  <td class="nf-video" align="center"><a href="<%= link("/videos/demo") %>"><img
    src="cid:demo" alt="Regarder la démo (2 min 14)" width="560" height="315"
    style="width: 560px; height: 315px;"></a></td>
</tr></table>
<table role="presentation" class="nf-gallery" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>
  <td width="50%"><img class="nf-image" src="cid:photo-1" alt="…" width="272" height="180"></td>
  <td width="50%"><img class="nf-image" src="cid:photo-2" alt="…" width="272" height="180"></td>
</tr></table>
<span class="nf-file-type">PDF</span>
```

Colonnes et mentions — deux colonnes empilées sur un écran étroit, pied de courriel :

```html
<table
  role="presentation"
  width="100%"
  cellpadding="0"
  cellspacing="0"
  border="0"
>
  <tr>
    <td class="nf-column" width="50%">
      <p><b>HTTP et WebSocket</b></p>
    </td>
    <td class="nf-column" width="50%">
      <p><b>Prêt pour les agents</b></p>
    </td>
  </tr>
</table>
<table
  role="presentation"
  width="100%"
  cellpadding="0"
  cellspacing="0"
  border="0"
>
  <tr>
    <td class="nf-legal"><p>Nodefony Cloud — SAS au capital de 1 000 €</p></td>
  </tr>
</table>
<table
  role="presentation"
  width="100%"
  cellpadding="0"
  cellspacing="0"
  border="0"
>
  <tr>
    <td class="nf-panel">Carte à fond propre, sans bordure.</td>
  </tr>
</table>
```

Une donnée de santé (résultat médical) relève des catégories particulières du RGPD (art. 9) :
l'usage est d'envoyer un lien vers un espace authentifié plutôt que les valeurs. Un résultat
technique (analyse d'eau, mesure d'un capteur) peut porter les siennes.

## ⚠️ Pièges (symptôme → cause → correction)

- **un bouton tombe à gauche dans Gmail** — centrage par `margin: auto` au lieu de l'attribut `align` → recopier l'extrait tel quel : `align="center"` sur la table
- **les composants disparaissent après avoir remplacé `_layout.html.eta`** — la feuille vit dans le layout par défaut → recopier `LAYOUT_STYLESHEET` (exporté) dans le `<style>` du layout de l'application
- **une image s'affiche en très grand dans Apple Mail** — le même `cid:` cité deux fois → une partie par image, et la taille posée aussi en CSS
- **un graphique en `<svg>` n'apparaît pas** — Gmail, Outlook et Yahoo suppriment `<svg>` → une image PNG jointe, `alt` qui énonce la conclusion, valeurs en tableau

## 🧪 Tests

Dans `src/packages/@nodefony/notification/tests/` :

- `emailComponents.test.ts` — chaque composant rendu, recopié en ligne et contrôlé
- `showcaseTemplate.test.ts` — le gabarit vitrine (tous les composants) passe le contrôle hors ligne
- `templateLayout.test.ts` — contrastes WCAG des couleurs du layout dans les deux thèmes

## 🔗 Pour aller plus loin

- ⬆️ **Retour au hub** : [Notification — vue d'ensemble](index.md) · [Toute la documentation](../../../../../docs/index.md)
- 🧭 **Pages sœurs** : [Gabarits](templates.md) · [Courriel](mail.md)
