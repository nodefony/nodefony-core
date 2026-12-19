# CI de <%= it.appName %> — générée par `nodefony create app`.
#
# C'est ICI que vit le filet complet, pas dans des hooks git : `verify`
# enchaîne typecheck, lint, tests, CONSTRUCTION puis `nodefony doctor`, et la
# suite e2e démarre l'application POUR DE VRAI et l'interroge en HTTP.
# Un hook local est un doublon contournable (--no-verify) ; la forge, non.
#
# 🔴 La construction fait partie de `verify`, elle n'est PAS une étape d'ici :
# `nodefony doctor` refuse une application non construite (sans `dist/index.js`
# le serveur répond 404 sur toutes ses routes), et une étape écrite dans ce
# fichier seul laisserait `npm run verify` rouge sur le poste du développeur.
# Le filet doit être le MÊME en local et en forge.
name: CI

on:
  push:
    # Les BRANCHES, jamais les étiquettes : une étiquette posée sur un commit
    # déjà éprouvé rejouerait la chaîne entière à l'identique.
    branches: ["**"]
  pull_request:

# Un envoi qui en remplace un autre annule le run précédent : c'est la même
# révision qu'on cesse d'éprouver deux fois.
concurrency:
  group: ci-${{ github.ref }}
  cancel-in-progress: true

# Le minimum : cette chaîne LIT le dépôt et n'y écrit rien.
permissions:
  contents: read

jobs:
  verify:
    runs-on: ubuntu-latest
    # Sans borne, un démarrage qui pend consomme le quota jusqu'à six heures.
    timeout-minutes: 20
<% if (it.db) { %>    # `.env` n'est jamais commité : la forge reçoit l'URL de la base ICI — la même
    # que celle que `nodefony create app` a écrite dans le `.env` du poste. Sans
    # elle, `doctor` (dans `verify`) jugerait l'application en sqlite.
    env:
      NF_DATABASE_URL: "<%= it.db.url %>"
<% } %><% if (it.db && !it.mongo) { %>    # La base retenue à la création, jointe sur 127.0.0.1 — même image que le
    # compose : les deux viennent du MÊME catalogue du générateur, elles ne
    # peuvent pas diverger.
    services:
      <%= it.db.service %>:
        image: <%= it.db.image %>
        ports:
          - "127.0.0.1:<%= it.db.port %>:<%= it.db.port %>"
<% if (it.db.choice === "postgres") { %>        env:
          POSTGRES_USER: <%= it.appName %>
          POSTGRES_PASSWORD: <%= it.appName %>-dev
          POSTGRES_DB: <%= it.appName %>
        options: >-
          --health-cmd "pg_isready -U <%= it.appName %> -d <%= it.appName %>"
          --health-interval 5s
          --health-timeout 3s
          --health-retries 10
<% } %><% if (it.db.choice === "mariadb") { %>        env:
          MARIADB_ROOT_PASSWORD: <%= it.appName %>-dev
          MARIADB_USER: <%= it.appName %>
          MARIADB_PASSWORD: <%= it.appName %>-dev
          MARIADB_DATABASE: <%= it.appName %>
        options: >-
          --health-cmd "healthcheck.sh --connect --innodb_initialized"
          --health-interval 5s
          --health-timeout 3s
          --health-retries 10
<% } %><% if (it.db.choice === "mysql") { %>        env:
          MYSQL_ROOT_PASSWORD: <%= it.appName %>-dev
          MYSQL_USER: <%= it.appName %>
          MYSQL_PASSWORD: <%= it.appName %>-dev
          MYSQL_DATABASE: <%= it.appName %>
        options: >-
          --health-cmd "mysqladmin ping -h 127.0.0.1 -u<%= it.appName %> -p<%= it.appName %>-dev --silent"
          --health-interval 5s
          --health-timeout 3s
          --health-retries 10
<% } %><% } %>    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1

      # Les architectures de l'image, variable du DÉPÔT `NF_IMAGE_PLATFORMS`
      # (ex. `linux/amd64,linux/arm64`). `linux/amd64` est toujours éprouvée :
      # c'est celle de ce runner. Une valeur inconnue ARRÊTE la chaîne en la
      # nommant — mal orthographiée, elle ferait sauter le job arm64 sans un
      # mot, et la CI resterait verte sur une architecture jamais construite.
      - name: Architectures de l'image (NF_IMAGE_PLATFORMS)
        shell: bash
        env:
          NF_IMAGE_PLATFORMS: ${{ vars.NF_IMAGE_PLATFORMS }}
        run: |
          set -f
          for platform in ${NF_IMAGE_PLATFORMS//,/ }; do
            case "$platform" in
              linux/amd64|linux/arm64) ;;
              *) echo "::error::NF_IMAGE_PLATFORMS : « $platform » n'est pas servie (linux/amd64, linux/arm64)"; exit 1 ;;
            esac
          done

