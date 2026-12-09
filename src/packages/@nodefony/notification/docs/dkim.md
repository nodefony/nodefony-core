---
title: "DKIM — signer les courriels de l'application"
navTitle: DKIM
lang: fr
module: "@nodefony/notification"
topic: notification-dkim
section: "Messages sortants"
audience: [developer]
tags: [notification, mail, dkim, dmarc, dns]
order: 40
version: "doc"
status: draft
updated: 2026-12-09
source: "src/packages/@nodefony/notification/docs/dkim.md"
---

# DKIM — signer les courriels de l'application

> Signer chaque courriel avec la clé du domaine, quand le relais SMTP ne signe pas les en-têtes
> dont la désinscription en un clic a besoin.

📍 [Documentation](../../../../../docs/index.md) › [Notification](index.md) › **DKIM**

## 📖 Lexique

| Terme     | Ce que c'est                                                                                   |
| --------- | ---------------------------------------------------------------------------------------------- |
| DKIM      | DomainKeys Identified Mail (RFC 6376) : signature d'un courriel par la clé privée d'un domaine |
| sélecteur | nom de la clé publiée : `<sélecteur>._domainkey.<domaine>`, champ `s=` de la signature         |
| `h=`      | liste des en-têtes couverts par la signature                                                   |
| DMARC     | politique du domaine (RFC 9989) qui exige une signature ou un SPF ALIGNÉ sur l'expéditeur      |
| aligné    | le domaine signé est celui du `From:` affiché                                                  |

## Qu'est-ce que DKIM — et quand l'application doit signer

DKIM (RFC 6376) est un cachet de cire : l'application signe chaque message avec une clé privée, et
le serveur du destinataire vérifie le cachet avec la clé publique que le domaine publie dans son
DNS. Un message signé prouve qu'il vient du domaine et qu'il n'a pas été modifié en route.

**Qui doit signer ?** D'ordinaire, le relais SMTP. Mais la désinscription en un clic exige une
signature qui couvre **à la fois** `List-Unsubscribe` et `List-Unsubscribe-Post` (RFC 8058 §4), et
beaucoup de relais ne signent que le premier — constaté chez Free : `h=List-Unsubscribe:From:To:…`,
sans `-Post`. Lire le `h=` de la signature du relais dans un message reçu ; s'il manque un des deux
en-têtes, l'application signe elle-même :

```bash
NF_NOTIFICATION_MAIL_DKIM_DOMAIN=example.org
NF_NOTIFICATION_MAIL_DKIM_SELECTOR=app2026
NF_NOTIFICATION_MAIL_DKIM_PRIVATE_KEY="-----BEGIN PRIVATE KEY-----\nMIIEv…\n-----END PRIVATE KEY-----"
```

La clé privée est un **secret** (jamais journalisée) ; les `\n` écrits en toutes lettres sont
acceptés, pour un PEM tenu sur une ligne. Les trois réglages vont ensemble : un seul posé, et le
démarrage le dit.

## 🚀 Démarrage rapide

```bash
openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:2048 -out dkim-private.pem
NF_NOTIFICATION_MAIL_DKIM_DOMAIN=example.org
NF_NOTIFICATION_MAIL_DKIM_SELECTOR=app2026
NF_NOTIFICATION_MAIL_DKIM_PRIVATE_KEY="$(cat dkim-private.pem)"
```

Publier la clé publique (section suivante), redémarrer, envoyer un message à une boîte Gmail :
« Afficher l'original » doit dire `DKIM: 'PASS'`.

## Publier la clé, et ce que le module contrôle

**Créer la paire de clés et publier la clé publique :**

```bash
openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:2048 -out dkim-private.pem
openssl pkey -in dkim-private.pem -pubout -outform DER | base64 | tr -d '\n'
```

La seconde commande rend la clé publique, à publier dans la zone DNS du domaine :

