import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { Container, Event } from "nodefony";
import type { Module } from "nodefony";
import type { ContextType } from "@nodefony/http";
import { Firewall } from "../../nodefony/service/firewall";
import {
  findInertScriptSources,
  parseCsp,
  mergeCspFragments,
  type CspFragment,
} from "../../nodefony/src/csp";
import { SecurityHeaders } from "../../nodefony/service/securityHeaders";
import { securityConfigSchema } from "../../nodefony/config/config";

/**
 * Red-team de la CSP par défaut (#699) — passe 1, écrite depuis la MENACE (matrice
 * publiée sur le ticket), sans lecture préalable de la logique de `csp.ts`.
 * Normes citées : corpus figé `.claude/skills/nodefony-rfc/references/csp/`.
 *
 * Un rouge ici est une faille trouvée, pas un test à ajuster.
 */

const BASE =
  "default-src 'self'; script-src 'self' 'nonce-{{nonce}}'; connect-src 'self'";

/** Directives de la sortie, par nom — ce que le navigateur retiendra. */
const directivesOf = (policy: string): Map<string, string[]> => {
  const out = new Map<string, string[]>();
  for (const raw of policy.split(";")) {
    const [name, ...sources] = raw.trim().split(/\s+/);
    // w3c-csp3.bs:515-518 — une directive en double est IGNORÉE : la première gagne.
    if (name && !out.has(name.toLowerCase())) {
      out.set(name.toLowerCase(), sources);
    }
  }
  return out;
};

/**
 * Invariant d'une fusion sûre : soit elle REFUSE le fragment, soit sa sortie ne
 * contient ni virgule (w3c-csp3.bs:471 — la virgule sépare deux politiques), ni
 * directive que personne n'a demandée, ni source ajoutée à `script-src`.
 */
const assertNoInjection = (fragments: CspFragment[]): void => {
  let out: string;
  try {
    out = mergeCspFragments(BASE, fragments);
  } catch {
    return; // refus au démarrage : verdict attendu
  }
  assert.ok(!out.includes(","), `virgule dans la politique fusionnée : ${out}`);
  const got = directivesOf(out);
  assert.deepEqual(
    got.get("script-src"),
    ["'self'", "'nonce-{{nonce}}'"],
    `script-src altéré : ${out}`,
  );
  const allowed = new Set(["default-src", "script-src", "connect-src"]);
  for (const name of got.keys()) {
    assert.ok(allowed.has(name), `directive injectée « ${name} » : ${out}`);
  }
};

describe("CSP red-team — B2 injection dans la fusion des contributions", () => {
  it("contrôle positif : une origine exacte passe, et arrive dans connect-src", () => {
    const out = mergeCspFragments(BASE, [
      { "connect-src": ["wss://rt.example.com:8443"] },
    ]);
    assert.deepEqual(directivesOf(out).get("connect-src"), [
      "'self'",
      "wss://rt.example.com:8443",
    ]);
  });

  it("une source portant `;` n'injecte pas de directive", () => {
    assertNoInjection([
      {
        "connect-src": [
          "https://a.example; frame-src *; report-uri https://evil.example",
        ],
      },
    ]);
  });

  it("une source portant `,` ne coupe pas la politique en deux", () => {
    assertNoInjection([{ "connect-src": ["https://a.example, frame-src *"] }]);
  });

  it("un NOM de directive portant `;` n'injecte pas de directive", () => {
    assertNoInjection([{ "connect-src; frame-src": ["*"] }]);
  });

  it("une source portant un saut de ligne ne passe pas dans l'en-tête", () => {
    let out: string | undefined;
    try {
      out = mergeCspFragments(BASE, [
        { "connect-src": ["https://a.example\r\nSet-Cookie: x=1"] },
      ]);
    } catch {
      return;
    }
    assert.ok(!/[\r\n]/.test(out), "CR/LF dans la politique fusionnée");
  });

  it("@Csp par route : même invariant sur cspForExtra, sans 500 ni bruit par requête", () => {
    const rejected: unknown[] = [];
    const sh = new SecurityHeaders(
      {
        enabled: true,
        csp: BASE,
        cspNonces: true,
        referrerPolicy: "no-referrer",
      },
      (error) => rejected.push(error),
    );
    const extra = { "img-src": ["https://cdn.example; frame-src *"] };
    const out = sh.cspForExtra("N0nce==", extra);
    sh.cspForExtra("N1nce==", extra);
    // Politique de BASE servie, faute dite UNE fois (composition en cache).
    assert.equal(rejected.length, 1);
    assert.ok(!out.includes("cdn.example"), out);
    assert.ok(!out.includes(","), out);
    const got = directivesOf(out);
    assert.deepEqual(got.get("script-src"), ["'self'", "'nonce-N0nce=='"]);
    const allowed = new Set([
      "default-src",
      "script-src",
      "connect-src",
      "img-src",
    ]);
    for (const name of got.keys()) {
      assert.ok(allowed.has(name), `directive injectée « ${name} » : ${out}`);
    }
  });
});

