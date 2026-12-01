{
  "name": "<%= it.pkgName %>",
  "version": "<%= it.version %>",
<% if (it.publishable) { %>  "type": "module",
  "description": "<%= it.description %>",
  "main": "./dist/index.js",
  "types": "./dist/types/index.d.ts",
  "exports": {
    ".": {
      "nodefony-source": "./index.ts",
      "types": "./dist/types/index.d.ts",
      "import": "./dist/index.js",
      "default": "./dist/index.js"
    },
    "./package.json": "./package.json"
  },
  "files": [
    "dist",
    "docs"
  ],
  "scripts": {
    "build": "rolldown -c rolldown.config.ts && tsgo -p tsconfig.declarations.json",
    "clean": "node --eval \"require('node:fs').rmSync('dist',{recursive:true,force:true})\"",
    "typecheck": "tsgo --noEmit -p tsconfig.json && tsgo --noEmit -p tsconfig.tests.json",
    "test": "vitest run"
  },
<% } else { %>  "private": true,
  "type": "module",
  "description": "<%= it.description %>",
  "main": "dist/index.js",
  "//types": "La SOURCE, pas un .d.ts généré : ce module est privé, il ne part jamais sur npm. Pointer index.ts rend son type de config lisible sans build préalable — sinon le premier `npm run typecheck` d'une app fraîche échoue sur des types pas encore produits.",
  "types": "./index.ts",
  "scripts": {
    "build": "rolldown -c rolldown.config.ts",
    "clean": "node --eval \"require('node:fs').rmSync('dist',{recursive:true,force:true})\"",
    "typecheck": "tsgo --noEmit",
    "test": "vitest run"
  },
<% } %>  "nodefony": {
    "configSchema": "./dist/nodefony/config/configSchema.js"
  },
  "peerDependencies": {
    "nodefony": "<%= it.peerRange %>",
    "@nodefony/framework": "<%= it.peerRange %>",
<% if (it.needsRealtime) { %>    "@nodefony/realtime": "<%= it.peerRange %>",
<% } %><% if (it.front) { %>    "@nodefony/frontend": "<%= it.peerRange %>",
<% } %><% if (it.publishable) { %>    "zod": "<%= it.pkg["zod"] %>",
<% } %>    "@nodefony/http": "<%= it.peerRange %>"
  },
<% if (it.publishable) { %>  "devDependencies": {
    "nodefony": "<%= it.peerRange %>",
    "@nodefony/framework": "<%= it.peerRange %>",
<% if (it.needsRealtime) { %>    "@nodefony/realtime": "<%= it.peerRange %>",
<% } %><% if (it.front) { %>    "@nodefony/frontend": "<%= it.peerRange %>",
<% } %>    "@nodefony/http": "<%= it.peerRange %>"
  },
  "dependencies": {
    "tslib": "<%= it.pkg["tslib"] %>"
  }
<% } else { %><% if (it.repo) { %>  "devDependencies": {
    "nodefony": "*",
    "@nodefony/framework": "*",
<% if (it.needsRealtime) { %>    "@nodefony/realtime": "*",
<% } %><% if (it.front) { %>    "@nodefony/frontend": "*",
<% } %>    "@nodefony/http": "*"
  },
<% } %>  "dependencies": {
    "zod": "<%= it.pkg["zod"] %>"
  }
<% } %>}
