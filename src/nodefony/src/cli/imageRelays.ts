import fs from "node:fs";
import path from "node:path";

/**
 * Variables par lesquelles une application choisit la fin de son image sans
 * retoucher le `Dockerfile` livré : la fin (`runtime` ou `with-packages`), ses
 * paquets système et ses deux bases. Relais posés par #779.
 */
export const IMAGE_VARIABLES = [
  "NF_IMAGE_TARGET",
  "NF_IMAGE_PACKAGES",
  "NF_IMAGE_NODE",
  "NF_IMAGE_RUNTIME",
] as const;

/** Un fichier de l'application qui construit l'image sans relayer ses variables. */
export interface IImageRelayGap {
  /** Chemin relatif à la racine de l'application, en `/`. */
  file: string;
  /** Variables que le fichier ne nomme nulle part, dans l'ordre d'`IMAGE_VARIABLES`. */
  missing: string[];
  /** Où reporter le bloc. */
  where: string;
  /** Le bloc du gabarit actuel à reporter, indentation relative. */
  block: string;
}

/** Un fichier généré qui construit l'image, et ce que le gabarit y relaie. */
interface IImageRelaySite {
  /** Noms possibles, le premier présent fait foi. */
  files: readonly string[];
  /** Le fichier construit-il l'image ? Sinon il ne promet rien. */
  builds: RegExp;
  where: string;
  block: string;
}

/*
 * Les blocs recopient les gabarits (`templates/app/…`) : un test confronte
 * chacune de leurs lignes au gabarit, pour qu'aucun ne conseille une forme que
 * le générateur n'écrit plus.
 */
const DOCKER_BUILD = /\bdocker\s+(?:buildx\s+)?build\b/u;

const IMAGE_RELAY_SITES: readonly IImageRelaySite[] = [
  {
    // L'ordre de recherche de Docker Compose : le premier présent est lu.
    files: [
      "compose.yaml",
      "compose.yml",
      "docker-compose.yaml",
      "docker-compose.yml",
    ],
    builds: /^\s*build\s*:/mu,
    where: "sous la clé `build:` du service qui construit l'application",
    block: [
      "build:",
      "  context: .",
      "  target: ${NF_IMAGE_TARGET:-runtime}",
      "  args:",
      "    PACKAGES: ${NF_IMAGE_PACKAGES:-}",
      "    NODE_IMAGE: ${NF_IMAGE_NODE:-}",
      "    RUNTIME_IMAGE: ${NF_IMAGE_RUNTIME:-}",
    ].join("\n"),
  },
  {
    files: [".github/workflows/ci.yml"],
    builds: DOCKER_BUILD,
    where: "à chaque étape qui construit l'image",
    block: [
      "env:",
      "  NF_IMAGE_TARGET: ${{ vars.NF_IMAGE_TARGET || 'runtime' }}",
      "  NF_IMAGE_PACKAGES: ${{ vars.NF_IMAGE_PACKAGES }}",
      "  NF_IMAGE_NODE: ${{ vars.NF_IMAGE_NODE }}",
      "  NF_IMAGE_RUNTIME: ${{ vars.NF_IMAGE_RUNTIME }}",
      "run: >-",
      '  docker build --target "$NF_IMAGE_TARGET"',
      '  --build-arg PACKAGES="$NF_IMAGE_PACKAGES"',
      '  --build-arg NODE_IMAGE="$NF_IMAGE_NODE"',
      '  --build-arg RUNTIME_IMAGE="$NF_IMAGE_RUNTIME"',
    ].join("\n"),
  },
  {
    // Elle construit par compose : sans ces variables au niveau du workflow,
    // elle éprouverait `runtime` quand on déploie `with-packages`.
    files: [".github/workflows/production.yml"],
    builds:
      /\bdocker\s+compose\b[^\n]*\s--build\b|\bdocker\s+(?:buildx\s+)?build\b/u,
    where: "au niveau du workflow, avant `jobs:`",
    block: [
      "env:",
      "  NF_IMAGE_TARGET: ${{ vars.NF_IMAGE_TARGET || 'runtime' }}",
      "  NF_IMAGE_PACKAGES: ${{ vars.NF_IMAGE_PACKAGES }}",
      "  NF_IMAGE_NODE: ${{ vars.NF_IMAGE_NODE }}",
      "  NF_IMAGE_RUNTIME: ${{ vars.NF_IMAGE_RUNTIME }}",
    ].join("\n"),
  },
  {
    files: [".gitlab-ci.yml"],
    builds: DOCKER_BUILD,
    where:
      "à la place de la ligne `docker build` du travail qui construit l'image",
    block: [
      "- >-",
      '  docker build --target "${NF_IMAGE_TARGET:-runtime}"',
      '  --build-arg PACKAGES="${NF_IMAGE_PACKAGES:-}"',
      '  --build-arg NODE_IMAGE="${NF_IMAGE_NODE:-}"',
      '  --build-arg RUNTIME_IMAGE="${NF_IMAGE_RUNTIME:-}"',
    ].join("\n"),
  },
];

/**
 * Le texte d'un fichier YAML sans ses lignes de commentaire : une variable citée
 * en exemple dans un commentaire n'est pas relayée.
 *
 * @param text - contenu du fichier
 * @returns les lignes qui ne sont pas des commentaires
 */
function withoutCommentLines(text: string): string {
  return text
    .split(/\r?\n/u)
    .filter((line) => !line.trimStart().startsWith("#"))
    .join("\n");
}

/**
 * Les fichiers générés qui construisent l'image de l'application sans relayer
 * les variables qui en choisissent la fin.
 *
 * Le `Dockerfile` livré promet qu'on choisit sa fin par `NF_IMAGE_TARGET` &
 * co., sans retouche d'aucun fichier, parce que compose et la CI générés les
 * relaient. `upgrade` rafraîchit le `Dockerfile`, jamais ces fichiers-là, qui
 * appartiennent à l'application : une application née avant le relais garde un
 * compose qui construit `runtime` quoi qu'on pose, sans erreur. On le CONSTATE
 * et on donne le bloc à reporter ; on ne réécrit rien.
 *
 * Un fichier absent, illisible ou qui ne construit pas l'image ne promet rien
 * et n'est pas rapporté.
 *
 * @param read - lit un fichier par son chemin relatif en `/` ; `null` s'il manque
 * @returns un écart par fichier qui construit l'image sans relayer toutes ses variables
 */
export function findImageRelayGaps(
  read: (file: string) => string | null,
): IImageRelayGap[] {
  const gaps: IImageRelayGap[] = [];
  for (const site of IMAGE_RELAY_SITES) {
    for (const file of site.files) {
      const text = read(file);
      if (text === null) continue;
      const code = withoutCommentLines(text);
      if (site.builds.test(code)) {
        const missing = IMAGE_VARIABLES.filter((name) => !code.includes(name));
        if (missing.length > 0) {
          gaps.push({ file, missing, where: site.where, block: site.block });
        }
      }
      break;
    }
  }
  return gaps;
}

/**
 * `findImageRelayGaps` sur le disque d'une application.
 *
 * @param projectRoot - racine de l'application
 * @returns les écarts constatés
 */
export function readImageRelayGaps(projectRoot: string): IImageRelayGap[] {
  return findImageRelayGaps((file) => {
    try {
      return fs.readFileSync(
        path.join(projectRoot, ...file.split("/")),
        "utf8",
      );
    } catch {
      return null;
    }
  });
}
