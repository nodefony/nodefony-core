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
- **Config Zod** : `config/config.ts` est la source unique des défauts.

## Interdits sans accord

- Modifier `rolldown.config.ts` / `tsconfig*.json`.
- Ajouter une dépendance runtime sans peser son coût.

## Gates

```bash
npm run typecheck && npm test && npm run build
```