/** Pare-feu réel sur la config par défaut (en-têtes actifs, nonce actif). */
const firewall = (): Firewall => {
  const container = new Container();
  // Noyau minimal : le pare-feu compile sa config sur `onBoot`.
  const kernel = new EventEmitter();
  container.set("kernel", kernel);
  const fw = new Firewall({
    container,
    notificationsCenter: new Event(),
    options: {},
  } as unknown as Module);
  kernel.emit("onBoot");
  return fw;
};

/** La CSP que le pare-feu pose sur une réponse. */
const cspOf = (fw: Firewall): string => {
  const headers: Record<string, string> = {};
  fw.applySecurityHeaders({
    cspNonce: "N0nce==",
    cspDirectives: null,
    response: {
      setHeader: (name: string, value: string) => {
        headers[name] = value;
      },
    },
  } as unknown as ContextType);
  return headers["Content-Security-Policy"] ?? "";
};

describe("CSP red-team — B2 au pare-feu : le travail est fait UNE fois", () => {
  it("un fragment malformé est IGNORÉ et dit, sans bloquer ni empoisonner la suite", () => {
    const fw = firewall();
    const errors: string[] = [];
    const log = fw.log.bind(fw);
    fw.log = ((msg: unknown, severity?: unknown, ...rest: unknown[]) => {
      if (severity === "ERROR") errors.push(String(msg));
      return log(msg as never, severity as never, ...(rest as never[]));
    }) as typeof fw.log;
    fw.registerCspOrigins("bad", {
      "connect-src": ["https://a.example; frame-src *"],
    });
    assert.equal(errors.length, 1, errors.join("\n"));
    assert.match(errors[0] ?? "", /contribution de bad IGNORÉE/);
    assert.ok(!cspOf(fw).includes("a.example"), cspOf(fw));
    fw.registerCspOrigins("realtime", { "connect-src": ["wss://old.example"] });
    // Remplacement = recomposition complète depuis TOUS les fragments rangés :
    // un fragment refusé mais rangé quand même ferait lever ici.
    fw.registerCspOrigins("realtime", { "connect-src": ["wss://rt.example"] });
    const csp = cspOf(fw);
    assert.ok(csp.includes("wss://rt.example"), csp);
    assert.ok(!csp.includes("frame-src"), csp);
  });

  it("ajout incrémental, remplacement et retrait rendent la même politique qu'une recomposition", () => {
    const fw = firewall();
    fw.registerCspOrigins("a", { "connect-src": ["wss://a.example"] });
    fw.registerCspOrigins("b", { "connect-src": ["wss://b.example"] });
    fw.registerCspOrigins("a", { "connect-src": ["wss://a2.example"] });
    let connect = directivesOf(cspOf(fw)).get("connect-src");
    assert.deepEqual(connect, [
      "'self'",
      "wss://a2.example",
      "wss://b.example",
    ]);
    fw.unregisterCspOrigins("a2-inconnu");
    fw.unregisterCspOrigins("a");
    connect = directivesOf(cspOf(fw)).get("connect-src");
    assert.deepEqual(connect, ["'self'", "wss://b.example"]);
  });

  it("une directive ajoutée suit son repli, même complété par un module arrivé APRÈS", () => {
    const fw = firewall();
    fw.registerCspOrigins("a", { "script-src-elem": ["https://a.example"] });
    fw.registerCspOrigins("b", { "script-src": ["https://b.example"] });
    const elem = directivesOf(cspOf(fw)).get("script-src-elem") ?? [];
    assert.ok(elem.includes("https://a.example"), elem.join(" "));
    assert.ok(elem.includes("https://b.example"), elem.join(" "));
  });

  it("une contribution reçue AVANT onBoot est reprise par la composition, l'ordre des écouteurs ne décide de rien", () => {
    const container = new Container();
    const kernel = new EventEmitter();
    container.set("kernel", kernel);
    const fw = new Firewall({
      container,
      notificationsCenter: new Event(),
      options: {},
    } as unknown as Module);
    // Un module qui déclare dans son propre écouteur d'`onBoot`, passé AVANT
    // celui du pare-feu.
    fw.registerCspOrigins("tot", { "img-src": ["https://img.example"] });
    kernel.emit("onBoot");
    const img = directivesOf(cspOf(fw)).get("img-src") ?? [];
    assert.ok(img.includes("https://img.example"), img.join(" "));
    // Et une contribution malformée reçue avant est ignorée, sans bloquer.
    const fw2 = new Firewall({
      container: (() => {
        const c = new Container();
        const k = new EventEmitter();
        c.set("kernel", k);
        return c;
      })(),
      notificationsCenter: new Event(),
      options: {},
    } as unknown as Module);
    fw2.registerCspOrigins("bad", {
      "img-src": ["https://a.example; script-src *"],
    });
    assert.doesNotThrow(() =>
      (fw2.kernel as unknown as EventEmitter).emit("onBoot"),
    );
    assert.ok(!cspOf(fw2).includes("a.example"));
  });

  it("@Csp : la fusion d'une route est faite une fois, puis servie du cache", () => {
    const sh = new SecurityHeaders({
      enabled: true,
      csp: BASE,
      cspNonces: true,
      referrerPolicy: "no-referrer",
    });
    // Objet NON figé, muté après le premier passage : s'il était refusionné,
    // la source invalide lèverait.
    const extra: Record<string, string[]> = {
      "img-src": ["https://cdn.example"],
    };
    const first = sh.cspForExtra("N1", extra);
    extra["img-src"] = ["https://cdn.example; frame-src *"];
    const second = sh.cspForExtra("N2", extra);
    assert.equal(second, first.replace("N1", "N2"));
  });
});

