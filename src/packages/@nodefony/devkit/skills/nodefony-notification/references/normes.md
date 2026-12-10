# Normes des messages sortants — ce qu'elles imposent, ce que Nodefony en fait

Chaque piège de `pieges.md` renvoie ici : la phrase de la norme, recopiée telle quelle, puis la règle que `@nodefony/notification` en applique — ou ce que l'application doit faire elle-même. Les ancres `fichier.ts#Symbole` sont relatives au paquet `@nodefony/notification` (cœur : `nodefony`). « Délégué à `nodemailer` » : le module ne l'écrit pas, il règle le transport pour que ce soit tenu.

Sommaire : [Format](#format) · [Transport](#transport) · [MIME](#mime) · [Images](#images) · [Pièces jointes](#pièces-jointes) · [Sujet accentué](#sujet-accentué) · [Langue](#langue) · [HTML](#html) · [Thème sombre](#thème-sombre) · [Authentification](#authentification) · [Clé DKIM](#clé-dkim) · [Désinscription](#désinscription) · [Joker DNS](#joker-dns) · [Webhook entrant](#webhook-entrant) · [Notification poussée](#notification-poussée) · [SMS et poussée mobile](#sms-et-poussée-mobile) · [Ce que le module ne vérifie pas](#ce-que-le-module-ne-vérifie-pas)

---

## Format

**RFC 5322** — <https://www.rfc-editor.org/rfc/rfc5322#section-2.1.1>

> §2.1.1 : "Each line of characters MUST be no more than 998 characters, and SHOULD be no more than 78 characters, excluding the CRLF."

> §3.6.4 : "The message identifier (msg-id) itself MUST be a globally unique identifier for a message. The generator of the message identifier MUST guarantee that the msg-id is unique."

Ce que Nodefony en fait :

- **Lignes ≤ 78, CRLF** : délégué à `nodemailer` (repli en quoted-printable). Le module le prouve sur un message rendu : `tests/templateLayout.test.ts` (« CRLF seul, et aucune ligne au-delà de 78 caractères »).
- **Aucune fin de ligne dans un en-tête** : un `\r` ou `\n` dans `subject`, `from`, `to`, `cc`, `bcc`, `replyTo` est refusé (`NOTIFICATION_MAIL_HEADER_INJECTION`) — `nodemailer` la remplacerait par une espace sans rien dire. `nodefony/src/channels/MailChannel.ts#assertHeader`, appelée par `nodefony/src/channels/MailChannel.ts#checkMailMessage` au dépôt ET à chaque essai.
- **`Message-ID` stable** : dérivé de l'identifiant du message, donc le même à chaque réessai, sur le domaine de l'expéditeur. `nodefony/src/channels/MailChannel.ts#mailMessageId`.
- **`From` avec un domaine** : `adresse@domaine` exigé. `nodefony/src/channels/MailChannel.ts#checkMailMessage`.

À la charge de l'application : un `From` dont elle a le droit d'user (voir [Authentification](#authentification)).

---

## Transport

**RFC 5321 (SMTP)** — <https://www.rfc-editor.org/rfc/rfc5321#section-4.2.1>

> §4.2.1 : "4yz Transient Negative Completion reply — The command was not accepted, and the requested action did not occur. However, the error condition is temporary, and the action may be requested again. [...] the SMTP client SHOULD try again."

> §4.2.1 : "5yz Permanent Negative Completion reply — The command was not accepted and the requested action did not occur. The SMTP client SHOULD NOT repeat the exact request (in the same sequence)."

> §4.5.3.1.3 : "The maximum total length of a reverse-path or forward-path is 256 octets (including the punctuation and element separators)."

**RFC 3207 (STARTTLS)** — <https://www.rfc-editor.org/rfc/rfc3207#section-6>

> §6 : "A man-in-the-middle attack can be launched by deleting the "250 STARTTLS" response from the server. This would cause the client not to try to start a TLS session. [...] In order to defend against such attacks both clients and servers MUST be able to be configured to require successful TLS negotiation of an appropriate cipher suite for selected hosts before messages can be successfully transferred. The additional option of using TLS when possible SHOULD also be provided."

**RFC 1870 (SIZE)** — <https://www.rfc-editor.org/rfc/rfc1870#section-6.1>

> §6.1 : "(2) If the indicated size is larger than the server's fixed maximum message size, the server responds with code "552 message size exceeds fixed maximium message size"."

Ce que Nodefony en fait :

- **4xx = réessayer, 5xx = abandonner** : `nodemailer` marque l'erreur `permanent` selon le code ; `permanent: true` → `failed` (jamais réessayé), `permanent: false` → `retry`. Sans réponse du serveur (réseau), seuls `ECONNECTION`, `ETIMEDOUT`, `EDNS`, `ESOCKET` se réessaient ; identifiants, TLS, configuration : `failed`. `nodefony/src/channels/MailChannel.ts#classifyMailError`, `nodefony/src/channels/MailChannel.ts#TRANSIENT_CODES`, appelés par `nodefony/src/channels/MailChannel.ts#MailChannel.deliver`.
- **Identifiants ⇒ chiffrement imposé** : une URL `smtp://user:pass@hôte` reçoit `requireTLS=true`, faute de quoi un tiers qui retire `250 STARTTLS` obtient `AUTH` en clair (RFC 3207 §6). Seul un `requireTLS=false` ÉCRIT y renonce, et le démarrage l'avertit ; de même pour `tls.rejectUnauthorized=false`. `nodefony/src/channels/MailChannel.ts#readMailConnection`.
- **Options de requête qui affaibliraient le transport** (`debug`, `logger`, `sendmail`, `disableFileAccess`…) : retirées de l'URL. Même fonction.
- **Taille** : pas de lecture de l'extension `SIZE` ; le plafond est celui des pièces (`notification.attachments.maxTotalBytes`, 13 Mio par défaut, sous les 20 Mio encodés qu'Outlook accepte). Un `552` du serveur est un `permanent` → `failed`. Voir [Écarts](#écarts-constatés).
- **Destinataire de désinscription ≤ longueur de sa colonne** (RFC 5321 §4.5.3.1.3) : refus `NOTIFICATION_PROMOTIONAL_RECIPIENT`. `nodefony/src/unsubscribe/UnsubscribeLinks.ts#UnsubscribeLinks.url`.

À la charge de l'application : choisir `smtps://` (TLS d'emblée, port 465) ou `smtp://` avec STARTTLS (587) ; ne jamais descendre sur `requireTLS=false` hors d'un relais interne.

---

## MIME

**RFC 2045, RFC 2046** — <https://www.rfc-editor.org/rfc/rfc2046#section-5.1.4>

> RFC 2046 §5.1.4 : "As with "multipart/mixed", the order of body parts is significant. In this case, the alternatives appear in an order of increasing faithfulness to the original content. In general, the best choice is the LAST part of a type supported by the recipient system's local environment."

> RFC 2045 §6.7 : "Encoded lines must not be longer than 76 characters, not counting the trailing CRLF."

> RFC 2045 §6.8 : "The encoded output stream must be represented in lines of no more than 76 characters each."

Ce que Nodefony en fait :

- **Texte AVANT le HTML** : `nodemailer` range `text` puis `html` dans un `multipart/alternative` ; le HTML, dernière partie, est la préférée. `nodefony/src/channels/MailChannel.ts#nodemailerTransport` lui passe les deux champs. Preuve : `tests/templateLayout.test.ts` (« multipart/alternative, le texte AVANT le HTML »).
- **Un HTML voyage avec son texte** : un gabarit qui a `<langue>.html.eta` sans `<langue>.text.eta` est refusé (`NOTIFICATION_TEMPLATE_INVALID`). `nodefony/src/templates/TemplateComposer.ts#TemplateComposer.#read`.
- **Encodage de transfert** (quoted-printable, base64, lignes ≤ 76) : délégué à `nodemailer`.

À la charge de l'application : fournir un `text` quand elle envoie un `html` à la main (`send`), plutôt que le HTML seul.

---

## Images

**RFC 2387 (`multipart/related`)** — <https://www.rfc-editor.org/rfc/rfc2387#section-3>
**RFC 2392 (`cid:`)** — <https://www.rfc-editor.org/rfc/rfc2392#section-2>

> RFC 2387 §1 : "The Multipart/Related content-type provides a common mechanism for representing objects that are aggregates of related MIME body parts."

> RFC 2387 §3.2 : "The start parameter, if given, is the content-ID of the compound object's "root". If not present the "root" is the first body part in the Multipart/Related entity."

> RFC 2392 §2 : "Both message-id and content-id are required to be globally unique. That is, no two different messages will ever have the same Message-ID addr-spec; no different body parts will ever have the same Content-ID addr-spec."

> RFC 2392 §2 (note) : "any such character (including "/", which is reserved within the "mid" scheme) must be hex-encoded using the %hh escape mechanism in [URL]."

Ce que Nodefony en fait :

- **Une pièce liée = une pièce avec `cid`** : le `cid` est transmis tel quel, `nodemailer` bâtit le `multipart/related` et pose `Content-ID: <cid>`. `nodefony/src/channels/MailChannel.ts#toNodemailerAttachment` ; preuve : `tests/mailpit.test.ts` (« partie LIÉE au HTML »).
- **`cid` valide** : ASCII visible, sans espace ni chevron, 255 au plus. `nodefony/src/channels/mailAttachments.ts#CONTENT_ID`, contrôlé par `nodefony/src/channels/mailAttachments.ts#checkHead`.
- **Référence `cid:` insensible à la casse, identifiant encodé en URL** : relue ainsi pour compter les citations. `nodefony/src/channels/mailAttachments.ts#CID_REFERENCE`.
- **Une image citée deux fois** : AVERTISSEMENT (Apple Mail perd les dimensions) ; remède : une partie par image, `cid` distincts. `nodefony/src/channels/mailAttachments.ts#findRepeatedInlineReferences`, appelée par `nodefony/src/channels/MailChannel.ts#MailChannel.validate`.

À la charge de l'application : unicité globale du `cid` (un UUID ou un nom suffixé du domaine) ; héberger plutôt que lier les images lourdes.

---

## Pièces jointes

**RFC 2183** — <https://www.rfc-editor.org/rfc/rfc2183#section-2>
**RFC 2231** — <https://www.rfc-editor.org/rfc/rfc2231#section-4>
**RFC 4648** — <https://www.rfc-editor.org/rfc/rfc4648#section-4>

> RFC 2183 §2.1 : "A bodypart should be marked `inline' if it is intended to be displayed automatically upon display of the message."

> RFC 2183 §2.2 : "Bodyparts can be designated `attachment' to indicate that they are separate from the main body of the mail message, and that their display should not be automatic, but contingent upon some further action of the user."

> RFC 2183 §2 : "The receiving MUA SHOULD NOT respect any directory path information that may seem to be present in the filename parameter. The filename should be treated as a terminal component only."

> RFC 2183 §2 : "Parameter values longer than 78 characters, or which contain non-ASCII characters, MUST be encoded as specified in [RFC 2184]."

> RFC 2231 §4 : "Specifically, an asterisk at the end of a parameter name acts as an indicator that character set and language information may appear at the beginning of the parameter value. A single quote is used to separate the character set, language, and actual value information in the parameter value string, and an percent sign is used to flag octets encoded in hexadecimal."

> RFC 4648 §3.2 : "Implementations MUST include appropriate pad characters at the end of encoded data unless the specification referring to this document explicitly states otherwise."

Ce que Nodefony en fait :

- **Nom = nom terminal** : caractère de contrôle, `/` ou `\` refusés ; 255 octets UTF-8 au plus ; fin de ligne refusée (`NOTIFICATION_MAIL_HEADER_INJECTION`). `nodefony/src/channels/mailAttachments.ts#checkHead`, `nodefony/src/channels/mailAttachments.ts#FILENAME_FORBIDDEN`.
- **Nom accentué** (`filename*=UTF-8''…`, mot MIME) et **base64** des octets : délégués à `nodemailer`, qui reçoit des octets (`Buffer`), jamais un chemin ni une URL (`disableFileAccess`, `disableUrlAccess` posés au niveau transport). `nodefony/src/channels/MailChannel.ts#toNodemailerAttachment`, `nodefony/src/channels/MailChannel.ts#nodemailerTransport`.
- **Contenu fourni en base64** par l'appelant : alphabet standard, rembourrage compris. `nodefony/src/channels/mailAttachments.ts#BASE64`.
- **Plafonds** : octets en ligne, total, nombre de pièces (`notification.attachments.*`), contrôlés avant le transport — une pièce absente n'ouvre pas de session SMTP. `nodefony/src/channels/mailAttachments.ts#checkAttachments`, `nodefony/src/channels/mailAttachments.ts#resolveAttachments`.

À la charge de l'application : le type MIME juste de chaque pièce ; ne jamais passer un nom venu d'un utilisateur sans l'avoir regardé.

---

## Sujet accentué

**RFC 2047** — <https://www.rfc-editor.org/rfc/rfc2047#section-2>

> §2 : "An 'encoded-word' may not be more than 75 characters long, including 'charset', 'encoding', 'encoded-text', and delimiters. If it is desirable to encode more text than will fit in an 'encoded-word' of 75 characters, multiple 'encoded-word's (separated by CRLF SPACE) may be used."

> §2 : "each line of a header field that contains one or more 'encoded-word's is limited to 76 characters."

> §5 : "An 'encoded-word' may replace a 'text' token (as defined by RFC 822) in any Subject or Comments header field [...]"

Ce que Nodefony en fait :

- **Mot encodé** : écrit par `nodemailer` ; le module passe le sujet en clair UTF-8. `nodefony/src/channels/MailChannel.ts#toEnvelope`.
- **Sujet d'un gabarit** : une ligne non vide, sinon refus (`NOTIFICATION_TEMPLATE_INVALID`). `nodefony/src/templates/TemplateComposer.ts#TemplateComposer.compose`.

À la charge de l'application : aucune, sinon un sujet court (les clients tronquent autour de 60 caractères).

---

## Langue

**RFC 4647 §3.4 (lookup)** — <https://www.rfc-editor.org/rfc/rfc4647#section-3.4>
**BCP 47 (RFC 5646)** — <https://www.rfc-editor.org/info/bcp47>

> RFC 4647 §3.4 : "Lookup is used to select the single language tag that best matches the language priority list for a given request. When performing lookup, each language range in the language priority list is considered in turn, according to priority. [...] The first matching tag found, according to the user's priority, is considered the closest match and is the item returned."

> RFC 4647 §3.4 : "In the lookup scheme, the language range is progressively truncated from the end until a matching language tag is located."

> RFC 4647 §3.4.1 : "Each application, protocol, or specification that uses lookup MUST define the defaulting behavior when no tag matches the language priority list."

Ce que Nodefony en fait :

- **Langue la plus proche** : `de-CH` retombe sur `de`, jamais sur `de-CH-1996` ; la liste de langues du destinataire est parcourue dans l'ordre. `nodefony/src/runtime/locale.ts#createLocaleLookup` (cœur `nodefony`), appelée par `nodefony/src/templates/TemplateComposer.ts#TemplateComposer.#read`.
- **Défaut défini** : la langue de l'application (`defaultLocale`) ; ni elle ni la demandée : `NOTIFICATION_TEMPLATE_NOT_FOUND`, qui liste les langues disponibles.
- **Nom de fichier** `<langue>.<subject|text|html>.eta`, la langue étant une balise BCP 47 canonique ; autrement `NOTIFICATION_TEMPLATE_INVALID`. Même méthode `#read`.
- **Sens d'écriture** (`ltr`/`rtl`) déduit de la langue retenue. `nodefony/src/templates/TemplateComposer.ts#textDirection`.

À la charge de l'application : transmettre la langue du destinataire à `compose` / `sendTemplate` (sinon la langue par défaut s'applique).

---

## HTML

**WHATWG HTML** — <https://html.spec.whatwg.org/multipage/>

> The DOCTYPE (<https://html.spec.whatwg.org/multipage/syntax.html#the-doctype>) : "A DOCTYPE is a required preamble."

> `lang` (<https://html.spec.whatwg.org/multipage/dom.html#the-lang-and-xml:lang-attributes>) : "The lang attribute (in no namespace) specifies the primary language for the element's contents and for any of the element's attributes that contain text. Its value must be a valid BCP 47 language tag, or the empty string."

> `dir` (<https://html.spec.whatwg.org/multipage/dom.html#the-dir-attribute>) : "The dir attribute is an enumerated attribute with the following keywords and states:" `ltr`, `rtl`, `auto`.

> `title` (<https://html.spec.whatwg.org/multipage/semantics.html#the-title-element>) : "The title element represents the document's title or name. Authors should use titles that identify their documents even when they are used out of context, for example in a user's history or bookmarks, or in search results." — "There must be no more than one title element per document."

> charset (<https://html.spec.whatwg.org/multipage/semantics.html#charset>) : "The element containing the character encoding declaration must be serialized completely within the first 1024 bytes of the document."

Ce que Nodefony en fait :

- **Document complet et valide** : `<!DOCTYPE html>`, `<html lang dir>`, `<meta charset="utf-8">` en tête, un seul `<title>`. `nodefony/src/templates/defaultLayout.ts#DEFAULT_HTML_LAYOUT`.
- **`lang` et `dir`** : ceux de la langue retenue (voir [Langue](#langue)).
- **`<title>` = sujet** : le composeur le fournit au layout (`subject`). La norme n'impose pas l'égalité ; c'est le filtre SpamAssassin `HTML_TITLE_SUBJ_DIFF` qui la sanctionne.
- **Styles en ligne** : la feuille est recopiée en attributs `style` au rendu (les clients ignorent ou coupent `<style>`). `nodefony/src/templates/TemplateComposer.ts#TemplateComposer.compose` (appelle `nodefony/src/templates/inlineStyles.ts#inlineStyles`).
- **Échappement** de tout ce qu'un gabarit interpole dans le HTML : `nodefony/src/html/escapeHtml.ts`.
- **Contrôle des clients** : `nodefony notification:check` signale ce qu'un client ne rend pas. `nodefony/src/templates/checkEmail.ts#checkEmail`.

À la charge de l'application : si elle remplace le layout (`nodefony/notifications/_layout.html.eta`), garder DOCTYPE, `lang`, `dir`, `<title>`.

---

## Thème sombre

**CSS Color Adjustment Module Level 1** — <https://drafts.csswg.org/css-color-adjust-1/#color-scheme-page>
**Media Queries Level 5** — <https://drafts.csswg.org/mediaqueries-5/#prefers-color-scheme>

> CSS Color Adjustment 1, « Opting Into a Preferred Color Scheme » : "Authors should generally set the page color scheme, rather than using the 'color-scheme' property, so that the 'prefers-color-scheme' media feature is consistent with the elements on the page."

> Idem, exemple : `<meta name=color-scheme content="light dark">` — "(Or, in languages that don't have a way to set the page color scheme directly, a ':root { color-scheme: light dark;} rule.)"

> Media Queries 5, `prefers-color-scheme` : "The 'prefers-color-scheme' media feature reflects the user's desire that the page use a light or dark color scheme." — "the most future-friendly way to use this media feature is by negation such as (prefers-color-scheme: dark) and (not (prefers-color-scheme: dark))"

Ce que Nodefony en fait :

- **Déclaration des deux thèmes** : `<meta name="color-scheme" content="light dark">` ET `:root { color-scheme: light dark; }`. `nodefony/src/templates/defaultLayout.ts#DEFAULT_HTML_LAYOUT`, `nodefony/src/templates/defaultLayout.ts#LAYOUT_STYLESHEET`.
- **Surcouche sombre** : `@media (prefers-color-scheme: dark)` en `!important`, pour l'emporter sur les styles recopiés en ligne ; conservée par le recopieur. `nodefony/src/templates/inlineStyles.ts#inlineStyles`.
- **Contraste ≥ 4,5:1** dans les deux thèmes (paires déclarées) : `nodefony/src/templates/defaultLayout.ts#LAYOUT_CONTRAST_PAIRS`, testé par `tests/templateLayout.test.ts`.
- Gmail, Yahoo et Outlook classique ignorent `prefers-color-scheme` : l'affichage clair y reste lisible ; `notification:check` le dit.

À la charge de l'application : tester les images (un logo noir disparaît sur fond sombre) — fond transparent ou version claire/sombre.

---

## Authentification

**RFC 7208 (SPF)** — <https://www.rfc-editor.org/rfc/rfc7208#section-2.6>
**RFC 6376 (DKIM)** — <https://www.rfc-editor.org/rfc/rfc6376#section-5.4.1>
**RFC 9989 (DMARC, remplace RFC 7489)** — <https://www.rfc-editor.org/rfc/rfc9989#section-4.4>

> RFC 7208 §2.6.3 : "A "pass" result is an explicit statement that the client is authorized to inject mail with the given identity."

> RFC 7208 §3.3 : "If a published record contains multiple character-strings, then the record MUST be treated as if those strings are concatenated together without adding spaces."

> RFC 6376 §5.4.1 : "Common examples of fields [...] are: From (REQUIRED; see Section 5.4) · Reply-To · Subject · Date · To, Cc · [...] · In-Reply-To, References · List-Id, List-Help, List-Unsubscribe, List-Subscribe, List-Post, List-Owner, List-Archive" (liste à puces, abrégée)

> RFC 9989 §4.4 : "DMARC validates the authorized use of the Author Domain by requiring either that it have the same Organizational Domain as an Authenticated Identifier (a condition known as "relaxed alignment") or that it be identical to the Authenticated Identifier (a condition known as "strict alignment")."

> RFC 9989 §4.4.1 : "Only a DKIM-Authenticated Identifier that has Identifier Alignment with the Author Domain is enough to validate the authorized use of the Author Domain. A single email can contain multiple DKIM signatures, and it is considered to produce a DMARC "pass" result if any DKIM-Authenticated Identifier aligns with the Author Domain."

> RFC 9989 §4.4.2 : "DMARC relies solely on SPF validation of the MAIL FROM identity."

Ce que Nodefony en fait :

- **Signature DKIM par l'application, si elle est configurée** : `notification.mail.dkim` (`domain`, `selector`, `privateKey`). `rsa-sha256` ; en-têtes signés fixés par le module. `nodefony/src/channels/MailChannel.ts#nodemailerTransport`, `nodefony/src/channels/MailChannel.ts#DKIM_SIGNED_HEADERS` (la liste de RFC 6376 §5.4.1, plus les en-têtes MIME et `List-Unsubscribe-Post`).
- **Clé contrôlée au démarrage** : un signataire qui échoue enverrait le message NON signé sans le dire ; le module journalise une ERROR et n'interrompt jamais le boot. `nodefony/src/channels/MailChannel.ts#readDkimSigning`.
- **SPF, DMARC, lecture de `Authentication-Results`** : le module ne publie rien, n'interroge aucun DNS, ne lit aucun message reçu. Voir [Écarts](#écarts-constatés).

À la charge de l'application (rien de tout cela n'est automatisable depuis l'émetteur) :

1. **SPF** : un TXT `v=spf1 …` sur le domaine du `MAIL FROM`, qui autorise le relais SMTP. Dans l'original reçu, lire `spf=pass`.
2. **DKIM** : publier la clé publique (voir [Clé DKIM](#clé-dkim)). Lire `dkim=pass header.d=… header.s=…`.
3. **DMARC** : un TXT `_dmarc.<domaine>` (`v=DMARC1; p=none; rua=mailto:…` pour observer d'abord). **L'alignement décide** : `d=` de la signature, ou domaine du `MAIL FROM`, doit être le domaine (ou un sous-domaine, en alignement relâché) du `From:` affiché. Un relais grand public qui impose son propre expéditeur casse l'alignement.
4. **Vérifier sur un vrai destinataire**, dans l'ORIGINAL reçu (Gmail : « Afficher l'original ») — jamais d'après la seule configuration.

---

## Clé DKIM

**RFC 8301** — <https://www.rfc-editor.org/rfc/rfc8301#section-3>
**RFC 6376 §3.6.2.2** — <https://www.rfc-editor.org/rfc/rfc6376#section-3.6.2.2>
**RFC 1035 §3.3** (longueur d'une chaîne TXT) — <https://www.rfc-editor.org/rfc/rfc1035#section-3.3>

> RFC 8301 §3.1 : "Signers MUST sign using rsa-sha256. [...] rsa-sha1 MUST NOT be used for signing or verifying."

> RFC 8301 §3.2 : "Signers MUST use RSA keys of at least 1024 bits for all keys. Signers SHOULD use RSA keys of at least 2048 bits. [...] Verifiers MUST NOT consider signatures using RSA keys of less than 1024 bits as valid signatures."

> RFC 6376 §3.6.2.2 : "Strings in a TXT RR MUST be concatenated together before use with no intervening whitespace. TXT RRs MUST be unique for a particular selector name; that is, if there are multiple records in an RRset, the results are undefined."

> RFC 1035 §3.3 : "<character-string> is a single length octet followed by that number of characters. <character-string> is treated as binary information, and can be up to 256 characters in length (including the length octet)."

Ce que Nodefony en fait :

- **`rsa-sha256` épinglé**, jamais `rsa-sha1`. `nodefony/src/channels/MailChannel.ts#nodemailerTransport` (`hashAlgo: "sha256"`).
- **RSA, ≥ 1024 bits sinon refus ; < 2048 bits : WARNING** (le canal part non signé si la clé est refusée). Ed25519 refusé : `nodemailer` ne signe qu'en RSA. `nodefony/src/channels/MailChannel.ts#readDkimSigning`, `nodefony/src/channels/MailChannel.ts#DKIM_MIN_BITS`, `nodefony/src/channels/MailChannel.ts#DKIM_RECOMMENDED_BITS`.
- **PEM sur une ligne** (variable d'environnement) : `\n` littéraux acceptés ; le journal ne recopie jamais la clé. Même fonction.

À la charge de l'application :

- Générer une clé de **2048 bits** : `openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:2048`.
- **Publier le TXT** `<sélecteur>._domainkey` : `v=DKIM1; k=rsa; p=<clé publique base64>`. Une clé de 2048 bits fait environ 410 caractères : **découper en chaînes de 255 caractères au plus**, séparées par une espace, entre guillemets ; le destinataire les recolle.
- Écrire le **nom court** (sans le domaine) si la console l'ajoute seule.
- **Vérifier sur un résolveur public** (`dig +short TXT <sélecteur>._domainkey.<domaine> @8.8.8.8`) ; pas sur celui du poste, qui garde l'ancienne réponse.

---

## Désinscription

**RFC 8058** — <https://www.rfc-editor.org/rfc/rfc8058#section-3.1>
**RFC 2369** — <https://www.rfc-editor.org/rfc/rfc2369#section-2>

> RFC 8058 §3.1 : "A mail sender that wishes to enable one-click unsubscriptions places one List-Unsubscribe header field and one List-Unsubscribe-Post header field in the message. The List-Unsubscribe header field MUST contain one HTTPS URI. It MAY contain other non-HTTP/S URIs such as MAILTO:. The List-Unsubscribe-Post header MUST contain the single key/value pair "List-Unsubscribe=One-Click". As described below, the message MUST have a valid DomainKeys Identified Mail (DKIM) signature that covers at least the List-Unsubscribe and List-Unsubscribe-Post headers."

> RFC 8058 §3.1 : "The URI in the List-Unsubscribe header MUST contain enough information to identify the mail recipient and the list from which the recipient is to be removed, so that the unsubscription process can complete automatically."

> RFC 8058 §3.1 : "The POST request MUST NOT include cookies, HTTP authorization, or any other context information."

> RFC 8058 §3.1 : "The URI SHOULD include an opaque identifier or another hard-to-forge component in addition to, or instead of, the plaintext names of the list and the subscriber. The server handling the unsubscription SHOULD verify that the opaque or hard-to-forge component is valid."

> RFC 8058 §3.1 : "The mail sender MUST NOT return an HTTPS redirect, since redirected POST actions have historically not worked reliably, and many browsers have turned redirected HTTP POSTs into GETs."

> RFC 8058 §3.2 : "The POST content SHOULD be sent as 'multipart/form-data' [RFC7578] or MAY be sent as 'application/x-www-form-urlencoded'."

> RFC 8058 §4 : "The List-Unsubscribe and List-Unsubscribe-Post headers MUST be covered by the signature and included in the "h=" tag of a valid DKIM-Signature header field." — "If the message does not have the required DKIM signature, the mail receiver SHOULD NOT offer a one-click unsubscribe for that message."

> RFC 2369 §2 : "The contents of the list header fields mostly consist of angle-bracket ('<', '>') enclosed URLs, with internal whitespace being ignored. MTAs MUST NOT insert whitespace within the brackets [...] A list of multiple, alternate, URLs MAY be specified by a comma-separated list of angle-bracket enclosed URLs. The URLs have order of preference from left to right."

> RFC 2369 §3 : "There MUST be no more than one of each field present in any given message."

Ce que Nodefony en fait :

- **Les deux en-têtes** : `List-Unsubscribe: <https://…>` (HTTPS d'abord, `mailto:` facultatif ensuite, un seul champ) et `List-Unsubscribe-Post: List-Unsubscribe=One-Click`, posés sur tout courriel promotionnel. `nodefony/src/channels/MailChannel.ts#unsubscribeHeaders`, `nodefony/src/channels/MailChannel.ts#LIST_UNSUBSCRIBE_POST`, branchés par `nodefony/src/channels/MailChannel.ts#toEnvelope`.
- **Lien utilisable tel quel** : HTTPS, sans blanc, chevron, virgule ni guillemet (ce qui fermerait le `<…>` ou ouvrirait une seconde adresse) — revérifié à chaque essai, car relu de la base. `nodefony/src/channels/MailChannel.ts#UNSUBSCRIBE_URL`, `nodefony/src/channels/MailChannel.ts#MailChannel.deliver`.
- **Jeton opaque** qui identifie destinataire, sujet, canal et message, chiffré et authentifié par `unsubscribe.secret` ; l'URL est refusée si le secret, `publicUrl` en `https://` ou la base manquent (`NOTIFICATION_UNSUBSCRIBE_UNAVAILABLE`). `nodefony/src/unsubscribe/UnsubscribeLinks.ts#UnsubscribeLinks.url`.
- **POST en un clic** : le jeton autorise, jamais le corps ; un corps vide, `List-Unsubscribe=One-Click` ou d'un type non décodé est un clic ; `scope=topic|all` vient du formulaire de la page. Le `GET` n'écrit rien (les analyseurs de liens ouvrent tout seuls les liens d'un courriel) : il affiche une page de confirmation. `nodefony/src/unsubscribe/unsubscribeEndpoint.ts#handleUnsubscribe`, `nodefony/src/unsubscribe/unsubscribeEndpoint.ts#readUnsubscribeRequest`.
- **Pas de redirection** : statuts 200, 400, 404, 503 (`Retry-After` sur 503) ; réponse `Cache-Control: no-store`, `Referrer-Policy: no-referrer`, `X-Robots-Tag: noindex`. `nodefony/src/unsubscribe/unsubscribeEndpoint.ts#UNSUBSCRIBE_STATUS`, `nodefony/controller/UnsubscribeController.ts#UnsubscribeController.unsubscribe`, `nodefony/controller/UnsubscribeController.ts#PAGE_HEADERS`.
- **Route exemptée de CSRF** (le POST d'un client de messagerie n'a ni session ni jeton CSRF) : le jeton du lien tient lieu d'autorisation. Même méthode (`@CsrfExempt`).
- **Signature qui couvre les deux en-têtes** : `h=` fixé par le module quand l'application signe elle-même. `nodefony/src/channels/MailChannel.ts#DKIM_SIGNED_HEADERS`.

À la charge de l'application :

- **Lire le `h=` de la signature DKIM du relais** dans un message reçu : beaucoup de relais ne signent que `List-Unsubscribe`, sans `-Post`. S'il manque l'un des deux, activer la signature de l'application (`notification.mail.dkim`), avec un domaine aligné sur le `From:`.
- Tenir la liste de refus (le module la garde ; la preuve du consentement reste au registre d'inscription de l'application).
- Un clic honoré dans les deux jours (délai qu'attendent les grands récepteurs).

---

## Joker DNS

**RFC 4592** — <https://www.rfc-editor.org/rfc/rfc4592#section-2.2>

> §2.2 (citant RFC 1034 §4.3.3) : "Wildcard RRs do not apply: [...] When the query name or a name between the wildcard domain and the query name is know[n] to exist."

> §2.2.1 : "The following responses would not be synthesized from any of the wildcards in the zone: QNAME=host1.example., QTYPE=MX, QCLASS=IN because host1.example. exists"

Ce que Nodefony en fait : rien — pur DNS, à la charge de l'application.

Ce que la règle donne en pratique :

- **Un nom qui a son propre enregistrement l'emporte sur le joker** : le TXT `<sélecteur>._domainkey` publié masque `*.<domaine>` ; tant qu'il n'existe pas (ou que la zone n'est pas activée), la requête reçoit la réponse du joker — souvent un `CNAME` ou un `A`, jamais le TXT attendu.
- **Un enregistrement vide en dessous compte aussi** : un nom intermédiaire qui existe (même sans données) interdit la synthèse pour tout ce qui est plus bas.
- **Diagnostic** : une réponse `CNAME` à la place du TXT dit que la zone servie n'a pas changé (version non activée, nom mal saisi, domaine ajouté deux fois par la console).

---

## Webhook entrant

Canal `chat` : un `POST` JSON vers l'adresse qu'une messagerie d'équipe délivre. Aucune norme ne fixe le CORPS — chaque messagerie a le sien (Slack, Mattermost, Rocket.Chat et Google Chat lisent `{ "text": … }`, Discord `content`, un flux Teams sa carte) : le module envoie `body` tel quel, sinon `{ text }`.

**RFC 8259 (JSON)** — <https://www.rfc-editor.org/rfc/rfc8259#section-8.1>

> §8.1 : "JSON text exchanged between systems that are not part of a closed ecosystem MUST be encoded using UTF-8 [RFC3629]."

> §11 : "Note: No "charset" parameter is defined for this registration. Adding one really has no effect on compliant recipients."

**RFC 9110 (HTTP)** — <https://www.rfc-editor.org/rfc/rfc9110#section-15.4>

> §15.4 : "The 3xx (Redirection) class of status code indicates that further action needs to be taken by the user agent in order to fulfill the request."

**RFC 6585** — <https://www.rfc-editor.org/rfc/rfc6585#section-4>

> §4 (429) : "The response representations SHOULD include details explaining the condition, and MAY include a Retry-After header indicating how long to wait before making a new request."

Ce que Nodefony en fait :

- **UTF-8** : `JSON.stringify` puis `content-type: application/json; charset=utf-8` — le paramètre est sans effet pour un récepteur conforme, et certaines messageries le demandent dans leur documentation. `nodefony/src/channels/ChatChannel.ts#ChatChannel`.
- **Aucune redirection suivie** (`maxRedirects: 0`) : la « suite » d'une redirection pourrait viser une adresse interne ; un 3xx est un échec définitif.
- **429 et 5xx réessayés, sans lire `Retry-After`** (un MAY) : la file applique son délai croissant.
- **Toute sortie passe par `fetchPublic`** (`@nodefony/security`) : IP vérifiée PUIS épinglée, réseau privé refusé sauf `allowPrivate` sur l'adresse de configuration, délai total, réponse bornée à 1 Kio — ADR-0031 N6, scénario S-notif-19.

À la charge de l'application : le corps attendu par SA messagerie, et le secret de l'adresse.

---

## Notification poussée

Canal `webPush` : un `POST` chiffré vers l'adresse que le navigateur a rendue à l'abonnement.

**RFC 8030 (Web Push)** — <https://www.rfc-editor.org/rfc/rfc8030#section-5>

> §5 : "A 201 (Created) response indicates that the push message was accepted. A URI for the push message resource that was created in response to the request MUST be returned in the Location header field. This does not indicate that the message was delivered to the user agent."

> §5.2 : "An application server MUST include the TTL (Time-To-Live) header field in its request for push message delivery."

> §5.4 : "For use with this protocol, the Topic header field MUST be restricted to no more than 32 characters from the URL and a filename-safe Base 64 alphabet [RFC4648]."

> §7.3 : "A push service MUST return a 404 (Not Found) status code if an application server attempts to send a push message to an expired push message subscription."

**RFC 8291 (chiffrement)** — <https://www.rfc-editor.org/rfc/rfc8291#section-4>

> §4 : "An application server MUST encrypt a push message with a single record."

> §4 : "A push service is not required to support more than 4096 octets of payload body (see Section 7.2 of [RFC8030]). Absent header (86 octets), padding (minimum 1 octet), and expansion for AEAD_AES_128_GCM (16 octets), this equates to, at most, 3993 octets of plaintext."

**RFC 8292 (VAPID)** — <https://www.rfc-editor.org/rfc/rfc8292#section-2>

> §2 : "An "exp" claim MUST NOT be more than 24 hours from the time of the request."

> §2.1 : "If the application server wishes to provide contact details, it MAY include a "sub" (Subject) claim in the JWT. The "sub" claim SHOULD include a contact URI for the application server as either a "mailto:" (email) [RFC6068] or an "https:" [RFC2818] URI."

> §4.2 : "A push service MUST reject a message sent to a restricted push message subscription if that message includes no "vapid" authentication or invalid "vapid" authentication. A 401 (Unauthorized) status code might be used if the authentication is absent; a 403 (Forbidden) status code might be used if authentication is invalid."

Ce que Nodefony en fait :

- **201 = accepté, jamais « affiché »** : tout 2xx vaut `sent` ; l'affichage se prouve dans le navigateur. `nodefony/src/channels/WebPushChannel.ts#WebPushChannel`.
- **`TTL` toujours posé** : celui du message, sinon un jour ; borné à 2³¹−1 au dépôt. `nodefony/src/channels/WebPushChannel.ts#WEB_PUSH_DEFAULT_TTL`, `nodefony/src/channels/WebPushChannel.ts#checkWebPushMessage`.
- **`Topic` et `Urgency` contrôlés AU DÉPÔT** (32 caractères base64url ; `very-low`, `low`, `normal`, `high`) : le 400 du service n'arrive jamais. `nodefony/src/channels/WebPushChannel.ts#checkWebPushMessage`.
- **404 → `failed` et abonnement signalé dès le premier ; 410, hors norme, se CONFIRME** : `retry` au premier, signalé au second consécutif ou au dernier essai. `nodefony/src/channels/WebPushChannel.ts#WebPushChannel`.
- **Un seul enregistrement de 4 096 octets, 3 993 de clair au plus**, refusé au dépôt au-delà (`NOTIFICATION_INVALID_DATA`) ; paire ECDH et sel neufs à chaque message. `nodefony/src/channels/webPushCrypto.ts#encryptWebPushPayload`, `nodefony/src/channels/webPushCrypto.ts#WEB_PUSH_MAX_PLAINTEXT_BYTES`.
- **Jeton ES256, `exp` à 12 h**, refait une heure avant, un par origine de service (`aud`) ; `sub` = `webPush.subject`, sinon `publicUrl` en https, sinon absent avec un WARNING. `nodefony/src/channels/webPushCrypto.ts#VapidAuthorizer`, `nodefony/config/config.ts#webPushSchema`.
- **401 et 403 → `failed`, sans réessai** : la clé ne correspond plus à celle de l'abonnement.
- **Toute sortie passe par `fetchPublic`**, aucune redirection suivie, réponse bornée à 1 Kio — ADR-0031 N6.

À la charge de l'application : garder la clé VAPID (la changer désabonne tout le monde), ranger et retirer les abonnements, obtenir la permission sur un geste de l'utilisateur.

---

## SMS et poussée mobile

Canaux `sms` et `mobilePush` : le module garde le message, un fournisseur d'un autre paquet le
remet. Ni le SMS ni la poussée mobile n'ont de norme ouverte d'ENVOI : les bornes viennent du
format du numéro et de la documentation des deux services de poussée.

**UIT-T E.164** — <https://www.itu.int/rec/T-REC-E.164> (texte de la recommandation non recopié
ici : il ne se télécharge que par l'interface de l'UIT). La règle appliquée en est la forme
internationale reprise partout : `+`, indicatif du pays, numéro national, **15 chiffres au plus**,
premier chiffre jamais `0`.

**Apple — APNs** — <https://developer.apple.com/documentation/usernotifications/sending-notification-requests-to-apns>

> "Put the JSON payload with the notification’s content into the body of your request. You must not use a compressed JSON payload, and it’s limited to a maximum size of 4 KB (4096 bytes)."

**Firebase — FCM** — <https://firebase.google.com/docs/cloud-messaging/customize-messages/set-message-type>

> "Maximum payload for both message types is 4096 bytes, except when sending messages from the Firebase console, which enforces a 1000 character limit."

<https://firebase.google.com/docs/cloud-messaging/customize-messages/setting-message-lifespan>

> "The value must be a duration from 0 to 2,419,200 seconds (28 days), and it corresponds to the maximum period of time that FCM stores and attempts to deliver the message."

Ce que Nodefony en fait :

- **Numéro E.164 au dépôt et à la remise** : `^\+[1-9][0-9]{1,14}# Normes des messages sortants — ce qu'elles imposent, ce que Nodefony en fait

Chaque piège de `pieges.md` renvoie ici : la phrase de la norme, recopiée telle quelle, puis la règle que `@nodefony/notification` en applique — ou ce que l'application doit faire elle-même. Les ancres `fichier.ts#Symbole` sont relatives au paquet `@nodefony/notification` (cœur : `nodefony`). « Délégué à `nodemailer` » : le module ne l'écrit pas, il règle le transport pour que ce soit tenu.

Sommaire : [Format](#format) · [Transport](#transport) · [MIME](#mime) · [Images](#images) · [Pièces jointes](#pièces-jointes) · [Sujet accentué](#sujet-accentué) · [Langue](#langue) · [HTML](#html) · [Thème sombre](#thème-sombre) · [Authentification](#authentification) · [Clé DKIM](#clé-dkim) · [Désinscription](#désinscription) · [Joker DNS](#joker-dns) · [Webhook entrant](#webhook-entrant) · [Notification poussée](#notification-poussée) · [SMS et poussée mobile](#sms-et-poussée-mobile) · [Ce que le module ne vérifie pas](#ce-que-le-module-ne-vérifie-pas)

---

## Format

**RFC 5322** — <https://www.rfc-editor.org/rfc/rfc5322#section-2.1.1>

> §2.1.1 : "Each line of characters MUST be no more than 998 characters, and SHOULD be no more than 78 characters, excluding the CRLF."

> §3.6.4 : "The message identifier (msg-id) itself MUST be a globally unique identifier for a message. The generator of the message identifier MUST guarantee that the msg-id is unique."

Ce que Nodefony en fait :

- **Lignes ≤ 78, CRLF** : délégué à `nodemailer` (repli en quoted-printable). Le module le prouve sur un message rendu : `tests/templateLayout.test.ts` (« CRLF seul, et aucune ligne au-delà de 78 caractères »).
- **Aucune fin de ligne dans un en-tête** : un `\r` ou `\n` dans `subject`, `from`, `to`, `cc`, `bcc`, `replyTo` est refusé (`NOTIFICATION_MAIL_HEADER_INJECTION`) — `nodemailer` la remplacerait par une espace sans rien dire. `nodefony/src/channels/MailChannel.ts#assertHeader`, appelée par `nodefony/src/channels/MailChannel.ts#checkMailMessage` au dépôt ET à chaque essai.
- **`Message-ID` stable** : dérivé de l'identifiant du message, donc le même à chaque réessai, sur le domaine de l'expéditeur. `nodefony/src/channels/MailChannel.ts#mailMessageId`.
- **`From` avec un domaine** : `adresse@domaine` exigé. `nodefony/src/channels/MailChannel.ts#checkMailMessage`.

À la charge de l'application : un `From` dont elle a le droit d'user (voir [Authentification](#authentification)).

---

## Transport

**RFC 5321 (SMTP)** — <https://www.rfc-editor.org/rfc/rfc5321#section-4.2.1>

> §4.2.1 : "4yz Transient Negative Completion reply — The command was not accepted, and the requested action did not occur. However, the error condition is temporary, and the action may be requested again. [...] the SMTP client SHOULD try again."

> §4.2.1 : "5yz Permanent Negative Completion reply — The command was not accepted and the requested action did not occur. The SMTP client SHOULD NOT repeat the exact request (in the same sequence)."

> §4.5.3.1.3 : "The maximum total length of a reverse-path or forward-path is 256 octets (including the punctuation and element separators)."

**RFC 3207 (STARTTLS)** — <https://www.rfc-editor.org/rfc/rfc3207#section-6>

> §6 : "A man-in-the-middle attack can be launched by deleting the "250 STARTTLS" response from the server. This would cause the client not to try to start a TLS session. [...] In order to defend against such attacks both clients and servers MUST be able to be configured to require successful TLS negotiation of an appropriate cipher suite for selected hosts before messages can be successfully transferred. The additional option of using TLS when possible SHOULD also be provided."

**RFC 1870 (SIZE)** — <https://www.rfc-editor.org/rfc/rfc1870#section-6.1>

> §6.1 : "(2) If the indicated size is larger than the server's fixed maximum message size, the server responds with code "552 message size exceeds fixed maximium message size"."

Ce que Nodefony en fait :

- **4xx = réessayer, 5xx = abandonner** : `nodemailer` marque l'erreur `permanent` selon le code ; `permanent: true` → `failed` (jamais réessayé), `permanent: false` → `retry`. Sans réponse du serveur (réseau), seuls `ECONNECTION`, `ETIMEDOUT`, `EDNS`, `ESOCKET` se réessaient ; identifiants, TLS, configuration : `failed`. `nodefony/src/channels/MailChannel.ts#classifyMailError`, `nodefony/src/channels/MailChannel.ts#TRANSIENT_CODES`, appelés par `nodefony/src/channels/MailChannel.ts#MailChannel.deliver`.
- **Identifiants ⇒ chiffrement imposé** : une URL `smtp://user:pass@hôte` reçoit `requireTLS=true`, faute de quoi un tiers qui retire `250 STARTTLS` obtient `AUTH` en clair (RFC 3207 §6). Seul un `requireTLS=false` ÉCRIT y renonce, et le démarrage l'avertit ; de même pour `tls.rejectUnauthorized=false`. `nodefony/src/channels/MailChannel.ts#readMailConnection`.
- **Options de requête qui affaibliraient le transport** (`debug`, `logger`, `sendmail`, `disableFileAccess`…) : retirées de l'URL. Même fonction.
- **Taille** : pas de lecture de l'extension `SIZE` ; le plafond est celui des pièces (`notification.attachments.maxTotalBytes`, 13 Mio par défaut, sous les 20 Mio encodés qu'Outlook accepte). Un `552` du serveur est un `permanent` → `failed`. Voir [Écarts](#écarts-constatés).
- **Destinataire de désinscription ≤ longueur de sa colonne** (RFC 5321 §4.5.3.1.3) : refus `NOTIFICATION_PROMOTIONAL_RECIPIENT`. `nodefony/src/unsubscribe/UnsubscribeLinks.ts#UnsubscribeLinks.url`.

À la charge de l'application : choisir `smtps://` (TLS d'emblée, port 465) ou `smtp://` avec STARTTLS (587) ; ne jamais descendre sur `requireTLS=false` hors d'un relais interne.

---

## MIME

**RFC 2045, RFC 2046** — <https://www.rfc-editor.org/rfc/rfc2046#section-5.1.4>

> RFC 2046 §5.1.4 : "As with "multipart/mixed", the order of body parts is significant. In this case, the alternatives appear in an order of increasing faithfulness to the original content. In general, the best choice is the LAST part of a type supported by the recipient system's local environment."

> RFC 2045 §6.7 : "Encoded lines must not be longer than 76 characters, not counting the trailing CRLF."

> RFC 2045 §6.8 : "The encoded output stream must be represented in lines of no more than 76 characters each."

Ce que Nodefony en fait :

- **Texte AVANT le HTML** : `nodemailer` range `text` puis `html` dans un `multipart/alternative` ; le HTML, dernière partie, est la préférée. `nodefony/src/channels/MailChannel.ts#nodemailerTransport` lui passe les deux champs. Preuve : `tests/templateLayout.test.ts` (« multipart/alternative, le texte AVANT le HTML »).
- **Un HTML voyage avec son texte** : un gabarit qui a `<langue>.html.eta` sans `<langue>.text.eta` est refusé (`NOTIFICATION_TEMPLATE_INVALID`). `nodefony/src/templates/TemplateComposer.ts#TemplateComposer.#read`.
- **Encodage de transfert** (quoted-printable, base64, lignes ≤ 76) : délégué à `nodemailer`.

À la charge de l'application : fournir un `text` quand elle envoie un `html` à la main (`send`), plutôt que le HTML seul.

---

## Images

**RFC 2387 (`multipart/related`)** — <https://www.rfc-editor.org/rfc/rfc2387#section-3>
**RFC 2392 (`cid:`)** — <https://www.rfc-editor.org/rfc/rfc2392#section-2>

> RFC 2387 §1 : "The Multipart/Related content-type provides a common mechanism for representing objects that are aggregates of related MIME body parts."

> RFC 2387 §3.2 : "The start parameter, if given, is the content-ID of the compound object's "root". If not present the "root" is the first body part in the Multipart/Related entity."

> RFC 2392 §2 : "Both message-id and content-id are required to be globally unique. That is, no two different messages will ever have the same Message-ID addr-spec; no different body parts will ever have the same Content-ID addr-spec."

> RFC 2392 §2 (note) : "any such character (including "/", which is reserved within the "mid" scheme) must be hex-encoded using the %hh escape mechanism in [URL]."

Ce que Nodefony en fait :

- **Une pièce liée = une pièce avec `cid`** : le `cid` est transmis tel quel, `nodemailer` bâtit le `multipart/related` et pose `Content-ID: <cid>`. `nodefony/src/channels/MailChannel.ts#toNodemailerAttachment` ; preuve : `tests/mailpit.test.ts` (« partie LIÉE au HTML »).
- **`cid` valide** : ASCII visible, sans espace ni chevron, 255 au plus. `nodefony/src/channels/mailAttachments.ts#CONTENT_ID`, contrôlé par `nodefony/src/channels/mailAttachments.ts#checkHead`.
- **Référence `cid:` insensible à la casse, identifiant encodé en URL** : relue ainsi pour compter les citations. `nodefony/src/channels/mailAttachments.ts#CID_REFERENCE`.
- **Une image citée deux fois** : AVERTISSEMENT (Apple Mail perd les dimensions) ; remède : une partie par image, `cid` distincts. `nodefony/src/channels/mailAttachments.ts#findRepeatedInlineReferences`, appelée par `nodefony/src/channels/MailChannel.ts#MailChannel.validate`.

À la charge de l'application : unicité globale du `cid` (un UUID ou un nom suffixé du domaine) ; héberger plutôt que lier les images lourdes.

---

## Pièces jointes

**RFC 2183** — <https://www.rfc-editor.org/rfc/rfc2183#section-2>
**RFC 2231** — <https://www.rfc-editor.org/rfc/rfc2231#section-4>
**RFC 4648** — <https://www.rfc-editor.org/rfc/rfc4648#section-4>

> RFC 2183 §2.1 : "A bodypart should be marked `inline' if it is intended to be displayed automatically upon display of the message."

> RFC 2183 §2.2 : "Bodyparts can be designated `attachment' to indicate that they are separate from the main body of the mail message, and that their display should not be automatic, but contingent upon some further action of the user."

> RFC 2183 §2 : "The receiving MUA SHOULD NOT respect any directory path information that may seem to be present in the filename parameter. The filename should be treated as a terminal component only."

> RFC 2183 §2 : "Parameter values longer than 78 characters, or which contain non-ASCII characters, MUST be encoded as specified in [RFC 2184]."

> RFC 2231 §4 : "Specifically, an asterisk at the end of a parameter name acts as an indicator that character set and language information may appear at the beginning of the parameter value. A single quote is used to separate the character set, language, and actual value information in the parameter value string, and an percent sign is used to flag octets encoded in hexadecimal."

> RFC 4648 §3.2 : "Implementations MUST include appropriate pad characters at the end of encoded data unless the specification referring to this document explicitly states otherwise."

Ce que Nodefony en fait :

- **Nom = nom terminal** : caractère de contrôle, `/` ou `\` refusés ; 255 octets UTF-8 au plus ; fin de ligne refusée (`NOTIFICATION_MAIL_HEADER_INJECTION`). `nodefony/src/channels/mailAttachments.ts#checkHead`, `nodefony/src/channels/mailAttachments.ts#FILENAME_FORBIDDEN`.
- **Nom accentué** (`filename*=UTF-8''…`, mot MIME) et **base64** des octets : délégués à `nodemailer`, qui reçoit des octets (`Buffer`), jamais un chemin ni une URL (`disableFileAccess`, `disableUrlAccess` posés au niveau transport). `nodefony/src/channels/MailChannel.ts#toNodemailerAttachment`, `nodefony/src/channels/MailChannel.ts#nodemailerTransport`.
- **Contenu fourni en base64** par l'appelant : alphabet standard, rembourrage compris. `nodefony/src/channels/mailAttachments.ts#BASE64`.
- **Plafonds** : octets en ligne, total, nombre de pièces (`notification.attachments.*`), contrôlés avant le transport — une pièce absente n'ouvre pas de session SMTP. `nodefony/src/channels/mailAttachments.ts#checkAttachments`, `nodefony/src/channels/mailAttachments.ts#resolveAttachments`.

À la charge de l'application : le type MIME juste de chaque pièce ; ne jamais passer un nom venu d'un utilisateur sans l'avoir regardé.

---

## Sujet accentué

**RFC 2047** — <https://www.rfc-editor.org/rfc/rfc2047#section-2>

> §2 : "An 'encoded-word' may not be more than 75 characters long, including 'charset', 'encoding', 'encoded-text', and delimiters. If it is desirable to encode more text than will fit in an 'encoded-word' of 75 characters, multiple 'encoded-word's (separated by CRLF SPACE) may be used."

> §2 : "each line of a header field that contains one or more 'encoded-word's is limited to 76 characters."

> §5 : "An 'encoded-word' may replace a 'text' token (as defined by RFC 822) in any Subject or Comments header field [...]"

Ce que Nodefony en fait :

- **Mot encodé** : écrit par `nodemailer` ; le module passe le sujet en clair UTF-8. `nodefony/src/channels/MailChannel.ts#toEnvelope`.
- **Sujet d'un gabarit** : une ligne non vide, sinon refus (`NOTIFICATION_TEMPLATE_INVALID`). `nodefony/src/templates/TemplateComposer.ts#TemplateComposer.compose`.

À la charge de l'application : aucune, sinon un sujet court (les clients tronquent autour de 60 caractères).

---

## Langue

**RFC 4647 §3.4 (lookup)** — <https://www.rfc-editor.org/rfc/rfc4647#section-3.4>
**BCP 47 (RFC 5646)** — <https://www.rfc-editor.org/info/bcp47>

> RFC 4647 §3.4 : "Lookup is used to select the single language tag that best matches the language priority list for a given request. When performing lookup, each language range in the language priority list is considered in turn, according to priority. [...] The first matching tag found, according to the user's priority, is considered the closest match and is the item returned."

> RFC 4647 §3.4 : "In the lookup scheme, the language range is progressively truncated from the end until a matching language tag is located."

> RFC 4647 §3.4.1 : "Each application, protocol, or specification that uses lookup MUST define the defaulting behavior when no tag matches the language priority list."

Ce que Nodefony en fait :

- **Langue la plus proche** : `de-CH` retombe sur `de`, jamais sur `de-CH-1996` ; la liste de langues du destinataire est parcourue dans l'ordre. `nodefony/src/runtime/locale.ts#createLocaleLookup` (cœur `nodefony`), appelée par `nodefony/src/templates/TemplateComposer.ts#TemplateComposer.#read`.
- **Défaut défini** : la langue de l'application (`defaultLocale`) ; ni elle ni la demandée : `NOTIFICATION_TEMPLATE_NOT_FOUND`, qui liste les langues disponibles.
- **Nom de fichier** `<langue>.<subject|text|html>.eta`, la langue étant une balise BCP 47 canonique ; autrement `NOTIFICATION_TEMPLATE_INVALID`. Même méthode `#read`.
- **Sens d'écriture** (`ltr`/`rtl`) déduit de la langue retenue. `nodefony/src/templates/TemplateComposer.ts#textDirection`.

À la charge de l'application : transmettre la langue du destinataire à `compose` / `sendTemplate` (sinon la langue par défaut s'applique).

---

## HTML

**WHATWG HTML** — <https://html.spec.whatwg.org/multipage/>

> The DOCTYPE (<https://html.spec.whatwg.org/multipage/syntax.html#the-doctype>) : "A DOCTYPE is a required preamble."

> `lang` (<https://html.spec.whatwg.org/multipage/dom.html#the-lang-and-xml:lang-attributes>) : "The lang attribute (in no namespace) specifies the primary language for the element's contents and for any of the element's attributes that contain text. Its value must be a valid BCP 47 language tag, or the empty string."

> `dir` (<https://html.spec.whatwg.org/multipage/dom.html#the-dir-attribute>) : "The dir attribute is an enumerated attribute with the following keywords and states:" `ltr`, `rtl`, `auto`.

> `title` (<https://html.spec.whatwg.org/multipage/semantics.html#the-title-element>) : "The title element represents the document's title or name. Authors should use titles that identify their documents even when they are used out of context, for example in a user's history or bookmarks, or in search results." — "There must be no more than one title element per document."

> charset (<https://html.spec.whatwg.org/multipage/semantics.html#charset>) : "The element containing the character encoding declaration must be serialized completely within the first 1024 bytes of the document."

Ce que Nodefony en fait :

- **Document complet et valide** : `<!DOCTYPE html>`, `<html lang dir>`, `<meta charset="utf-8">` en tête, un seul `<title>`. `nodefony/src/templates/defaultLayout.ts#DEFAULT_HTML_LAYOUT`.
- **`lang` et `dir`** : ceux de la langue retenue (voir [Langue](#langue)).
- **`<title>` = sujet** : le composeur le fournit au layout (`subject`). La norme n'impose pas l'égalité ; c'est le filtre SpamAssassin `HTML_TITLE_SUBJ_DIFF` qui la sanctionne.
- **Styles en ligne** : la feuille est recopiée en attributs `style` au rendu (les clients ignorent ou coupent `<style>`). `nodefony/src/templates/TemplateComposer.ts#TemplateComposer.compose` (appelle `nodefony/src/templates/inlineStyles.ts#inlineStyles`).
- **Échappement** de tout ce qu'un gabarit interpole dans le HTML : `nodefony/src/html/escapeHtml.ts`.
- **Contrôle des clients** : `nodefony notification:check` signale ce qu'un client ne rend pas. `nodefony/src/templates/checkEmail.ts#checkEmail`.

À la charge de l'application : si elle remplace le layout (`nodefony/notifications/_layout.html.eta`), garder DOCTYPE, `lang`, `dir`, `<title>`.

---

## Thème sombre

**CSS Color Adjustment Module Level 1** — <https://drafts.csswg.org/css-color-adjust-1/#color-scheme-page>
**Media Queries Level 5** — <https://drafts.csswg.org/mediaqueries-5/#prefers-color-scheme>

> CSS Color Adjustment 1, « Opting Into a Preferred Color Scheme » : "Authors should generally set the page color scheme, rather than using the 'color-scheme' property, so that the 'prefers-color-scheme' media feature is consistent with the elements on the page."

> Idem, exemple : `<meta name=color-scheme content="light dark">` — "(Or, in languages that don't have a way to set the page color scheme directly, a ':root { color-scheme: light dark;} rule.)"

> Media Queries 5, `prefers-color-scheme` : "The 'prefers-color-scheme' media feature reflects the user's desire that the page use a light or dark color scheme." — "the most future-friendly way to use this media feature is by negation such as (prefers-color-scheme: dark) and (not (prefers-color-scheme: dark))"

Ce que Nodefony en fait :

- **Déclaration des deux thèmes** : `<meta name="color-scheme" content="light dark">` ET `:root { color-scheme: light dark; }`. `nodefony/src/templates/defaultLayout.ts#DEFAULT_HTML_LAYOUT`, `nodefony/src/templates/defaultLayout.ts#LAYOUT_STYLESHEET`.
- **Surcouche sombre** : `@media (prefers-color-scheme: dark)` en `!important`, pour l'emporter sur les styles recopiés en ligne ; conservée par le recopieur. `nodefony/src/templates/inlineStyles.ts#inlineStyles`.
- **Contraste ≥ 4,5:1** dans les deux thèmes (paires déclarées) : `nodefony/src/templates/defaultLayout.ts#LAYOUT_CONTRAST_PAIRS`, testé par `tests/templateLayout.test.ts`.
- Gmail, Yahoo et Outlook classique ignorent `prefers-color-scheme` : l'affichage clair y reste lisible ; `notification:check` le dit.

À la charge de l'application : tester les images (un logo noir disparaît sur fond sombre) — fond transparent ou version claire/sombre.

---

## Authentification

**RFC 7208 (SPF)** — <https://www.rfc-editor.org/rfc/rfc7208#section-2.6>
**RFC 6376 (DKIM)** — <https://www.rfc-editor.org/rfc/rfc6376#section-5.4.1>
**RFC 9989 (DMARC, remplace RFC 7489)** — <https://www.rfc-editor.org/rfc/rfc9989#section-4.4>

> RFC 7208 §2.6.3 : "A "pass" result is an explicit statement that the client is authorized to inject mail with the given identity."

> RFC 7208 §3.3 : "If a published record contains multiple character-strings, then the record MUST be treated as if those strings are concatenated together without adding spaces."

> RFC 6376 §5.4.1 : "Common examples of fields [...] are: From (REQUIRED; see Section 5.4) · Reply-To · Subject · Date · To, Cc · [...] · In-Reply-To, References · List-Id, List-Help, List-Unsubscribe, List-Subscribe, List-Post, List-Owner, List-Archive" (liste à puces, abrégée)

> RFC 9989 §4.4 : "DMARC validates the authorized use of the Author Domain by requiring either that it have the same Organizational Domain as an Authenticated Identifier (a condition known as "relaxed alignment") or that it be identical to the Authenticated Identifier (a condition known as "strict alignment")."

> RFC 9989 §4.4.1 : "Only a DKIM-Authenticated Identifier that has Identifier Alignment with the Author Domain is enough to validate the authorized use of the Author Domain. A single email can contain multiple DKIM signatures, and it is considered to produce a DMARC "pass" result if any DKIM-Authenticated Identifier aligns with the Author Domain."

> RFC 9989 §4.4.2 : "DMARC relies solely on SPF validation of the MAIL FROM identity."

Ce que Nodefony en fait :

- **Signature DKIM par l'application, si elle est configurée** : `notification.mail.dkim` (`domain`, `selector`, `privateKey`). `rsa-sha256` ; en-têtes signés fixés par le module. `nodefony/src/channels/MailChannel.ts#nodemailerTransport`, `nodefony/src/channels/MailChannel.ts#DKIM_SIGNED_HEADERS` (la liste de RFC 6376 §5.4.1, plus les en-têtes MIME et `List-Unsubscribe-Post`).
- **Clé contrôlée au démarrage** : un signataire qui échoue enverrait le message NON signé sans le dire ; le module journalise une ERROR et n'interrompt jamais le boot. `nodefony/src/channels/MailChannel.ts#readDkimSigning`.
- **SPF, DMARC, lecture de `Authentication-Results`** : le module ne publie rien, n'interroge aucun DNS, ne lit aucun message reçu. Voir [Écarts](#écarts-constatés).

À la charge de l'application (rien de tout cela n'est automatisable depuis l'émetteur) :

1. **SPF** : un TXT `v=spf1 …` sur le domaine du `MAIL FROM`, qui autorise le relais SMTP. Dans l'original reçu, lire `spf=pass`.
2. **DKIM** : publier la clé publique (voir [Clé DKIM](#clé-dkim)). Lire `dkim=pass header.d=… header.s=…`.
3. **DMARC** : un TXT `_dmarc.<domaine>` (`v=DMARC1; p=none; rua=mailto:…` pour observer d'abord). **L'alignement décide** : `d=` de la signature, ou domaine du `MAIL FROM`, doit être le domaine (ou un sous-domaine, en alignement relâché) du `From:` affiché. Un relais grand public qui impose son propre expéditeur casse l'alignement.
4. **Vérifier sur un vrai destinataire**, dans l'ORIGINAL reçu (Gmail : « Afficher l'original ») — jamais d'après la seule configuration.

---

## Clé DKIM

**RFC 8301** — <https://www.rfc-editor.org/rfc/rfc8301#section-3>
**RFC 6376 §3.6.2.2** — <https://www.rfc-editor.org/rfc/rfc6376#section-3.6.2.2>
**RFC 1035 §3.3** (longueur d'une chaîne TXT) — <https://www.rfc-editor.org/rfc/rfc1035#section-3.3>

> RFC 8301 §3.1 : "Signers MUST sign using rsa-sha256. [...] rsa-sha1 MUST NOT be used for signing or verifying."

> RFC 8301 §3.2 : "Signers MUST use RSA keys of at least 1024 bits for all keys. Signers SHOULD use RSA keys of at least 2048 bits. [...] Verifiers MUST NOT consider signatures using RSA keys of less than 1024 bits as valid signatures."

> RFC 6376 §3.6.2.2 : "Strings in a TXT RR MUST be concatenated together before use with no intervening whitespace. TXT RRs MUST be unique for a particular selector name; that is, if there are multiple records in an RRset, the results are undefined."

> RFC 1035 §3.3 : "<character-string> is a single length octet followed by that number of characters. <character-string> is treated as binary information, and can be up to 256 characters in length (including the length octet)."

Ce que Nodefony en fait :

- **`rsa-sha256` épinglé**, jamais `rsa-sha1`. `nodefony/src/channels/MailChannel.ts#nodemailerTransport` (`hashAlgo: "sha256"`).
- **RSA, ≥ 1024 bits sinon refus ; < 2048 bits : WARNING** (le canal part non signé si la clé est refusée). Ed25519 refusé : `nodemailer` ne signe qu'en RSA. `nodefony/src/channels/MailChannel.ts#readDkimSigning`, `nodefony/src/channels/MailChannel.ts#DKIM_MIN_BITS`, `nodefony/src/channels/MailChannel.ts#DKIM_RECOMMENDED_BITS`.
- **PEM sur une ligne** (variable d'environnement) : `\n` littéraux acceptés ; le journal ne recopie jamais la clé. Même fonction.

À la charge de l'application :

- Générer une clé de **2048 bits** : `openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:2048`.
- **Publier le TXT** `<sélecteur>._domainkey` : `v=DKIM1; k=rsa; p=<clé publique base64>`. Une clé de 2048 bits fait environ 410 caractères : **découper en chaînes de 255 caractères au plus**, séparées par une espace, entre guillemets ; le destinataire les recolle.
- Écrire le **nom court** (sans le domaine) si la console l'ajoute seule.
- **Vérifier sur un résolveur public** (`dig +short TXT <sélecteur>._domainkey.<domaine> @8.8.8.8`) ; pas sur celui du poste, qui garde l'ancienne réponse.

---

## Désinscription

**RFC 8058** — <https://www.rfc-editor.org/rfc/rfc8058#section-3.1>
**RFC 2369** — <https://www.rfc-editor.org/rfc/rfc2369#section-2>

> RFC 8058 §3.1 : "A mail sender that wishes to enable one-click unsubscriptions places one List-Unsubscribe header field and one List-Unsubscribe-Post header field in the message. The List-Unsubscribe header field MUST contain one HTTPS URI. It MAY contain other non-HTTP/S URIs such as MAILTO:. The List-Unsubscribe-Post header MUST contain the single key/value pair "List-Unsubscribe=One-Click". As described below, the message MUST have a valid DomainKeys Identified Mail (DKIM) signature that covers at least the List-Unsubscribe and List-Unsubscribe-Post headers."

> RFC 8058 §3.1 : "The URI in the List-Unsubscribe header MUST contain enough information to identify the mail recipient and the list from which the recipient is to be removed, so that the unsubscription process can complete automatically."

> RFC 8058 §3.1 : "The POST request MUST NOT include cookies, HTTP authorization, or any other context information."

> RFC 8058 §3.1 : "The URI SHOULD include an opaque identifier or another hard-to-forge component in addition to, or instead of, the plaintext names of the list and the subscriber. The server handling the unsubscription SHOULD verify that the opaque or hard-to-forge component is valid."

> RFC 8058 §3.1 : "The mail sender MUST NOT return an HTTPS redirect, since redirected POST actions have historically not worked reliably, and many browsers have turned redirected HTTP POSTs into GETs."

> RFC 8058 §3.2 : "The POST content SHOULD be sent as 'multipart/form-data' [RFC7578] or MAY be sent as 'application/x-www-form-urlencoded'."

> RFC 8058 §4 : "The List-Unsubscribe and List-Unsubscribe-Post headers MUST be covered by the signature and included in the "h=" tag of a valid DKIM-Signature header field." — "If the message does not have the required DKIM signature, the mail receiver SHOULD NOT offer a one-click unsubscribe for that message."

> RFC 2369 §2 : "The contents of the list header fields mostly consist of angle-bracket ('<', '>') enclosed URLs, with internal whitespace being ignored. MTAs MUST NOT insert whitespace within the brackets [...] A list of multiple, alternate, URLs MAY be specified by a comma-separated list of angle-bracket enclosed URLs. The URLs have order of preference from left to right."

> RFC 2369 §3 : "There MUST be no more than one of each field present in any given message."

Ce que Nodefony en fait :

- **Les deux en-têtes** : `List-Unsubscribe: <https://…>` (HTTPS d'abord, `mailto:` facultatif ensuite, un seul champ) et `List-Unsubscribe-Post: List-Unsubscribe=One-Click`, posés sur tout courriel promotionnel. `nodefony/src/channels/MailChannel.ts#unsubscribeHeaders`, `nodefony/src/channels/MailChannel.ts#LIST_UNSUBSCRIBE_POST`, branchés par `nodefony/src/channels/MailChannel.ts#toEnvelope`.
- **Lien utilisable tel quel** : HTTPS, sans blanc, chevron, virgule ni guillemet (ce qui fermerait le `<…>` ou ouvrirait une seconde adresse) — revérifié à chaque essai, car relu de la base. `nodefony/src/channels/MailChannel.ts#UNSUBSCRIBE_URL`, `nodefony/src/channels/MailChannel.ts#MailChannel.deliver`.
- **Jeton opaque** qui identifie destinataire, sujet, canal et message, chiffré et authentifié par `unsubscribe.secret` ; l'URL est refusée si le secret, `publicUrl` en `https://` ou la base manquent (`NOTIFICATION_UNSUBSCRIBE_UNAVAILABLE`). `nodefony/src/unsubscribe/UnsubscribeLinks.ts#UnsubscribeLinks.url`.
- **POST en un clic** : le jeton autorise, jamais le corps ; un corps vide, `List-Unsubscribe=One-Click` ou d'un type non décodé est un clic ; `scope=topic|all` vient du formulaire de la page. Le `GET` n'écrit rien (les analyseurs de liens ouvrent tout seuls les liens d'un courriel) : il affiche une page de confirmation. `nodefony/src/unsubscribe/unsubscribeEndpoint.ts#handleUnsubscribe`, `nodefony/src/unsubscribe/unsubscribeEndpoint.ts#readUnsubscribeRequest`.
- **Pas de redirection** : statuts 200, 400, 404, 503 (`Retry-After` sur 503) ; réponse `Cache-Control: no-store`, `Referrer-Policy: no-referrer`, `X-Robots-Tag: noindex`. `nodefony/src/unsubscribe/unsubscribeEndpoint.ts#UNSUBSCRIBE_STATUS`, `nodefony/controller/UnsubscribeController.ts#UnsubscribeController.unsubscribe`, `nodefony/controller/UnsubscribeController.ts#PAGE_HEADERS`.
- **Route exemptée de CSRF** (le POST d'un client de messagerie n'a ni session ni jeton CSRF) : le jeton du lien tient lieu d'autorisation. Même méthode (`@CsrfExempt`).
- **Signature qui couvre les deux en-têtes** : `h=` fixé par le module quand l'application signe elle-même. `nodefony/src/channels/MailChannel.ts#DKIM_SIGNED_HEADERS`.

À la charge de l'application :

- **Lire le `h=` de la signature DKIM du relais** dans un message reçu : beaucoup de relais ne signent que `List-Unsubscribe`, sans `-Post`. S'il manque l'un des deux, activer la signature de l'application (`notification.mail.dkim`), avec un domaine aligné sur le `From:`.
- Tenir la liste de refus (le module la garde ; la preuve du consentement reste au registre d'inscription de l'application).
- Un clic honoré dans les deux jours (délai qu'attendent les grands récepteurs).

---

## Joker DNS

**RFC 4592** — <https://www.rfc-editor.org/rfc/rfc4592#section-2.2>

> §2.2 (citant RFC 1034 §4.3.3) : "Wildcard RRs do not apply: [...] When the query name or a name between the wildcard domain and the query name is know[n] to exist."

> §2.2.1 : "The following responses would not be synthesized from any of the wildcards in the zone: QNAME=host1.example., QTYPE=MX, QCLASS=IN because host1.example. exists"

Ce que Nodefony en fait : rien — pur DNS, à la charge de l'application.

Ce que la règle donne en pratique :

- **Un nom qui a son propre enregistrement l'emporte sur le joker** : le TXT `<sélecteur>._domainkey` publié masque `*.<domaine>` ; tant qu'il n'existe pas (ou que la zone n'est pas activée), la requête reçoit la réponse du joker — souvent un `CNAME` ou un `A`, jamais le TXT attendu.
- **Un enregistrement vide en dessous compte aussi** : un nom intermédiaire qui existe (même sans données) interdit la synthèse pour tout ce qui est plus bas.
- **Diagnostic** : une réponse `CNAME` à la place du TXT dit que la zone servie n'a pas changé (version non activée, nom mal saisi, domaine ajouté deux fois par la console).

---

## Webhook entrant

Canal `chat` : un `POST` JSON vers l'adresse qu'une messagerie d'équipe délivre. Aucune norme ne fixe le CORPS — chaque messagerie a le sien (Slack, Mattermost, Rocket.Chat et Google Chat lisent `{ "text": … }`, Discord `content`, un flux Teams sa carte) : le module envoie `body` tel quel, sinon `{ text }`.

**RFC 8259 (JSON)** — <https://www.rfc-editor.org/rfc/rfc8259#section-8.1>

> §8.1 : "JSON text exchanged between systems that are not part of a closed ecosystem MUST be encoded using UTF-8 [RFC3629]."

> §11 : "Note: No "charset" parameter is defined for this registration. Adding one really has no effect on compliant recipients."

**RFC 9110 (HTTP)** — <https://www.rfc-editor.org/rfc/rfc9110#section-15.4>

> §15.4 : "The 3xx (Redirection) class of status code indicates that further action needs to be taken by the user agent in order to fulfill the request."

**RFC 6585** — <https://www.rfc-editor.org/rfc/rfc6585#section-4>

> §4 (429) : "The response representations SHOULD include details explaining the condition, and MAY include a Retry-After header indicating how long to wait before making a new request."

Ce que Nodefony en fait :

- **UTF-8** : `JSON.stringify` puis `content-type: application/json; charset=utf-8` — le paramètre est sans effet pour un récepteur conforme, et certaines messageries le demandent dans leur documentation. `nodefony/src/channels/ChatChannel.ts#ChatChannel`.
- **Aucune redirection suivie** (`maxRedirects: 0`) : la « suite » d'une redirection pourrait viser une adresse interne ; un 3xx est un échec définitif.
- **429 et 5xx réessayés, sans lire `Retry-After`** (un MAY) : la file applique son délai croissant.
- **Toute sortie passe par `fetchPublic`** (`@nodefony/security`) : IP vérifiée PUIS épinglée, réseau privé refusé sauf `allowPrivate` sur l'adresse de configuration, délai total, réponse bornée à 1 Kio — ADR-0031 N6, scénario S-notif-19.

À la charge de l'application : le corps attendu par SA messagerie, et le secret de l'adresse.

---

## Notification poussée

Canal `webPush` : un `POST` chiffré vers l'adresse que le navigateur a rendue à l'abonnement.

**RFC 8030 (Web Push)** — <https://www.rfc-editor.org/rfc/rfc8030#section-5>

> §5 : "A 201 (Created) response indicates that the push message was accepted. A URI for the push message resource that was created in response to the request MUST be returned in the Location header field. This does not indicate that the message was delivered to the user agent."

> §5.2 : "An application server MUST include the TTL (Time-To-Live) header field in its request for push message delivery."

> §5.4 : "For use with this protocol, the Topic header field MUST be restricted to no more than 32 characters from the URL and a filename-safe Base 64 alphabet [RFC4648]."

> §7.3 : "A push service MUST return a 404 (Not Found) status code if an application server attempts to send a push message to an expired push message subscription."

**RFC 8291 (chiffrement)** — <https://www.rfc-editor.org/rfc/rfc8291#section-4>

> §4 : "An application server MUST encrypt a push message with a single record."

> §4 : "A push service is not required to support more than 4096 octets of payload body (see Section 7.2 of [RFC8030]). Absent header (86 octets), padding (minimum 1 octet), and expansion for AEAD_AES_128_GCM (16 octets), this equates to, at most, 3993 octets of plaintext."

**RFC 8292 (VAPID)** — <https://www.rfc-editor.org/rfc/rfc8292#section-2>

> §2 : "An "exp" claim MUST NOT be more than 24 hours from the time of the request."

> §2.1 : "If the application server wishes to provide contact details, it MAY include a "sub" (Subject) claim in the JWT. The "sub" claim SHOULD include a contact URI for the application server as either a "mailto:" (email) [RFC6068] or an "https:" [RFC2818] URI."

> §4.2 : "A push service MUST reject a message sent to a restricted push message subscription if that message includes no "vapid" authentication or invalid "vapid" authentication. A 401 (Unauthorized) status code might be used if the authentication is absent; a 403 (Forbidden) status code might be used if authentication is invalid."

Ce que Nodefony en fait :

- **201 = accepté, jamais « affiché »** : tout 2xx vaut `sent` ; l'affichage se prouve dans le navigateur. `nodefony/src/channels/WebPushChannel.ts#WebPushChannel`.
- **`TTL` toujours posé** : celui du message, sinon un jour ; borné à 2³¹−1 au dépôt. `nodefony/src/channels/WebPushChannel.ts#WEB_PUSH_DEFAULT_TTL`, `nodefony/src/channels/WebPushChannel.ts#checkWebPushMessage`.
- **`Topic` et `Urgency` contrôlés AU DÉPÔT** (32 caractères base64url ; `very-low`, `low`, `normal`, `high`) : le 400 du service n'arrive jamais. `nodefony/src/channels/WebPushChannel.ts#checkWebPushMessage`.
- **404 → `failed` et abonnement signalé dès le premier ; 410, hors norme, se CONFIRME** : `retry` au premier, signalé au second consécutif ou au dernier essai. `nodefony/src/channels/WebPushChannel.ts#WebPushChannel`.
- **Un seul enregistrement de 4 096 octets, 3 993 de clair au plus**, refusé au dépôt au-delà (`NOTIFICATION_INVALID_DATA`) ; paire ECDH et sel neufs à chaque message. `nodefony/src/channels/webPushCrypto.ts#encryptWebPushPayload`, `nodefony/src/channels/webPushCrypto.ts#WEB_PUSH_MAX_PLAINTEXT_BYTES`.
- **Jeton ES256, `exp` à 12 h**, refait une heure avant, un par origine de service (`aud`) ; `sub` = `webPush.subject`, sinon `publicUrl` en https, sinon absent avec un WARNING. `nodefony/src/channels/webPushCrypto.ts#VapidAuthorizer`, `nodefony/config/config.ts#webPushSchema`.
- **401 et 403 → `failed`, sans réessai** : la clé ne correspond plus à celle de l'abonnement.
- **Toute sortie passe par `fetchPublic`**, aucune redirection suivie, réponse bornée à 1 Kio — ADR-0031 N6.

À la charge de l'application : garder la clé VAPID (la changer désabonne tout le monde), ranger et retirer les abonnements, obtenir la permission sur un geste de l'utilisateur.

---

, chiffres latins seuls, aucune fin de ligne tolérée. `nodefony/src/channels/SmsChannel.ts#isE164`, `nodefony/src/channels/SmsChannel.ts#checkSmsMessage`.

- **Texte SMS ≤ 1 600 unités UTF-16** (une dizaine de segments), réductible par le fournisseur, jamais relevé. `nodefony/src/channels/SmsChannel.ts#SMS_TEXT_MAX_LENGTH`.
- **Charge `mobilePush` ≤ 4 096 octets UTF-8**, `title` + `body` + `data` sérialisé ensemble — le plus petit plafond commun aux deux services ; l'enveloppe propre au service reste au fournisseur. `nodefony/src/channels/MobilePushChannel.ts#MOBILE_PUSH_PAYLOAD_MAX_BYTES`.
- **`ttl` de 0 à 2 419 200 secondes**, le plafond de FCM ; APNs garde « 30 jours ou moins » selon `apns-expiration`. `nodefony/src/channels/MobilePushChannel.ts#checkMobilePushMessage`.

À la charge du fournisseur : l'authentification (jeton JWT d'APNs, OAuth 2.0 de FCM), le format de sa charge, la traduction des statuts en verdict, la clé d'idempotence (`delivery.messageId`).

---

## Ce que le module ne vérifie pas

Règles normatives d'un émetteur que le module ne contrôle pas lui-même — à la charge de l'application, ou à vérifier sur le message reçu :

1. **SPF, DMARC, publication DNS de la clé DKIM** : aucun accès DNS dans le module ; il ne lit pas non plus `Authentication-Results`. Tout est à la charge de l'application (voir [Authentification](#authentification)).
2. **RFC 1870 `SIZE`** : le module ne lit ni ne déclare la taille ; seul le plafond de pièces (`maxTotalBytes`) limite le message, et un `552` du serveur arrive en échec définitif via `classifyMailError`. Un HTML énorme sans pièce n'est pas plafonné par le module.
3. **RFC 2392 `cid:`** : un `cid:` cité dans le HTML sans pièce déclarée ne produit ni erreur ni avertissement ; seules les citations MULTIPLES d'un `cid` déclaré sont signalées (`nodefony/src/channels/mailAttachments.ts#findRepeatedInlineReferences` ne compte que les `cid` déclarés).
4. **Lignes ≤ 78, CRLF, mot MIME, `filename*`, base64** : non codés par le module, délégués à `nodemailer`. Seule la ligne ≤ 78 / CRLF d'un message de gabarit est prouvée (`tests/templateLayout.test.ts`, `tests/showcaseTemplate.test.ts`) ; un `html` passé à la main n'est pas relu.
5. **RFC 8058 §3.1 « le POST ne porte ni cookie ni autorisation »** : c'est l'obligation du CLIENT qui poste ; le contrôleur ne rejette pas un POST qui en porte (la route est exemptée de CSRF, le jeton autorise).
6. **Web Push : l'affichage et l'en-tête `Location`** : le module ne lit que le statut (réponse bornée à 1 Kio) ; ni le reçu de remise (RFC 8030 §5.1), ni l'affichage par le navigateur ne sont observés.
7. **SMS et poussée mobile : segmentation, existence du numéro, réception** : le découpage en segments (GSM-7, UCS-2), la portabilité ou l'existence d'un numéro et l'arrivée sur l'appareil ne sont pas observés ; un `sent` dit que l'opérateur a ACCEPTÉ. Aucune désinscription SMS (mot-clé STOP) : la publicité y est refusée.
