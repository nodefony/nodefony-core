{
  "extends": "./tsconfig.json",
  "compilerOptions": {
    "noEmit": true,
<% if (it.repo) { %>    "rootDir": "<%= it.repo.root %>",
    "allowImportingTsExtensions": true,
<% } %>    "types": ["node", "vitest/globals"],
    "noUnusedLocals": false,
    "noUnusedParameters": false
  },
  "include": ["tests/**/*.ts", "nodefony/tests/**/*.ts", "vitest.config.ts"],
  "exclude": ["node_modules", "dist"]
}
