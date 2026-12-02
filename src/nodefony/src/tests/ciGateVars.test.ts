/**
 * **Les variables d'infra que la forge pose doivent être celles que les gates
 * attendent.**
 *
 * `scripts/test/vitest/gates.ts` se déclare « source unique du monorepo » — mais un workflow
 * YAML ne peut pas l'importer : il RETAPE les noms à la main, sous un commentaire
 * qui affirme les tenir de lui. Deux implémentations d'une même règle, donc une
 * divergence en silence.
 *
 * Vécu, et c'est la raison de ce fichier : le renommage `NF_` a porté
 * `REDIS_URL` → `NF_REDIS_URL` dans `REDIS_GATE`, pas dans `orm.yml`. Les bancs
 * Redis ont continué de tourner — 141 tests passés, 11 bancs de backplane RÉELS,
 * aucun skip — pendant que le rapporteur annonçait « Redis non exercé » et
 * faisait échouer deux jobs. Un instrument qui contredit ses propres preuves ;
 * deux jours sans que personne ne le lise.
 *
 * Ce que ce test affirme : pour chaque variable qu'une gate exige, aucun
 * workflow ne doit poser une AUTRE forme du même nom (préfixée ou non) sans
 * poser la forme attendue. Il ne vérifie pas les VALEURS — le compose en décide,
 * et un port qui change n'est pas une divergence de contrat.
 */
import { describe, it } from "vitest";
import { assert } from "vitest";
import { readdirSync, readFileSync, existsSync } from "node:fs";
import path from "node:path";
import { DATABASE_PARAMS } from "../cli/scaffold/engine";
import {
  PG_GATE,
  MYSQL_GATE,
  MYSQL_COMMUNITY_GATE,
  REDIS_GATE,
  MONGO_GATE,
  LOKI_GATE,
  OPENSEARCH_GATE,
  KEYCLOAK_GATE,
  MAILPIT_GATE,
  gateEnv,
  type EnvGate,
} from "../../../../scripts/test/vitest/gates";

const REPO_ROOT = path.resolve(import.meta.dirname, "../../../..");
const WORKFLOWS = path.join(REPO_ROOT, ".github", "workflows");

/** Les cibles d'infra que la forge peut avoir à lever. */
const GATES: readonly EnvGate[] = [
  PG_GATE,
  MYSQL_GATE,
  REDIS_GATE,
  MONGO_GATE,
  LOKI_GATE,
  OPENSEARCH_GATE,
  KEYCLOAK_GATE,
  MAILPIT_GATE,
];

/**
 * Toutes les affectations `NOM: valeur` d'un workflow, sans les valeurs.
 *
 * Volontairement grossier : on cherche des NOMS de variables, et une clé YAML en
 * début de ligne suffit à les trouver. Un analyseur complet exigerait une
 * dépendance pour une question qui n'en demande pas.
 */
const varNames = (yaml: string): Set<string> => {
  const names = new Set<string>();
  for (const line of yaml.split("\n")) {
    const m = /^\s{2,}([A-Z][A-Z0-9_]*)\s*:/.exec(line);
    if (m) names.add(m[1]!);
  }
  return names;
};

/**
 * Les autres façons d'écrire le même nom : sans le préfixe `NF_`, ou avec.
 *
 * C'est la seule forme de collision qui a mordu, et la seule qu'un renommage de
 * masse peut produire.
 */
const otherForms = (name: string): string[] =>
  name.startsWith("NF_") ? [name.slice(3)] : [`NF_${name}`];

const workflows = readdirSync(WORKFLOWS).filter((f) => f.endsWith(".yml"));

describe("Variables d'infra — la forge et `scripts/test/vitest/gates.ts` disent la même chose", () => {
  it("les workflows existent (sinon ce test ne prouve rien)", () => {
    assert.isAbove(workflows.length, 0, "aucun workflow lu");
  });

  for (const file of workflows) {
    const posed = varNames(readFileSync(path.join(WORKFLOWS, file), "utf8"));

    for (const gate of GATES) {
      for (const attendue of gateEnv(gate)) {
        const rivales = otherForms(attendue).filter((n) => posed.has(n));
        if (rivales.length === 0) continue;

        it(`${file} — ${gate.label} : \`${attendue}\``, () => {
          assert.isTrue(
            posed.has(attendue),
            `${file} pose ${rivales.join(", ")} mais pas ${attendue}, que ` +
              `${gate.label} exige. Le rapporteur de gates dira « non exercée » ` +
              `même si les bancs tournent. Aligner le workflow sur ` +
              `scripts/test/vitest/gates.ts, qui est la source unique.`,
          );
        });
      }
    }
  }
});