| Nom (sous-domaine)   | Type | Valeur                                      |
| -------------------- | ---- | ------------------------------------------- |
| `app2026._domainkey` | TXT  | `"v=DKIM1; k=rsa; p=<clé publique base64>"` |

- **Le nom court** : beaucoup de consoles ajoutent seules le domaine — écrire
  `app2026._domainkey.example.org` publie alors `app2026._domainkey.example.org.example.org`.
- **Une chaîne TXT fait 255 caractères au plus** ; une clé 2048 bits en fait environ 410. Si la
  console ne coupe pas d'elle-même, écrire deux chaînes entre guillemets, séparées par une espace :
  le destinataire les recolle (RFC 6376 §3.6.2.2).
- **Un joker (`*`) du domaine masque le nom** tant que l'enregistrement n'est pas actif : une
  réponse `CNAME` au lieu du TXT dit que la zone servie n'a pas changé (version de zone non
  activée, nom mal saisi).
- **Vérifier sur un résolveur public**, pas celui du poste, qui garde l'ancienne réponse jusqu'à
  24 h : `dig +short TXT app2026._domainkey.example.org @8.8.8.8`.

**Ce que le module contrôle au démarrage** (`MailChannel.ts#readDkimSigning`) — parce que
`nodemailer`, lui, avale une clé illisible et envoie le message **non signé, sans erreur** :

- une clé RSA lisible : `nodemailer` ne signe qu'en `rsa-sha256`, une clé Ed25519 est refusée ;
- 1024 bits au moins (RFC 8301), un avertissement sous 2048 ;
- clé refusée ou réglage incomplet : une ERROR qui nomme la cause, et le canal part **non
  signé** — le démarrage n'est jamais refusé, et un courriel de service part toujours.

La liste des en-têtes signés est fixée par le module (`MailChannel.ts#DKIM_SIGNED_HEADERS`), pas
héritée de `nodemailer` : `List-Unsubscribe` et `List-Unsubscribe-Post` en font toujours partie.
Seuls ceux que le message porte entrent dans le `h=`.

**Vérifier chez un vrai destinataire** : Gmail, menu ⋮ → « Afficher l'original », ligne
`DKIM: 'PASS' avec le domaine example.org`. L'en-tête `Authentication-Results` porte
`dkim=pass header.d=example.org header.s=app2026`.

**DMARC** ne compte cette signature que si le domaine signé est celui de l'expéditeur (`From:`) :
on dit qu'il est _aligné_ (RFC 9989, qui remplace RFC 7489). Signer `example.org` un message `From:
…@example.org` ; un relais grand public qui impose son propre expéditeur ne le permet pas.

## ⚠️ Pièges (symptôme → cause → correction)

- **le courriel part, mais sans signature** — clé illisible, Ed25519 ou réglage incomplet : le module l'a dit par une ERROR au démarrage et envoie non signé → lire le journal de démarrage, fournir une clé RSA d'au moins 1024 bits (2048 conseillés) et les trois réglages
- **`dig` ne trouve pas la clé** — nom complet saisi dans une console qui ajoute le domaine, ou résolveur local qui garde l'ancienne réponse → saisir le nom court `app2026._domainkey`, interroger `@8.8.8.8`
- **`dkim=pass` mais DMARC échoue** — le domaine signé n'est pas celui du `From:` → signer le domaine de l'expéditeur affiché

## 🧪 Tests

Dans `src/packages/@nodefony/notification/tests/` :

- `mailChannel.test.ts` — lecture de la clé (`MailChannel.ts#readDkimSigning`), bits minimaux, réglage incomplet, en-têtes signés (`MailChannel.ts#DKIM_SIGNED_HEADERS`)
- `mailChannel.attack.test.ts` — la clé privée n'apparaît dans aucun journal

## 🔗 Pour aller plus loin

- ⬆️ **Retour au hub** : [Notification — vue d'ensemble](index.md) · [Toute la documentation](../../../../../docs/index.md)
- 🧭 **Pages sœurs** : [Courriel](mail.md) · [Désinscription](unsubscribe.md)
