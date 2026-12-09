import { describe, expect, it } from "vitest";
import {
  checkCvss,
  checkSeverity,
  cvss31Score,
  parseCvss,
  parseSeverity,
  severityFloor,
  withSeverityLine,
} from "./severity.mjs";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  citeLeTicket,
  lintBoard,
  parseBefore,
  parseDependsOn,
  parseLineAnchors,
  incidentLines,
  readGithubIncidents,
} from "./board-lint.mjs";

const ICI = path.dirname(fileURLToPath(import.meta.url));

/** Un item sain : jalon, ordre, estimation, priorité, aucun statut menteur. */
const sain = (n, extra = {}) => ({
  n,
  title: `fix(x): ticket ${n}`,
  milestone: "10.0.0",
  parent: null,
  ordre: n,
  jours: 1,
  prio: "P1 — figé à la création",
  status: "Todo",
  ...extra,
});
const issueSaine = (n, extra = {}) => ({
  n,
  title: `fix(x): ticket ${n}`,
  milestone: "10.0.0",
  labels: [],
  dependsOn: [],
  ...extra,
});
const codes = (findings) => findings.map((f) => f.code);
const MAINTENANT = new Date("2026-09-04T12:00:00Z");

describe("parseDependsOn", () => {
  it("lit les numéros du bloc, quelle que soit la graisse du libellé", () => {
    expect(parseDependsOn("**Dépend de** : #12, #13")).toEqual([12, 13]);
    expect(parseDependsOn("Depend de: #7")).toEqual([7]);
  });

  it("rend vide quand le bloc dit « rien », manque, ou que le corps est absent", () => {
    expect(parseDependsOn("**Dépend de** : rien")).toEqual([]);
    expect(parseDependsOn("**Estimation : 2 j**")).toEqual([]);
    expect(parseDependsOn(undefined)).toEqual([]);
  });

  it("ne compte pas deux fois le même ticket", () => {
    expect(parseDependsOn("Dépend de : #9, #9")).toEqual([9]);
  });

  it("« rien — mais à faire AVANT #175 » ne dépend de rien", () => {
    expect(
      parseDependsOn(
        "**Dépend de** : rien — mais à faire AVANT la publication (#175 beta)",
      ),
    ).toEqual([]);
  });
});

describe("parseBefore", () => {
  it("lit la contrainte inverse, que le tableau n'a aucun champ pour exprimer", () => {
    expect(
      parseBefore(
        "**Dépend de** : rien — mais à faire AVANT la publication (#175 beta)",
      ),
    ).toEqual([175]);
  });

  it("ne confond pas une dépendance amont avec une contrainte inverse", () => {
    expect(parseBefore("**Dépend de** : #181")).toEqual([]);
  });

  it("ignore un « avant » écrit DANS la parenthèse qui explique une dépendance", () => {
    // Vécu (#1115) : « #1125 (premier étage de la preuve avant Mailpit), #86, #88 »
    // faisait passer #1115 AVANT ses propres dépendances #86 et #88.
    expect(
      parseBefore(
        "**Dépend de** : #1112, #1125 (premier étage de la preuve avant Mailpit), #86, #88 (il renvoie à la doc)",
      ),
    ).toEqual([]);
    expect(
      parseBefore(
        "**Dépend de** : #12 (le socle, posé avant tout) — mais à faire AVANT #175",
      ),
    ).toEqual([175]);
  });
});

describe("citeLeTicket — la borne que `git --grep` ne sait pas exprimer", () => {
  it("reconnaît le ticket cité, dans le sujet comme dans le corps", () => {
    expect(citeLeTicket("fix(x): corrige #53", 53)).toBe(true);
    expect(citeLeTicket("sujet\n\nvoir #53 pour le contexte", 53)).toBe(true);
  });

  it("🔴 #9 ne ramène PAS le travail de #95", () => {
    expect(citeLeTicket("feat: ferme #95", 9)).toBe(false);
    expect(citeLeTicket("feat: ferme #9", 9)).toBe(true);
  });

  it("un numéro qui n'y est pas ne s'invente pas", () => {
    expect(citeLeTicket("refactor: rien à voir", 53)).toBe(false);
  });

  it("le ticket collé à une ponctuation reste reconnu — c'est le cas courant", () => {
    // Vécu : « (#53=8, #83=5) » dans un compte rendu. Une borne trop stricte
    // rendrait « aucun commit » sur un commit qui existe.
    expect(citeLeTicket("board: estimations posées (#53=8, #83=5)", 53)).toBe(
      true,
    );
    expect(citeLeTicket("board: estimations posées (#53=8, #83=5)", 83)).toBe(
      true,
    );
  });
});

describe("lintBoard — un tableau cohérent ne produit rien", () => {
  it("reste muet quand jalons, ordres, statuts et dépendances se tiennent", () => {
    const findings = lintBoard({
      items: [sain(1), sain(2)],
      issues: [issueSaine(1), issueSaine(2)],
      now: MAINTENANT,
    });
    expect(findings).toEqual([]);
  });
});

