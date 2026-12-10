# sms-free-mobile

Un SMS d'alerte vers **votre propre téléphone**, par le service gratuit
« Notifications par SMS » de Free Mobile : c'est le fournisseur du canal `sms`
de `@nodefony/notification` pour l'exploitant d'une application (astreinte, fin
de tâche, panne).

Module **local** de l'application de développement (`private`, jamais publié) —
et modèle à copier pour écrire son propre fournisseur.

## Mise en route

1. Espace abonné Free Mobile → **Mes options → Notifications par SMS** : activer,
   relever l'identifiant et la clé.
2. Poser les variables (`.env` sur le poste) :

   ```bash
   NF_SMS_FREE_MOBILE_USER=12345678
   NF_SMS_FREE_MOBILE_KEY=…            # secret
   NF_SMS_FREE_MOBILE_OWNER=+33612345678
   ```

3. Le module est déclaré dans `nodefony.config.ts`, avec `@nodefony/notification` (ordre libre) :

   ```ts
   use("sms-free-mobile", {}),
   ```

4. Envoyer, depuis un contrôleur :

   ```ts
   await this.notifications.send("sms", {
     to: "+33612345678",
     text: "Sauvegarde nocturne terminée",
   });
   ```

Sans variables, le module reste inerte. Deux variables sur trois, ou une ligne qui
n'est pas un mobile français (`0612345678` ou `+33612345678`, espaces tolérés), et le démarrage s'arrête en nommant ce qui manque.

## Limites

- **Seule la ligne de l'abonné** peut recevoir : tout autre numéro est refusé au
  dépôt (`NOTIFICATION_SMS_RECIPIENT_REFUSED`).
- Un SMS peut arriver **deux fois** si la réponse de Free se perd après l'envoi
  (l'API n'a pas de clé d'idempotence).
- Free limite le débit (402) : la file réessaie avec un délai croissant.

Détail (codes de Free, sécurité de la clé, réglages) : [`docs/index.md`](docs/index.md).

## Développer

```bash
npm run build       # rolldown → dist/ (le Kernel charge dist/index.js)
npm run typecheck   # tsgo --noEmit
npm test            # vitest — faux serveur Free, aucun secret
```

Envoi réel (fait sonner le téléphone de l'abonné, jamais en CI) :

```bash
NF_RUN_REAL_SMS=1 npx vitest run tests/realSms.test.ts
```

## Structure

```
src/modules/sms-free-mobile/
├── index.ts                              ← le Module : valide la config, inscrit le canal
├── nodefony/
│   ├── config/config.ts                  ← schéma Zod = source unique des défauts
│   ├── config/defineModuleConfig.ts      ← validation (trio complet, ligne), gel
│   └── src/FreeMobileSmsProvider.ts      ← fournisseur : un POST, un verdict
├── docs/index.md                         ← documentation, surfacée dans Studio
└── tests/
```
