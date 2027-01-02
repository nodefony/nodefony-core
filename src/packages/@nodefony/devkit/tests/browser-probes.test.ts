import { EventEmitter } from "node:events";
import { describe, it, expect } from "vitest";
import { chargerModule, fonctionDe } from "./browser-outils";

/**
 * Ce que ces tests prouvent : la grammaire de la ligne de commande des sondes
 * REFUSE ce qui doit l'être — une famille inconnue, une sonde malformée, une
 * largeur absurde — au lieu de l'avaler.
 *
 * Le cas « toString » n'est pas un caprice : une allowlist interrogée par `in`
 * accepte toute propriété héritée du prototype, et une « famille » toString
 * passerait sans exister. Le test tient l'implémentation à `Object.hasOwn`.
 */
const probes = await chargerModule(
  "../skills/nodefony-browser/scripts/lib/probes.mjs",
);

interface IParseFamilies {
  kept: string[];
  unknown: string[];
}
interface IParseProbes {
  probes: { label: string; sel: string }[];
  rejected: string[];
}
interface IParseWidths {
  widths: number[];
  invalidWidths: string[];
}

const FAMILIES = probes["FAMILIES"] as Record<string, string>;
const parseFamilies = fonctionDe<
  (raw: string | undefined, fallback?: string[]) => IParseFamilies
>(probes, "parseFamilies");
const parseProbes = fonctionDe<(raw: string | undefined) => IParseProbes>(
  probes,
  "parseProbes",
);
const parseWidths = fonctionDe<(raw: string | undefined) => IParseWidths>(
  probes,
  "parseWidths",
);

interface IParseWaitMs {
  waitMs: number;
  invalid: string | null;
}

const parseWaitMs = fonctionDe<(raw: string | undefined) => IParseWaitMs>(
  probes,
  "parseWaitMs",
);
const verdictGlobal = fonctionDe<(verdicts: string[]) => string>(
  probes,
  "verdictGlobal",
);
const median = fonctionDe<(values: number[]) => number | null>(
  probes,
  "median",
);
const roundMs = fonctionDe<(ms: number) => number>(probes, "roundMs");
const browserOrder = fonctionDe<(explicit: string | undefined) => string[]>(
  probes,
  "browserOrder",
);
const browserEngine = fonctionDe<
  (name: string) => { engine: string; channel: string | undefined }
>(probes, "browserEngine");
const authStateName = fonctionDe<
  (login: string | undefined, origin?: string) => string
>(probes, "authStateName");
const colorSchemeLaunchArgs = fonctionDe<(schema: string | null) => string[]>(
  probes,
  "colorSchemeLaunchArgs",
);
const captureSlug = fonctionDe<(page: string) => string>(probes, "captureSlug");
const environmentDefaults = fonctionDe<
  (stage: { inContainer: boolean; base?: string; out?: string }) => {
    base: string;
    out: string;
  }
>(probes, "environmentDefaults");
const parseColorScheme = fonctionDe<
  (raw: string | undefined) => {
    schema: string | null;
    invalid: string | null;
  }
>(probes, "parseColorScheme");
const parseReducedMotion = fonctionDe<
  (raw: string | undefined) => {
    motion: string | null;
    invalid: string | null;
  }
>(probes, "parseReducedMotion");
const stampedName = fonctionDe<
  (prefix: string, at: Date, pid: number, ext: string) => string
>(probes, "stampedName");
const parseCut = fonctionDe<
  (raw: string | undefined) => {
    cut: { at: number; duration: number } | null;
    invalid: string | null;
  }
>(probes, "parseCut");
const sendableCloseCode = fonctionDe<(code: number) => number>(
  probes,
  "sendableCloseCode",
);
const pageExpression = fonctionDe<(raw: string | undefined) => string>(
  probes,
  "pageExpression",
);
const parseStorage = fonctionDe<
  (raw: string | undefined) => {
    entries: { key: string; value: string }[];
    rejected: string[];
  }
>(probes, "parseStorage");
// Le rapport d'axe-core est une structure ouverte et versionnée par son
// éditeur : la modéliser en détail ici périmerait au premier changement de
// leur schéma. Le contrat qu'on éprouve est celui de NOTRE résumé.
const summarizeLighthouse = fonctionDe<(lhr: any, threshold?: number) => any>(
  probes,
  "summarizeLighthouse",
);
const summarizeAxe = fonctionDe<(report: any) => any>(probes, "summarizeAxe");

describe("parseFamilies — l'allowlist", () => {
  it("retient les familles connues, dans l'ordre demandé", () => {
    expect(parseFamilies("a11y, perf")).toEqual({
      kept: ["a11y", "perf"],
      unknown: [],
    });
  });

  it("« toutes » déplie l'allowlist entière", () => {
    expect(parseFamilies("toutes").kept).toEqual(Object.keys(FAMILIES));
  });

  it("vide rend le défaut, sans invention", () => {
    expect(parseFamilies(undefined, ["rendu"]).kept).toEqual(["rendu"]);
    expect(parseFamilies("", []).kept).toEqual([]);
  });

  it("sens négatif : une famille inconnue est RENDUE, jamais avalée", () => {
    const r = parseFamilies("a11y,inexistante");
    expect(r.kept).toEqual(["a11y"]);
    expect(r.unknown).toEqual(["inexistante"]);
  });

  it("sens négatif : « toString » n'est PAS une famille (piège du prototype)", () => {
    expect(parseFamilies("toString").unknown).toEqual(["toString"]);
  });

  it("notifications est une famille : la permission et le relevé s’activent par elle", () => {
    expect(parseFamilies("notifications")).toEqual({
      kept: ["notifications"],
      unknown: [],
    });
  });

  it("dédoublonne", () => {
    expect(parseFamilies("perf,perf").kept).toEqual(["perf"]);
  });
});

describe("parseProbes — libellé=sélecteur", () => {
  it("découpe les entrées bien formées", () => {
    expect(parseProbes("titre=h1, bouton=button[type=submit]")).toEqual({
      probes: [
        { label: "titre", sel: "h1" },
        { label: "bouton", sel: "button[type=submit]" },
      ],
      rejected: [],
    });
  });

  it("sens négatif : une entrée malformée est RENDUE, jamais avalée", () => {
    const r = parseProbes("sansEgal,=h1,ok=body");
    expect(r.probes).toEqual([{ label: "ok", sel: "body" }]);
    expect(r.rejected).toEqual(["sansEgal", "=h1"]);
  });

  it("vide rend vide", () => {
    expect(parseProbes(undefined)).toEqual({ probes: [], rejected: [] });
  });
});