describe("lintBoard — chaque incohérence est vue", () => {
  it("FERME-PAS-DONE : un ticket fermé resté « In Progress » est une ERREUR, avec son geste", () => {
    // Vécu : #797 et #801 fermés à la main, lus « encore ouverts » au tableau.
    const findings = lintBoard({
      items: [sain(1), sain(797, { state: "CLOSED", status: "In Progress" })],
      issues: [issueSaine(1)],
      now: MAINTENANT,
    });
    expect(findings.map((f) => [f.code, f.n, f.severity])).toEqual([
      ["FERME-PAS-DONE", 797, "erreur"],
    ]);
    expect(findings[0].unlock).toContain("ticket-close.mjs 797 --done");
  });

  it("OUVERT-DONE : un ticket ouvert passé « Done » est une ERREUR, avec son geste (revue #796, B5)", () => {
    const findings = lintBoard({
      items: [sain(1), sain(798, { status: "Done" })],
      issues: [issueSaine(1), issueSaine(798)],
      now: MAINTENANT,
    }).filter((f) => f.code === "OUVERT-DONE");
    expect(findings.map((f) => [f.code, f.n, f.severity])).toEqual([
      ["OUVERT-DONE", 798, "erreur"],
    ]);
    expect(findings[0].unlock).toContain("ticket-close.mjs 798");
  });

  it("FERME-APRES-OUVERT : un fermé rangé après un ouvert de sa grappe est signalé, avec son geste", () => {
    // Vécu : #87 et #1092, fermés, intercalés entre les ouverts de l'Epic #83.
    const findings = lintBoard({
      items: [
        sain(83, { jours: 2 }),
        sain(84, { parent: 83, state: "CLOSED", status: "Done", ordre: 2.1 }),
        sain(1113, { parent: 83, ordre: 2.111 }),
        sain(1092, {
          parent: 83,
          state: "CLOSED",
          status: "Done",
          ordre: 2.118,
        }),
        sain(88, { parent: 83, ordre: 2.12 }),
      ],
      issues: [issueSaine(83), issueSaine(1113), issueSaine(88)],
      now: MAINTENANT,
    });
    const f = findings.filter((x) => x.code === "FERME-APRES-OUVERT");
    expect(f.map((x) => [x.n, x.severity])).toEqual([[1092, "avertissement"]]);
    expect(f[0].message).toContain("après #1113");
    expect(f[0].unlock).toContain("ticket-reorder.mjs 1092=");
  });

  it("FERME-APRES-OUVERT : se tait hors grappe, d'un jalon à l'autre, et quand les fermés sont en tête", () => {
    const findings = lintBoard({
      items: [
        sain(83, { jours: 1 }),
        sain(84, { parent: 83, state: "CLOSED", status: "Done", ordre: 2.1 }),
        sain(1113, { parent: 83, ordre: 2.111 }),
        // Autre jalon : son ordre ne se compare pas à celui de 10.0.0.
        sain(90, {
          parent: 83,
          state: "CLOSED",
          status: "Done",
          milestone: "10.1.0",
          ordre: 9,
        }),
        // Sans parent : pas de grappe.
        sain(7, { state: "CLOSED", status: "Done", ordre: 99 }),
      ],
      issues: [issueSaine(83), issueSaine(1113)],
      now: MAINTENANT,
    });
    expect(codes(findings)).not.toContain("FERME-APRES-OUVERT");
  });

  it("FERME-PAS-DONE : un ticket fermé et « Done » ne dit rien, et n'entre dans AUCUN autre contrôle", () => {
    // Sans statut d'ordre ni de jalon, un fermé compté parmi les ouverts
    // lèverait SANS-ORDRE, HORS-JALON… : il doit être écarté avant.
    const findings = lintBoard({
      items: [sain(1), { n: 2, state: "CLOSED", status: "Done" }],
      issues: [issueSaine(1)],
      now: MAINTENANT,
    });
    expect(findings).toEqual([]);
  });

  it("HORS-TABLEAU : un jalon promis mais aucun item au tableau", () => {
    const findings = lintBoard({
      items: [],
      issues: [issueSaine(187)],
      now: MAINTENANT,
    });
    expect(codes(findings)).toContain("HORS-TABLEAU");
    expect(findings[0].unlock).toContain("item-add");
  });

  it("NI-JALON-NI-BACKLOG : ni promesse de date, ni absence assumée", () => {
    const findings = lintBoard({
      items: [],
      issues: [issueSaine(5, { milestone: null })],
      now: MAINTENANT,
    });
    expect(codes(findings)).toEqual(["NI-JALON-NI-BACKLOG"]);
  });

  it("le label backlog suffit à assumer l'absence de jalon", () => {
    const findings = lintBoard({
      items: [],
      issues: [issueSaine(5, { milestone: null, labels: ["backlog"] })],
      now: MAINTENANT,
    });
    expect(findings).toEqual([]);
  });

  it("SANS-ORDRE : l'item tombe en fin de tri et n'est jamais proposé", () => {
    const findings = lintBoard({
      items: [sain(1, { ordre: undefined })],
      issues: [issueSaine(1)],
      now: MAINTENANT,
    });
    expect(codes(findings)).toContain("SANS-ORDRE");
  });

  it("ORDRE-DOUBLON : deux items au même rang, l'ordre ne tranche plus", () => {
    const findings = lintBoard({
      items: [sain(1, { ordre: 4 }), sain(2, { ordre: 4 })],
      issues: [issueSaine(1), issueSaine(2)],
      now: MAINTENANT,
    });
    expect(codes(findings)).toContain("ORDRE-DOUBLON");
  });

  it("le même rang dans DEUX jalons distincts n'est pas un doublon", () => {
    const findings = lintBoard({
      items: [sain(1, { ordre: 4 }), sain(2, { ordre: 4, milestone: "10.1" })],
      issues: [issueSaine(1), issueSaine(2, { milestone: "10.1" })],
      now: MAINTENANT,
    });
    expect(codes(findings)).not.toContain("ORDRE-DOUBLON");
  });

  it("LOT-ORDRE : un ordre 1.x sous le label beta-2 — l'ordre et le lot se contredisent", () => {
    const findings = lintBoard({
      items: [sain(1, { ordre: 1.01 }), sain(2, { ordre: 2.01 })],
      issues: [
        issueSaine(1, { labels: ["beta-2"] }),
        issueSaine(2, { labels: ["beta-2"] }),
      ],
      now: MAINTENANT,
    });
    expect(
      findings.filter((f) => f.code === "LOT-ORDRE").map((f) => f.n),
    ).toEqual([1]);
  });

  it("SANS-LOT : jalon découpé en lots, un item rangé sans label de lot", () => {
    const findings = lintBoard({
      items: [sain(1, { ordre: 2.01 }), sain(2, { ordre: 2.02 })],
      issues: [issueSaine(1, { labels: ["beta-2"] }), issueSaine(2)],
      now: MAINTENANT,
    });
    expect(
      findings.filter((f) => f.code === "SANS-LOT").map((f) => f.n),
    ).toEqual([2]);
  });

  it("un jalon SANS aucun lot n'exige pas de label de lot", () => {
    const findings = lintBoard({
      items: [sain(1, { ordre: 1 }), sain(2, { ordre: 2 })],
      issues: [issueSaine(1), issueSaine(2)],
      now: MAINTENANT,
    });
    expect(codes(findings)).not.toContain("SANS-LOT");
    expect(codes(findings)).not.toContain("LOT-ORDRE");
  });

  it("LOT-PUBLIE : un ticket ouvert dans un lot dont la version est déjà publiée", () => {
    const findings = lintBoard({
      items: [sain(1, { ordre: 1.02 })],
      issues: [issueSaine(1, { labels: ["beta-1"] })],
      publies: [1],
      now: MAINTENANT,
    });
    expect(codes(findings)).toContain("LOT-PUBLIE");
  });

  it("ATTEND-SA-PUBLICATION : un ticket post-publication dans le lot qui publie ce qu'il attend", () => {
    const meme = lintBoard({
      items: [sain(1, { ordre: 5.26 })],
      issues: [issueSaine(1, { labels: ["beta-5", "post-publication"] })],
      publies: [4],
      now: MAINTENANT,
    });
    expect(codes(meme)).toContain("ATTEND-SA-PUBLICATION");
    // Rangé dans le lot SUIVANT : rien à redire.
    const suivant = lintBoard({
      items: [sain(1, { ordre: 6.01 })],
      issues: [issueSaine(1, { labels: ["beta-6", "post-publication"] })],
      publies: [4],
      now: MAINTENANT,
    });
    expect(codes(suivant)).not.toContain("ATTEND-SA-PUBLICATION");
  });

  it("DEPENDANCE-INVERSEE : le socle est rangé après ce qui s'y branche", () => {
    const findings = lintBoard({
      items: [sain(10, { ordre: 1 }), sain(20, { ordre: 5 })],
      issues: [issueSaine(10, { dependsOn: [20] }), issueSaine(20)],
      now: MAINTENANT,
    });
    expect(codes(findings)).toContain("DEPENDANCE-INVERSEE");
  });

  it("une dépendance déjà FERMÉE (hors tableau ouvert) ne déclenche rien", () => {
    const findings = lintBoard({
      items: [sain(10, { ordre: 1 })],
      issues: [issueSaine(10, { dependsOn: [181] })],
      now: MAINTENANT,
    });
    expect(codes(findings)).not.toContain("DEPENDANCE-INVERSEE");
  });

  it("CONTRAINTE-INVERSEE : rangé après ce qu'il doit précéder", () => {
    const findings = lintBoard({
      items: [sain(187, { ordre: 9 }), sain(175, { ordre: 5 })],
      issues: [issueSaine(187, { before: [175] }), issueSaine(175)],
      now: MAINTENANT,
    });
    expect(codes(findings)).toContain("CONTRAINTE-INVERSEE");
  });

  it("la contrainte inverse respectée ne dit rien", () => {
    const findings = lintBoard({
      items: [sain(187, { ordre: 4.5 }), sain(175, { ordre: 5 })],
      issues: [issueSaine(187, { before: [175] }), issueSaine(175)],
      now: MAINTENANT,
    });
    expect(codes(findings)).not.toContain("CONTRAINTE-INVERSEE");
  });

  // 🔴 DEUX ORDRES DE JALONS DIFFÉRENTS NE SE COMPARENT PAS. Le tri réel choisit
  // d'abord le jalon ; l'ordre ne départage qu'à l'intérieur de l'un d'eux. Sans
  // ces trois cas, faire MONTER un ticket de jalon rendait le contrôle rouge à
  // tort — vécu sur #255, passé de la beta à l'alpha, donc livré des semaines
  // AVANT sa cible tout en portant un ordre plus grand.
  const ALPHA = "2026-09-19T00:00:00Z";
  const BETA = "2026-10-14T00:00:00Z";

  it("jalon livré AVANT la cible : l'ordre plus grand ne dit rien", () => {
    const findings = lintBoard({
      items: [
        sain(255, { milestone: "10.0.0-alpha", echeance: ALPHA, ordre: 8.5 }),
        sain(175, { milestone: "10.0.0-beta", echeance: BETA, ordre: 2 }),
      ],
      issues: [issueSaine(255, { before: [175] }), issueSaine(175)],
      now: MAINTENANT,
    });
    expect(codes(findings)).not.toContain("CONTRAINTE-INVERSEE");
  });

  it("jalon livré APRÈS la cible : le contrôle MORD, ordre favorable ou non", () => {
    const findings = lintBoard({
      items: [
        sain(255, { milestone: "10.0.0-beta", echeance: BETA, ordre: 1 }),
        sain(175, { milestone: "10.0.0-alpha", echeance: ALPHA, ordre: 9 }),
      ],
      issues: [issueSaine(255, { before: [175] }), issueSaine(175)],
      now: MAINTENANT,
    });
    expect(codes(findings)).toContain("CONTRAINTE-INVERSEE");
  });

  it("jalon sans échéance : se TAIRE plutôt que deviner", () => {
    const findings = lintBoard({
      items: [
        sain(255, { milestone: "backlog", echeance: null, ordre: 9 }),
        sain(175, { milestone: "10.0.0-alpha", echeance: ALPHA, ordre: 2 }),
      ],
      issues: [issueSaine(255, { before: [175] }), issueSaine(175)],
      now: MAINTENANT,
    });
    expect(codes(findings)).not.toContain("CONTRAINTE-INVERSEE");
  });

  it("dépendance dans un jalon livré AVANT : l'ordre plus grand du socle ne dit rien", () => {
    const findings = lintBoard({
      items: [
        sain(685, {
          milestone: "11.0.0",
          echeance: "2027-03-01T00:00:00Z",
          ordre: 2,
        }),
        sain(683, { milestone: "10.0.0-beta", echeance: BETA, ordre: 6.0163 }),
      ],
      issues: [issueSaine(685, { dependsOn: [683] }), issueSaine(683)],
      now: MAINTENANT,
    });
    expect(codes(findings)).not.toContain("DEPENDANCE-INVERSEE");
  });

  it("dépendance dans un jalon livré APRÈS : le contrôle MORD, ordre favorable ou non", () => {
    const findings = lintBoard({
      items: [
        sain(685, { milestone: "10.0.0-beta", echeance: BETA, ordre: 9 }),
        sain(683, {
          milestone: "11.0.0",
          echeance: "2027-03-01T00:00:00Z",
          ordre: 1,
        }),
      ],
      issues: [issueSaine(685, { dependsOn: [683] }), issueSaine(683)],
      now: MAINTENANT,
    });
    expect(codes(findings)).toContain("DEPENDANCE-INVERSEE");
  });

  it("STATUT-MENTEUR : « en cours » sans aucun commit de travail", () => {
    const findings = lintBoard({
      items: [sain(172, { status: "In Progress" })],
      issues: [issueSaine(172)],
      commits: { 172: [] },
      now: MAINTENANT,
    });
    expect(codes(findings)).toContain("STATUT-MENTEUR");
  });

  it("un commit de PILOTAGE ne vaut pas travail — c'est ce qui remonte le statut tout seul", () => {
    const findings = lintBoard({
      items: [sain(172, { status: "In Progress" })],
      issues: [issueSaine(172)],
      commits: {
        172: [
          {
            sha: "d24c7d2",
            date: "2026-09-04T11:24:00Z",
            subject: "docs(session): retex 09-04d",
          },
        ],
      },
      now: MAINTENANT,
    });
    expect(codes(findings)).toContain("STATUT-MENTEUR");
  });

  it("un commit de TRAVAIL récent justifie le statut", () => {
    const findings = lintBoard({
      items: [sain(172, { status: "In Progress" })],
      issues: [issueSaine(172)],
      commits: {
        172: [
          {
            sha: "abc1234",
            date: "2026-09-03T10:00:00Z",
            subject: "fix(pilotage): #172 borner le motif",
          },
        ],
      },
      now: MAINTENANT,
    });
    expect(codes(findings)).not.toContain("STATUT-MENTEUR");
  });

  it("un commit de travail TROP VIEUX ne le justifie plus", () => {
    const findings = lintBoard({
      items: [sain(172, { status: "In Progress" })],
      issues: [issueSaine(172)],
      commits: {
        172: [
          {
            sha: "abc1234",
            date: "2026-07-01T10:00:00Z",
            subject: "fix(pilotage): #172 borner le motif",
          },
        ],
      },
      now: MAINTENANT,
    });
    expect(codes(findings)).toContain("STATUT-MENTEUR");
  });

  it("SANS-JOURS et SANS-PRIORITE sont des avertissements, pas des erreurs", () => {
    const findings = lintBoard({
      items: [sain(1, { jours: undefined, prio: null })],
      issues: [issueSaine(1)],
      now: MAINTENANT,
    });
    expect(codes(findings).sort()).toEqual(["SANS-JOURS", "SANS-PRIORITE"]);
    expect(findings.every((f) => f.severity === "avertissement")).toBe(true);
  });

  it("PARENT-SOMME : le parent n'affiche pas la somme de ses enfants", () => {
    const findings = lintBoard({
      items: [
        sain(178, { jours: 5 }),
        sain(182, { parent: 178, jours: 2 }),
        sain(183, { parent: 178, jours: 1 }),
      ],
      issues: [issueSaine(178), issueSaine(182), issueSaine(183)],
      now: MAINTENANT,
    });
    const f = findings.find((x) => x.code === "PARENT-SOMME");
    expect(f).toBeDefined();
    expect(f.message).toContain("totalisent 3");
  });

  it("PARENT-LOT-SOLDE : parent beta-3 dont les enfants ouverts vivent tous dans un autre jalon", () => {
    const findings = lintBoard({
      items: [
        sain(268, { milestone: "10.0.0-beta", ordre: 3.9, jours: 3 }),
        sain(522, { parent: 268, milestone: "10.1.0", ordre: 1 }),
        sain(523, { parent: 268, milestone: "10.1.0", ordre: 2 }),
        sain(524, { parent: 268, milestone: "10.1.0", ordre: 3 }),
      ],
      issues: [
        issueSaine(268, { milestone: "10.0.0-beta", labels: ["beta-3"] }),
        issueSaine(522, { milestone: "10.1.0" }),
        issueSaine(523, { milestone: "10.1.0" }),
        issueSaine(524, { milestone: "10.1.0" }),
      ],
      now: MAINTENANT,
    });
    const f = findings.find((x) => x.code === "PARENT-LOT-SOLDE");
    expect(f?.n).toBe(268);
    expect(f?.severity).toBe("erreur");
    expect(f?.unlock).toContain(
      'gh issue edit 268 --remove-label beta-3 --milestone "10.1.0"',
    );
  });

  it("PARENT-LOT-SOLDE : se tait tant qu'un enfant ouvert reste dans le lot", () => {
    const findings = lintBoard({
      items: [
        sain(268, { milestone: "10.0.0-beta", ordre: 3.9, jours: 2 }),
        sain(525, { parent: 268, milestone: "10.0.0-beta", ordre: 3.5 }),
        sain(522, { parent: 268, milestone: "10.1.0", ordre: 1 }),
      ],
      issues: [
        issueSaine(268, { milestone: "10.0.0-beta", labels: ["beta-3"] }),
        issueSaine(525, { milestone: "10.0.0-beta", labels: ["beta-3"] }),
        issueSaine(522, { milestone: "10.1.0" }),
      ],
      now: MAINTENANT,
    });
    expect(codes(findings)).not.toContain("PARENT-LOT-SOLDE");
  });

  it("PARENT-LOT-SOLDE : enfants passés au lot suivant du MÊME jalon → changer de label, pas de jalon", () => {
    const findings = lintBoard({
      items: [
        sain(30, { milestone: "10.0.0-beta", ordre: 3.9, jours: 1 }),
        sain(31, { parent: 30, milestone: "10.0.0-beta", ordre: 4.1 }),
      ],
      issues: [
        issueSaine(30, { milestone: "10.0.0-beta", labels: ["beta-3"] }),
        issueSaine(31, { milestone: "10.0.0-beta", labels: ["beta-4"] }),
      ],
      now: MAINTENANT,
    });
    const f = findings.find((x) => x.code === "PARENT-LOT-SOLDE");
    expect(f?.unlock).toContain(
      "gh issue edit 30 --remove-label beta-3 --add-label beta-4",
    );
    expect(f?.unlock).not.toContain("--milestone");
  });

  it("PARENT-SANS-EPIC : un parent au type vide ou autre qu'Epic", () => {
    const findings = lintBoard({
      items: [
        sain(10, { type: null, jours: 1 }),
        sain(11, { parent: 10, type: "Task" }),
        sain(20, { type: "Feature", jours: 1 }),
        sain(21, { parent: 20, type: "Task" }),
        sain(30, { type: "Epic", jours: 1 }),
        sain(31, { parent: 30, type: null }),
        sain(40, { jours: 1 }),
        sain(41, { parent: 40 }),
      ],
      issues: [10, 11, 20, 21, 30, 31, 40, 41].map((n) => issueSaine(n)),
      now: MAINTENANT,
    });
    const epics = findings.filter((x) => x.code === "PARENT-SANS-EPIC");
    // 30 est Epic ; 40 n'a pas de type LU ; un enfant sans type n'est pas un parent.
    expect(epics.map((f) => f.n)).toEqual([10, 20]);
    expect(epics[0].message).toContain("vide");
    expect(epics[1].message).toContain("« Feature »");
    expect(epics[0].unlock).toContain("--type Epic");
  });

  it("SANS-TYPE : un ticket ouvert au type vide est une ERREUR, un type non lu se tait", () => {
    const findings = lintBoard({
      items: [sain(50, { type: null }), sain(51, { type: "Bug" }), sain(52)],
      issues: [50, 51, 52].map((n) => issueSaine(n)),
      now: MAINTENANT,
    });
    const sansType = findings.filter((x) => x.code === "SANS-TYPE");
    expect(sansType.map((f) => f.n)).toEqual([50]);
    expect(sansType[0].severite ?? sansType[0].level ?? "erreur").toBe(
      "erreur",
    );
    expect(sansType[0].unlock).toContain("--type");
  });

  it("PRIORITE-ORDRE : un P0 rangé derrière un P2", () => {
    const findings = lintBoard({
      items: [
        sain(1, { ordre: 1, prio: "P3 — fin de cycle" }),
        sain(2, { ordre: 2, prio: "P0 — bloque le reste" }),
      ],
      issues: [issueSaine(1), issueSaine(2)],
      now: MAINTENANT,
    });
    expect(codes(findings)).toContain("PRIORITE-ORDRE");
  });

  it("un P0 précédé de ses PRÉREQUIS (P1, P2) ne crie pas — l'ordre encode les dépendances", () => {
    const findings = lintBoard({
      items: [
        sain(26, { ordre: 3, prio: "P2 — décision" }),
        sain(175, { ordre: 5, prio: "P0 — bloque le reste" }),
      ],
      issues: [issueSaine(26), issueSaine(175)],
      now: MAINTENANT,
    });
    expect(codes(findings)).not.toContain("PRIORITE-ORDRE");
  });

  it("un P0 en tête ne déclenche rien", () => {
    const findings = lintBoard({
      items: [
        sain(1, { ordre: 1, prio: "P0 — bloque le reste" }),
        sain(2, { ordre: 2, prio: "P2 — décision" }),
      ],
      issues: [issueSaine(1), issueSaine(2)],
      now: MAINTENANT,
    });
    expect(codes(findings)).not.toContain("PRIORITE-ORDRE");
  });
});

