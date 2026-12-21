# Prouver un canal temps réel — le harnais, l'identité, la base

> Référence du skill `nodefony-add-realtime-channel` (§ 10). Chaque bloc `ts` est un extrait
> EXÉCUTÉ d'un cas d'usage du paquet `@nodefony/realtime` (`skillExcerpts.test.ts`).

```bash
npm test
npx nodefony inspect routes --json
```

Le harnais `createRealtimeHarness` (`@nodefony/realtime/testing`) parle le protocole sans serveur
ni navigateur ; l'identité et le VRAI verrou de trames viennent de `@nodefony/security/testing`.
Le patron (salon privé, cas exécuté complet dans `cas-d-usage.md`) :

<!-- excerpt: privateRoom.test.ts -->

```ts
/** Une connexion par compte, identifiée par son identifiant EN BASE. */
async function connect(name: string): Promise<IRealtimeHarness<RoomRealtime>> {
  // Le service et l'admission passés à la main, comme l'injecteur en production.
  const h = createRealtimeHarness((ctx) => new RoomRealtime(ctx, rooms), {
    identity: createTestIdentity({ identifier: name, id: idOf(name) }),
    admissions: [new RoomAdmission(rooms)],
    resetHub: open.length === 0,
  });
  await h.connect();
  open.push(h);
  return h;
}
```

<!-- excerpt: privateRoom.test.ts -->

```ts
it("exclu : `evicted` tout de suite, puis refusé à la page rechargée", async () => {
  const carol = await connect("carol");
  await carol.subscribe(channel);
  await flush();
  await rooms.exclude(channel, idOf("carol"));
  expect(closedOf(carol)).toEqual([{ channel, reason: "evicted" }]);
  const reloaded = await connect("carol"); // une page rechargée refait `subscribe`
  await reloaded.subscribe(channel);
  await flush();
  expect(reloaded.denials()).toHaveLength(1);
});
```

- Sans `identity` : **anonyme**. `subscriptions()`, `denials()`, `messages(canal)` : acquittés,
  refus, reçus.
- **Deux connexions sur le même hub : `resetHub: false` dès la seconde.** `resetHub` (défaut
  `true`) VIDE le hub à la création du harnais : laissé au défaut sur le deuxième écran, il efface
  canaux et connexions du premier, et le second redevient « premier abonné » — un faux rouge. Le
  patron ci-dessus l'écrit `resetHub: open.length === 0`.
- **`roles` / `authenticated` ne sont jugés qu'avec un verrou** : passe
  `frameAuthorizer: createTestFrameAuthorizer(getRealtimeHub())` au harnais, sinon la politique
  n'est appliquée par personne — et le test est vert pour la mauvaise raison.
- 🔴 **`allow` lit la base ? Le test MONTE la base**, sur le connecteur que lit le service
  (`const CONNECTOR = "default"`) — sinon `aucun connecteur « default »`, et le harnais rend
  `socket fermée (code 1011)` : ni l'Origin ni l'authentification, le service est sans base.
  Dans le `beforeAll` :

<!-- excerpt: privateRoom.test.ts -->

```ts
for (const entity of ENTITIES) {
  entityRegistry.register({ ...entity, connector: CONNECTOR });
}
orm = new DrizzleOrm(CONNECTOR, { filename: ":memory:" }); // en mémoire, rien à installer
await orm.connect();
```

Puis sème les PARENTS (`seedEntityRow`) : `FOREIGN KEY constraint failed` = un parent non
semé, jamais une raison de retirer le test. Fichier complet : salon privé de `cas-d-usage.md`.

- **Vois le test rouge une fois** : retire `allow` (ou `roles`), l'intrus doit entrer ; remets-le.
  L'exclusion se prouve par `evicted` PUIS un `subscribe` refusé — un refus opposé à qui n'a jamais
  été membre ne prouve rien.
- Une route du pont se prouve aussi en HTTP (même route, `POST`).
- La santé en marche : `GET /nodefony/realtime/api/health` (rôle d'administration) —
  `publishTotal` qui monte sans `fanoutTotal` = tu publies dans le vide (nom mal orthographié).