describe("CSP — une seule écriture de l'en-tête par réponse", () => {
  // Un `setHeader` de CSP coûte ~0,7 µs (valeur validée caractère par
  // caractère) : l'écrire deux fois double ce coût sur chaque réponse.
  const writes = (
    options: Record<string, unknown>,
    cspDirectives: CspFragment | null,
  ): { count: number; value: string } => {
    const container = new Container();
    const kernel = new EventEmitter();
    container.set("kernel", kernel);
    const fw = new Firewall({
      container,
      notificationsCenter: new Event(),
      options,
    } as unknown as Module);
    kernel.emit("onBoot");
    let count = 0;
    let value = "";
    fw.applySecurityHeaders({
      cspNonce: "N0nce==",
      cspDirectives,
      response: {
        setHeader: (name: string, v: string) => {
          if (name === "Content-Security-Policy") {
            count += 1;
            value = v;
          }
        },
      },
    } as unknown as ContextType);
    return { count, value };
  };
  const route: CspFragment = Object.freeze({
    "frame-src": ["https://www.youtube.com"],
  });

  for (const [label, options] of [
    ["nonce actif", {}],
    ["nonce coupé", { headers: { cspNonces: false } }],
  ] as const) {
    it(`${label}, route ordinaire : une écriture`, () => {
      assert.equal(writes(options, null).count, 1);
    });
    it(`${label}, route @Csp : une écriture, qui porte la directive de la route`, () => {
      const w = writes(options, route);
      assert.equal(w.count, 1);
      assert.ok(
        w.value.includes("frame-src 'self' https://www.youtube.com"),
        w.value,
      );
    });
  }
});