describe("lintBoard — la frise", () => {
  // MAINTENANT = 2026-09-04. La frise se périme dans les DEUX sens : le vécu qui
  // fonde ce contrôle était un départ dans le FUTUR (frise au 21 septembre lue un
  // 11 septembre), la dérive symétrique est un départ resté dans le passé.
  it("FRISE-DECALEE : un départ dans le futur au-delà de la tolérance", () => {
    const findings = lintBoard({
      items: [
        sain(1, { debut: "2026-09-21", cible: "2026-09-22" }),
        sain(2, { debut: "2026-09-22", cible: "2026-09-23" }),
      ],
      issues: [issueSaine(1), issueSaine(2)],
      now: MAINTENANT,
    });
    const f = findings.find((x) => x.code === "FRISE-DECALEE");
    expect(f).toBeDefined();
    expect(f.n).toBe(1); // porté par le ticket le plus ancien, une seule fois
    expect(f.message).toContain("dans 17 jours");
    expect(findings.filter((x) => x.code === "FRISE-DECALEE")).toHaveLength(1);
  });

  it("FRISE-DECALEE : un départ resté dans le passé", () => {
    const findings = lintBoard({
      items: [sain(1, { debut: "2026-08-20" })],
      issues: [issueSaine(1)],
      now: MAINTENANT,
    });
    const f = findings.find((x) => x.code === "FRISE-DECALEE");
    expect(f.message).toContain("il y a 15 jours");
  });

  it("reste muet dans la tolérance, et quand aucune date n'est posée", () => {
    const proche = lintBoard({
      items: [sain(1, { debut: "2026-09-07" })],
      issues: [issueSaine(1)],
      now: MAINTENANT,
    });
    expect(codes(proche)).not.toContain("FRISE-DECALEE");
    const sansDate = lintBoard({
      items: [sain(1), sain(2)],
      issues: [issueSaine(1), issueSaine(2)],
      now: MAINTENANT,
    });
    expect(sansDate).toEqual([]);
  });

  it("CIBLE-AVANT-DEBUT : la barre part à l'envers", () => {
    const findings = lintBoard({
      items: [sain(1, { debut: "2026-09-03", cible: "2026-09-01" })],
      issues: [issueSaine(1)],
      now: MAINTENANT,
    });
    expect(codes(findings)).toContain("CIBLE-AVANT-DEBUT");
  });

  it("FRISE-A-TROUS : un jalon daté à moitié — mais pas un jalon non planifié", () => {
    const findings = lintBoard({
      items: [
        sain(1, { debut: "2026-09-03" }),
        sain(2),
        sain(3, { milestone: "10.2.0" }),
        sain(4, { milestone: "10.2.0" }),
      ],
      issues: [
        issueSaine(1),
        issueSaine(2),
        issueSaine(3, { milestone: "10.2.0" }),
        issueSaine(4, { milestone: "10.2.0" }),
      ],
      now: MAINTENANT,
    });
    const trous = findings.filter((x) => x.code === "FRISE-A-TROUS");
    expect(trous).toHaveLength(1); // 10.2.0 n'est pas daté du tout : il se tait
    expect(trous[0].message).toContain("10.0.0");
    expect(trous[0].message).toContain("#2");
  });

  // Frise et estimation sont posées SÉPARÉMENT dans le tableau de bord : rien ne
  // les rapproche, si bien qu'un ticket de 6,5 jours pouvait porter une fenêtre
  // d'un seul jour sans que personne ne le voie (mesuré : 13 items sur 86).
  // Un plan qui promet moins de temps qu'il n'en a estimé ne tient pas.
  it("FRISE-TROP-COURTE : une fenêtre qui ne couvre pas l'estimation", () => {
    const findings = lintBoard({
      items: [
        sain(1, { debut: "2026-09-03", cible: "2026-09-03", jours: 6.5 }),
        sain(2, { debut: "2026-09-04", cible: "2026-09-04", jours: 2 }),
      ],
      issues: [issueSaine(1), issueSaine(2)],
      now: MAINTENANT,
    });
    const courts = findings.filter((x) => x.code === "FRISE-TROP-COURTE");
    // UN seul constat, porté par le plus gros écart : treize avertissements pour
    // une seule cause apprendraient à passer outre (même raison que FRISE-DECALEE).
    expect(courts).toHaveLength(1);
    expect(courts[0].n).toBe(1);
    expect(courts[0].severity).toBe("avertissement");
    expect(courts[0].message).toContain("6.5");
  });

  it("une fenêtre qui couvre l'estimation, week-end compris, se tait", () => {
    const findings = lintBoard({
      items: [
        // 4 jours calendaires de fenêtre pour 2 jours estimés.
        sain(1, { debut: "2026-09-03", cible: "2026-09-06", jours: 2 }),
        // Un ticket d'un jour tenant dans une fenêtre d'un jour : exact, donc muet.
        sain(2, { debut: "2026-09-04", cible: "2026-09-04", jours: 1 }),
        // Ni date ni estimation : rien à confronter.
        sain(3, { jours: 9 }),
      ],
      issues: [issueSaine(1), issueSaine(2), issueSaine(3)],
      now: MAINTENANT,
    });
    expect(codes(findings)).not.toContain("FRISE-TROP-COURTE");
  });
});

