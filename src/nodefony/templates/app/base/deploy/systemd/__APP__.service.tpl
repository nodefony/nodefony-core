# ─────────────────────────────────────────────────────────────────────────────
# Unité systemd de <%= it.appName %> — déployer SANS conteneur (serveur, VPS, Raspberry Pi).
#
# systemd n'existe que sous Linux : ce fichier ne sert ni sous macOS ni sous
# Windows. Avec un orchestrateur (Kubernetes, compose), c'est le `Dockerfile`
# qui fait foi, et ce fichier ne sert pas.
#
# Le CONTRAT est celui de l'image, à l'identique : un utilisateur à lui, le code
# à root, `var/` et `tmp/` seuls inscriptibles, port 5151, sonde `/readyz`,
# journaux sur la sortie standard. Les raisons sont écrites dans le `Dockerfile`.
#
# Installer, depuis une copie de l'application :
#
#   1. Construire, dans un CLONE propre du dépôt (`git clone`) — jamais dans la
#      copie de travail : son `.env` de développement partirait sur le serveur.
#        <%= it.toolchain.frozenInstall %> && <%= it.pmRun %> build && <%= it.toolchain.prune %>
#        rm -rf nodefony/config/certificates var tmp
#      Le build démarre l'application : il laisse une clé TLS de développement
#      et une base de construction, qui n'ont rien à faire en production.
#
#   2. Poser l'application, à root, et ses deux dossiers de données, à elle :
#        sudo useradd --system --user-group --home-dir /opt/<%= it.appName %> --shell /usr/sbin/nologin <%= it.appName %>
#        sudo mkdir -p /opt/<%= it.appName %> && sudo cp -a . /opt/<%= it.appName %>/
#        sudo chown -R root:root /opt/<%= it.appName %>
#        sudo install -d -o <%= it.appName %> -g <%= it.appName %> -m 750 /opt/<%= it.appName %>/var /opt/<%= it.appName %>/tmp
#      Une application qui peut réécrire son propre `dist/` offre à une faille
#      d'exécution de code un moyen de survivre au redémarrage.
#
#   3. Les secrets, HORS de l'application (ADR-0014 : la production n'a aucun
#      fichier `.env`), lisibles du seul root — systemd les lit avant de céder
#      ses droits :
<% if (it.hasSecurity) { %>#        npx nodefony security:secrets --env | sudo install -m 600 /dev/stdin /etc/<%= it.appName %>.env
<% } else { %>#        sudo install -m 600 /dev/null /etc/<%= it.appName %>.env   # puis y écrire les NF_… de production
<% } %>#
#   4. Déclarer et démarrer :
#        sudo cp deploy/systemd/<%= it.appName %>.service /etc/systemd/system/
#        sudo systemctl daemon-reload && sudo systemctl enable --now <%= it.appName %>
#        journalctl -u <%= it.appName %> -f
#
# Vérifier ce fichier après l'avoir retouché : `systemd-analyze verify <%= it.appName %>.service`.
# ─────────────────────────────────────────────────────────────────────────────

[Unit]
Description=<%= it.appName %> — application Nodefony
After=network-online.target
Wants=network-online.target
# Base de données sur la MÊME machine : l'attendre aussi, sinon le premier
# démarrage après un redémarrage du serveur la trouve fermée.
#   After=network-online.target postgresql.service

[Service]
# `exec` : systemd tient le service pour démarré quand `node` est lancé. Le
# protocole `notify` (prêt quand l'application le DIT) exige un module natif,
# Node n'ouvrant pas de socket datagramme Unix ; la disponibilité réelle se lit
# sur `/readyz`, par l'équilibreur.
Type=exec
User=<%= it.appName %>
Group=<%= it.appName %>
WorkingDirectory=/opt/<%= it.appName %>
Environment=NODE_ENV=production
# Le `-` rend le fichier facultatif : sans lui, un fichier absent empêche le
# démarrage sans que l'application ait rien pu dire.
EnvironmentFile=-/etc/<%= it.appName %>.env
<% if (it.hasMigrations) { %># Le schéma de la base passe AVANT l'application. Avec PLUSIEURS exemplaires
# derrière un équilibreur, retirer cette ligne : la migration se lance une seule
# fois, avant eux, et jamais dans chaque unité (`nodefony orm:migrate`).
ExecStartPre=node <%= it.imageCli %> orm:migrate
<% } %># `node` est cherché dans /usr/local/bin et /usr/bin (systemd 239 et suivants) ;
# un Node installé ailleurs (nvm, fnm) s'écrit en chemin absolu. Le script est
# celui du PAQUET, jamais `node_modules/.bin/` : sous pnpm, c'est un script shell.
ExecStart=node <%= it.imageCli %> production

