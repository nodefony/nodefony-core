# Pièges de la publication — vécus, avec leur conduite

> **Maintenance** : vérité courante, jamais un journal. Éditer en place ; historique = `git log`.
> Chargée depuis `SKILL.md` § 5. Un piège qui devient impossible (garde, test, script) se RETIRE
> d'ici : il vit alors dans l'automate qui l'empêche.

- **Ce que le dépôt exerce n'est jamais ce qui casse.** Six paquets ont publié pendant des semaines
  un `exports.types` vers un fichier absent du tarball : invisible ici, cassé pour tout installeur.
  La vérification, c'est `npm pack` puis lire le manifeste **dépaqueté** — jamais le `package.json`
  du dépôt.
- **`publishConfig.exports` n'est pas appliqué par npm** (c'est pnpm/yarn). Testé avant d'être
  proposé : le manifeste dépaqueté gardait le chemin source. Le remède est la condition
  `"nodefony-source"` + `customConditions` dans les tsconfigs du dépôt — un paquet neuf lu en source
  par un autre en a besoin des DEUX côtés.
- **Un import non déclaré ne casse rien ici et deux choses ailleurs** : le graphe de build perd son
  ordre, et l'installeur n'a pas la dépendance. Auditer les imports de **valeur**, pas seulement de
  types.
- **Un contournement documenté peut cacher une contrainte réelle** — vérifier avant de le retirer.
  Le `exports.types` vers la source ressemble à une paresse ; c'est l'anti-course de build.
- **`npm whoami` ne reflète JAMAIS une authentification OIDC** — ne pas s'en servir comme preuve
  que la chaîne de publication fonctionne.
- **Ce que la forge publie n'hérite d'aucune session npm.** Le trusted publishing ne couvre que
  `publish` ; tout le reste — `deprecate`, `dist-tag`, `access` — réclame sa propre authentification
  depuis le poste, avec le code à deux facteurs. Un plan qui les range « dans la même session que le
  publish » fait croire qu'ils partent avec le lot. Les deux modes qui les portent acceptent
  `--otp <code>` : sans lui, npm réclame le code une fois PAR PAQUET. **Et `--otp` attend un code
  d'application d'authentification** — une **security key** n'en produit aucun, npm valide alors par
  le navigateur. Le nom qu'on donne à une clé est souvent numérique : il se prend pour un code, et
  l'erreur qui suit ne parle ni de clé ni d'application.
- **npm pose `latest` à la PREMIÈRE publication, quel que soit `--tag`, et ne le déplace plus.** Un
  paquet né en préversion sert sa toute première alpha à qui écrit `npm i <paquet>`. Le symptôme
  n'est pas une erreur : c'est `npm outdated` qui annonce les paquets « en retard » APRÈS une
  publication réussie. `--dist-tags` le constate et le corrige ; il ne touche JAMAIS un `latest`
  stable. Même mode, même cause : `--tag beta` laisse `alpha` en place, et `@alpha` sert alors
  une version plus VIEILLE que `@beta` (vécu : alpha.9 sous beta.8) — le mode recale aussi un
  canal de préversion dépassé par un plus mûr (`canauxEnArriere`, précédence semver). La passe de publication fait le même constat, mais **à chaud seulement** — un constat qui
  ne se rejoue pas est un constat perdu, et c'est pourquoi le mode existe séparément.
- **`npm view <nom> --json` ENVELOPPE sa réponse dans un tableau** dès que le spécificateur peut
  correspondre à plusieurs versions. Lire `doc["dist-tags"]` dessus rend `undefined` en silence :
  le mode a annoncé « rien à recaler » sur quatorze paquets qui l'étaient tous. La lecture vit dans
  le cœur (`lireVueNpm`), éprouvée sur la forme réelle.
- **Chaque `git push` de ce dépôt rend ~300 à 500 Ko de sortie** : le hook `pre-push` bâtit les 26
  workspaces. Rien à corriger côté hook — c'est ce qui garde le cache honnête —, mais toute poussée
  se lance avec sa sortie REDIRIGÉE dans un fichier, dont on ne relit que le code de retour. Trois
  poussées sont la routine d'une release : la sortie non redirigée, elle, se paie à chaque tour
  suivant.
- **Le tag ne se pousse pas avec le commit.** Une poussée de branche réveille toute l'intégration
  continue ; la publication attend alors derrière les bancs. Le script le dit à la fin de
  `--write` — le suivre plutôt que d'enchaîner les deux poussées.
