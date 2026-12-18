import { version } from "../../package.json";
import type { IUsagePage } from "./usageReport";
import { npmChannelOf, packageSpec } from "./installCommand";

/**
 * La page d'aide de `nodefony upgrade` pour une version du framework.
 *
 * Le canal s'y CALCULE (`packageSpec`) : écrit en dur, il affirmait encore
 * « `latest` sert la 7 » dans l'aide de la stable.
 *
 * @param frameworkVersion - version du framework qui affiche l'aide
 * @returns la page d'aide
 */
export function upgradeUsage(frameworkVersion: string): IUsagePage {
  const channel = npmChannelOf(frameworkVersion);
  const prerelease = channel !== null && channel !== "latest";
  return {
    command: "nodefony upgrade",
    tagline:
      "remet l'application au niveau de la version de Nodefony installée, " +
      "après une montée de version",
    sections: [
      {
        title: "MONTER DE VERSION",
        paragraph:
          "`nodefony upgrade --to <version|canal>` monte d'un geste tous les " +
          "paquets du framework, verrouillés ensemble : chaque plage " +
          "`nodefony` et `@nodefony/*` du `package.json` passe à la même " +
          "version — dépendances, dépendances de développement, `overrides`, " +
          "`resolutions`. L'outillage du gabarit que l'application déclare " +
          "sous son plancher est relevé (rien ne descend, rien ne s'ajoute, " +
          "`typescript` reste à l'application). Puis une seule installation, " +
          "par le gestionnaire de l'application, et la version installée " +
          "rejoue les gestes ci-dessous. Un canal npm (dist-tag) se résout " +
          "auprès du registre." +
          (prerelease
            ? ` Pour une préversion, le canal \`${channel}\` désigne la dernière publiée.`
            : ""),
      },
      {
        title: "CE QU'ELLE REJOUE",
        paragraph:
          "Quatre gestes que `npm install` ne fait pas : le bloc framework " +
          "d'`AGENTS.md` (entre ses marqueurs — le texte autour n'est pas " +
          "touché), les pointeurs des skills d'agent (`ai:sync`, nouveaux " +
          "skills compris), les copies livrées par les paquets restées " +
          "intactes (`scaffold:sync --update` ; une copie retouchée est gardée " +
          "et nommée), et `.env.example` (`env --example`). Elle complète " +
          "aussi le bloc `allowScripts` (npm) des entrées que le gabarit " +
          "déclare et qui manquent — une entrée présente n'est jamais " +
          "modifiée. Elle ne démarre pas l'application ; sans `--to` ni " +
          "`--tooling`, elle n'installe rien, et c'est sa seule écriture au " +
          "`package.json`.",
      },
      {
        title: "FRAMEWORK EN SOURCE LOCALE",
        paragraph:
          "Une application qui tient le framework d'archives ou d'un checkout " +
          "(`file:vendor/*.tgz`, `link:`, chemin) suit ces sources, pas le " +
          "registre : `upgrade` le dit et ne propose pas `--to`. " +
          "`nodefony upgrade --tooling` relève alors l'outillage sous son " +
          "plancher et installe, sans toucher à une seule dépendance du " +
          "framework.",
      },
      {
        title: "FICHIERS POSÉS",
        paragraph:
          "Un paquet ne pose ses fichiers que si l'application en déclare " +
          "l'usage : `@nodefony/security` pose le décor Keycloak " +
          "(`docker/keycloak/`) parce que le `compose.yaml` le monte — y compris " +
          "sous un profil jamais démarré. Retirer le service du compose suffit " +
          "à ne plus le recevoir ; le rapport range chaque fichier sous son " +
          "paquet, `+` créé, `~` rafraîchi.",
      },
      {
        title: "CE QU'ELLE SIGNALE SANS L'ÉCRIRE",
        paragraph:
          "Le `compose.yaml` et la CI générés appartiennent à l'application : " +
          "elle ne les réécrit jamais. Nés avant que l'image se choisisse par " +
          "variables (`NF_IMAGE_TARGET`, `NF_IMAGE_PACKAGES`, `NF_IMAGE_NODE`, " +
          "`NF_IMAGE_RUNTIME`), ils construiraient la fin par défaut quoi qu'on " +
          "pose, sans erreur : le rapport nomme les variables qui manquent et " +
          "donne le bloc à reporter. `--check` ne les compte pas en retard.",
      },
    ],
    options: [
      {
        term: "--to <version|canal>",
        text: "monte tous les paquets du framework à cette version, installe, puis rejoue les gestes",
      },
      {
        term: "--tooling",
        text: "relève l'outillage du gabarit sous son plancher et installe, sans toucher au framework",
      },
      {
        term: "--check",
        text:
          "dit ce qui est en retard sans rien écrire — gestes, plages du " +
          "framework, outillage sous son plancher, entrées `allowScripts` " +
          "manquantes — et annonce une version " +
          "publiée plus récente ; sort en 1 si quelque chose est en retard",
      },
      { term: "--dry-run", text: "le plan, sans rien écrire (sort en 0)" },
      { term: "--json", text: "le même rapport, exploitable par un script" },
      {
        term: "--cwd <chemin>",
        text: "point de départ (la racine de l'app est résolue en remontant)",
      },
    ],
    examples: [
      {
        term: `nodefony upgrade --to ${prerelease ? channel : "<version>"}`,
        text: "monter tous les paquets, installer, remettre l'application au niveau",
      },
      {
        term: `npm install ${packageSpec("nodefony", frameworkVersion)} ${packageSpec("@nodefony/http", frameworkVersion)} … && nodefony upgrade`,
        text: "la même chose à la main : monter les paquets, puis l'application",
      },
      {
        term: "nodefony upgrade --tooling",
        text: "framework en archives locales : relever l'outillage seul, puis installer",
      },
      {
        term: "nodefony upgrade --check",
        text: "en intégration continue : refuser une app en retard sur ses paquets",
      },
    ],
    exitCodes: [
      {
        term: "1",
        text: "en retard (--check), version introuvable, installation ou contribution en échec",
      },
      { term: "66", text: "aucune application ici (EX_NOINPUT)" },
    ],
  };
}

/** La page d'aide — `nodefony upgrade --help`, et le rappel après un refus. */
export const UPGRADE_USAGE: IUsagePage = upgradeUsage(version);