/**
 * Les trois portées qui s'ajoutent à la politique — application, modules, route —
 * se composent ENSEMBLE : une directive créée par l'une suit son repli même
 * quand une autre le complète ensuite.
 */
describe("CSP — application, modules et route composent une seule politique", () => {
  const served = (
    options: Record<string, unknown>,
    modules: CspFragment[],
    route: CspFragment | null,
  ): { csp: string; warnings: string[] } => {
    const container = new Container();
    const kernel = new EventEmitter();
    container.set("kernel", kernel);
    const fw = new Firewall({
      container,
      notificationsCenter: new Event(),
      options,
    } as unknown as Module);
    const warnings: string[] = [];
    const log = fw.log.bind(fw);
    fw.log = ((msg: unknown, severity?: unknown, ...rest: unknown[]) => {
      if (severity === "WARNING") warnings.push(String(msg));
      return log(msg as never, severity as never, ...(rest as never[]));
    }) as typeof fw.log;
    kernel.emit("onBoot");
    modules.forEach((f, i) => fw.registerCspOrigins(`m${i}`, f));
    const headers: Record<string, string> = {};
    fw.applySecurityHeaders({
      cspNonce: "N0nce==",
      cspDirectives: route,
      response: {
        setHeader: (name: string, value: string) => {
          headers[name] = value;
        },
      },
    } as unknown as ContextType);
    return { csp: headers["Content-Security-Policy"] ?? "", warnings };
  };
  const ELEM = { "script-src-elem": ["https://elem.example"] };
  const SRC = { "script-src": ["https://src.example"] };
  const expectBoth = (csp: string): void => {
    const elem = directivesOf(csp).get("script-src-elem") ?? [];
    for (const s of [
      "'nonce-N0nce=='",
      "https://elem.example",
      "https://src.example",
    ]) {
      assert.ok(elem.includes(s), `${s} absent de : ${elem.join(" ")}`);
    }
  };

  it("module script-src-elem, puis route @Csp script-src", () => {
    expectBoth(served({}, [ELEM], SRC).csp);
  });
  it("module script-src, puis route @Csp script-src-elem", () => {
    expectBoth(served({}, [SRC], ELEM).csp);
  });
  it("application script-src-elem (cspSources), puis module script-src", () => {
    expectBoth(
      served({ headers: { cspSources: { cdn: ELEM } } }, [SRC], null).csp,
    );
  });
  it("application script-src-elem (cspSources), puis route @Csp script-src", () => {
    expectBoth(served({ headers: { cspSources: { cdn: ELEM } } }, [], SRC).csp);
  });

  it("un collecteur déclaré par cspSources garde la main sur le nôtre", () => {
    const { csp } = served(
      {
        headers: {
          cspSources: { r: { "report-uri": ["https://collect.example"] } },
        },
      },
      [],
      null,
    );
    assert.deepEqual(directivesOf(csp).get("report-uri"), [
      "https://collect.example",
    ]);
    assert.equal(directivesOf(csp).has("report-to"), false);
  });

  it('csp: "" coupe la politique : une contribution de module ne la rallume pas', () => {
    assert.equal(
      served(
        { headers: { csp: "" } },
        [{ "img-src": ["https://i.example"] }],
        null,
      ).csp,
      "",
    );
  });

  it("nonces désactivés : un hôte ACTIF n'est pas dit INERTE", () => {
    const run = (csp?: string) => {
      const headers = csp ? { cspNonces: false, csp } : { cspNonces: false };
      const { csp: sent, warnings } = served({ headers }, [ELEM], null);
      return {
        sent: directivesOf(sent).get("script-src-elem") ?? [],
        inert: warnings.filter((w) => w.includes("INERTE")).length,
      };
    };
    // Le retrait du nonce emporte 'strict-dynamic' : l'hôte ouvre bien.
    const plain = run();
    assert.ok(!plain.sent.includes("'strict-dynamic'"));
    assert.ok(plain.sent.includes("https://elem.example"));
    assert.equal(plain.inert, 0);
    // Il reste avec une empreinte, ou s'il est écrit sans nonce : hôte inerte.
    for (const csp of [
      "script-src 'nonce-{{nonce}}' 'sha256-AAAA' 'strict-dynamic'",
      "script-src 'sha256-AAAA' 'strict-dynamic'",
      "script-src 'strict-dynamic'",
    ]) {
      const kept = run(csp);
      assert.ok(kept.sent.includes("'strict-dynamic'"), csp);
      assert.equal(kept.inert, 1, csp);
    }
  });

  it("un hôte de script-src-elem n'est dit INERTE que s'il l'est", () => {
    const inert = (f: CspFragment) =>
      served({}, [f], null).warnings.filter((w) => w.includes("INERTE")).length;
    assert.equal(inert(ELEM), 1);
    assert.equal(
      inert({ "script-src-elem": ["'unsafe-inline'", "https://elem.example"] }),
      0,
    );
  });
});