- **Un geste du poste qui réclame le second facteur se lance dans le terminal de l'auteur**, jamais
  par l'agent (`! npm dist-tag …`) : npm y affiche l'URL de validation puis sort en `EOTP`, sans
  attendre le navigateur. `--deprecate` et `--dist-tags --publish` constatent d'abord la session
  (`npm whoami`) ; une session expirée se rouvre par `npm login`.
- **Un 404 sur une ARCHIVE juste après `publier` est un cache NÉGATIF du CDN**, pas un
  paquet absent : `npm view` voit la version, l'URL nue du `.tgz` répond 404
  (`cache-control: max-age=300`), la même URL avec un paramètre de requête répond 200. Le
  404 est posé par n'importe quel lecteur venu pendant la fenêtre de publication (scanner du
  registre, premier install) — on ne l'empêche pas, on l'attend. Conduite : attendre que l'URL
  nue réponde 200 (≤ 5 min), puis `gh run rerun <id> --failed` — `publier`, vert, ne repart
  pas. L'attente du workflow sonde l'archive À L'ORIGINE (paramètre unique), PUIS l'URL nue :
  sonder l'origine seule laissait passer le 404 en cache.
- **`TLOG_CREATE_ENTRY_ERROR (409) an equivalent entry already exists` est un incident Sigstore,
  pas un défaut du lot.** Le journal de transparence a enregistré l'attestation trop lentement, le
  client npm a réessayé et s'est vu refuser son propre doublon. Le paquet qui tombe est quelconque
  (`framework`, puis `drizzle` à la passe suivante). Conduite : attendre que les paquets DÉJÀ
  publiés soient **visibles** (`npm view <p>@<v> version --prefer-online`, plusieurs minutes un
  soir chargé), puis `gh run rerun <id> --failed` — relancer pendant la propagation ferait
  republier ce qui est en ligne (refus npm). Chaque passe avance ; la 10.0.0 en a pris trois.
- **Un rendu de contrôle de l'accueil se fait sur les manifestes ESTAMPILLÉS**, jamais avant :
  `canalDeVersion` rend `"latest"` pour une stable (jamais `null`), et un rendu fait en
  préversion montre `@beta` sans pouvoir voir le cas stable. La règle unique est `PRERELEASE`
  (`readme-html.mjs`), qui exclut `latest`.
- **Ne JAMAIS relancer le job `image` après un push partiel** : il REBÂTIT, et un nouveau
  digest viendrait remplacer `<v>`, déjà tiré. Une étiquette manquante (`:beta` d'un dépôt) se
  pose par COPIE de l'index vérifié, depuis le poste :
  `docker buildx imagetools create -t ghcr.io/nodefony/nodefony:<canal> ghcr.io/nodefony/nodefony:<v>`,
  puis comparer les deux digests (`imagetools inspect`). GHCR exige un jeton à portée
  `write:packages` : `gh auth refresh -s write:packages` (code d'appareil affiché dans le
  TERMINAL, jamais envoyé ailleurs), PUIS `gh auth token | docker login ghcr.io -u <login>
--password-stdin` — Docker garde l'ancien jeton tant qu'on ne se reconnecte pas (403
  « does not match expected scopes »).
- **Sous `pipefail`, un lecteur qui sort tôt TUE son producteur en silence.** `docker …` dont le
  lecteur (`awk '{…; exit}'`, `head`, `grep -m`) a fermé le tuyau sort en **255 sans message** ;
  le script meurt. Course : vert sur le poste, rouge sur le runner. Lire TOUTE l'entrée
  (`awk '… END { print d }'`) ou protéger d'un `|| true` là où l'échec n'importe pas.
- **Une estampille rouge en forge : le job s'est ARRÊTÉ au premier échec.** Les étapes
  suivantes du même job n'ont jamais tourné sur ce commit : les rejouer en local, commandes
  lues dans le workflow, AVANT de relancer `--promouvoir` — sinon chaque gate muet coûte
  un cycle de forge de plus.
- **`attendre-ci.mjs --sha` exige le sha COMPLET** : l'API ne filtre `head_sha` que sur 40
  caractères, et un sha court ne trouvait « aucune exécution » sur un commit qui tournait. Le
  script le refuse désormais ; lui passer `$(git rev-parse <sha>)`.