<% if (it.toolchain.githubSetup) { %>      # <%= it.packageManager %> n'est pas sur l'exécuteur : il se pose AVANT `setup-node`,
      # dont le cache le suppose installé.
      - uses: <%= it.toolchain.githubSetup.uses %>
<% if (it.toolchain.githubSetup.version) { %>        with:
          <%= it.toolchain.githubSetup.versionInput %>: "<%= it.toolchain.githubSetup.version %>"
<% } else { %>        # Version lue dans le champ `packageManager` du package.json.
<% } %>
<% } %>      - uses: actions/setup-node@8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce # v7.2.0
        with:
          # Le plancher des `engines` du framework — la forge éprouve la
          # version la plus ANCIENNE qu'on prétend servir.
          node-version: 24
<% if (it.toolchain.setupNodeCache) { %>          cache: <%= it.toolchain.setupNodeCache %>
<% } %>
      - run: <%= it.toolchain.frozenInstall %>
<% if (it.mongo) { %>
      # MongoDB en jeu de réplicas — en ÉTAPE et non en `services:`, qui ne
      # laisse pas choisir la commande du serveur, or elle porte `--replSet`.
      # Sans jeu de réplicas, MongoDB refuse toute transaction. Même image et
      # même sonde que le `compose.yaml` : primaire élu, pas seulement initié.
      - name: MongoDB (jeu de réplicas)
        shell: bash
        run: |
          docker run -d --name mongo -p 127.0.0.1:<%= it.db.port %>:27017 \
            <%= it.db.image %> --replSet rs0 --bind_ip_all
          for _ in $(seq 1 60); do
            if docker exec mongo mongosh --quiet --eval \
              'try { rs.status() } catch (e) { rs.initiate({_id:"rs0",members:[{_id:0,host:"127.0.0.1:27017"}]}) } db.hello().isWritablePrimary' \
              2>/dev/null | grep -q true; then
              exit 0
            fi
            sleep 1
          done
          echo "::error::MongoDB : aucun primaire élu en 60 s"
          docker logs mongo 2>&1 | tail -30
          exit 1
<% } else if (it.db) { %>
      # Les deux bases que la suite e2e exige — le service n'en crée qu'une.
      # `CREATE DATABASE` est un privilège d'administration : c'est le décor qui
      # les fournit, jamais la suite (elle n'aurait pas le droit, et ne doit pas
      # l'avoir). Même raison et mêmes noms que `docker/db/init-nodefony-e2e.sql`
      # côté compose. `shell:` est déclaré : sans lui, la forge prend celui de la
      # plateforme.
      - name: bases de la suite e2e
        shell: bash
        run: |
<% if (it.db.choice === "postgres") { %>          export PGPASSWORD='<%= it.appName %>-dev'
          for base in <%= it.db.databaseE2e %> <%= it.db.databaseScratch %>; do
            psql -h 127.0.0.1 -p <%= it.db.port %> -U <%= it.appName %> -d <%= it.appName %> \
              -c "CREATE DATABASE \"$base\""
          done
<% } else { %>          mysql -h 127.0.0.1 -P <%= it.db.port %> -uroot -p'<%= it.appName %>-dev' <<'SQL'
          CREATE DATABASE IF NOT EXISTS `<%= it.db.databaseE2e %>`;
          CREATE DATABASE IF NOT EXISTS `<%= it.db.databaseScratch %>`;
          GRANT ALL PRIVILEGES ON `<%= it.db.databaseE2e %>`.* TO '<%= it.appName %>'@'%';
          GRANT ALL PRIVILEGES ON `<%= it.db.databaseScratch %>`.* TO '<%= it.appName %>'@'%';
          FLUSH PRIVILEGES;
          SQL
<% } %><% } %>
      # typecheck, lint, format:check, build, test, env:check, `nodefony doctor` — l'ordre du script.
      - run: <%= it.pmRun %> verify