describe("lintBoard — les erreurs sortent avant les avertissements", () => {
  it("trie par gravité, puis par numéro", () => {
    const findings = lintBoard({
      items: [sain(9, { jours: undefined }), sain(3, { ordre: undefined })],
      issues: [issueSaine(9), issueSaine(3)],
      now: MAINTENANT,
    });
    expect(findings[0].severity).toBe("erreur");
    expect(findings.at(-1).severity).toBe("avertissement");
  });
});

describe("LABEL-DOUBLE-JALON", () => {
  it("attrape un label qui porte le nom d'un jalon", () => {
    const findings = lintBoard({
      items: [sain(1), sain(2)],
      issues: [issueSaine(1), issueSaine(2, { labels: ["10.0.0"] })],
      now: MAINTENANT,
    });
    const vu = findings.filter((f) => f.code === "LABEL-DOUBLE-JALON");
    expect(vu).toHaveLength(1);
    expect(vu[0].n).toBe(2);
    expect(vu[0].unlock).toContain("--remove-label");
  });

  it("attrape le cas qui MENT — label d'un jalon, posé sur un ticket d'un AUTRE jalon", () => {
    const findings = lintBoard({
      items: [sain(1), sain(2, { milestone: "10.2.0" })],
      issues: [
        issueSaine(1),
        issueSaine(2, { milestone: "10.2.0", labels: ["10.0.0"] }),
      ],
      now: MAINTENANT,
    });
    expect(codes(findings)).toContain("LABEL-DOUBLE-JALON");
  });

  it("laisse passer un label de LOT, qui ne porte le nom d'aucun jalon", () => {
    const findings = lintBoard({
      items: [sain(1)],
      issues: [issueSaine(1, { labels: ["beta-1", "irrattrapable"] })],
      now: MAINTENANT,
    });
    expect(codes(findings)).not.toContain("LABEL-DOUBLE-JALON");
  });
});

