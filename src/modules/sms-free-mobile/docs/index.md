---
module: "sms-free-mobile"
topic: overview
audience: [human, ai]
tags: [module, notification, sms]
status: stable
---

# sms-free-mobile — un SMS d'alerte vers votre propre téléphone

> Fournisseur du canal `sms` de `@nodefony/notification` adossé au service
> « Notifications par SMS » de Free Mobile : l'application prévient son
> exploitant, sur sa ligne, sans opérateur à payer.

## Ce que fait le module

Free Mobile offre à chaque abonné une petite API gratuite qui envoie un SMS…
**au seul titulaire de la ligne**. C'est exactement ce qu'il faut pour une
alerte d'exploitation — astreinte, fin d'une tâche longue, base qui ne répond
plus — et c'est ce que ce module branche sur le canal `sms` :

```ts
await this.notifications.send("sms", {
  to: "+33612345678", // la ligne de l'abonné : tout autre numéro est refusé
  text: "Sauvegarde nocturne terminée",
});
```

File, réessais, identifiant stable et rangement en base viennent du module de
notification ; ce module ne fait qu'un appel à l'API et rend un verdict.

⚠️ **Ce n'est pas un fournisseur pour écrire à vos utilisateurs.** Free ne sait
écrire qu'à son abonné : la ligne est déclarée comme destinataire fixe, et le
canal refuse au dépôt tout autre numéro
(`NOTIFICATION_SMS_RECIPIENT_REFUSED`). Pour joindre des clients, il faut un
opérateur SMS qui écrit à n'importe quel numéro — même contrat, autre paquet.

## Mise en route

1. Dans l'espace abonné Free Mobile : **Mes options → Notifications par SMS**,
   activer l'option. L'identifiant et la clé s'affichent.
2. Poser les trois variables (dans `.env` sur le poste, dans le gestionnaire
   de secrets en production) :

   | Variable                   | Contenu                                   |
   | -------------------------- | ----------------------------------------- |
   | `NF_SMS_FREE_MOBILE_USER`  | identifiant de l'abonné                   |
   | `NF_SMS_FREE_MOBILE_KEY`   | clé du service — un secret                |
   | `NF_SMS_FREE_MOBILE_OWNER` | la ligne : `0612345678` ou `+33612345678` |

3. Déclarer le module dans `nodefony.config.ts`, avec `@nodefony/notification` (l'ordre est
   libre : les services de tous les modules naissent avant le premier `onKernelBoot`) :

   ```ts
   use("@nodefony/notification", {}),
   use("sms-free-mobile", {}),
   ```

Sans aucune des trois variables, le module reste **inerte** et le dit une fois
au démarrage. Un jeu **incomplet** (deux sur trois), ou une ligne qui n'est pas
un mobile français (`06`/`07` + 8 chiffres, écrit à la française ou en `+33`),
**interrompt le démarrage** en nommant la variable fautive : une
configuration écrite qu'on ne peut pas honorer ne se répare pas en continuant.

## Ce que deviennent les réponses de Free

| Statut                                           | Signification chez Free               | Verdict rendu à la file |
| ------------------------------------------------ | ------------------------------------- | ----------------------- |
| 200                                              | SMS envoyé                            | `sent`                  |
| 400                                              | paramètre manquant                    | `failed`                |
| 402                                              | trop d'envois en trop peu de temps    | `retry`                 |
| 403                                              | option inactive, ou identifiants faux | `failed`                |
| 500                                              | erreur chez Free                      | `retry`                 |
| API injoignable ou muette au-delà de `timeoutMs` | —                                     | `retry`                 |
| redirection (3xx)                                | —                                     | `failed`                |

Le fournisseur ne réessaie jamais lui-même : la file s'en charge, avec son
délai croissant (`FreeMobileSmsProvider.ts#classifyFreeMobileStatus`).

## Sécurité de la clé

- Identifiant, clé et texte partent dans le **corps** d'un `POST` JSON, jamais
  dans l'adresse : une URL finit dans les journaux d'un proxy.
- Aucune redirection n'est suivie : elle renverrait la clé vers un autre hôte.
- Le journal ne porte jamais la clé, ni l'adresse appelée ; une panne réseau
  n'y laisse que son code (`ECONNREFUSED`, « délai dépassé »).

## Réglages avancés

| Clé         | Défaut                                  | Rôle                                          |
| ----------- | --------------------------------------- | --------------------------------------------- |
| `enabled`   | `true`                                  | `false` : le module se charge sans s'inscrire |
| `endpoint`  | `https://smsapi.free-mobile.fr/sendmsg` | adresse de l'API — un banc la remplace        |
| `timeoutMs` | `10000`                                 | délai d'une requête, de 100 à 60 000 ms       |

Source unique des clés et des défauts : `nodefony/config/config.ts`.

## Pièges

- **Un SMS peut arriver deux fois.** L'API n'a pas de clé d'idempotence : si la
  réponse se perd APRÈS l'envoi, la file réessaie. Pour une alerte, c'est le
  bon côté de l'erreur.
- **402 en rafale** : Free limite le débit. Une boucle d'alertes s'étale donc
  dans le temps au lieu d'échouer — regrouper les alertes reste le bon geste.
- **`@nodefony/notification` absent du manifeste** : aucun service auquel
  s'inscrire ; le module l'annonce par un avertissement et le canal `sms` reste
  absent (`NOTIFICATION_UNKNOWN_CHANNEL` à l'envoi).

## Écrire son propre fournisseur

Ce module est aussi le modèle d'un fournisseur : un module local qui valide sa
config, bâtit `new SmsChannel(provider)` et l'inscrit à `onKernelBoot`. Le
contrat (`ISmsProvider`, `fixedRecipient`, verdicts) est décrit dans la page
« Fournisseurs SMS et poussée mobile » de `@nodefony/notification`.