<% if (it.hasSecurity) { %>      # Les clés de PRODUCTION que la suite e2e exige — chiffrement du second
      # facteur et des webhooks, signature des jetons. Sans elles, la production
      # démarre quand même, mais avec ces briques DÉSACTIVÉES : la CI serait verte
      # sur une production amputée. Tirées à chaque exécution, elles ne protègent
      # rien et n'ont donc pas leur place dans les `secrets` du dépôt. La commande
      # démarre le noyau : elle vient APRÈS `verify`, qui construit. Une ligne
      # `CLÉ=valeur` par clé, sans journal — le format que lit `$GITHUB_ENV`.
      - name: Clés de production (tirées pour cette exécution)
        shell: bash
        run: <%= it.pmExec("nodefony") %> security:secrets --env >> "$GITHUB_ENV"

<% } %><% if (it.front) { %>      # Le test du front ouvre la page dans un navigateur. Chrome est déjà sur
      # le runner ; le pilote se pose HORS du projet, sans toucher au verrou.
      - run: <%= it.pmExec("nodefony") %> see --install

<% } %>      # L'application DÉMARRE et répond en HTTP : la seule preuve qui compte.
      - run: <%= it.pmRun %> test:e2e

      # 🔴 L'IMAGE est le seul artefact que rien ne regardait, et c'est celui
      # qu'on PUBLIE. Un secret qui y entre est public : une couche reste
      # téléchargeable même quand une couche suivante efface le fichier — un
      # `COPY` puis un `rm` donne donc une image où le secret est absent du
      # système de fichiers et présent dans le registre. Ni le `.dockerignore`
      # (qui filtre le contexte, pas ce que la construction produit) ni un `rm`
      # dans le Dockerfile ne ferment ce chemin.
      #
      # La construire ICI est ce qui rend le contrôle possible : sans image, il
      # n'y a rien à regarder. Elle n'est pas poussée — c'est une image de
      # contrôle, et son tag le dit.
      #
      # La fin et ses paquets viennent des variables du DÉPÔT (Settings →
      # Variables) : `NF_IMAGE_TARGET=with-packages` et `NF_IMAGE_PACKAGES` pour
      # une image à paquets système, `NF_IMAGE_NODE` / `NF_IMAGE_RUNTIME` pour
      # changer de base. Le contrôle porte alors sur l'image qu'on
      # déploie. Passées par `env:`, jamais interpolées dans le script : une
      # valeur n'y devient jamais du code.
      - name: Construire l'image
        env:
          NF_IMAGE_TARGET: ${{ vars.NF_IMAGE_TARGET || 'runtime' }}
          NF_IMAGE_PACKAGES: ${{ vars.NF_IMAGE_PACKAGES }}
          NF_IMAGE_NODE: ${{ vars.NF_IMAGE_NODE }}
          NF_IMAGE_RUNTIME: ${{ vars.NF_IMAGE_RUNTIME }}
        run: >-
          docker build --target "$NF_IMAGE_TARGET"
          --build-arg PACKAGES="$NF_IMAGE_PACKAGES"
          --build-arg NODE_IMAGE="$NF_IMAGE_NODE"
          --build-arg RUNTIME_IMAGE="$NF_IMAGE_RUNTIME"
          -t <%= it.appName %>:ci .

      # `nodefony image:check` lit les COUCHES et refuse par un code non nul.
      # Un contrôle qui n'a pas PU regarder (démon injoignable, couche illisible)
      # sort en 69, pas en 0 : cette étape échoue alors, ce qui est voulu.
      - name: Contrôler l'image (aucun secret embarqué)
        run: <%= it.pmExec("nodefony") %> image:check <%= it.appName %>:ci

      # Un démarrage raté en forge ne laisse RIEN à lire sans ceci : les
      # journaux de l'application vivent sous `var/`, que le dépôt ignore.
      # Sans cette étape, un e2e rouge s'instruit à l'aveugle.
      - name: Journaux de l'application (en cas d'échec seulement)
        if: failure()
        uses: actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9 # v7.0.2
        with:
          name: journaux-<%= it.appName %>
          path: var/
          if-no-files-found: ignore
          retention-days: 7

  # ═══════════════════════════════════════════════════════════════════════════
  # L'IMAGE en arm64 — seulement si `NF_IMAGE_PLATFORMS` nomme `linux/arm64`
  # ═══════════════════════════════════════════════════════════════════════════
  # Sans la variable, ce job est SAUTÉ (gris), jamais vert pour rien.
  #
  # Un runner ARM NATIF, pas une émulation : sous QEMU, la construction et le
  # démarrage se comptent en minutes, et l'émulateur peut masquer ce qui casse
  # sur le vrai matériel. `ubuntu-24.04-arm` est un runner standard, dépôts
  # privés compris. Un runner auto-hébergé se désigne par la variable du dépôt
  # `NF_IMAGE_ARM64_RUNNER`.
  #
  # 🔴 Runner auto-hébergé ⇒ JAMAIS la demande de fusion d'un FORK. Ce job
  # construit le Dockerfile de la branche : sur la machine de l'exploitant, un
  # inconnu y ferait exécuter ce qu'il veut (persistance, réseau interne).
  # GitHub déconseille un runner auto-hébergé sur un dépôt public pour cette
  # raison. Le runner hébergé par GitHub, jetable, reste ouvert aux forks.
  #
  # Même construction, mêmes variables et même contrôle des couches que
  # `verify` : seule l'architecture change. Les modules natifs s'y installent
  # pour arm64 — c'est ce qui casse sur un serveur ARM, et jamais ailleurs.
  image-arm64:
    if: >-
      contains(vars.NF_IMAGE_PLATFORMS, 'linux/arm64') &&
      (vars.NF_IMAGE_ARM64_RUNNER == '' ||
      github.event_name != 'pull_request' ||
      github.event.pull_request.head.repo.full_name == github.repository)
    runs-on: ${{ vars.NF_IMAGE_ARM64_RUNNER || 'ubuntu-24.04-arm' }}
    timeout-minutes: 20
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1

