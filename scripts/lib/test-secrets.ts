/**
 * Les clés symétriques de l'application, posées pour UN run de `test:all` quand
 * le poste ne les fournit pas (#1148).
 *
 * Sans `NF_TOTP_KEY`, le serveur de banc et chaque commande lancée par un test
 * tirent CHACUN une clé éphémère : un secret de second facteur scellé par l'un
 * ne s'ouvre pas chez l'autre, et le rouge accuse le produit. Un clone frais ou
 * un worktree n'a pas de `.env` — c'est exactement le cas.
 *
 * La règle de préséance est celle de l'application, lue par
 * `resolveEnvCascade` : `process.env` d'abord, `.env` ensuite. Une clé qui y
 * figure n'est JAMAIS remplacée — sous elle sont chiffrés les secrets de second
 * facteur de l'auteur. Rien n'est écrit sur le disque : les valeurs vivent dans
 * l'environnement du run, dont héritent le serveur et les suites.
 *
 * Importé depuis les SOURCES du cœur, pas depuis `nodefony` : `test:all` est
 * lancé avant son propre build, sur un `dist` qui peut être périmé ou absent.
 *
 * @usage import { provideApplicationSecrets } from "../lib/test-secrets.ts"
 */
import { resolveEnvCascade } from "../../src/nodefony/src/runtime/loadEnv.ts";
import {
  APPLICATION_SECRET_KEYS,
  generateApplicationSecrets,
  type ApplicationSecretKey,
} from "../../src/nodefony/src/runtime/secretCipher.ts";

/**
 * Pose dans `env` chaque clé de l'application que ni `env` ni le `.env` de
 * `root` ne fournissent, tirée par la définition du cœur.
 *
 * @param env - l'environnement du run, modifié en place (`process.env`).
 * @param root - la racine de l'application, où se lit le `.env`.
 * @returns les clés tirées pour ce run, vide quand le poste les fournit toutes.
 */
export function provideApplicationSecrets(
  env: Record<string, string | undefined>,
  root: string,
): ApplicationSecretKey[] {
  const effective = resolveEnvCascade(env, { cwd: root });
  const missing = APPLICATION_SECRET_KEYS.filter(
    (key) => !(effective[key] ?? "").trim(),
  );
  if (missing.length === 0) return missing;
  const drawn = generateApplicationSecrets();
  for (const key of missing) env[key] = drawn[key];
  return missing;
}