/**
 * **Une passe FILTRÉE ne peut pas tenir les preuves d'une suite entière.**
 *
 * Un `gateReporter` de paquet exige qu'un banc nommé ait PASSÉ. Quand un
 * workflow ne joue que deux fichiers de ce paquet, ces bancs-là ne tournent
 * pas : la passe échoue en annonçant « cible non exercée » alors qu'elle vient
 * de couper et relancer de vrais serveurs. L'échappatoire existe
 * (`NF_GATES_ALLOW`, qui NOMME l'absence dans le rapport) ; ce qui manquait,
 * c'est ce qui oblige à y penser.
 *
 * Vécu, deux fois dans la même heure : le step `drizzle`, puis son frère
 * `mongoose` — invisible tant que le premier échouait AVANT lui. Un rouge en
 * masquait un autre à l'intérieur du même job.
 */
const STEPS = /^\s*- name: (.+)$/;

describe("Passes filtrées — le gate du paquet ne peut pas être tenu", () => {
  for (const file of workflows) {
    const lignes = readFileSync(path.join(WORKFLOWS, file), "utf8").split("\n");
    // Découpe en blocs de step : un bloc court jusqu'au `- name:` suivant.
    const blocs: string[][] = [];
    for (const ligne of lignes) {
      if (STEPS.test(ligne)) blocs.push([]);
      if (blocs.length > 0) blocs[blocs.length - 1]!.push(ligne);
    }

    for (const bloc of blocs) {
      const texte = bloc.join("\n");
      // Le CŒUR est un espace de travail comme un autre, et il porte lui aussi
      // un `gateReporter` (Loki, OpenSearch). Le motif ne regardait que
      // `src/packages/@nodefony/…` : une passe filtrée du cœur échappait donc à
      // cette règle, alors que c'est exactement la même — et c'est le genre
      // d'angle mort qu'on ne découvre qu'en rendant la forge rouge.
      const espace =
        /working-directory:\s*(src\/packages\/@nodefony\/[\w-]+|src\/nodefony)\s*$/m.exec(
          texte,
        )?.[1];
      const filtree = /vitest run\s+\S*\.test\.ts/.test(texte);
      if (!espace || !filtree) continue;

      // Cet espace impose-t-il des preuves ? (un `gateReporter` dans sa config)
      //
      // Toutes les configs vitest de l'espace, pas une liste écrite à la main :
      // un paquet peut porter autant de LOTS qu'il a de décors incompatibles
      // (`vitest.load.config.ts`, `vitest.cluster.config.ts`…), et chaque lot
      // porte ses propres attentes. Une liste nommée ratait le lot suivant sans
      // le dire — le contrôle restait vert sur un step qu'il aurait dû tenir.
      //
      // Toutes les configs vitest de l'espace, pas une liste écrite à la main :
      // un paquet peut porter autant de LOTS qu'il a de décors incompatibles
      // (`vitest.load.config.ts`, `vitest.cluster.config.ts`…), et chaque lot
      // porte ses propres attentes. Une liste nommée ratait le lot suivant sans
      // le dire — mesuré : sur un step témoin visant un espace dont seule la
      // config de lot portait le rapporteur, l'ancienne forme rendait 15 verts
      // sans même voir le step, la nouvelle le tient (16 cas, 1 rouge).
      const dossier = path.join(REPO_ROOT, espace);
      const configs = existsSync(dossier)
        ? readdirSync(dossier)
            .filter((f) => /^vitest(\..+)?\.config\.ts$/.test(f))
            .map((f) => path.join(dossier, f))
        : [];
      const garde = configs.some((p) =>
        readFileSync(p, "utf8").includes("gateReporter"),
      );
      if (!garde) continue;

      const nom = STEPS.exec(bloc[0]!)?.[1] ?? "?";
      it(`${file} — « ${nom} » (${espace})`, () => {
        assert.include(
          texte,
          "NF_GATES_ALLOW",
          `ce step ne joue que certains fichiers de ${espace}, dont le ` +
            `gateReporter attend les preuves de la suite ENTIÈRE. Sans ` +
            `NF_GATES_ALLOW, la passe échouera en réclamant des bancs qu'elle ` +
            `ne joue pas — énoncer l'absence, elle ne s'oublie pas.`,
        );
      });
    }
  }
});