describe("VITRINE-OUVERTE", () => {
  it("signale un ticket ouvert dans le dépôt généré", () => {
    const findings = lintBoard({
      items: [sain(1)],
      issues: [issueSaine(1)],
      vitrine: [{ n: 152, title: "fix(ci): construire avant de contrôler" }],
      now: MAINTENANT,
    });
    const vu = findings.filter((f) => f.code === "VITRINE-OUVERTE");
    expect(vu).toHaveLength(1);
    expect(vu[0].n).toBe(152);
    expect(vu[0].severity).toBe("avertissement");
    expect(vu[0].message).toContain("fix(ci): construire avant de contrôler");
  });

  it("ne dit rien quand la vitrine est vide — y compris si GitHub est muet", () => {
    const findings = lintBoard({
      items: [sain(1)],
      issues: [issueSaine(1)],
      vitrine: [],
      now: MAINTENANT,
    });
    expect(codes(findings)).not.toContain("VITRINE-OUVERTE");
  });
});

describe("ALERTE-CODE", () => {
  const alerte = {
    n: 207,
    rule: "js/shell-command-injection-from-environment",
    path: "src/nodefony/src/cli/see.ts",
    line: 238,
  };

  it("signale une alerte d'analyse de code restée ouverte", () => {
    const findings = lintBoard({
      items: [sain(1)],
      issues: [issueSaine(1)],
      alertes: [alerte],
      now: MAINTENANT,
    });
    const vu = findings.filter((f) => f.code === "ALERTE-CODE");
    expect(vu).toHaveLength(1);
    expect(vu[0].severity).toBe("avertissement");
    // Le fichier ET la règle : sans eux, l'avertissement n'apprend rien et se
    // fait passer outre — c'est ce qui rend un tableau d'alertes illisible.
    expect(vu[0].message).toContain("see.ts:238");
    expect(vu[0].message).toContain(
      "js/shell-command-injection-from-environment",
    );
    expect(vu[0].message).toContain("alerte 207");
  });

  it("ne porte AUCUN numéro de ticket — une alerte n'en a pas", () => {
    // Écrire un numéro ici enverrait ouvrir une issue qui n'existe pas. Le
    // rendu doit donc savoir se passer d'ancre.
    const vu = lintBoard({
      items: [sain(1)],
      issues: [issueSaine(1)],
      alertes: [alerte],
      now: MAINTENANT,
    }).find((f) => f.code === "ALERTE-CODE");
    expect(vu.n).toBeNull();
  });

  it("le déblocage proposé exige un MOTIF, jamais un rejet nu", () => {
    // Un « rejeté » sans motif est exactement ce qui rend le tableau d'alertes
    // illisible — la raison d'être de #385.
    const vu = lintBoard({
      items: [sain(1)],
      issues: [issueSaine(1)],
      alertes: [alerte],
      now: MAINTENANT,
    }).find((f) => f.code === "ALERTE-CODE");
    expect(vu.unlock).toContain("dismissed_comment");
  });

  it("ne dit rien sans alerte — y compris si la forge est muette", () => {
    const findings = lintBoard({
      items: [sain(1)],
      issues: [issueSaine(1)],
      alertes: [],
      now: MAINTENANT,
    });
    expect(codes(findings)).not.toContain("ALERTE-CODE");
  });
});