# ── Arrêt ────────────────────────────────────────────────────────────────────
# SIGTERM, puis l'arrêt en deux phases de l'application : cesser de servir,
# laisser finir les requêtes en vol (`shutdownTimeout`, 5 s par défaut), puis
# libérer les stores (ADR-0027). Ce délai-ci doit rester AU-DESSUS : à son
# terme, systemd tue par SIGKILL, et les requêtes en vol sont perdues.
KillSignal=SIGTERM
TimeoutStopSec=30

# ── Relance ──────────────────────────────────────────────────────────────────
Restart=on-failure
RestartSec=5
# 78 = configuration refusée au démarrage (EX_CONFIG). Relancer ne la répare
# pas : on s'arrête, et `journalctl -u <%= it.appName %>` dit laquelle.
RestartPreventExitStatus=78

# ── Durcissement ─────────────────────────────────────────────────────────────
# Le système entier en lecture seule, sauf les deux dossiers de données.
NoNewPrivileges=yes
ProtectSystem=strict
ReadWritePaths=/opt/<%= it.appName %>/var /opt/<%= it.appName %>/tmp
ProtectHome=yes
PrivateTmp=yes
PrivateDevices=yes
ProtectKernelTunables=yes
ProtectKernelModules=yes
ProtectControlGroups=yes
RestrictSUIDSGID=yes
LockPersonality=yes
ProtectClock=yes
ProtectHostname=yes
ProtectKernelLogs=yes
ProtectProc=invisible
RestrictNamespaces=yes
RestrictRealtime=yes
# AF_NETLINK : la liste des interfaces réseau (`os.networkInterfaces()`) passe par lui.
RestrictAddressFamilies=AF_INET AF_INET6 AF_UNIX AF_NETLINK
SystemCallArchitectures=native
SystemCallFilter=@system-service
SystemCallFilter=~@privileged
# Un appel refusé rend une erreur au lieu de tuer le processus : Node sait
# s'en passer (relever sa limite de fichiers ouverts, par exemple).
SystemCallErrorNumber=EPERM
UMask=0077
# ⚠️ PAS de `MemoryDenyWriteExecute=yes` : le compilateur à la volée de V8
# écrit puis exécute du code machine, et Node ne démarrerait plus.

# Aucun privilège : les ports de Nodefony (5151, 5152) n'en exigent aucun.
# Pour écouter sur 80 ou 443 sans root, remplacer la ligne par CE droit-là seul :
#   CapabilityBoundingSet=CAP_NET_BIND_SERVICE
#   AmbientCapabilities=CAP_NET_BIND_SERVICE
CapabilityBoundingSet=

# ── Journaux ─────────────────────────────────────────────────────────────────
# La sortie standard part dans journald. Le journal des requêtes y écrit une
# ligne par lecture réussie par défaut : `log.requestLogger` (`sampleRate`,
# `exclude`) le réduit, dans `nodefony.config.ts`.
SyslogIdentifier=<%= it.appName %>

# ── Mémoire native après un pic (facultatif, mesuré) ─────────────────────────
# glibc garde la mémoire native d'un pic jusqu'au redémarrage ; jemalloc avec
# son fil de fond la rend, pour ≈ 12 Mo de plus au repos. Pas de défaut : voir
# `dimensionnement.md` du skill `nodefony-devops`. Après `apt install libjemalloc2` :
#   Environment=LD_PRELOAD=/usr/lib/x86_64-linux-gnu/libjemalloc.so.2
#   Environment=MALLOC_CONF=background_thread:true
# (arm64 : /usr/lib/aarch64-linux-gnu/…). Vérifier qu'il est chargé :
#   grep -c libjemalloc /proc/$(systemctl show -p MainPID --value <%= it.appName %>)/maps

[Install]
WantedBy=multi-user.target