describe("parseWidths — largeurs d'écran", () => {
  it("retient des entiers plausibles, dédoublonnés", () => {
    expect(parseWidths("360,768,360")).toEqual({
      widths: [360, 768],
      invalidWidths: [],
    });
  });

  it("sens négatif : zéro, négatif, texte et hors bornes sont RENDUS invalides", () => {
    const r = parseWidths("0,-5,abc,10000,240,4000");
    expect(r.widths).toEqual([240, 4000]);
    expect(r.invalidWidths).toEqual(["0", "-5", "abc", "10000"]);
  });
});

describe("parseWaitMs — délai d'attente d'une action (#1037)", () => {
  it("absent ou vide : 15 s", () => {
    expect(parseWaitMs(undefined)).toEqual({ waitMs: 15000, invalid: null });
    expect(parseWaitMs("  ")).toEqual({ waitMs: 15000, invalid: null });
  });

  it("retient un entier de millisecondes dans les bornes", () => {
    expect(parseWaitMs("60000")).toEqual({ waitMs: 60000, invalid: null });
    expect(parseWaitMs("1000").waitMs).toBe(1000);
    expect(parseWaitMs("600000").waitMs).toBe(600000);
  });

  it("sens négatif : texte, unité, décimal et hors bornes sont RENDUS invalides, jamais avalés", () => {
    for (const raw of ["abc", "60s", "1500.5", "999", "600001", "-1"]) {
      expect(parseWaitMs(raw), raw).toEqual({ waitMs: 15000, invalid: raw });
    }
  });
});

describe("verdictGlobal — l'agrégat n'efface jamais une alerte", () => {
  it("OK seulement si tout est OK", () => {
    expect(verdictGlobal(["OK", "OK"])).toBe("OK");
  });

  it("sens négatif : une seule ALERTE suffit à basculer", () => {
    expect(verdictGlobal(["OK", "ALERTE", "OK"])).toBe("ALERTE");
  });

  it("un verdict non-OK inconnu bascule aussi — le doute n'est pas un OK", () => {
    expect(verdictGlobal(["OK", "REFUSÉ"])).toBe("ALERTE");
  });

  it("une DONNÉE (notifications levées ou non) ne juge pas la page", () => {
    expect(verdictGlobal(["OK", "LEVÉES"])).toBe("OK");
    expect(verdictGlobal(["AUCUNE", "ALERTE"])).toBe("ALERTE");
  });

  it("seulement des données : aucun verdict de page", () => {
    expect(verdictGlobal(["LEVÉES"])).toBeNull();
    expect(verdictGlobal([])).toBeNull();
  });
});

describe("median — la statistique d'un RTT", () => {
  it("série vide rend null, jamais un zéro inventé", () => {
    expect(median([])).toBeNull();
  });

  it("impaire : l'élément central ; paire : la moyenne des deux centraux", () => {
    expect(median([3, 1, 2])).toBe(2);
    expect(median([4, 1, 3, 2])).toBe(2.5);
  });

  it("sens négatif : un aberrant ne déplace PAS la médiane (c'est son intérêt)", () => {
    expect(median([2, 3, 2, 3, 5000])).toBe(3);
  });

  it("ne mute pas la série d'entrée", () => {
    const serie = [3, 1, 2];
    median(serie);
    expect(serie).toEqual([3, 1, 2]);
  });
});

describe("roundMs — un RTT local n'est pas nul", () => {
  it("🔴 un aller-retour sous 0,5 ms reste POSITIF (vécu CI : médiane 0)", () => {
    const serie = [0.31, 0.27, 0.42, 0.29, 0.35].map(roundMs);
    expect(serie.every((ms) => ms > 0)).toBe(true);
    expect(median(serie)).toBe(0.31);
  });

  it("arrondit au centième, sans inventer de précision", () => {
    expect(roundMs(0.123456)).toBe(0.12);
    expect(roundMs(12.345678)).toBe(12.35);
    expect(roundMs(0)).toBe(0);
  });
});

/**
 * Ce que ces tests prouvent : le choix du THÈME ne s'improvise pas.
 *
 * Un défaut d'interface peut n'exister que dans un schéma de couleurs — vécu :
 * un libellé de menu à 1,62:1 en clair, impeccable en sombre. La sonde doit
 * donc pouvoir DEMANDER un thème ; et si elle accepte en silence une valeur
 * qu'elle ne sait pas appliquer, elle mesure l'autre thème en croyant tenir
 * celui-là — le pire des verdicts, un vert qui n'a rien vu.
 */
describe("parseColorScheme — demander un thème, ou refuser", () => {
  it("rien de demandé ne force rien — null, pas un défaut inventé", () => {
    expect(parseColorScheme(undefined).schema).toBeNull();
    expect(parseColorScheme("").schema).toBeNull();
  });

  it("accepte les valeurs de la média query standard, casse comprise", () => {
    expect(parseColorScheme("light").schema).toBe("light");
    expect(parseColorScheme(" DARK ").schema).toBe("dark");
    expect(parseColorScheme("no-preference").schema).toBe("no-preference");
  });

  it("sens négatif : une valeur inconnue est RENDUE, jamais avalée", () => {
    const r = parseColorScheme("sombre");
    expect(r.schema).toBeNull();
    expect(r.invalid).toBe("sombre");
  });

  it("le vocabulaire d'une bibliothèque n'est pas celui de la norme", () => {
    // « auto » est courant dans les trousses d'interface, absent de la norme.
    expect(parseColorScheme("auto").invalid).toBe("auto");
  });
});

/**
 * Ce que ces tests prouvent : une coupure malformée est REFUSÉE. Avalée, elle
 * ferait observer une page jamais coupée en croyant avoir éprouvé sa reprise.
 */
/**
 * Ce que ces tests prouvent : une forme fonction est APPELÉE. Passée telle
 * quelle à `page.evaluate`, elle ne serait que DÉFINIE — une attente réussirait
 * toujours, une lecture rendrait `undefined`.
 */
