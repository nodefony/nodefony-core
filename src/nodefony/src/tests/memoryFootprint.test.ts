/// <reference types="node" />
import path from "node:path";
import { existsSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { describe, it, expect } from "vitest";
import {
  isMemoryFootprint,
  packageFromNodeModules,
  parseMemoryInclude,
  readMemoryFootprint,
  renderMemoryFootprint,
  summarizeSmaps,
  type IMemoryFootprintSources,
} from "../service/memoryFootprint";
import {
  INSPECT_SUBJECTS,
  readAdminSubject,
} from "../kernel/inspect/adminSubjects";
import { ADMIN_DEFAULT_ROLE } from "../kernel/adminPlane/adminRbac";
import type { IAdminCaller } from "../kernel/adminPlane/adminCaller";
import type { IAdminApi, IAdminRequest } from "../types/IAdminApi";

/**
 * Ce que cette suite prouve (#1293) : un serveur qui tourne dit ce que pèse sa
 * mémoire et quels paquets il a chargés, sans redémarrer ni prendre
 * d'instantané du tas — et dit ce que ses chiffres NE couvrent pas.
 */

const EXEC = "/usr/local/bin/node";

/** Relevé `smaps` réduit, au format exact du noyau Linux. */
const SMAPS = [
  "00400000-02c00000 r-xp 00000000 08:01 1234 /usr/local/bin/node",
  "Size:              40960 kB",
  "Rss:               39000 kB",
  "02c00000-02d00000 rw-p 00000000 00:00 0 [heap]",
  "Size:              20480 kB",
  "Rss:               17600 kB",
  "7f0000000000-7f0004000000 rw-p 00000000 00:00 0 ",
  "Size:              65536 kB",
  "Rss:               30000 kB",
  "7f0004000000-7f0005000000 rw-p 00000000 00:00 0",
  "Size:              16384 kB",
  "Rss:                1000 kB",
  "7f1000000000-7f1000100000 r-xp 00000000 08:01 99 /usr/lib/x86_64-linux-gnu/libc.so.6",
  "Size:               1024 kB",
  "Rss:                 900 kB",
  "7f1000100000-7f1000200000 r--p 00000000 08:01 98 /usr/lib/x86_64-linux-gnu/libstdc++.so.6.0.33",
  "Size:               1024 kB",
  "Rss:                 800 kB",
  "7f2000000000-7f2000100000 r--p 00000000 08:01 97 /usr/share/icu/icudt74l.dat",
  "Size:               1024 kB",
  "Rss:                 100 kB",
  "7ffd00000000-7ffd00021000 rw-p 00000000 00:00 0 [stack]",
  "Size:                132 kB",
  "Rss:                  40 kB",
  "7ffd00100000-7ffd00102000 r-xp 00000000 00:00 0 [vdso]",
  "Size:                  8 kB",
  "Rss:                   4 kB",
  "",
].join("\n");

const KB = 1024;

/** Sources factices : rien n'est lu hors du test. */
function fakeSources(
  overrides: Partial<IMemoryFootprintSources> = {},
): IMemoryFootprintSources {
  return {
    readSmaps: async () => SMAPS,
    coverageUrls: async () => [],
    commonJsPaths: () => [],
    readPackageName: async () => null,
    execPath: EXEC,
    ...overrides,
  };
}

const ADMIN: IAdminCaller = {
  user: null,
  roles: [ADMIN_DEFAULT_ROLE],
  label: "banc",
};

describe("memoryFootprint — répartition par zone (smaps)", () => {
  it("range chaque zone dans sa famille et somme le RSS", () => {
    const summary = summarizeSmaps(SMAPS, EXEC);
    const byKind = Object.fromEntries(summary.zones.map((z) => [z.kind, z]));
    expect(byKind.binary?.rssBytes).to.equal(39000 * KB);
    expect(byKind.heap?.rssBytes).to.equal(17600 * KB);
    expect(byKind.anonymous?.rssBytes).to.equal(31000 * KB);
    expect(byKind.anonymous?.mappings).to.equal(2);
    expect(byKind.sharedLibraries?.rssBytes).to.equal(1700 * KB);
    expect(byKind.files?.rssBytes).to.equal(100 * KB);
    expect(byKind.stack?.rssBytes).to.equal(40 * KB);
    expect(byKind.other?.rssBytes).to.equal(4 * KB);
    expect(summary.totalRssBytes).to.equal(
      (39000 + 17600 + 31000 + 1700 + 100 + 40 + 4) * KB,
    );
  });

  it("classe les grosses zones anonymes par RSS décroissant, taille comprise", () => {
    const { largestAnonymous } = summarizeSmaps(SMAPS, EXEC);
    expect(largestAnonymous).to.deep.equal([
      { sizeBytes: 65536 * KB, rssBytes: 30000 * KB },
      { sizeBytes: 16384 * KB, rssBytes: 1000 * KB },
    ]);
  });

  it("reconnaît un en-tête sans chemin, avec ou sans espace final", () => {
    const text = [
      "7f00-7f01 rw-p 00000000 00:00 0",
      "Rss: 8 kB",
      "7f02-7f03 rw-p 00000000 00:00 0   ",
      "Rss: 4 kB",
      "VmFlags: rd wr mr mw me ac",
      "",
    ].join("\n");
    const anonymous = summarizeSmaps(text, EXEC).zones.find(
      (z) => z.kind === "anonymous",
    );
    expect(anonymous).to.deep.equal({
      kind: "anonymous",
      rssBytes: 12 * KB,
      mappings: 2,
    });
  });

  it("reconnaît le binaire même supprimé du disque (mise à jour de node en place)", () => {
    const text = SMAPS.replace(
      "1234 /usr/local/bin/node",
      "1234 /usr/local/bin/node (deleted)",
    );
    const binary = summarizeSmaps(text, EXEC).zones.find(
      (z) => z.kind === "binary",
    );
    expect(binary?.rssBytes).to.equal(39000 * KB);
  });
});

describe("memoryFootprint — paquet d'un fichier", () => {
  it("lit le paquet dans le DERNIER node_modules du chemin, scope compris", () => {
    expect(
      packageFromNodeModules(
        "file:///app/node_modules/@nodefony/http/dist/index.js",
      ),
    ).to.equal("@nodefony/http");
    expect(
      packageFromNodeModules(
        "file:///app/node_modules/a/node_modules/semver/index.js",
      ),
    ).to.equal("semver");
    expect(packageFromNodeModules("file:///app/src/index.js")).to.equal(null);
  });

  it("tient sous Windows : l'URL d'un chemin D:\\ s'écrit en /", () => {
    // Forme que pathToFileURL rend sous Windows pour D:\\app\\node_modules\\… :
    // une URL n'a qu'un séparateur, la règle n'a rien à normaliser.
    expect(
      packageFromNodeModules("file:///D:/app/node_modules/zod/v4/index.js"),
    ).to.equal("zod");
    expect(
      packageFromNodeModules(
        "file:///D:/app/node_modules/@nodefony/http/dist/index.js",
      ),
    ).to.equal("@nodefony/http");
  });
});

describe("memoryFootprint — lecture du processus", () => {
  it("par défaut : ni relevé de fichiers, ni instantané, et le geste pour aller plus loin", async () => {
    let coverageCalls = 0;
    const footprint = await readMemoryFootprint(
      { modules: false, serving: true },
      fakeSources({
        coverageUrls: async () => {
          coverageCalls++;
          return [];
        },
      }),
    );
    expect(coverageCalls).to.equal(0);
    expect(footprint.modules).to.equal(null);
    expect(footprint.usage.rssBytes).to.be.greaterThan(0);
    expect(footprint.heap.spaces.length).to.be.greaterThan(0);
    expect(footprint.zones.supported).to.equal(true);
    expect(footprint.notes.join("\n")).to.contain("inspect memory modules");
    expect(footprint.notes.join("\n")).to.contain("instantané du tas");
  });

  it("une commande console le DIT : sa mesure n'est pas celle du serveur", async () => {
    const consoleRun = await readMemoryFootprint(
      { modules: false, serving: false },
      fakeSources(),
    );
    const server = await readMemoryFootprint(
      { modules: false, serving: true },
      fakeSources(),
    );
    expect(consoleRun.notes.join("\n")).to.contain("ne sert aucun trafic");
    expect(server.notes.join("\n")).to.not.contain("ne sert aucun trafic");
  });

  it("sans smaps lisible : la capacité est REFUSÉE en le disant, le reste répond", async () => {
    const enoent = Object.assign(new Error("absent"), { code: "ENOENT" });
    const footprint = await readMemoryFootprint(
      { modules: false, serving: true },
      fakeSources({
        readSmaps: async () => {
          throw enoent;
        },
      }),
    );
    expect(footprint.zones.supported).to.equal(false);
    if (footprint.zones.supported) throw new Error("inatteignable");
    expect(footprint.zones.reason).to.contain("ENOENT");
    expect(footprint.zones.reason).to.contain("Linux");
    expect(footprint.usage.rssBytes).to.be.greaterThan(0);
  });

  it("regroupe par paquet l'ESM vu par V8 ET le CommonJS des dépendances, sans doublon", async () => {
    const app = path.resolve("/srv/app");
    const appFile = pathToFileURL(path.join(app, "dist", "index.js")).href;
    const zodFile = pathToFileURL(
      path.join(app, "node_modules", "zod", "index.js"),
    ).href;
    const semverPath = path.join(app, "node_modules", "semver", "index.js");
    const orphan = path.resolve("/tmp/loose.js");
    const footprint = await readMemoryFootprint(
      { modules: true, serving: true },
      fakeSources({
        coverageUrls: async () => [
          "node:fs",
          "node:internal/util",
          appFile,
          zodFile,
          // Un fichier CommonJS que V8 aurait AUSSI vu : compté une seule fois.
          pathToFileURL(semverPath).href,
          "",
        ],
        commonJsPaths: () => [
          semverPath,
          path.join(app, "node_modules", "semver", "functions", "parse.js"),
          orphan,
        ],
        readPackageName: async (directory) =>
          directory === app ? "mon-app" : null,
      }),
    );
    const modules = footprint.modules;
    if (modules === null || !modules.supported) {
      throw new Error("relevé attendu");
    }
    expect(modules.builtins).to.equal(2);
    expect(modules.files).to.equal(5);
    expect(modules.packages).to.deep.equal([
      { name: "semver", files: 2 },
      { name: "(sans paquet)", files: 1 },
      { name: "mon-app", files: 1 },
      { name: "zod", files: 1 },
    ]);
    // Ce que les chiffres ne couvrent pas est écrit, pas sous-entendu.
    expect(footprint.notes.join("\n")).to.contain("ABSENCE");
  });

  it("relevé impossible (Node sans inspecteur) : refusé en le disant", async () => {
    const footprint = await readMemoryFootprint(
      { modules: true, serving: true },
      fakeSources({
        coverageUrls: async () => {
          throw Object.assign(new Error("x"), {
            code: "ERR_INSPECTOR_NOT_AVAILABLE",
          });
        },
      }),
    );
    expect(footprint.modules?.supported).to.equal(false);
    if (footprint.modules === null || footprint.modules.supported) {
      throw new Error("inatteignable");
    }
    expect(footprint.modules.reason).to.contain("ERR_INSPECTOR_NOT_AVAILABLE");
  });

  it("sur le VRAI processus : des fichiers par paquet, et smaps selon ce que le système offre", async () => {
    const footprint = await readMemoryFootprint({
      modules: true,
      serving: false,
    });
    const modules = footprint.modules;
    if (modules === null || !modules.supported) {
      throw new Error("relevé réel attendu");
    }
    expect(modules.files).to.be.greaterThan(10);
    expect(modules.builtins).to.be.greaterThan(0);
    expect(modules.packages.some((p) => p.name === "vitest")).to.equal(true);
    // La capacité se CONSTATE : le verdict suit le fichier, pas la plateforme.
    expect(footprint.zones.supported).to.equal(existsSync("/proc/self/smaps"));
    if (footprint.zones.supported) {
      // Sous Linux (CI) : un relevé RÉEL, dont le tas V8 occupe de l'anonyme.
      const anonymous = footprint.zones.zones.find(
        (z) => z.kind === "anonymous",
      );
      expect(footprint.zones.totalRssBytes).to.be.greaterThan(0);
      expect(anonymous?.rssBytes ?? 0).to.be.greaterThan(0);
    }
  });
});

describe("memoryFootprint — rendu et portes", () => {
  it("?include : défaut sans relevé, modules répété ou en liste, inconnu REFUSÉ", () => {
    expect(parseMemoryInclude(undefined)).to.deep.equal({
      ok: true,
      modules: false,
    });
    expect(parseMemoryInclude("modules")).to.deep.equal({
      ok: true,
      modules: true,
    });
    expect(parseMemoryInclude(["modules", ""])).to.deep.equal({
      ok: true,
      modules: true,
    });
    expect(parseMemoryInclude("modules, heap")).to.deep.equal({
      ok: false,
      unknown: ["heap"],
    });
  });

  it("le rendu humain donne RSS, zones et paquets en octets lisibles", async () => {
    const footprint = await readMemoryFootprint(
      { modules: true, serving: true },
      fakeSources({
        coverageUrls: async () => ["file:///app/node_modules/zod/index.js"],
      }),
    );
    expect(isMemoryFootprint(footprint)).to.equal(true);
    const text = renderMemoryFootprint(footprint);
    expect(text).to.contain("RSS");
    expect(text).to.contain("tas natif [heap]");
    expect(text).to.contain("17 MB");
    expect(text).to.match(/zod\s+1/);
    expect(isMemoryFootprint({ usage: {} })).to.equal(false);
    expect(isMemoryFootprint(null)).to.equal(false);
  });

  it("`inspect memory modules` traverse jusqu'à l'endpoint en ?include=modules", async () => {
    expect(INSPECT_SUBJECTS.memory?.namespace).to.equal("kernel");
    expect(INSPECT_SUBJECTS.memory?.path).to.equal("memory");
    let seen: IAdminRequest["query"] | null = null;
    const kernelApi: IAdminApi = {
      adminNamespace: "kernel",
      adminDescriptor: () => ({ label: "kernel" }),
      adminEndpoints: () => [
        {
          path: "memory",
          summary: "banc",
          handler: (request: IAdminRequest) => {
            seen = request.query;
            return {};
          },
        },
      ],
    };
    const read = await readAdminSubject(
      { list: () => [kernelApi] },
      "memory",
      ADMIN,
      "modules",
    );
    expect(read.ok).to.equal(true);
    expect(seen).to.deep.equal({ include: "modules" });
  });
});
