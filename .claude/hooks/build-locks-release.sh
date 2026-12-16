#!/usr/bin/env bash
# Lève le verrou build/tests d'une commande Bash terminée — PostToolUse ET
# PostToolUseFailure (une commande en échec doit le lever aussi). Le verrou est posé
# par guard-bash.sh (règle 16, build-locks.mjs), un fichier par tool_use_id.
# En shell, pas en Node : ce hook part après CHAQUE commande Bash.
set -uo pipefail
id=$(jq -r '.tool_use_id // ""')
case $id in "" | *[!A-Za-z0-9_-]*) exit 0 ;; esac
dir=${NF_GUARD_LOCK_DIR:-"$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)/tmp/scratch/build-locks"}
rm -f "$dir/$id.json"
exit 0