describe("pageExpression — une expression évaluable dans la page", () => {
  it("rien de demandé, rien à évaluer", () => {
    expect(pageExpression(undefined)).toBe("");
    expect(pageExpression("  ")).toBe("");
  });

  it("une expression nue passe telle quelle", () => {
    expect(pageExpression("document.title")).toBe("document.title");
  });

  it("sens négatif : les formes fonction sont APPELÉES, jamais seulement définies", () => {
    expect(pageExpression("() => 1")).toBe("(() => 1)()");
    expect(pageExpression(" async () => 1")).toBe("(async () => 1)()");
    expect(pageExpression("function () { return 1 }")).toBe(
      "(function () { return 1 })()",
    );
  });
});

describe("parseCut — une coupure réseau demandée, ou refusée", () => {
  it("rien de demandé ne coupe rien", () => {
    expect(parseCut(undefined)).toEqual({ cut: null, invalid: null });
    expect(parseCut(" ")).toEqual({ cut: null, invalid: null });
  });

  it("début et durée en millisecondes", () => {
    expect(parseCut("4000:3000").cut).toEqual({ at: 4000, duration: 3000 });
    expect(parseCut("0:500").cut).toEqual({ at: 0, duration: 500 });
  });

  it("sens négatif : forme inconnue, durée nulle ou négative → rendue", () => {
    for (const raw of ["4000", "4s:3s", "-1:300", "4000:0", "4000:3000:1"])
      expect(parseCut(raw)).toEqual({ cut: null, invalid: raw });
  });
});

/**
 * Ce que ces tests prouvent : la sonde ne demande jamais au navigateur une
 * fermeture qu'il refuserait EN SILENCE — la connexion réelle resterait ouverte.
 */
describe("sendableCloseCode — un navigateur ne ferme pas avec n'importe quel code", () => {
  it("garde 1000 et la plage applicative 3000-4999", () => {
    for (const c of [1000, 3000, 4001, 4999])
      expect(sendableCloseCode(c)).toBe(c);
  });

  it("sens négatif : codes réservés au protocole → 1000", () => {
    for (const c of [1001, 1005, 1006, 1011, 2999, 5000])
      expect(sendableCloseCode(c)).toBe(1000);
  });
});

/**
 * Ce que ces tests prouvent : la clé de stockage vient de l'APPELANT.
 *
 * Une application qui mémorise son thème n'obéit plus à `prefers-color-scheme`,
 * et la clé qu'elle emploie lui appartient. Coder celle d'une bibliothèque
 * rendrait la sonde juste pour une seule et faussement rassurante pour toutes
 * les autres.
 */
describe("parseStorage — la précision vit dans l'argument", () => {
  it("découpe des entrées clé=valeur", () => {
    const r = parseStorage("theme=light,langue=fr");
    expect(r.entries).toEqual([
      { key: "theme", value: "light" },
      { key: "langue", value: "fr" },
    ]);
  });

  it("une valeur peut contenir « = » — seul le PREMIER sépare", () => {
    // Un jeton encodé ou un JSON en valeur : le découper au dernier « = »
    // tronquerait la valeur sans rien dire.
    expect(parseStorage("jeton=a=b=c").entries).toEqual([
      { key: "jeton", value: "a=b=c" },
    ]);
  });

  it("sens négatif : une entrée sans « = » est REJETÉE, pas devinée", () => {
    const r = parseStorage("theme,x=1");
    expect(r.rejected).toEqual(["theme"]);
    expect(r.entries).toEqual([{ key: "x", value: "1" }]);
  });

  it("une clé vide est rejetée — poser « =light » n'a aucun sens", () => {
    expect(parseStorage("=light").rejected).toEqual(["=light"]);
  });
});

/**
 * Ce que ces tests prouvent : le résumé d'un audit ne PERD pas de défauts.
 *
 * C'est la seule partie qu'on écrit soi-même autour du moteur, donc la seule
 * qui puisse mentir. Deux fautes possibles, toutes deux vécues : ne montrer
 * qu'une cible par règle (on croit le travail fini après la première), et
 * compter comme manquement ce que le moteur a REFUSÉ de trancher.
 */
describe("summarizeAxe — restituer sans perdre ni inventer", () => {
  const violation = (id: string, impact: string, n: number) => ({
    id,
    impact,
    help: `aide ${id}`,
    tags: ["wcag2aa", "wcag143"],
    helpUrl: `https://exemple.test/${id}`,
    nodes: Array.from({ length: n }, (_, i) => ({
      target: [`#cible-${i}`],
      html: `<span>${i}</span>`,
      any: [{ message: `constat ${i}` }],
    })),
  });

  it("aucun manquement ⇒ OK", () => {
    expect(
      summarizeAxe({ violations: [], passes: [], incomplete: [] }).verdict,
    ).toBe("OK");
  });

  it("sens négatif : un seul manquement bascule en ALERTE", () => {
    expect(
      summarizeAxe({ violations: [violation("color-contrast", "serious", 1)] })
        .verdict,
    ).toBe("ALERTE");
  });

  it("« à vérifier » N'EST PAS un manquement — le moteur dit qu'il ne conclut pas", () => {
    const r = summarizeAxe({
      violations: [],
      incomplete: [violation("color-contrast", "", 3)],
    });
    expect(r.verdict).toBe("OK");
    expect(r.toReview).toHaveLength(1);
  });

  it("rend PLUSIEURS cibles par règle — huit défauts ne se corrigent pas d'un geste", () => {
    const r = summarizeAxe({
      violations: [violation("color-contrast", "serious", 8)],
    });
    expect(r.worst[0].examples).toHaveLength(5);
    expect(r.worst[0].targets).toBe(8);
    // Ce qui dépasse est ANNONCÉ : une troncature muette se lit « tout est là ».
    expect(r.worst[0].otherTargets).toBe(3);
  });

  it("trie par gravité — le critique se lit en premier", () => {
    const r = summarizeAxe({
      violations: [
        violation("mineur", "minor", 1),
        violation("critique", "critical", 1),
        violation("serieux", "serious", 1),
      ],
    });
    expect(r.worst.map((v: { rule: string }) => v.rule)).toEqual([
      "critique",
      "serieux",
      "mineur",
    ]);
    expect(r.failures.bySeverity.critical).toBe(1);
  });

  it("un rapport sans passes ni incomplete ne fait pas planter le compte", () => {
    const r = summarizeAxe({ violations: [violation("x", "moderate", 1)] });
    expect(r.rulesRun).toBe(1);
    expect(r.passed).toBe(0);
  });
});