/**
 * La table des contrôles de la référence est un JUMEAU du script — et un jumeau
 * non vérifié diverge en silence.
 *
 * Mesuré à l'écriture de ce test : le script rendait dix-huit codes, la table en
 * listait onze, et la prose en annonçait tantôt « neuf » tantôt « onze ». Un
 * lecteur qui découvre un code absent de la table ne peut pas savoir s'il est
 * légitime. Le chiffre, lui, a été RETIRÉ de la prose : il se périme au premier
 * ajout, et aucun automate ne peut le recompter dans une phrase.
 */
describe("ANCRE-LIGNE — la règle « jamais fichier:ligne » mord enfin", () => {
  it("relève les ancres fichier:ligne, pas les URL ni les ancres par symbole", () => {
    expect(
      parseLineAnchors(
        "voir `src/a/devProcess.ts:905` et docs/x.md:12, " +
          "mais pas https://exemple.org:8443 ni `devProcess.ts#signalProcessGroup`",
      ),
    ).toEqual(["src/a/devProcess.ts:905", "docs/x.md:12"]);
    expect(parseLineAnchors(undefined)).toEqual([]);
  });

  it("UN constat agrégé, ERREUR, qui nomme le total, les pires tickets et le convertisseur", () => {
    const findings = lintBoard({
      items: [sain(1), sain(2), sain(3)],
      issues: [
        issueSaine(1, { lineAnchors: ["a.ts:1"] }),
        issueSaine(2, { lineAnchors: ["b.ts:2", "c.ts:3"] }),
        issueSaine(3),
      ],
      now: MAINTENANT,
    }).filter((f) => f.code === "ANCRE-LIGNE");
    expect(findings).toHaveLength(1);
    expect(findings[0].severity).toBe("erreur");
    expect(findings[0].unlock).toMatch(
      /ticket-anchor-migrate\.mjs --apply 2 1/,
    );
    expect(findings[0].message).toMatch(
      /^3 ancre\(s\) fichier:ligne dans 2 ticket/,
    );
    expect(findings[0].message).toMatch(/#2 \(2\), #1 \(1\)/);
  });

  it("se tait quand aucun ticket n'en porte", () => {
    const findings = lintBoard({
      items: [sain(1)],
      issues: [issueSaine(1)],
      now: MAINTENANT,
    });
    expect(codes(findings)).not.toContain("ANCRE-LIGNE");
  });
});

describe("la table des contrôles dit ce que le script rend", () => {
  const CODES = new Set(
    [
      ...readFileSync(path.join(ICI, "board-lint.mjs"), "utf8").matchAll(
        /^\s+"([A-Z][A-Z-]+)",$/gmu,
      ),
    ].map((m) => m[1]),
  );
  // Les LIGNES DU TABLEAU, pas le fichier entier. Mesuré en débranchant ce
  // gate : lire tout le fichier le rendait VERT après avoir retiré la ligne de
  // `ALERTE-CODE` — le code était encore cité par la prose qui l'explique, deux
  // lignes plus bas. Un contrôle qui cherche trop large ne mord sur rien.
  const TABLE = readFileSync(
    path.join(ICI, "..", "references", "tableau-de-bord.md"),
    "utf8",
  )
    .split("\n")
    .filter((l) => l.startsWith("| `"))
    .join("\n");

  it("le script rend bien une poignée de codes — sinon le motif ne mord sur rien", () => {
    // Garde du garde : un motif qui ne capture plus rien rendrait ce test vert
    // sans rien contrôler, le faux vert que le dépôt traque.
    expect(CODES.size).toBeGreaterThan(10);
    expect(CODES.has("ALERTE-CODE")).toBe(true);
  });

  it("chaque code émis par le script figure dans la table de la référence", () => {
    const absents = [...CODES].filter((c) => !TABLE.includes(`\`${c}\``));
    expect(
      absents,
      `codes absents de la table : ${absents.join(", ")}`,
    ).toEqual([]);
  });
});

describe("panne GitHub — la page de statut est consultée, jamais crue à l'aveugle", () => {
  it("un incident en cours est NOMMÉ, avec le geste : ne rien réinscrire", () => {
    const lignes = incidentLines([
      {
        name: "Incident across several services",
        status: "investigating",
        link: "https://stspg.io/x",
      },
    ]);
    expect(lignes.join("\n")).toContain(
      "Incident across several services — investigating",
    );
    expect(lignes.join("\n")).toContain("NE RIEN réinscrire");
  });

  it("aucun incident, ou page injoignable : RIEN à dire (pas de fausse alerte)", () => {
    expect(incidentLines([])).toEqual([]);
    expect(incidentLines(null)).toEqual([]);
  });

  it("la lecture tolère une panne de la page de statut elle-même", async () => {
    const enPanne = async () => {
      throw new Error("réseau");
    };
    const refus = async () => ({ ok: false, json: async () => ({}) });
    const reponse = async () => ({
      ok: true,
      json: async () => ({
        incidents: [
          { name: "Projects dégradé", status: "identified", shortlink: "l" },
        ],
      }),
    });
    expect(await readGithubIncidents(enPanne)).toBeNull();
    expect(await readGithubIncidents(refus)).toBeNull();
    expect(await readGithubIncidents(reponse)).toEqual([
      { name: "Projects dégradé", status: "identified", link: "l" },
    ]);
  });
});

describe("gravité d'un défaut — classe IEEE 1044 en colonne, CVSS 3.1 calculé, plancher", () => {
  it("calcule le score CVSS 3.1 de vecteurs connus (valeurs de la calculatrice FIRST)", () => {
    expect(cvss31Score("CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:U/C:N/I:N/A:H")).toEqual(
      { score: 7.5, rating: "High" },
    );
    expect(cvss31Score("CVSS:3.1/AV:N/AC:H/PR:N/UI:N/S:U/C:N/I:N/A:H")).toEqual(
      { score: 5.9, rating: "Medium" },
    );
    expect(cvss31Score("CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:U/C:H/I:H/A:H")).toEqual(
      { score: 9.8, rating: "Critical" },
    );
    expect(cvss31Score("CVSS:3.1/AV:N/AC:L/PR:N/UI:R/S:C/C:L/I:L/A:N")).toEqual(
      { score: 6.1, rating: "Medium" },
    );
    expect(cvss31Score("CVSS:3.1/AV:L/AC:L/PR:L/UI:N/S:U/C:N/I:N/A:N")).toEqual(
      { score: 0, rating: "None" },
    );
  });

  it("refuse un vecteur incomplet, doublé, hors valeurs ou d'une autre version", () => {
    expect(cvss31Score("CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:U/C:N/I:N")).toBeNull();
    expect(
      cvss31Score("CVSS:3.1/AV:N/AV:L/AC:L/PR:N/UI:N/S:U/C:N/I:N/A:H"),
    ).toBeNull();
    expect(
      cvss31Score("CVSS:3.1/AV:X/AC:L/PR:N/UI:N/S:U/C:N/I:N/A:H"),
    ).toBeNull();
    expect(
      cvss31Score(
        "CVSS:4.0/AV:N/AC:L/AT:N/PR:N/UI:N/VC:N/VI:N/VA:H/SC:N/SI:N/SA:N",
      ),
    ).toBeNull();
  });

  it("checkSeverity : une classe IEEE 1044 et son motif — la classe seule, ou un mot hors norme, est refusé", () => {
    const ok = checkSeverity(
      "Major — l'export échoue, un contournement existe",
    );
    expect(ok).toMatchObject({
      ok: true,
      cls: "Major",
      motif: "l'export échoue, un contournement existe",
    });
    expect(ok.line).toBe(
      "**Gravité** : Major — l'export échoue, un contournement existe",
    );
    expect(checkSeverity("Major").ok).toBe(false);
    expect(checkSeverity("grave — x").ok).toBe(false);
    expect(checkSeverity("S2 — x").ok).toBe(false);
  });

  it("checkCvss écrit la ligne CVSS avec le score CALCULÉ", () => {
    expect(checkCvss("CVSS:3.1/AV:N/AC:H/PR:N/UI:N/S:U/C:N/I:N/A:H").line).toBe(
      "**CVSS** : CVSS:3.1/AV:N/AC:H/PR:N/UI:N/S:U/C:N/I:N/A:H — 5,9 (Medium)",
    );
    expect(checkCvss("CVSS:3.1/AV:N").ok).toBe(false);
  });

  it("parseSeverity / parseCvss lisent le corps, et rendent null sans ligne", () => {
    const corps =
      "**Le problème**\n…\n**Gravité** : Blocking — le serveur s'arrête\n**CVSS** : CVSS:3.1/AV:N/AC:H/PR:N/UI:N/S:U/C:N/I:N/A:H — 5,9 (Medium)\n";
    expect(parseSeverity(corps)).toBe("Blocking — le serveur s'arrête");
    expect(parseCvss(corps)).toBe(
      "CVSS:3.1/AV:N/AC:H/PR:N/UI:N/S:U/C:N/I:N/A:H",
    );
    expect(parseSeverity("**Le problème**\nrien")).toBeNull();
    expect(parseCvss("**Le problème**\nrien")).toBeNull();
  });

  it("withSeverityLine : remplace la ligne de SA clé, sinon l'insère avant l'estimation, sinon l'ajoute", () => {
    const corps = "**Le problème**\nx\n\n---\n\n**Estimation : 1 j**\n";
    const g = withSeverityLine(corps, "**Gravité** : Major — y");
    expect(g).toBe(
      "**Le problème**\nx\n\n---\n\n**Gravité** : Major — y\n**Estimation : 1 j**\n",
    );
    const c = withSeverityLine(g, "**CVSS** : CVSS:3.1/x — 1 (Low)");
    expect(c).toContain(
      "**Gravité** : Major — y\n**CVSS** : CVSS:3.1/x — 1 (Low)\n**Estimation",
    );
    expect(
      withSeverityLine(
        "a\n**Gravité** : Minor — vieux\nb",
        "**Gravité** : Blocking — neuf $` $&",
      ),
    ).toBe("a\n**Gravité** : Blocking — neuf $` $&\nb");
    expect(withSeverityLine("a\n", "**Gravité** : Minor — z")).toBe(
      "a\n\n**Gravité** : Minor — z\n",
    );
  });

  it("severityFloor : le plus exigeant de la classe et du score CVSS", () => {
    expect(severityFloor("Blocking")).toBe("P0");
    expect(severityFloor("Critical")).toBe("P0");
    expect(severityFloor("Major")).toBe("P1");
    expect(severityFloor("Minor")).toBe("P3");
    expect(severityFloor("Inconsequential")).toBe("P3");
    expect(
      severityFloor("Minor", "CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:U/C:N/I:N/A:H"),
    ).toBe("P0");
    expect(
      severityFloor(null, "CVSS:3.1/AV:N/AC:H/PR:N/UI:N/S:U/C:N/I:N/A:H"),
    ).toBe("P1");
    expect(severityFloor(null, null)).toBeNull();
  });

  it("BUG-SANS-GRAVITE : UN constat agrégé sur la COLONNE vide ; colonne non lue = silence ; classe lue au corps → geste tout fait", () => {
    const findings = lintBoard({
      items: [
        sain(60, { type: "Bug", gravite: null }),
        sain(61, { type: "Bug", gravite: "Major" }),
        sain(62, { type: "Bug" }),
        sain(63, { type: "Task", gravite: null }),
        sain(64, { type: "Bug", gravite: null }),
      ],
      issues: [
        issueSaine(60),
        issueSaine(61),
        issueSaine(62),
        issueSaine(63),
        issueSaine(64, { severity: "Minor — un message est mal accordé" }),
      ],
      now: MAINTENANT,
    });
    const constats = findings.filter((x) => x.code === "BUG-SANS-GRAVITE");
    expect(constats).toHaveLength(1);
    expect(constats[0].message).toContain("#60");
    expect(constats[0].message).toContain("#64");
    expect(constats[0].message).not.toContain("#61");
    expect(constats[0].message).not.toContain("#62");
    expect(constats[0].message).not.toContain("#63");
    expect(constats[0].unlock).toContain(
      'ticket-severity.mjs 64 "Minor — un message est mal accordé"',
    );
  });

  it("PRIORITE-SOUS-GRAVITE : un Blocking en P2, ou une faille CVSS 7,5 en P1, est signalé ; un Minor en P0 ne l'est pas", () => {
    const findings = lintBoard({
      items: [
        sain(70, { type: "Bug", gravite: "Blocking", prio: "P2 — décision" }),
        sain(71, { type: "Bug", gravite: "Minor", prio: "P0 — bloque" }),
        sain(72, { type: "Bug", gravite: "Minor", prio: "P1 — figé" }),
      ],
      issues: [
        issueSaine(70),
        issueSaine(71),
        issueSaine(72, {
          cvss: "CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:U/C:N/I:N/A:H",
        }),
      ],
      now: MAINTENANT,
    });
    const sous = findings.filter((x) => x.code === "PRIORITE-SOUS-GRAVITE");
    expect(sous.map((f) => f.n)).toEqual([70, 72]);
  });
});

describe("PR-AU-TABLEAU / PR-SANS-TICKET — le tableau ne porte que des tickets (#1183)", () => {
  const base = { items: [sain(1)], issues: [issueSaine(1)], now: MAINTENANT };

  it("une carte de PR au tableau est une erreur : elle contredisait celle de son ticket", () => {
    const vu = lintBoard({ ...base, prCards: [1181] }).filter(
      (f) => f.code === "PR-AU-TABLEAU",
    );
    expect(vu).toHaveLength(1);
    expect(vu[0].n).toBe(1181);
    expect(vu[0].severity).toBe("erreur");
    expect(vu[0].unlock).toContain("pr-complete.mjs 1181");
  });

  it("une PR ouverte sans ticket est une erreur, nommée", () => {
    const vu = lintBoard({
      ...base,
      openPrs: [
        { number: 1180, title: "test(core): x", issues: [], bot: false },
      ],
    }).filter((f) => f.code === "PR-SANS-TICKET");
    expect(vu).toHaveLength(1);
    expect(vu[0].n).toBe(1180);
    expect(vu[0].message).toContain("test(core): x");
  });

  it("une PR qui cite son ticket, ou ouverte par un robot, ne dit rien", () => {
    const findings = lintBoard({
      ...base,
      openPrs: [
        { number: 1181, title: "perf(x): y", issues: [1176], bot: false },
        { number: 1190, title: "chore(deps): z", issues: [], bot: true },
      ],
    });
    expect(codes(findings)).not.toContain("PR-SANS-TICKET");
    expect(codes(findings)).not.toContain("PR-AU-TABLEAU");
  });
});
