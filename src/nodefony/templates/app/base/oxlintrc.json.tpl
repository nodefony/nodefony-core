{
  "$schema": "./node_modules/oxlint/configuration_schema.json",
  // La grille du framework vit dans `nodefony.oxlintrc.json`, que le paquet
  // `nodefony` livre et que `nodefony upgrade` rafraîchit. CE fichier-ci est à
  // l'application : aucune montée de version ne le réécrit — ajoute ici tes
  // exclusions et tes règles, elles priment sur celles de la grille.
  "extends": ["./nodefony.oxlintrc.json"],
  // oxlint n'hérite ni de `env` ni de `ignorePatterns` d'une grille étendue :
  // ils se déclarent donc ici.
  "env": { "node": true, "es2024": true },
  "ignorePatterns": [
    "node_modules/**",
    "dist/**",
    "var/**",
    "*.log",
    // Code protobuf généré par `buf generate` (greffon `protoc-gen-es`) : il se
    // commite et ne s'édite jamais, le contrat `.proto` est la source. Il porte
    // son propre `/* eslint-disable */`, que `reportUnusedDisableDirectives`
    // signalerait comme inutile — et `--deny-warnings` en ferait une erreur.
    // Même motif que `.prettierignore`.
    "**/*_pb.ts"<% for (const entry of it.appIgnorePatterns ?? []) { %>,<% for (const line of entry.comments) { %>
    <%= line %><% } %>
    <%= JSON.stringify(entry.pattern) %><% } %>
  ],
  "rules": {}
}