/**
 * Ce que ces tests prouvent : la sonde tourne aux DEUX endroits, et le sait
 * parce qu'on le lui dit.
 *
 * L'enjeu n'est pas cosmétique. `127.0.0.1` désigne le conteneur LUI-MÊME
 * quand on s'exécute dedans : se tromper de côté fait mesurer une connexion
 * refusée et conclure que l'application est en panne. Et le déduire de la
 * plateforme serait faux dans les deux sens — un conteneur Linux sur un poste
 * macOS rend le même `process.platform` qu'un poste Linux nu.
 *
 * Le verdict est donc INJECTÉ : c'est ce qui rend les deux côtés éprouvables
 * ici, sans conteneur et sans toucher à l'environnement du test.
 */
describe("environmentDefaults — constater l'endroit, pas le supposer", () => {
  it("en local : la boucle locale, et un dossier relatif au projet", () => {
    const d = environmentDefaults({ inContainer: false });
    expect(d.base).toBe("https://127.0.0.1:5152");
    expect(d.out).toBe("tmp/browser");
  });

  it("en conteneur : le nom de l'hôte vu du dedans, et le volume monté", () => {
    const d = environmentDefaults({ inContainer: true });
    expect(d.base).toBe("https://host.docker.internal:5152");
    expect(d.out).toBe("/output");
  });

  it("les deux côtés DIFFÈRENT — sinon le constat ne servirait à rien", () => {
    // Sens négatif du couple : une implémentation qui ignorerait le verdict
    // passerait les deux tests précédents si elle rendait la même chose ;
    // celui-ci l'interdit.
    expect(environmentDefaults({ inContainer: true }).base).not.toBe(
      environmentDefaults({ inContainer: false }).base,
    );
  });

  it("une valeur explicite l'emporte TOUJOURS sur le constat", () => {
    const d = environmentDefaults({
      inContainer: true,
      base: "https://exemple.test",
      out: "/ailleurs",
    });
    expect(d.base).toBe("https://exemple.test");
    expect(d.out).toBe("/ailleurs");
  });

  it("une chaîne vide n'est pas un choix — elle ne doit pas écraser le défaut", () => {
    // Une variable d'environnement posée puis vidée vaut « non renseignée » :
    // la prendre au mot donnerait une origine vide et une erreur illisible.
    expect(
      environmentDefaults({ inContainer: false, base: "", out: "" }),
    ).toEqual({
      base: "https://127.0.0.1:5152",
      out: "tmp/browser",
    });
  });
});

/**
 * Ce que ces tests prouvent : un rapport Lighthouse ne se résume pas naïvement.
 *
 * Deux confusions rendraient le résumé MENTEUR, et toutes deux sont faciles à
 * commettre : traiter un audit sans score comme un échec (il y en a plusieurs
 * par page — ils ne s'appliquent simplement pas), et classer les échecs par
 * score plutôt que par POIDS, ce qui remonte des broutilles sans influence
 * pendant qu'un audit décisif reste plus bas.
 */
describe("summarizeLighthouse — un rapport d'un mégaoctet, rendu lisible", () => {
  const report = (
    audits: Record<string, any>,
    categories: Record<string, any>,
  ) => ({
    lighthouseVersion: "13.4.1",
    finalDisplayedUrl: "https://exemple.test/x",
    configSettings: { formFactor: "desktop", throttlingMethod: "simulate" },
    audits,
    categories,
  });

  it("rend les scores en pourcentage, et distingue « non noté » de zéro", () => {
    const r = summarizeLighthouse(
      report(
        {},
        {
          perf: { id: "perf", score: 0.3, auditRefs: [] },
          agentic: { id: "agentic", score: null, auditRefs: [] },
        },
      ),
    );
    expect(r.scores).toEqual({ perf: 30, agentic: null });
    expect(r.unscored).toEqual(["agentic"]);
  });

  it("sens négatif : un audit SANS score n'est pas un échec", () => {
    // Vécu : les audits WebMCP et llms.txt sortent à `null` sur une page qui
    // ne les implémente pas. Les compter en échec ferait crier le rapport.
    const r = summarizeLighthouse(
      report(
        { "llms-txt": { score: null, title: "llms.txt" } },
        {
          agentic: {
            id: "agentic",
            score: 1,
            auditRefs: [{ id: "llms-txt", weight: 0 }],
          },
        },
      ),
    );
    expect(r.failedAudits.total).toBe(0);
    expect(r.verdict).toBe("OK");
  });

  it("un audit au-dessus du seuil n'est pas retenu", () => {
    const r = summarizeLighthouse(
      report(
        { bon: { score: 0.95, title: "Bon" } },
        { c: { id: "c", score: 0.95, auditRefs: [{ id: "bon", weight: 5 }] } },
      ),
    );
    expect(r.failedAudits.total).toBe(0);
  });

  it("classe par POIDS d'abord — un rouge sans influence ne passe pas devant", () => {
    const r = summarizeLighthouse(
      report(
        {
          broutille: { score: 0, title: "Broutille" },
          decisif: { score: 0.5, title: "Décisif" },
        },
        {
          c: {
            id: "c",
            score: 0.4,
            auditRefs: [
              { id: "broutille", weight: 0 },
              { id: "decisif", weight: 10 },
            ],
          },
        },
      ),
    );
    expect(
      r.failedAudits.examples.map((a: { audit: string }) => a.audit),
    ).toEqual(["decisif", "broutille"]);
  });

  it("rend le DÉCOR — un score de performance sans son appareil ne veut rien dire", () => {
    const r = summarizeLighthouse(report({}, {}));
    expect(r.stage).toEqual({ device: "desktop", throttling: "simulate" });
  });

  it("un rapport vide ou absent ne fait pas planter le résumé", () => {
    expect(summarizeLighthouse(undefined).verdict).toBe("OK");
    expect(summarizeLighthouse({}).scores).toEqual({});
  });
});

/**
 * Ce que ces tests prouvent : on ne télécharge un navigateur qu'en dernier
 * recours, et un choix EXPLICITE ne se contourne jamais.
 *
 * Le premier point est une question de barrière à l'entrée : exiger cent
 * mégaoctets avant de pouvoir regarder un écran décourage l'usage. La plupart
 * des postes ont déjà un navigateur — et sous Windows, Edge est préinstallé.
 *
 * Le second est une question de vérité de la mesure : se rabattre en silence
 * sur un autre navigateur que celui demandé attribuerait des chiffres au
 * mauvais moteur.
 */