/**
 * **Un workflop à liste blanche doit déclarer les actions LOCALES qu'il utilise.**
 *
 * `paths:` est une liste blanche : ce qui n'y figure pas ne réveille jamais le
 * workflow. Une action locale (`uses: ./.github/actions/X`) est du code comme un
 * autre — la casser doit rejouer ce qui s'en sert. Sans son chemin, l'action se
 * dégrade et le seul workflow qui l'exerce reste muet ; le rouge tombera plus
 * tard, sur un commit qui n'y est pour rien.
 *
 * Vécu : `e2e-autonomes.yml` boote son serveur par `./.github/actions/nodefony-server`
 * sans la déclarer, quand son frère `memory.yml` la déclarait — la convention
 * existait, elle n'avait simplement pas été appliquée aux deux.
 *
 * Ne concerne PAS les workflows en `paths-ignore` (`node.js.yml`, `scaffold.yml`) :
 * ils tournent sur tout sauf exclusion, donc rien ne peut leur échapper.
 */
describe("Workflows à liste blanche — les actions locales sont déclarées", () => {
  for (const file of workflows) {
    const contenu = readFileSync(path.join(WORKFLOWS, file), "utf8");
    // Liste blanche seulement : `paths-ignore` couvre tout par construction.
    if (!/^\s+paths:/m.test(contenu)) continue;

    // Un `paths:` par déclencheur (`push`, `pull_request`) : le chemin doit
    // figurer dans CHACUN. Déclaré dans `push` seul, il laisse les
    // requêtes de tirage sans couverture — et ce test passait, faute de
    // compter. Constaté en le débranchant : il n'a pas mordu.
    const blocsPaths = (contenu.match(/^\s+paths:/gm) ?? []).length;

    const actions = new Set(
      [...contenu.matchAll(/uses:\s*\.\/(\.github\/actions\/[\w-]+)/g)].map(
        (m) => m[1],
      ),
    );
    for (const action of actions) {
      it(`${file} — déclare \`${action}\` dans chaque déclencheur`, () => {
        const declare = (
          contenu.match(
            new RegExp(
              `"${action!.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/\\*\\*"`,
              "g",
            ),
          ) ?? []
        ).length;
        assert.strictEqual(
          declare,
          blocsPaths,
          `${file} utilise l'action locale ${action} et compte ${blocsPaths} ` +
            `bloc(s) \`paths:\`, mais ne la déclare que ${declare} fois. La ` +
            `modifier ne réveillera pas tous les déclencheurs — ajouter ` +
            `"${action}/**" à chacun.`,
        );
      });
    }
  }
});

/**
 * **Les images du banc des dialectes doivent être celles du catalogue du
 * générateur.**
 *
 * Même raisonnement que ci-dessus, sur un autre couple : `DATABASE_PARAMS`
 * (`cli/scaffold/engine.ts`) se déclare source unique de l'image docker de
 * chaque moteur — le compose généré et la CI de l'application la lisent de là.
 * Mais un `services:` de GitHub ne peut pas importer du TypeScript : le job
 * `dialectes` de `scaffold.yml` retape les images à la main.
 *
 * Ce qu'une divergence coûterait : le banc éprouverait le code généré contre un
 * serveur qui n'est PAS celui que l'application recevra — un `postgres:17` ici
 * pendant que le compose livré pose un `postgres:16`. Le vert serait rendu sur
 * la mauvaise version, et rien ne le dirait.
 */
