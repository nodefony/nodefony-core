# AGENTS.md — sms-free-mobile

> Instructions agent de CE module. Standard AGENTS.md : **le fichier le plus
> proche gagne** — quand tu travailles dans ce dossier, il prime sur celui de
> l'app. Vérité COURANTE, jamais un journal : pas de dates, pas de TODO ni
> d'historique (ça vit dans `git log`) ; un fait périmé se CORRIGE.

## Rôle

Fournisseur du canal `sms` de `@nodefony/notification` sur l'API « Notifications
par SMS » de Free Mobile — un SMS vers la SEULE ligne de l'abonné (alerte
d'exploitation). Module LOCAL de l'application, `private`, jamais publié
(ADR-0031 N9-N10 : le framework ne livre aucun fournisseur).

## Composants

- `index.ts` — `SmsFreeMobileModule`, nom kernel `sms-free-mobile`. Valide la config à
  `onKernelRegister` ; inscrit le canal à `onKernelBoot` (AVANT `onReady`, où la file
  reprend les messages rangés).
- `nodefony/src/FreeMobileSmsProvider.ts` — `FreeMobileSmsProvider` (un `POST`, un
  verdict), `classifyFreeMobileStatus` (statut → `sent`/`retry`/`failed`),
  `createFreeMobileSmsChannel` (enveloppe dans `SmsChannel`).
- `nodefony/config/config.ts` — schéma Zod FEUILLE (zod seul), source unique des défauts ;
  `defineModuleConfig.ts` ajoute les règles croisées (trio complet ou vide, ligne
  ramenée à `+33[67]` + 8 chiffres par `nodefony/src/freeMobileLine.ts`, `0612345678` accepté).

## Config

| Clé         | Variable                   | Défaut                                  |
| ----------- | -------------------------- | --------------------------------------- |
| `enabled`   | —                          | `true`                                  |
| `user`      | `NF_SMS_FREE_MOBILE_USER`  | absent                                  |
| `key`       | `NF_SMS_FREE_MOBILE_KEY`   | absent (secret)                         |
| `owner`     | `NF_SMS_FREE_MOBILE_OWNER` | absent (`06…` ou `+336…`)               |
| `endpoint`  | —                          | `https://smsapi.free-mobile.fr/sendmsg` |
| `timeoutMs` | —                          | `10000`                                 |

Trio absent → inerte (INFO). Trio incomplet ou ligne qui n'est pas un mobile français →
`BootConfigurationError`, démarrage interrompu (78).

## Décisions figées

- **Clé dans le CORPS** d'un `POST` JSON, jamais dans l'URL ; `redirect: "manual"`, un
  3xx est un échec définitif. Le journal ne porte ni clé ni adresse.
- **402 et 5xx = `retry`, tout le reste = `failed`** ; une exception réseau ou un délai
  dépassé = `retry`. Le fournisseur ne réessaie JAMAIS lui-même : c'est la file.
- **`fixedRecipient` = la ligne** : la garde vit dans `SmsChannel`, jamais recopiée ici.
- **Aucune dépendance runtime** au-delà de `nodefony`, `@nodefony/notification` et `zod` :
  `fetch` natif.

## Tests

- `tests/sms-free-mobile.test.ts` — faux serveur Free (`node:http`, port libre) : corps et
  adresse envoyés, les cinq codes, panne, délai, redirection, file de bout en bout,
  inscription au démarrage sur un vrai `Kernel`, config. Aucun secret, aucun réseau sortant.
- `tests/realSms.test.ts` — envoi RÉEL, sauté sans `NF_RUN_REAL_SMS=1` (environnement du
  processus seulement) : fait sonner le téléphone de l'abonné. Jamais en CI.

## Interdits sans accord

- Modifier `rolldown.config.ts` / `tsconfig.json`.
- Envoyer un SMS réel depuis un test automatique.
- Journaliser la clé, l'URL appelée ou le corps de la requête.