describe("browserOrder — ne rien télécharger sans nécessité", () => {
  it("essaie d'abord celui du pilote, puis ceux DÉJÀ posés sur la machine", () => {
    expect(browserOrder(undefined)).toEqual(["chromium", "chrome", "msedge"]);
  });

  it("inclut Edge — préinstallé sur Windows, donc zéro téléchargement là-bas", () => {
    expect(browserOrder("")).toContain("msedge");
  });

  it("sens négatif : un navigateur EXPLICITE n'est jamais complété par un repli", () => {
    // Se rabattre ici rendrait une mesure attribuée au mauvais navigateur.
    expect(browserOrder("chrome")).toEqual(["chrome"]);
    expect(browserOrder("  msedge  ")).toEqual(["msedge"]);
  });
});

/**
 * Ce que ces tests prouvent : `firefox` et `webkit` changent de MOTEUR, tout
 * autre nom reste un canal de Chromium. Une norme (sécurité du contenu,
 * cookies) diverge d'un moteur à l'autre : la constater sous un seul ne dit
 * rien des autres.
 */
describe("browserEngine — un nom de navigateur vers un moteur du pilote", () => {
  it("firefox et webkit sont des moteurs, sans canal", () => {
    expect(browserEngine("firefox")).toEqual({
      engine: "firefox",
      channel: undefined,
    });
    expect(browserEngine(" WebKit ")).toEqual({
      engine: "webkit",
      channel: undefined,
    });
  });

  it("sens négatif : chrome, msedge et un canal inconnu restent Chromium", () => {
    expect(browserEngine("chrome")).toEqual({
      engine: "chromium",
      channel: "chrome",
    });
    expect(browserEngine("msedge")).toEqual({
      engine: "chromium",
      channel: "msedge",
    });
    expect(browserEngine("chrome-beta")).toEqual({
      engine: "chromium",
      channel: "chrome-beta",
    });
  });
});

/**
 * Ce que ces tests prouvent : une session appartient à quelqu'un, et son
 * fichier le dit.
 *
 * Le défaut n'est pas hypothétique — il a été mesuré : un état sauvegardé sous
 * un nom unique était repris quel que soit le compte demandé, si bien qu'une
 * sonde lancée pour un utilisateur de moindre privilège rendait l'identité de
 * l'administrateur, sans un mot. Un canal refusé s'ouvrait alors, et l'on
 * concluait que la protection ne mordait pas.
 */
const sessionVerdict = fonctionDe<(status: number, body?: unknown) => string>(
  probes,
  "sessionVerdict",
);

describe("sessionVerdict — une session reprise se PROUVE", () => {
  it("2xx : vivante", () => {
    expect(sessionVerdict(200)).toBe("alive");
    expect(sessionVerdict(204)).toBe("alive");
  });

  it("2xx qui DIT l'anonymat (`user: null`) : périmée — le statut seul mentait", () => {
    expect(sessionVerdict(200, { user: null })).toBe("dead");
    // Une identité, un corps sans `user`, ou illisible : le statut fait foi.
    expect(sessionVerdict(200, { user: { id: 1 } })).toBe("alive");
    expect(sessionVerdict(200, { ok: true })).toBe("alive");
    expect(sessionVerdict(200, undefined)).toBe("alive");
    expect(sessionVerdict(200, null)).toBe("alive");
  });

  it("401/403 : périmée — la page publique ne l'aurait jamais dit", () => {
    expect(sessionVerdict(401)).toBe("dead");
    expect(sessionVerdict(403)).toBe("dead");
  });

  it("tout autre statut : non prouvable, donc NON reprise", () => {
    // Un renvoi (302 vers le formulaire), un point absent (404), une panne
    // (500) : aucun ne prouve la session — la reprendre serait parier.
    for (const status of [0, 302, 404, 500, 503]) {
      expect(sessionVerdict(status), String(status)).toBe("unproven");
    }
  });
});

