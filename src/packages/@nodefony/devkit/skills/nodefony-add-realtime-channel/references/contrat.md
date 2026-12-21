# Un contrat, déclaré UNE fois — typer les deux bouts

> Chargé depuis `SKILL.md` §9 dès que navigateur et serveur échangent plus qu'un canal. Règle
> complète : `node_modules/@nodefony/realtime/docs/actions.md` (« Un contrat pour les deux bouts »).

Dès que navigateur et serveur échangent plus qu'un canal : sans contrat, une méthode oubliée
compile puis rend `-32601`. Le contrat est une **interface de types seuls** (0 octet compilé),
dans un fichier partagé que les deux côtés importent :

| Clé de `IRealtimeContract` | Ce qu'elle type                                       | Servie côté serveur par                                                                                                                                      |
| -------------------------- | ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `serverToClient`           | ce que les canaux publient (gabarit `user:${string}`) | `getRealtimeHub<C>().publish`, `publishToUser`                                                                                                               |
| `clientToServer`           | ce que le client pousse (`emit`)                      | les entrées                                                                                                                                                  |
| `serverMethods`            | les actions `{ in, out }`                             | la table `realtimeActions()` (une oubliée ne compile pas) ; leurs NOMS, `static readonly serverMethods = {…} satisfies ContractMethodNames<C>`, pour la zone |
| `serverRoutes`             | les routes du pont `"VERBE /chemin"`                  | `static readonly serverRoutes = {…} satisfies ContractRouteSchemas<C>`                                                                                       |

- Navigateur : `NodefonySocket.fromContract<C>({ url })` ; serveur :
  `extends ContractRealtimeController<C>` ; politiques par `@RealtimePolicy` sur la classe (un nom
  hors contrat ne compile pas) — n'ajoute pas `@RealtimeAction` à une méthode de la table.
- Une méthode LONGUE de la table déclare l'appel en second paramètre —
  `"report:export": (params, call) => this.reports.render(params, { signal: call?.signal })` : le
  client qui abandonne, la socket fermée ou l'arrêt de l'application l'arrêtent. Une méthode à un
  seul paramètre n'est pas suivie et ne coûte rien de plus. L'appel est facultatif dans le type de
  la table (on peut appeler une méthode à la main, dans un test) : d'où `call?.signal`.
- Plusieurs contrôleurs dans la même zone : chacun garde SON contrat ; la page qui les sert par
  une socket les compose par intersection, `fromContract<TvContract & AmpliContract>`. Les
  hooks, la charge de chaque nom et les routes du pont restent typés. 🔴 Chaque contrôleur liste
  alors les NOMS de sa table : `static readonly serverMethods = { "tv:info": true } satisfies
ContractMethodNames<TvContract>` (action oubliée ou en trop : ne compile pas). Sans cette
  ligne, ses actions ne répondent que sur SA route — `-32601` par la socket d'un autre : la table
  n'existe que sur une instance, le démarrage ne peut pas en lire les noms.
- Une `Date` arrive en `string` : le contrat lit le type à travers JSON.
- **Le type n'est pas une validation** : la politique et le schéma de route restent les gardes.
- Le contrat complet du chat : `chatContract.ts` de la démo ; la règle : `actions.md` (contrat).
