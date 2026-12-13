<% if (it.packageManager === "pnpm") { %># Réglages pnpm du projet — pnpm ne lit plus le champ "pnpm" du package.json
# depuis sa version 11 : c'est ICI que vivent les modules, les builds et les
# overrides.

# Les modules locaux (`nodefony create module`) : pnpm ne lie à la racine que
# les paquets de son workspace, et ne lit pas le champ `workspaces`.
packages:
  - "modules/*"

# Scripts d'installation des dépendances : refusés par défaut, et chaque refus
# est ÉCRIT plutôt que laissé à une erreur au premier `pnpm install`
# (`strictDepBuilds` vaut `true`). Le même choix que l'`allowScripts` d'npm.
allowBuilds:
  better-sqlite3: false
  esbuild: false

# Une dépendance qui n'est listée nulle part ci-dessus n'est PAS construite
# non plus — `false` ici change seulement l'erreur en avertissement, pour
# qu'une pile front qui embarque un module natif n'arrête pas l'installation.
# Approuver un build : `pnpm approve-builds`.
strictDepBuilds: false

overrides:
  "@esbuild-kit/core-utils>esbuild": "<%= it.pkg["esbuild"] %>"

# Quarantaine des versions tierces : une version publiée il y a moins de
# <%= it.quarantine.days %> jours n'est pas retenue quand pnpm RÉSOUT une plage (en minutes). Un
# paquet piégé est presque toujours retiré dans ce délai. Les paquets du
# framework sont exemptés : une application créée le jour d'une publication de
# Nodefony réclame cette version.
# Correctif urgent : pnpm add <paquet> --config.minimum-release-age=0
minimumReleaseAge: <%= it.quarantine.minutes %>
minimumReleaseAgeExclude:
<% for (const pattern of it.quarantine.patterns) { %>  - "<%= pattern %>"
<% } %><% } %>