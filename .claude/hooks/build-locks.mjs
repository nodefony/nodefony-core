#!/usr/bin/env node
/**
 * build-locks.mjs — un build et des tests ne tournent jamais ENSEMBLE.
 *
 * Un build réécrit les `dist` que les tests et le typecheck importent : lancés côte
 * à côte, ils rendent des rouges qui n'existent pas. Vécu en Code Mode, où un
 * `Promise.all` ne coûte rien : typecheck (turbo rebâtit les dépendances) et quatre
 * suites en parallèle → 36 fichiers « Cannot find module …/dist/… », une erreur
 * TS7016, un échec de boot — tout vert une fois rejoué en séquence. Une règle écrite
 * ne tient pas contre un réflexe ; un refus, si.
 *
 * Un hook ne voit qu'UNE commande : la simultanéité se lit donc dans un registre de
 * verrous, un fichier par appel (`tool_use_id`). `guard-bash.sh` pose le verrou en
 * DERNIER (aucun autre refus ne peut alors le laisser orphelin) ; `build-locks-
 * release.sh` le lève au PostToolUse / PostToolUseFailure.
 *
 * Règle : un ÉCRIVAIN (`commandKind` de `bash-rules.mjs`) refuse tout verrou vivant ;
 * un LECTEUR refuse un écrivain vivant ; deux lecteurs cohabitent. Le verrou propre
 * est écrit AVANT de lire les autres : deux appels simultanés se voient l'un l'autre
 * et sont refusés tous les deux — jamais acceptés ensemble.
 *
 * Limites, dites : un appel refusé APRÈS ce hook (permission) laisse un verrou que
 * rien ne lève — il expire après {@link LOCK_TTL_MS}, et le refus nomme le fichier ;
 * une commande passée en arrière-plan (délai dépassé) lève son verrou en partant.
 *
 * Usage : printf '%s' "$payload" | node build-locks.mjs   → `deny <raison>` ou rien
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { commandKind } from "./bash-rules.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));

/** Le registre : un fichier `<tool_use_id>.json` par commande en cours. */
export const LOCK_DIR =
  process.env.NF_GUARD_LOCK_DIR ||
  path.join(HERE, "..", "..", "tmp", "scratch", "build-locks");

/** Âge au-delà duquel un verrou est réputé orphelin (le plus long build connu, large). */
export const LOCK_TTL_MS = 20 * 60_000;

const LABEL = { writer: "un build", reader: "des tests" };

/**
 * Pose le verrou de la commande, ou dit pourquoi elle doit attendre.
 *
 * @param payload - le JSON du hook PreToolUse (`tool_use_id`, `tool_input.command`).
 * @param dir - le registre.
 * @param now - l'horloge.
 * @returns la raison du refus, ou null (verrou posé, ou commande sans enjeu).
 */
export function acquire(payload, dir = LOCK_DIR, now = Date.now()) {
  const id = payload?.tool_use_id;
  if (typeof id !== "string" || !/^[\w-]+$/.test(id)) return null;
  const cmd = payload.tool_input?.command ?? "";
  const kind = commandKind(cmd);
  if (kind === null) return null;
  fs.mkdirSync(dir, { recursive: true });
  const own = path.join(dir, `${id}.json`);
  fs.writeFileSync(own, JSON.stringify({ kind, cmd, at: now }));
  for (const name of fs.readdirSync(dir)) {
    if (!name.endsWith(".json") || name === `${id}.json`) continue;
    const file = path.join(dir, name);
    let other;
    try {
      other = JSON.parse(fs.readFileSync(file, "utf8"));
    } catch {
      continue; // en cours d'écriture par un voisin : il nous verra, lui
    }
    if (now - Number(other.at) > LOCK_TTL_MS) {
      fs.rmSync(file, { force: true });
      continue;
    }
    if (kind !== "writer" && other.kind !== "writer") continue;
    fs.rmSync(own, { force: true });
    const age = Math.max(0, Math.round((now - Number(other.at)) / 1000));
    const shown = String(other.cmd).replace(/\s+/g, " ").slice(0, 120);
    return `REFUS — ${LABEL[kind]} partirai${kind === "writer" ? "t" : "ent"} pendant que tourne ${LABEL[other.kind] ?? "une commande"} (« ${shown} », lancé il y a ${age} s). Un build réécrit les \`dist\` que les tests et le typecheck importent : ensemble, ils rendent des rouges qui n'existent pas (vécu : 36 fichiers « Cannot find module …/dist/… », tout vert rejoué en séquence). Attendre la fin de l'autre — dans un script, \`await\` l'un PUIS l'autre, jamais \`Promise.all\` sur un build et des tests. Deux lecteurs cohabitent. Verrou orphelin (aucune commande ne tourne) : supprimer ${file}.`;
  }
  return null;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  let payload = null;
  try {
    payload = JSON.parse(fs.readFileSync(0, "utf8"));
  } catch {
    process.exit(0);
  }
  const reason = acquire(payload);
  if (reason) process.stdout.write(`deny ${reason}`);
}
