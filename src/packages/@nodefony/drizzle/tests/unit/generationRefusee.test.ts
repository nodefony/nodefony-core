import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it, afterAll } from "vitest";
import {
  runGenerate,
  topLevelAwaitFailure,
} from "../../nodefony/src/migrator/kit";
import {
  MigrationToolError,
  formatToolOutput,
} from "../../nodefony/src/migrator/refusals";

// Le jetable du test, le test le supprime : scripts/test/vitest/tmp-guard.ts fait échouer
// la passe sur tout dossier laissé dans le dossier temporaire.
const aSupprimer: string[] = [];
const temporaire = (dossier: string): string => {
  aSupprimer.push(dossier);
  return dossier;
};
afterAll(() => {
  for (const dossier of aSupprimer)
    rmSync(dossier, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 100,
    });
});

/**
 * **Un refus de génération doit NOMMER ce qui l'a arrêté.**
 *
 * Ce que ce fichier garde, et qui a été mesuré : la génération levait une
 * `Error` nue, qui tombait dans le fourre-tout des commandes de migration.
 * Celui-ci avoue ne rien savoir, puis propose deux explications — base muette,
 * droits insuffisants — dont AUCUNE n'était la bonne : la génération
 * n'interroge même pas la base. Elle envoyait donc vérifier un serveur qui
 * répond très bien, pendant que la cause était dans le fichier d'entité qu'on
 * venait d'éditer. Un message d'erreur est cru PARCE QU'il est précis.
 */
