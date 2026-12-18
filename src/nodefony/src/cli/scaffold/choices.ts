/**
 * Les listes de CHOIX du générateur — types de `create`, moteurs front,
 * préréglages, licences.
 *
 * Elles vivent à part du moteur (`engine.ts`) et de la spec (`spec.ts`) parce
 * que la ligne de commande les lit à CHAQUE lancement (options et complétion de
 * `nodefony create`) : les tenir dans un fichier léger évite qu'un serveur,
 * qui enregistre toutes les commandes pour son aide, charge le générateur (#1290).
 * Source unique : `create.ts` et `spec.ts` les réexportent.
 */

/** Types de scaffold disponibles. */
export const CREATE_TYPES = [
  "app",
  "module",
  "controller",
  "service",
  "front",
  "entity",
  "command",
  "notification",
] as const;

/** Frameworks front supportés par `@nodefony/frontend` (builder Vite multi-framework). */
export const FRONTEND_CHOICES = [
  "none",
  "react",
  "vue",
  "angular",
  "svelte",
] as const;
export type TFrontendChoice = (typeof FRONTEND_CHOICES)[number];

/** Presets d'app : la vitrine complète (défaut) ou la base saine http+framework. */
export const PRESET_CHOICES = ["complete", "minimal"] as const;
export type TPresetChoice = (typeof PRESET_CHOICES)[number];

/**
 * Licences proposées à la création — identifiants SPDX.
 *
 * `UNLICENSED` reste le DÉFAUT, et c'est un choix : une application naît
 * privée (`"private": true`), et accorder des droits sur le code de quelqu'un
 * d'autre sans qu'il l'ait demandé serait une décision prise à sa place.
 *
 * La liste est volontairement courte — les quatre permissives que l'on copie
 * dans un projet tiers sans y réfléchir. Une licence à obligations (GPL, AGPL,
 * MPL) est un choix militant qui ne se prend pas par défaut d'option : le
 * fichier rendu dit comment le remplacer.
 *
 * 🔴 Chaque valeur DOIT avoir son gabarit `templates/app/licenses/<valeur>/LICENSE.tpl`.
 * Une entrée ajoutée ici sans son dossier ferait échouer la création APRÈS
 * l'écriture des autres fichiers — le test `create.test.ts` apparie les deux.
 */
export const LICENSE_CHOICES = [
  "UNLICENSED",
  "MIT",
  "Apache-2.0",
  "BSD-3-Clause",
  "ISC",
] as const;
export type TLicenseChoice = (typeof LICENSE_CHOICES)[number];