describe("scaffold.yml — les images des dialectes viennent du catalogue", () => {
  const fichier = path.join(WORKFLOWS, "scaffold.yml");

  it("le workflow existe (sinon ce test ne garde rien)", () => {
    assert.isTrue(
      existsSync(fichier),
      `${fichier} introuvable — le banc des dialectes n'est plus gardé`,
    );
  });

  const contenu = existsSync(fichier) ? readFileSync(fichier, "utf8") : "";
  const images = [...contenu.matchAll(/^\s*image:\s*(\S+)\s*$/gmu)].map(
    (m) => m[1],
  );
  const catalogue = Object.values(DATABASE_PARAMS).map((p) => p.image);

  it("chaque image déclarée appartient au catalogue du générateur", () => {
    assert.isNotEmpty(images, "aucun service déclaré dans scaffold.yml");
    for (const image of images) {
      assert.include(
        catalogue,
        image,
        `l'image « ${image} » n'est dans AUCUNE entrée de DATABASE_PARAMS — ` +
          `le banc éprouverait un serveur que l'application ne recevra pas`,
      );
    }
  });

  // La MATRICE, pas seulement les services : un moteur peut être déclaré en
  // service et n'être exercé par aucune passe — le job resterait vert sans
  // avoir rien mesuré, exactement le silence que ce workflow existe pour
  // interdire.
  const matrice = /database:\s*\[([^\]]*)\]/u.exec(contenu)?.[1] ?? "";

  for (const moteur of ["postgres", "mysql", "mongodb"] as const) {
    it(`${moteur} est exercé avec l'image du catalogue`, () => {
      assert.include(
        images,
        DATABASE_PARAMS[moteur].image,
        `le job des dialectes n'exerce pas ${moteur} sur ` +
          DATABASE_PARAMS[moteur].image,
      );
    });

    it(`${moteur} est une passe de la matrice`, () => {
      assert.include(
        matrice,
        `"${moteur}"`,
        `« ${moteur} » n'est plus dans la matrice du job des dialectes : ` +
          `son service tournerait sans qu'aucune application ne le vise`,
      );
    });
  }
});

/**
 * **Un service de la forge reçoit la mise en état que son décor déclare.**
 *
 * `test:all` joue `EnvGate.provision` sur les conteneurs du compose ; la forge,
 * elle, monte ses serveurs en `services:`, que rien ne prépare. Sans l'étape
 * `provision-gate.ts`, un banc qui en dépend échoue sur un refus de droit — ou
 * pire, retombe sur l'espace partagé. Vécu (#790) : les bancs d'adoption MySQL
 * travaillaient dans la base commune faute du droit de créer la leur.
 */
describe("Services de la forge — la mise en état du décor est jouée", () => {
  const PROVISIONED = [MYSQL_GATE, MYSQL_COMMUNITY_GATE].filter(
    (g) => g.provision !== undefined && g.service !== undefined,
  );

  it("des décors déclarent une mise en état (sinon ce test ne garde rien)", () => {
    assert.isAbove(PROVISIONED.length, 0);
  });

  for (const file of workflows) {
    const yaml = readFileSync(path.join(WORKFLOWS, file), "utf8");
    const posed = varNames(yaml);
    for (const gate of PROVISIONED) {
      const name = gate.service?.name ?? "";
      // Un service monté sans sa variable ne sert aucun banc (le générateur
      // d'applications en démarre pour lui seul) : rien à préparer.
      if (!gateEnv(gate).some((v) => posed.has(v))) continue;
      // Une entrée `services:` : le nom du service suivi de son image.
      const declared = new RegExp(`^\\s+${name}:\\s*\\n\\s+image:`, "m");
      if (!declared.test(yaml)) continue;
      it(`${file} — service « ${name} » mis en état`, () => {
        assert.include(
          yaml,
          `provision-gate.ts ${name} \${{ job.services.${name}.id }}`,
          `${file} monte le service « ${name} » sans jouer sa mise en état ` +
            `(${gate.provision?.().what}). Ajouter l'étape ` +
            `\`npx tsx scripts/test/provision-gate.ts ${name} \${{ job.services.${name}.id }}\`.`,
        );
      });
    }
  }
});
