---
title: "nodefony-notification — fiche de skill"
navTitle: nodefony-notification
lang: fr
audience: [developer]
topic: skills
status: stable
updated: 2026-12-10
generated: .claude/skills/nodefony-skill/scripts/skills-doc.mjs
source: "src/packages/@nodefony/devkit/skills/nodefony-notification/SKILL.md"
---

# `nodefony-notification`

> Envoie un message depuis une application Nodefony par `@nodefony/notification` : courriel (gabarit généré, traduit, contrôlé), notification dans l'application (`inApp`), messagerie d'équipe (`chat` : Slack, Teams, Discord), notification du navigateur (`webPush`, VAPID), SMS et poussée vers une application mobile (`sms`, `mobilePush` : brancher un fournisseur).

📍 [Documentation](../index.md) › [Outillage agents](../outillage-agents.md) › **nodefony-notification**

> [!TIP]
> 🟢 **Conforme** au standard [Agent Skills](https://agentskills.io/specification.md) — _Anthropic (standard ouvert)_.
> ℹ️ **6/6** contrôles normatifs (MUST) · 🛡️ **3/3** projet · 💡 **1/1** recommandé (SHOULD) · 🏷️ `v1.3.0`.

> [!NOTE]
> Fiche **générée** par `.claude/skills/nodefony-skill/scripts/skills-doc.mjs` à partir du `SKILL.md`. Ne pas l'éditer :
> corriger le skill, puis régénérer.

| | |
| --- | --- |
| Version | `1.3.0` |
| Famille | Autres |
| Corps | 423 lignes |
| Coût d'activation | ~7 667 tokens (le corps est chargé à l'invocation) |
| Description | 1016 / 1024 caractères |
| Déclencheurs | 17 |
| Ressources `references/` | 3 page(s) |
| Scripts | 1 |
| Conformité | ✅ conforme au standard |

## Ce qu'il fait

Envoie un message depuis une application Nodefony par `@nodefony/notification` : courriel (gabarit généré, traduit, contrôlé), notification dans l'application (`inApp`), messagerie d'équipe (`chat` : Slack, Teams, Discord), notification du navigateur (`webPush`, VAPID), SMS et poussée vers une application mobile (`sms`, `mobilePush` : brancher un fournisseur). Porte la preuve avant de dire « envoyé » — `notification:check`, aperçu, Mailpit, vrai fournisseur — et plus de cent pièges vécus (Gmail, Outlook, SMTP, DKIM, DNS, désinscription, abonnement expiré, numéro E.164). À charger AVANT d'écrire un gabarit, un appel d'envoi ou un fournisseur.

## Skills voisins

Ce skill en nomme d'autres — pour déléguer, ou pour dire ce qu'il ne fait pas :

[`browser`](nodefony-browser.md) · [`devops`](nodefony-devops.md) · [`migrate-schema`](nodefony-migrate-schema.md)

## Quand il se déclenche

Formulations qui doivent conduire à l'**invoquer** (et non à lire ses fichiers) :

`envoyer un courriel` · `mail de bienvenue` · `newsletter` · `mon mail arrive en spam` · `le mail s'affiche mal dans Gmail` · `configurer SMTP` · `Mailpit` · `DKIM` · `lien de désinscription` · `cloche de notifications` · `alerter le canal Slack` · `notification push` · `service worker` · `clé VAPID` · `envoyer un SMS` · `fournisseur SMS` · `notifier le téléphone`

## Ce que contient le corps

- 1. Quand m'utiliser — et quand passer la main
- 2. Le geste
- 3. Pièges — l'index
- 4. Références et outils
- 5. Fait quand

## Références (chargées à la demande)

Détail déporté hors du corps — chargé seulement quand la tâche l'exige (divulgation progressive).

| Fichier | Ce qu'il couvre | Lignes |
| --- | --- | --: |
| `references/normes.md` | Normes des messages sortants — ce qu'elles imposent, ce que Nodefony en fait | 873 |
| `references/pieges.md` | Pièges du courriel parfait — HTML, images intégrées, pièces jointes | 1355 |
| `references/rendu.md` | Rendu selon la messagerie — ce que chaque client lit vraiment | 184 |


## Scripts embarqués

Rôle, invocation, options et variables d'environnement — **extraits du source** de chaque
script, donc toujours à jour après régénération.

| Script | Rôle | Options | Variables d'environnement |
| --- | --- | --- | --- |
| `scripts/caniemail-grid.mjs` | Régénère la grille « dernier verdict » de caniemail.com en Markdown — celle de `references/rendu.md` : une ligne par propriété, une colonne par messagerie. | `--data` | — |

## Conformité au standard Agent Skills

> [!NOTE]
> **Standard [Agent Skills](https://agentskills.io/specification.md)** — Anthropic (standard ouvert).
> **Nature** — ℹ️ _normatif_ : règle **MUST** du standard, un client conforme la refuse ;
> _recommandé_ : **SHOULD** des best-practices ; _projet_ : contrôle propre à Nodefony. La colonne
> _Règle_ cite la source exacte de chaque contrôle.

| Contrôle | Nature | État | Mesure | Règle (source) |
| --- | :---: | :---: | --- | --- |
| name conforme et égal au dossier | ℹ️ normatif | ✅ |  | spec § name : 1-64 car., minuscules alphanumériques + `-`, ni au bord ni consécutifs, = nom du dossier |
| en-tête analysable par un vrai parseur YAML | ℹ️ normatif | ✅ |  | spec § frontmatter : « YAML frontmatter » — un en-tête que YAML refuse n'est pas rendu par GitHub, alors que le parseur de l'agent, tolérant, l'accepte sans un mot |
| description de 1 à 1024 caractères | ℹ️ normatif | ✅ | 1016 | spec § description : 1-1024 car., non vide (quoi + quand) |
| aucun champ hors standard | ℹ️ normatif | ✅ |  | spec § frontmatter : seuls `name`, `description`, `license`, `compatibility`, `metadata`, `allowed-tools` (version → `metadata.version`) |
| compatibility ≤ 500 caractères (si présent) | ℹ️ normatif | ✅ | absent | spec § compatibility : 1-500 car. si fourni |
| dossier de ressources nommé `references/` | ℹ️ normatif | ✅ |  | spec § resources : le dossier de détail se nomme `references/` (pluriel) |
| aucun renvoi vers un skill inexistant | projet | ✅ |  | Nodefony : un renvoi vers un skill fusionné/retiré envoie dans le vide |
| aucun renvoi vers une ressource inexistante | projet | ✅ |  | Nodefony : un renvoi `references/x.md` vers un fichier absent envoie l'agent dans le vide |
| aucun numéro de ticket dans la prose | projet | ✅ |  | Nodefony : un numéro d'issue est un pointeur MORT dans un skill — la règle s'y écrit intemporelle (anti-journal) |
| corps < 500 lignes | recommandé | ✅ | 423 | best-practices : corps court (index) + détail en `references/` (divulgation progressive) |

_Le validateur officiel `skills-ref validate` couvre les règles normatives ; ce gate y ajoute les contrôles projet et un rappel des recommandations._

## 🔗 Pour aller plus loin

- ⬆️ **Retour au hub** : [Fiches des skills](index.md) · [Outillage agents](../outillage-agents.md)
- **Le skill lui-même** : `src/packages/@nodefony/devkit/skills/nodefony-notification/SKILL.md` — c'est lui qu'on édite, pas cette fiche.
