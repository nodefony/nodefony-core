/**
 * SENTINELLE — le défaut de `@vitejs/plugin-vue` qui oblige à isoler Vue dans
 * son propre process Vite (`isolationGroups.ts#isolationGroup`).
 *
 * `@vitejs/plugin-react` pose `oxc.jsx.refresh: true` en GLOBAL ; plugin-vue
 * le recopie dans `transformWithOxc` (`transformMain`) sans la garde que le
 * compilateur de Vite applique. Jusqu'à rolldown 1.3, oxc injectait alors
 * `$RefreshSig$()` dans le composant — page Vue morte (`ReferenceError`) quand
 * React partage l'instance. Amont : https://github.com/vitejs/vite-plugin-vue/issues/798,
 * corrigé par https://github.com/vitejs/vite-plugin-vue/pull/814 (fusionné
 * après plugin-vue 6.1.1).
 *
 * Avec rolldown 1.4 (vite 8.4.2), oxc n'applique plus le rafraîchissement hors
 * JSX : le composant Vue n'en reçoit plus, alors que React le garde dans un
 * `.tsx`. Ce test garde ce FAIT sur les versions du dépôt.
 *
 * C'est ce fait qui fonde le seuil `vueSharing.ts#VUE_SHARING_MIN_ROLLDOWN` :
 * Vue ne partage l'instance que si le rolldown installé chez l'application
 * l'atteint. Une application générée avant cette montée épingle `vite ^8.4.1`,
 * qui fige `rolldown ~1.3.4` — le défaut y est encore présent, Vue y reste
 * isolé. Ce test rougit-il un jour : relever le seuil, pas l'enlever.
 */
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../fixtures/vue-refresh-sentinel",
);

/** L'APPEL injecté par le rafraîchissement React — pas une simple mention. */
const INJECTED = /\$RefreshSig\$\(\)/;

/** Code servi au navigateur pour le composant, sous les greffons donnés. */
async function servedComponent(withReact: boolean): Promise<string> {
  const { createServer } = await import("vite");
  const vue = (await import("@vitejs/plugin-vue")).default;
  const plugins = [vue()];
  if (withReact)
    plugins.push(...[(await import("@vitejs/plugin-react")).default()].flat());
  // HMR ACTIF : le greffon React n'arme son Fast Refresh que sous `serve` avec
  // HMR — `hmr: false` rendrait la sentinelle verte pour une mauvaise raison.
  const server = await createServer({
    root: ROOT,
    configFile: false,
    logLevel: "silent",
    appType: "custom",
    plugins,
    server: { middlewareMode: true, watch: null },
  });
  try {
    const result = await server.transformRequest("/HookInSetup.vue");
    return result?.code ?? "";
  } finally {
    await server.close();
  }
}

describe("SENTINELLE plugin-vue #798 — Vue partagé avec React ne reçoit plus le rafraîchissement React", () => {
  it("témoin : Vue seul n'injecte rien", async () => {
    expect(await servedComponent(false)).not.toMatch(INJECTED);
  });

  it("Vue + React : `$RefreshSig$` n'est plus injecté dans le composant Vue (rolldown ≥ 1.4)", async () => {
    const code = await servedComponent(true);
    expect(
      code,
      "le rafraîchissement React est de nouveau injecté dans un composant Vue : rolldown ou plugin-vue a régressé — l'isolation de Vue (`isolationGroup`) redevient indispensable",
    ).not.toMatch(INJECTED);
  });
});
