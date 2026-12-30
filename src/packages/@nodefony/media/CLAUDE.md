# CLAUDE.md — @nodefony/media

> À lire AVANT d'éditer. Internals : [`MEMORY.md`](./MEMORY.md) ; usage : [`README.md`](./README.md).

## Rôle

Le média du navigateur (console audio, sources, lecteur, enregistrement) et sa moitié serveur.

## Décisions figées

- **Paquet EXPÉRIMENTAL** (`nodefony.stability`) : son API peut changer en mineure, annoncé au changelog.
- **Un seul paquet** : ni kits npm séparés, ni second dépôt. Une application ajoute SES sources dans son
  propre code front.
- **`index.ts` + `nodefony/` = serveur ; `src/` = navigateur et isomorphe.** L'entrée `"."` ne tire
  jamais de code navigateur, ni l'inverse.
- **Code isomorphe : une copie par process.** La moitié serveur l'importe par le nom public du paquet,
  jamais en relatif.
- **Rien n'entre dans `nodefony/client`** : la lib média n'est pas dans son budget (ADR-0007 D10).
- **Un processeur audio se nomme `*.processor.ts`, un Worker `*.worker.ts`**, visés par
  `new URL("./x.processor.ts", import.meta.url)`. Le build les émet en `.js` ; tout autre `.ts` est refusé.
- **Natif en Rust, contrat neutre** (`native/README.md`) : aucune API publique ne nomme le langage. Le
  `.wasm` est versionné et se rebâtit par `npm run native:build`, jamais à la main.
- **`exports` déclarés un par un**, jamais `./client/*` : chaque chemin publié est un engagement.
- **La cause d'une erreur se lit dans `reason`** (liste fermée, stable), jamais `fault` ni `code` : même mot
  que `SsrfError` et `FetchPublicError` de `@nodefony/security`.
- **Config Zod** : `config/config.ts` est la source unique des défauts.

## Interdits sans accord

- Modifier `rolldown.config.ts` / `tsconfig*.json`.
- Ajouter une dépendance runtime sans peser son coût.

## Gates

```bash
npm run typecheck && npm test && npm run build
npm run test:browsers                          # Chrome et Firefox réels
npm run test:browsers -- chrome firefox safari # avant toute publication ; ouvre un onglet Safari
npm run native:check                           # si native/ a changé
```