describe("authStateName — un état d'authentification a un propriétaire", () => {
  it("deux identifiants différents ne partagent JAMAIS un fichier", () => {
    expect(authStateName("admin")).not.toBe(authStateName("user"));
  });

  it("le même identifiant rend le même nom — sinon on se reconnecte sans cesse", () => {
    expect(authStateName("admin")).toBe(authStateName("admin"));
  });

  it("reste un nom de fichier utilisable, même sur un identifiant e-mail", () => {
    const nom = authStateName("prenom.nom@example.test");
    // Ni séparateur de chemin, ni caractère refusé par un système de fichiers :
    // un identifiant est une donnée d'entrée, il ne compose pas un chemin.
    expect(nom).not.toMatch(/[/\\:*?"<>|]/u);
    expect(nom.endsWith(".json")).toBe(true);
  });

  it("sens négatif : deux identifiants qui s'assainissent PAREIL restent distincts", () => {
    // `a@b` et `a-b` donnent le même fragment lisible ; sans empreinte, ils
    // partageraient un fichier — exactement le trou qu'on ferme.
    expect(authStateName("a@b")).not.toBe(authStateName("a-b"));
  });

  it("un identifiant absent ne produit pas un nom vide", () => {
    expect(authStateName(undefined).length).toBeGreaterThan("‌.json".length);
  });

  it("le même identifiant sur deux origines n'est pas la même session", () => {
    expect(authStateName("admin", "https://127.0.0.1:5152")).not.toBe(
      authStateName("admin", "https://localhost:8444"),
    );
    expect(authStateName("admin", "https://localhost:8444")).toBe(
      authStateName("admin", "https://localhost:8444"),
    );
  });
});

/**
 * Lighthouse ouvre SON onglet par le protocole de débogage : l'émulation posée
 * par le pilote sur ses propres pages ne l'atteint pas, et l'audit suivait le
 * thème du SYSTÈME sans le dire. Seul un réglage du moteur, posé au lancement,
 * vaut pour tous les onglets.
 */
describe("colorSchemeLaunchArgs — le thème d'un audit se choisit au lancement", () => {
  it("sombre et clair donnent deux réglages distincts", () => {
    expect(colorSchemeLaunchArgs("dark")).toEqual([
      "--blink-settings=preferredColorScheme=0",
    ]);
    expect(colorSchemeLaunchArgs("light")).toEqual([
      "--blink-settings=preferredColorScheme=1",
    ]);
  });

  it("sans demande, aucun réglage : le moteur garde sa valeur", () => {
    expect(colorSchemeLaunchArgs(null)).toEqual([]);
    expect(colorSchemeLaunchArgs("no-preference")).toEqual([]);
  });
});

/**
 * Le nom d'une capture dérive de la page visée. Défaut vécu : une page
 * d'autorisation OAuth (`/realms/x/protocol/openid-connect/auth?client_id=…`)
 * portait sa requête ENTIÈRE dans le nom — ENAMETOOLONG au moment d'écrire, et
 * un `?` que Windows refuse de toute façon.
 */
describe("captureSlug — une page devient un nom de fichier sûr", () => {
  const auth =
    "/realms/nodefony/protocol/openid-connect/auth?client_id=nodefony-dev&response_type=code&scope=openid&state=abc&redirect_uri=https%3A%2F%2Flocalhost%3A5152%2Fcallback";

  it("aucun caractère refusé par un système de fichiers, requête comprise", () => {
    expect(captureSlug(auth)).not.toMatch(/[/\\:*?"<>|%&=]/u);
  });

  it("reste court, même sur une requête de plusieurs centaines de caractères", () => {
    expect(
      captureSlug(auth + "&x=" + "y".repeat(400)).length,
    ).toBeLessThanOrEqual(80);
  });

  it("garde le chemin lisible — on reconnaît sa capture dans le dossier", () => {
    expect(captureSlug("/nodefony/supervision")).toBe("nodefony-supervision");
    expect(captureSlug("/")).toBe("racine");
  });

  it("sens négatif : deux requêtes différentes sur le même chemin ne se confondent pas", () => {
    expect(captureSlug("/auth?ui_locales=fr")).not.toBe(
      captureSlug("/auth?ui_locales=en"),
    );
  });
});

/**
 * La séquence d'actions (`NF_BROWSER_ACTIONS`) et le signe `=`.
 *
 * Ce banc existe pour un défaut vécu : `=` sert à la fois de séparateur dans la
 * grammaire des actions et d'opérateur dans les sélecteurs CSS d'attribut. Une
 * coupure au premier `=` amputait `[data-active=true]` en `[data-active`, la
 * sonde s'arrêtait sur « cible introuvable », et l'on partait chercher un défaut
 * dans la page — alors qu'on n'avait jamais visé le bon élément.
 */
describe("parseActions — le « = » des sélecteurs CSS n'est pas un séparateur", () => {
  interface IAction {
    verb: string;
    target: string;
    value: string;
  }
  const parseActions = fonctionDe<(b?: string) => IAction[]>(
    probes,
    "parseActions",
  );

  it("garde entier un sélecteur d'attribut sur un verbe SANS valeur", () => {
    expect(parseActions("voir:[data-active=true]")).toEqual([
      { verb: "voir", target: "[data-active=true]", value: "" },
    ]);
  });

  it("coupe la valeur d'un `saisir`, sans casser le sélecteur qui la précède", () => {
    expect(parseActions("saisir:input[name=q]=bonjour")).toEqual([
      { verb: "saisir", target: "input[name=q]", value: "bonjour" },
    ]);
  });

  it("accepte une valeur à espaces — c'est du texte, pas un jeton", () => {
    expect(parseActions("saisir:#nav-q=session redis")).toEqual([
      { verb: "saisir", target: "#nav-q", value: "session redis" },
    ]);
  });

  it("`choisir` porte une valeur, comme `saisir` — cible libellé ou sélecteur", () => {
    expect(
      parseActions("choisir:Habillage=dots|choisir:select[name=layout]=card"),
    ).toEqual([
      { verb: "choisir", target: "Habillage", value: "dots" },
      { verb: "choisir", target: "select[name=layout]", value: "card" },
    ]);
  });

  it("`deposer` porte un chemin de fichier, le `=` du sélecteur reste à la cible", () => {
    expect(parseActions("deposer:input[type=file]=tmp/scratch/a.png")).toEqual([
      {
        verb: "deposer",
        target: "input[type=file]",
        value: "tmp/scratch/a.png",
      },
    ]);
  });

  it("`touche` : seule, la touche part à l'élément focalisé ; avec `=`, à la cible", () => {
    // Vécu : `touche:End` cherchait un TEXTE « End » dans la page et
    // s'arrêtait sur « cible introuvable » — le verbe documenté n'avait jamais
    // marché sans cible.
    expect(parseActions("touche:Escape")).toEqual([
      { verb: "touche", target: "", value: "Escape" },
    ]);
    expect(parseActions("touche:[role=tab][aria-selected=true]=End")).toEqual([
      {
        verb: "touche",
        target: "[role=tab][aria-selected=true]",
        value: "End",
      },
    ]);
  });

  it("`molette` est un verbe : la valeur est un nombre de pixels, pas une cible à cliquer", () => {
    expect(parseActions("survol:.steps-code|molette:4000")).toEqual([
      { verb: "survol", target: ".steps-code", value: "" },
      { verb: "molette", target: "4000", value: "" },
    ]);
  });

  it("prend `clic` par défaut quand aucun verbe n'est écrit", () => {
    expect(parseActions("Se connecter")).toEqual([
      { verb: "clic", target: "Se connecter", value: "" },
    ]);
  });

  it("lit une SÉQUENCE, dans l'ordre donné", () => {
    expect(parseActions("survol:[aria-expanded=false]|clic:#x")).toEqual([
      { verb: "survol", target: "[aria-expanded=false]", value: "" },
      { verb: "clic", target: "#x", value: "" },
    ]);
  });

  it("sens négatif : une entrée vide ne fabrique pas une action fantôme", () => {
    expect(parseActions("")).toEqual([]);
    expect(parseActions(undefined)).toEqual([]);
    expect(parseActions("clic:#a||clic:#b")).toHaveLength(2);
  });

  it("`connecter:` se connecte EN ROUTE — et la page s'ouvre alors anonyme", () => {
    // Le passage « sans session » → « avec session », sans recharger : se
    // connecter AVANT d'ouvrir la page rendrait l'action sans objet.
    const signsInMidway = fonctionDe<(a: IAction[]) => boolean>(
      probes,
      "signsInMidway",
    );
    const seq = parseActions("clic:Ouvrir|connecter:|attendre:Journaux");
    expect(seq[1]).toEqual({ verb: "connecter", target: "", value: "" });
    expect(signsInMidway(seq)).toBe(true);
    // Sens négatif : sans le verbe, la sonde garde sa connexion préalable.
    expect(signsInMidway(parseActions("clic:Ouvrir|attendre:Journaux"))).toBe(
      false,
    );
    // Écrit sans « : », c'est un CLIC sur le texte « connecter », pas le verbe.
    expect(parseActions("connecter")[0]?.verb).toBe("clic");
  });

  it("`aller:` ouvre un autre chemin, `=` compris dans l'adresse", () => {
    expect(parseActions("aller:/login?skin=dots")).toEqual([
      { verb: "aller", target: "/login?skin=dots", value: "" },
    ]);
  });
});

type TViewport =
  | { name: string; width: number; height: number; mobile: boolean }
  | { error: string };
const parseViewport = fonctionDe<(raw: string | undefined) => TViewport>(
  probes,
  "parseViewport",
);

describe("parseViewport — l'écran mesuré", () => {
  it("absent = `bureau`, l'écran historique de la sonde, sans émulation téléphone", () => {
    expect(parseViewport(undefined)).toEqual({
      name: "bureau",
      width: 1440,
      height: 900,
      mobile: false,
    });
  });

  it("un écran nommé ; sous 600 px, il est émulé en téléphone", () => {
    expect(parseViewport("mobile-court")).toEqual({
      name: "mobile-court",
      width: 375,
      height: 667,
      mobile: true,
    });
    expect(parseViewport("tres-large")).toMatchObject({
      width: 2560,
      mobile: false,
    });
  });

  it("LARGEURxHAUTEUR, dans les bornes", () => {
    expect(parseViewport("390x844")).toEqual({
      name: "390x844",
      width: 390,
      height: 844,
      mobile: true,
    });
  });

  it("🔴 un écran inconnu ou hors bornes est REFUSÉ, jamais remplacé par le défaut", () => {
    for (const raw of [
      "telephone",
      "100x100",
      "390*844",
      "5000x900",
      "toString",
    ]) {
      expect(parseViewport(raw), raw).toHaveProperty("error");
    }
  });

  it("la famille `pli` est déclarée dans l'allowlist", () => {
    expect(Object.hasOwn(FAMILIES, "pli")).toBe(true);
  });
});

/**
 * Ce que ces tests prouvent : le mouvement réduit se DEMANDE, et une valeur
 * inconnue est refusée — une page à fondus au défilement mesurée au milieu de
 * son animation rend des contrastes que personne ne lit (vécu : 2,67:1 sur des
 * sections hors de la vue, 0 défaut une fois au repos).
 */
describe("parseReducedMotion — mesurer une page au repos", () => {
  it("rien de demandé ne force rien", () => {
    expect(parseReducedMotion(undefined).motion).toBeNull();
    expect(parseReducedMotion("").motion).toBeNull();
  });

  it("accepte les valeurs de la média query standard, casse comprise", () => {
    expect(parseReducedMotion(" Reduce ").motion).toBe("reduce");
    expect(parseReducedMotion("no-preference").motion).toBe("no-preference");
  });

  it("sens négatif : une valeur inconnue est RENDUE, jamais avalée", () => {
    const r = parseReducedMotion("oui");
    expect(r.motion).toBeNull();
    expect(r.invalid).toBe("oui");
  });
});

/**
 * Ce que ces tests prouvent : deux sondes lancées dans la même seconde
 * n'écrivent jamais le même fichier (vécu : une capture téléphone effacée
 * par la capture bureau mesurée en parallèle).
 */
describe("stampedName — un fichier par mesure", () => {
  const at = new Date("2026-11-14T03:28:13.456Z");
  it("préfixe, instant à la seconde, processus, extension", () => {
    expect(stampedName("demo-chat", at, 4242, "png")).toBe(
      "demo-chat-2026-11-14T03-28-13-4242.png",
    );
  });
  it("même seconde, deux processus : deux fichiers", () => {
    expect(stampedName("demo-chat", at, 1, "png")).not.toBe(
      stampedName("demo-chat", at, 2, "png"),
    );
  });
});

describe("watchNetwork — pourquoi une application n'a jamais démarré", () => {
  // Page factice : la forme exacte que le témoin consomme (`on`/`off` d'un
  // émetteur, requêtes à `url()`/`method()`/`failure()`, messages à `type()`).
  const requete = (url: string, motif?: string) => ({
    url: () => url,
    method: () => "GET",
    failure: () => (motif === undefined ? null : { errorText: motif }),
  });
  interface ITemoin {
    report(): string;
    stop(): void;
  }
  const watchNetwork = fonctionDe<(page: EventEmitter) => ITemoin>(
    probes,
    "watchNetwork",
  );

  it("nomme les requêtes JAMAIS abouties, les échecs et les erreurs — pas celles servies", () => {
    const page = new EventEmitter();
    const temoin = watchNetwork(page);
    const servie = requete("https://h/_assets/a.js");
    const bloquee = requete("https://h/_assets/rolldown-runtime.js");
    const ratee = requete(
      "https://h/_assets/b.js",
      "net::ERR_HTTP2_PROTOCOL_ERROR",
    );
    page.emit("request", servie);
    page.emit("request", bloquee);
    page.emit("request", ratee);
    page.emit("requestfinished", servie);
    page.emit("requestfailed", ratee);
    page.emit("console", { type: () => "log", text: () => "bavard" });
    page.emit("console", {
      type: () => "error",
      text: () => "module introuvable",
    });
    page.emit("pageerror", new Error("boum"));
    const rapport = temoin.report();
    expect(rapport).toContain("JAMAIS abouties (1)");
    expect(rapport).toContain("GET https://h/_assets/rolldown-runtime.js");
    expect(rapport).not.toContain("_assets/a.js");
    expect(rapport).toContain("b.js — net::ERR_HTTP2_PROTOCOL_ERROR");
    expect(rapport).toContain("console : module introuvable");
    expect(rapport).not.toContain("bavard");
    expect(rapport).toContain("page : Error: boum");
  });

  it("ne dit rien quand tout a abouti, et retire ses écouteurs", () => {
    const page = new EventEmitter();
    const temoin = watchNetwork(page);
    const r = requete("https://h/x");
    page.emit("request", r);
    page.emit("requestfinished", r);
    expect(temoin.report()).toBe("");
    for (const e of [
      "request",
      "requestfinished",
      "requestfailed",
      "console",
      "pageerror",
    ]) {
      expect(page.listenerCount(e)).toBe(0);
    }
  });
});

describe("playActions — NF_BROWSER_WAIT_MS est BRANCHÉ (#1037)", async () => {
  const actions = await chargerModule(
    "../skills/nodefony-browser/scripts/lib/actions.mjs",
  );
  const playActions = fonctionDe<
    (
      page: object,
      list: unknown[],
    ) => Promise<{ code: number; message: string } | null>
  >(actions, "playActions");

  it("malformé : la séquence est refusée (64) en nommant la valeur ; absent : elle part", async () => {
    const before = process.env.NF_BROWSER_WAIT_MS;
    try {
      process.env.NF_BROWSER_WAIT_MS = "60s";
      const refused = await playActions({}, []);
      expect(refused?.code).toBe(64);
      expect(refused?.message).toContain("« 60s »");
      delete process.env.NF_BROWSER_WAIT_MS;
      expect(await playActions({}, [])).toBe(null);
    } finally {
      if (before === undefined) delete process.env.NF_BROWSER_WAIT_MS;
      else process.env.NF_BROWSER_WAIT_MS = before;
    }
  });
});

describe("famille repos — ce que la page coûte quand rien ne bouge (#1277)", () => {
  interface IAnimation {
    name: string;
    target: string;
    infinite: boolean;
    properties: string[];
  }
  interface IRepos {
    verdict: string;
    paints: {
      total: number;
      perSecond: number;
      elements: { element: string; count: number }[];
    };
    animations: {
      running: number;
      infinite: number;
      offCompositor: IAnimation[];
    };
    threads: { thread: string; busyPct: number }[];
  }
  interface ITraceEvent {
    name: string;
    ph: string;
    ts?: number;
    dur?: number;
    pid: number;
    tid: number;
    args?: Record<string, unknown>;
  }
  const summarizeRestTrace = fonctionDe<
    (
      events: ITraceEvent[],
      windowMs: number,
      animations?: IAnimation[],
      frames?: Set<string> | null,
    ) => IRepos
  >(probes, "summarizeRestTrace");
  const parseRestMs = fonctionDe<
    (raw: string | undefined) => { restMs: number; invalid: string | null }
  >(probes, "parseRestMs");

  const paint = (nodeName: string, frame = "F1"): ITraceEvent => ({
    name: "Paint",
    ph: "X",
    ts: 0,
    dur: 100,
    pid: 1,
    tid: 1,
    args: { data: { frame, nodeName } },
  });
  // Le défaut de #1277 : la barre repeinte à chaque image, 60 fois par seconde.
  const sixtyPerSecond = (seconds: number): ITraceEvent[] =>
    Array.from({ length: 60 * seconds }, () => paint("DIV class='bar bottom'"));

  it("repos est une famille de l'allowlist", () => {
    expect(Object.hasOwn(FAMILIES, "repos")).toBe(true);
  });

  it("une animation qui repeint à chaque image est une ALERTE, et le nœud est nommé", () => {
    const r = summarizeRestTrace(sixtyPerSecond(3), 3000);
    expect(r.verdict).toBe("ALERTE");
    expect(r.paints.perSecond).toBe(60);
    expect(r.paints.elements[0]).toEqual({
      element: "DIV class='bar bottom'",
      count: 180,
    });
  });

  it("un curseur qui clignote ou une horloge ne sont PAS une alerte", () => {
    const caret = Array.from({ length: 6 }, () => paint("INPUT"));
    expect(summarizeRestTrace(caret, 3000).verdict).toBe("OK");
    expect(summarizeRestTrace([], 3000).paints.perSecond).toBe(0);
  });

  it("une repeinte d'un AUTRE onglet n'est pas comptée", () => {
    const other = Array.from({ length: 180 }, () => paint("DIV", "AUTRE"));
    expect(
      summarizeRestTrace(other, 3000, [], new Set(["F1"])).paints.total,
    ).toBe(0);
    expect(summarizeRestTrace(other, 3000, [], null).paints.total).toBe(180);
  });

  it("une animation infinie hors compositeur est une ALERTE même sans repeinte relevée", () => {
    const flow: IAnimation = {
      name: "flow",
      target: "div.bar::before",
      infinite: true,
      properties: ["background-position"],
    };
    const ring: IAnimation = {
      name: "nf-ring",
      target: "span.dot.connected::after",
      infinite: true,
      properties: ["transform", "opacity"],
    };
    expect(summarizeRestTrace([], 3000, [ring]).verdict).toBe("OK");
    const r = summarizeRestTrace([], 3000, [ring, flow]);
    expect(r.verdict).toBe("ALERTE");
    expect(r.animations).toEqual({
      running: 2,
      infinite: 2,
      offCompositor: [flow],
    });
  });

  it("le temps d'un fil compte une seule fois les tâches imbriquées", () => {
    const events: ITraceEvent[] = [
      {
        name: "thread_name",
        ph: "M",
        pid: 9,
        tid: 2,
        args: { name: "CrGpuMain" },
      },
      // 300 ms au total sur 1 s : la tâche intérieure ne s'ajoute pas.
      {
        name: "ThreadControllerImpl::RunTask",
        ph: "X",
        ts: 0,
        dur: 200_000,
        pid: 9,
        tid: 2,
      },
      { name: "RunTask", ph: "X", ts: 50_000, dur: 100_000, pid: 9, tid: 2 },
      { name: "RunTask", ph: "X", ts: 500_000, dur: 100_000, pid: 9, tid: 2 },
    ];
    expect(summarizeRestTrace(events, 1000).threads).toEqual([
      { thread: "CrGpuMain", busyPct: 30 },
    ]);
  });

  it("NF_BROWSER_REST_MS : défaut 3 s, bornes 1–60 s, le reste RENDU invalide", () => {
    expect(parseRestMs(undefined)).toEqual({ restMs: 3000, invalid: null });
    expect(parseRestMs("10000")).toEqual({ restMs: 10000, invalid: null });
    for (const raw of ["3s", "999", "60001", "1.5"]) {
      expect(parseRestMs(raw), raw).toEqual({ restMs: 3000, invalid: raw });
    }
  });
});