<% if (it.toolchain.githubSetup) { %>      - uses: <%= it.toolchain.githubSetup.uses %>
<% if (it.toolchain.githubSetup.version) { %>        with:
          <%= it.toolchain.githubSetup.versionInput %>: "<%= it.toolchain.githubSetup.version %>"
<% } %>
<% } %>      - uses: actions/setup-node@8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce # v7.2.0
        with:
          node-version: 24
<% if (it.toolchain.setupNodeCache) { %>          cache: <%= it.toolchain.setupNodeCache %>
<% } %>
      - run: <%= it.toolchain.frozenInstall %>

      - name: Construire l'image (arm64)
        env:
          NF_IMAGE_TARGET: ${{ vars.NF_IMAGE_TARGET || 'runtime' }}
          NF_IMAGE_PACKAGES: ${{ vars.NF_IMAGE_PACKAGES }}
          NF_IMAGE_NODE: ${{ vars.NF_IMAGE_NODE }}
          NF_IMAGE_RUNTIME: ${{ vars.NF_IMAGE_RUNTIME }}
        run: >-
          docker build --target "$NF_IMAGE_TARGET"
          --build-arg PACKAGES="$NF_IMAGE_PACKAGES"
          --build-arg NODE_IMAGE="$NF_IMAGE_NODE"
          --build-arg RUNTIME_IMAGE="$NF_IMAGE_RUNTIME"
          -t <%= it.appName %>:ci .

      # L'architecture se CONSTATE sur l'image, elle ne se déduit pas du nom du
      # runner : une étiquette mal posée rendrait ce job vert sur une image amd64.
      - name: L'image est bien arm64
        shell: bash
        run: |
          ARCH=$(docker image inspect -f '{{.Architecture}}' <%= it.appName %>:ci)
          [ "$ARCH" = "arm64" ] || { echo "::error::image construite en « $ARCH », arm64 attendue — le runner n'est pas ARM"; exit 1; }
          echo "✓ image arm64"

      - name: Contrôler l'image (aucun secret embarqué)
        run: <%= it.pmExec("nodefony") %> image:check <%= it.appName %>:ci