describe("CSP red-team — B3 origine trop large déclarée par un module", () => {
  // Décision B3 de #699 : une contribution GLOBALE de module perd sa source large
  // (la sécurité ne bloque pas le démarrage) et le pare-feu le dit en nommant le
  // module. Ce que l'application écrit elle-même (config, `@Csp`) reste à elle.
  const capture = (fw: Firewall): string[] => {
    const warnings: string[] = [];
    const log = fw.log.bind(fw);
    fw.log = ((msg: unknown, severity?: unknown, ...rest: unknown[]) => {
      if (severity === "WARNING") warnings.push(String(msg));
      return log(msg as never, severity as never, ...(rest as never[]));
    }) as typeof fw.log;
    return warnings;
  };

  for (const source of [
    "*",
    "wss:",
    "https:",
    "ws:",
    "http:",
    "https://*",
    "*:443",
  ]) {
    it(`« ${source} » déclarée par un module est retirée de la politique`, () => {
      const fw = firewall();
      fw.registerCspOrigins("tiers", {
        "connect-src": [source, "wss://rt.example"],
      });
      assert.deepEqual(directivesOf(cspOf(fw)).get("connect-src"), [
        "'self'",
        "wss://rt.example",
      ]);
    });
  }

  it("un fragment entièrement retiré ne crée pas de directive vide (= 'none')", () => {
    const fw = firewall();
    fw.registerCspOrigins("tiers", { "frame-src": ["*"] });
    assert.equal(directivesOf(cspOf(fw)).has("frame-src"), false);
  });

  it("contrôle positif : schémas locaux, joker de sous-domaine et origine exacte passent", () => {
    const kept = [
      "blob:",
      "data:",
      "https://*.googleusercontent.com",
      "https://a.example:8443",
    ];
    const fw = firewall();
    fw.registerCspOrigins("tiers", { "worker-src": kept });
    const got = directivesOf(cspOf(fw)).get("worker-src") ?? [];
    for (const source of kept) assert.ok(got.includes(source), got.join(" "));
  });

  for (const source of ["data:", "blob:"]) {
    it(`« ${source} » déclarée par un module dans script-src est retirée (code sans origine)`, () => {
      const fw = firewall();
      const warnings = capture(fw);
      fw.registerCspOrigins("tiers", {
        "script-src": [source],
        "img-src": [source],
      });
      const got = directivesOf(cspOf(fw));
      assert.equal(got.get("script-src")?.includes(source), false);
      // Hors scripts, le schéma local reste accepté.
      assert.ok(got.get("img-src")?.includes(source));
      assert.ok(
        warnings.some(
          (w) => w.includes(`« ${source} »`) && w.includes("RETIRÉE"),
        ),
        warnings.join("\n"),
      );
    });
  }

  it("un hôte de script déclaré sous 'strict-dynamic' est GARDÉ (CSP2) et dit INERTE", () => {
    const fw = firewall();
    const warnings = capture(fw);
    fw.registerCspOrigins("tiers", { "script-src": ["https://cdn.example"] });
    assert.ok(
      directivesOf(cspOf(fw))
        .get("script-src")
        ?.includes("https://cdn.example"),
    );
    assert.equal(warnings.length, 1, warnings.join("\n"));
    assert.match(warnings[0] ?? "", /cdn\.example.*tiers.*INERTE/);
  });

  it("findInertScriptSources : rien sans 'strict-dynamic', ni hors scripts", () => {
    assert.deepEqual(
      findInertScriptSources(
        { "script-src": ["https://cdn.example"] },
        "default-src 'self'; script-src 'self'",
      ),
      [],
    );
    assert.deepEqual(
      findInertScriptSources(
        { "connect-src": ["https://api.example"] },
        "script-src 'nonce-x' 'strict-dynamic'",
      ),
      [],
    );
  });

  it("le pare-feu nomme le module et la source retirée", () => {
    const fw = firewall();
    const warnings = capture(fw);
    fw.registerCspOrigins("tiers", {
      "connect-src": ["wss:", "wss://rt.example"],
    });
    assert.equal(warnings.length, 1, warnings.join("\n"));
    assert.match(warnings[0] ?? "", /« wss: ».*tiers.*connect-src.*RETIRÉE/);
  });

  it("l'application garde la main : sa politique écrite n'est pas filtrée", () => {
    const out = mergeCspFragments("default-src 'self'; connect-src https:", []);
    assert.deepEqual(directivesOf(out).get("connect-src"), ["https:"]);
  });

  it("l'application garde la main : un `@Csp` de route délibérément large est appliqué", () => {
    const headers: Record<string, string> = {};
    firewall().applySecurityHeaders({
      cspNonce: "N0nce==",
      cspDirectives: { "connect-src": ["https:"] },
      response: {
        setHeader: (name: string, value: string) => {
          headers[name] = value;
        },
      },
    } as unknown as ContextType);
    const csp = headers["Content-Security-Policy"] ?? "";
    assert.ok(directivesOf(csp).get("connect-src")?.includes("https:"), csp);
  });
});

describe("CSP red-team — B4 politique par défaut, script-src", () => {
  const csp = securityConfigSchema.parse({}).headers.csp;
  const script = directivesOf(csp).get("script-src") ?? [];

  it("le défaut ne contient ni 'unsafe-eval' ni 'unsafe-inline' dans script-src", () => {
    assert.ok(!script.includes("'unsafe-eval'"), csp);
    assert.ok(!script.includes("'unsafe-inline'"), csp);
  });

  it("le défaut porte un nonce dans script-src", () => {
    assert.ok(
      script.some((s) => s.startsWith("'nonce-")),
      csp,
    );
  });

  it("le défaut ne contient aucune virgule (une seule politique)", () => {
    assert.ok(!csp.includes(","), csp);
  });

  it("parseCsp relit le défaut sans perte de directive", () => {
    assert.equal(parseCsp(csp).length, directivesOf(csp).size);
  });
});