describe("la génération refuse en nommant sa cause", () => {
  /**
   * Une racine portant un FAUX `drizzle-kit` qui écrit `sortie` puis sort 0.
   *
   * Le code 0 n'est pas une facilité de décor : c'est le comportement RÉEL de
   * l'outil, qui rend zéro même en échec. Un faux binaire qui sortirait 1
   * éprouverait un chemin que personne ne rencontre.
   */
  const racineAvecFauxOutil = (sortie: string): string => {
    const racine = temporaire(
      mkdtempSync(path.join(os.tmpdir(), "nf-faux-kit-")),
    );
    const dir = path.join(racine, "node_modules", "drizzle-kit");
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      path.join(dir, "bin.cjs"),
      `process.stderr.write(${JSON.stringify(sortie)});\nprocess.exit(0);\n`,
    );
    return racine;
  };

  const refus = (sortie: string): MigrationToolError => {
    try {
      runGenerate({
        cwd: racineAvecFauxOutil(sortie),
        configRel: "drizzle.config.ts",
        name: "add_team",
        label: "le connecteur « default » (sqlite)",
        regenerateCommand: "nodefony orm:generate --name add_team",
      });
    } catch (e) {
      assert.ok(
        e instanceof MigrationToolError,
        `refus non typé : ${String(e)}`,
      );
      return e;
    }
    throw new Error("la génération aurait dû être refusée");
  };

  it("REMONTE ce que l'outil a dit, au lieu de le remplacer par deux hypothèses", () => {
    const e = refus(
      "Error: cannot drop column 'department' — sqlite ne sait pas faire\n",
    );
    assert.equal(e.refusal.code, "NF_GENERATE_TOOL_FAILED");
    // La cause RÉELLE, mot pour mot : c'est elle qui manquait.
    assert.match(e.refusal.meaning, /cannot drop column 'department'/u);
    // Et surtout, plus le fourre-tout : son code le dit (il valait
    // « NF_MIGRATE_UNAVAILABLE »), et son explication ne s'ouvre plus sur deux
    // hypothèses qu'aucune observation ne soutient.
    assert.doesNotMatch(
      e.refusal.meaning,
      /explications les plus fréquentes|sans avoir pu nommer la cause/u,
    );
    // Elle dit au contraire ce qu'on SAIT : cette étape n'interroge pas la base.
    assert.match(e.refusal.meaning, /n'est PAS en cause/u);
  });

  it("ses gestes parlent de l'ENTITÉ, jamais de la base", () => {
    const e = refus("Error: something broke\n");
    const gestes = e.refusal.nextActions.map((a) => a.command);
    // Le défaut exact : `orm:migrate:status` répondait « ✓ à jour », donc le
    // geste ne menait nulle part.
    assert.ok(
      !gestes.some((g) => g.includes("orm:migrate:status")),
      `un geste interroge la base : ${JSON.stringify(gestes)}`,
    );
    assert.ok(
      gestes.some((g) => g.includes("entities")),
      `aucun geste ne mène au schéma déclaré : ${JSON.stringify(gestes)}`,
    );
  });

  it("distingue la QUESTION de l'outil d'un échec, et donne la réponse à DÉCLARER", () => {
    const e = refus("Interactive prompts require a TTY\n");
    assert.equal(e.refusal.code, "NF_GENERATE_NEEDS_ANSWER");
    // L'outil n'a JAMAIS de terminal (sortie capturée) : rejouer nu reposerait
    // la même question au même vide. Le seul geste est de DÉCLARER.
    assert.deepEqual(
      e.refusal.nextActions.map((a) => a.command),
      [
        "nodefony orm:generate --name add_team --rename <table>.<ancienne>=<nouvelle>",
      ],
    );
    assert.match(e.refusal.meaning, /--rename/u);
    assert.match(e.refusal.meaning, /deux générations/u);
  });

  // Vécu (CI) : un `await` de premier niveau dans `nodefony/entity/User.ts` a
  // fait tomber `orm:generate` sur une pile d'esbuild qui ne nommait ni l'outil
  // (drizzle-kit relit les entités en CommonJS) ni le remède.
  const ESBUILD_TLA =
    "/app/nodefony/entity/User.ts:82:6: ERROR: Top-level await is currently " +
    'not supported with the "cjs" output format\n    at failureErrorWithLog (…)\n';

  it("un `await` de premier niveau : NOMME le fichier, la ligne, et la commande à rejouer", () => {
    const e = refus(ESBUILD_TLA);
    assert.equal(e.refusal.code, "NF_GENERATE_TOP_LEVEL_AWAIT");
    assert.match(e.refusal.summary, /\/app\/nodefony\/entity\/User\.ts:82/u);
    assert.match(e.refusal.meaning, /CommonJS/u);
    assert.match(e.refusal.meaning, /index\.ts/u);
    assert.equal(
      e.refusal.nextActions[0]?.command,
      "nodefony orm:generate --name add_team",
    );
  });

  it("reconnaît la ligne d'esbuild même COLORÉE, et elle seule", () => {
    const colore = ESBUILD_TLA.replace("ERROR:", "\u001B[31mERROR:\u001B[0m");
    assert.deepEqual(topLevelAwaitFailure(colore), {
      file: "/app/nodefony/entity/User.ts",
      line: 82,
    });
    // Un chemin qui contient un ESPACE reste entier (Windows, iCloud).
    assert.deepEqual(
      topLevelAwaitFailure(
        "Transform failed with 1 error:\n" +
          ESBUILD_TLA.replace("/app/", "C:\\Users\\Jean Dupont\\app\\"),
      ),
      {
        file: "C:\\Users\\Jean Dupont\\app\\nodefony/entity/User.ts",
        line: 82,
      },
    );
    assert.equal(topLevelAwaitFailure("Error: something broke\n"), null);
    assert.equal(
      topLevelAwaitFailure("Interactive prompts require a TTY\n"),
      null,
    );
  });

  describe("citation de la sortie d'un outil", () => {
    it("ANNONCE sa troncature — une coupe muette fait chercher dans le vide", () => {
      const long = Array.from({ length: 50 }, (_, i) => `ligne ${i}`).join(
        "\n",
      );
      const cite = formatToolOutput(long, 10);
      // Ce qui a cassé est à la FIN, jamais au début.
      assert.match(cite, /ligne 49/u);
      assert.doesNotMatch(cite, /ligne 39/u);
      assert.match(cite, /40 ligne\(s\) plus haut/u);
    });

    it("dit quand l'outil n'a RIEN écrit, plutôt que de rendre du vide", () => {
      assert.match(formatToolOutput("\n  \n"), /n'a rien écrit/u);
    });
  });
});
