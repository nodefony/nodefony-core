import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { version } from "../../package.json";
import {
  runScaffold,
  ScaffoldConflictError,
  type TScaffoldAnswers,
} from "../cli/scaffold/engine";
import { NOTIFICATION_KIND_CHOICES } from "../cli/scaffold/spec";

/**
 * `nodefony create notification` : ce que le générateur POSE dans une
 * application. La qualité des gabarits eux-mêmes (composition, contrôle des
 * messageries) est éprouvée dans le module qui les lit :
 * `@nodefony/notification/tests/scaffoldEmails.test.ts`.
 */
let tmp = "";

beforeAll(() => {
  tmp = mkdtempSync(path.join(os.tmpdir(), "nf-create-notif-"));
});
afterAll(() => {
  rmSync(tmp, { recursive: true, force: true });
});

/** App minimale ; `withNotification` ajoute le paquet à ses dépendances. */
const app = (name: string, withNotification = true): string => {
  const dest = path.join(tmp, name);
  runScaffold(
    {
      type: "app",
      answers: { name, preset: "minimal", frontend: "none", demo: false },
      dir: dest,
      force: false,
    },
    version,
  );
  if (withNotification) {
    const file = path.join(dest, "package.json");
    const manifest: { dependencies?: Record<string, string> } = JSON.parse(
      readFileSync(file, "utf8"),
    );
    manifest.dependencies = {
      ...manifest.dependencies,
      "@nodefony/notification": version,
    };
    writeFileSync(file, JSON.stringify(manifest, null, 2));
  }
  return dest;
};

const notification = (
  dir: string,
  answers: TScaffoldAnswers,
  options: { force?: boolean; dryRun?: boolean } = {},
) =>
  runScaffold(
    { type: "notification", answers, dir, force: options.force ?? false },
    version,
    { dryRun: options.dryRun ?? false },
  );

const PARTS = ["en", "fr"].flatMap((locale) =>
  ["subject", "text", "html"].map((part) => `${locale}.${part}.eta`),
);

describe("moteur — create notification (in-project)", () => {
  it("--dry-run liste le gabarit, ses langues et son test, sans rien écrire", () => {
    const dest = app("notifdry");
    const r = notification(dest, { name: "welcome" }, { dryRun: true });
    const dir = path.join("nodefony", "notifications", "welcome");
    expect(r.files).toEqual(
      [
        ...[...PARTS, "preview.json"].map((f) => path.join(dir, f)),
        path.join("tests", "WelcomeNotification.test.ts"),
      ].sort(),
    );
    expect(existsSync(path.join(dest, dir))).toBe(false);
    expect((r.changes ?? []).every((c) => c.kind === "create")).toBe(true);
  });

  it("pose sujet, texte et HTML en fr et en, les données d'aperçu et un test", () => {
    const dest = app("notifwrite");
    notification(dest, { name: "order-shipped", kind: "shipping" });
    const dir = path.join(dest, "nodefony", "notifications", "order-shipped");
    expect(readdirSync(dir).sort()).toEqual([...PARTS, "preview.json"].sort());
    // Copie BRUTE : les balises Eta du gabarit arrivent intactes, et c'est le
    // fichier exact que le banc du module a composé.
    const source = path.join(
      import.meta.dirname,
      "..",
      "..",
      "templates",
      "notification",
      "emails",
      "shipping",
    );
    for (const file of readdirSync(source)) {
      expect(readFileSync(path.join(dir, file), "utf8")).toBe(
        readFileSync(path.join(source, file), "utf8"),
      );
    }
    const test = readFileSync(
      path.join(dest, "tests", "OrderShippedNotification.test.ts"),
      "utf8",
    );
    expect(test).toContain('"order-shipped"');
    expect(test).toContain('"en", "fr"');
    expect(test).not.toContain("<%");
    // Une famille de service ne vérifie pas de désinscription.
    expect(test).not.toContain("unsubscribeUrl");
  });

  it("une famille publicitaire : le test exige le lien de désinscription, les notes nomment purpose", () => {
    const dest = app("notifpromo");
    const r = notification(dest, { name: "monthly", kind: "newsletter" });
    const test = readFileSync(
      path.join(dest, "tests", "MonthlyNotification.test.ts"),
      "utf8",
    );
    expect(test).toContain("unsubscribeUrl");
    expect(r.notes?.join("\n")).toContain('purpose: "promotional"');
    // L'essai par la CLI, sans --data : la commande lit preview.json.
    expect(r.notes?.join("\n")).toContain(
      "notification:send --to <adresse> --template monthly --locale en",
    );
  });

  it("sans --kind, un nom qui EST une famille la désigne", () => {
    const dest = app("notifkind");
    notification(dest, { name: "receipt" });
    expect(
      readFileSync(
        path.join(
          dest,
          "nodefony",
          "notifications",
          "receipt",
          "en.subject.eta",
        ),
        "utf8",
      ),
    ).toContain("invoice");
  });

  it("un gabarit de module se désigne `module:nom`", () => {
    const dest = app("notifmod");
    runScaffold(
      {
        type: "module",
        answers: { name: "shop", controller: "none", service: false },
        dir: dest,
        force: false,
      },
      version,
    );
    const r = notification(dest, { name: "welcome", module: "@notifmod/shop" });
    const test = readFileSync(
      path.join(r.dest, "tests", "WelcomeNotification.test.ts"),
      "utf8",
    );
    expect(test).toMatch(/"[a-z-]+:welcome"/u);
    expect(r.notes?.join("\n")).toMatch(/preview\/[a-z-]+:welcome/u);
  });

  it("refuse sans @nodefony/notification dans l'application, en nommant l'installation", () => {
    const dest = app("notifnodep", false);
    expect(() => notification(dest, { name: "welcome" })).toThrow(
      /npm install @nodefony\/notification/u,
    );
    expect(existsSync(path.join(dest, "nodefony", "notifications"))).toBe(
      false,
    );
  });

  it("refuse d'écraser un gabarit existant sans --force, l'écrase avec", () => {
    const dest = app("notifconflict");
    notification(dest, { name: "welcome" });
    expect(() => notification(dest, { name: "welcome" })).toThrow(
      ScaffoldConflictError,
    );
    expect(() =>
      notification(dest, { name: "welcome" }, { force: true }),
    ).not.toThrow();
  });

  it("chaque famille de la liste a ses fichiers dans le paquet publié", () => {
    for (const kind of NOTIFICATION_KIND_CHOICES) {
      const dir = path.join(
        import.meta.dirname,
        "..",
        "..",
        "templates",
        "notification",
        "emails",
        kind,
      );
      expect(readdirSync(dir).sort(), kind).toEqual(
        [...PARTS, "preview.json"].sort(),
      );
    }
  });
});
