import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { describeChecks } from "../nodefony/command/notification-check";
import { checkEmail } from "../nodefony/src/templates/checkEmail";
import { checkTemplates } from "../nodefony/src/templates/checkTemplates";
import { TemplateComposer } from "../nodefony/src/templates/TemplateComposer";
import { NotificationError } from "../nodefony/src/errors/NotificationError";

let root = "";
let composer: TemplateComposer;

const HTML = (body: string) => `<% layout("@layout") %><p>${body}</p>`;

async function template(
  name: string,
  files: Record<string, string>,
): Promise<void> {
  const dir = path.join(root, name);
  await mkdir(dir, { recursive: true });
  for (const [file, content] of Object.entries(files)) {
    await writeFile(path.join(dir, file), content);
  }
}

beforeAll(async () => {
  root = await mkdtemp(path.join(tmpdir(), "nf-notification-check-"));
  await template("welcome", {
    "fr.subject.eta": "Bienvenue <%= it.name %>",
    "fr.text.eta": "Bonjour <%= it.name %>.",
    "fr.html.eta": HTML("Bonjour <%= it.name %>."),
    "en.subject.eta": "Welcome <%= it.name %>",
    "en.text.eta": "Hello <%= it.name %>.",
    "en.html.eta": HTML("Hello <%= it.name %>."),
    "preview.json": '{"name":"Ada"}',
    "style.css":
      "/* feuille du gabarit */\n@media (max-width: 480px) { p { font-size: 15px; } }\n",
  });
  await writeFile(
    path.join(root, "_layout.css"),
    "/* feuille de l'application */\np { color: #1a1b1e; }\n",
  );
  await template("drawing", {
    "fr.subject.eta": "Dessin",
    "fr.text.eta": "Un dessin.",
    "fr.html.eta": HTML('<svg width="10" height="10"></svg>'),
  });
  await template("modern", {
    "fr.subject.eta": "Couleur",
    "fr.text.eta": "Couleur.",
    "fr.html.eta": HTML('<span style="color:rgb(0 0 0 / 1)">x</span>'),
  });
  // Aucune version dans la langue de l'application (fr).
  await template("english", {
    "en.subject.eta": "Hello",
    "en.text.eta": "Hello.",
    "en.html.eta": HTML("Hello."),
  });
  // Variable absente sans preview.json : le rendu échoue, le contrôle le dit.
  await template("broken", {
    "fr.subject.eta": "Cassé",
    "fr.text.eta": "<%= it.missing.value %>",
  });
  composer = new TemplateComposer({
    defaultLocale: "fr",
    publicUrl: "https://app.example.org",
    cache: false,
    appDir: root,
    moduleDir: () => null,
  });
});

afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("checkTemplates — chaque gabarit, chaque langue, rendu avec preview.json", () => {
  it("contrôle tous les gabarits ; le rendu en échec est un résultat, pas une exception", async () => {
    const results = await checkTemplates(composer, (m) => checkEmail(m));
    expect(results.map((r) => [r.ref, r.locale])).toEqual([
      ["broken", "fr"],
      ["drawing", "fr"],
      ["english", "en"],
      ["modern", "fr"],
      ["welcome", "en"],
      ["welcome", "fr"],
    ]);
    const by = (ref: string, locale = "fr") =>
      results.find((r) => r.ref === ref && r.locale === locale);
    expect(by("welcome")?.verdicts).toEqual([]);
    expect(by("welcome", "en")?.verdicts).toEqual([]);
    expect(by("drawing")?.verdicts.map((v) => v.code)).toEqual([
      "forbidden-element",
    ]);
    expect(by("modern")?.verdicts.map((v) => v.code)).toContain(
      "non-hex-color",
    );
    expect(by("broken")?.error?.code).toBe("NOTIFICATION_TEMPLATE_INVALID");
  });

  it("un gabarit et une langue ; un gabarit introuvable est un résultat en erreur", async () => {
    const one = await checkTemplates(composer, (m) => checkEmail(m), {
      template: "welcome",
      locale: "en",
    });
    expect(one.map((r) => [r.ref, r.locale])).toEqual([["welcome", "en"]]);
    const all = await checkTemplates(composer, (m) => checkEmail(m), {
      template: "welcome",
    });
    expect(all.map((r) => r.locale)).toEqual(["en", "fr"]);
    // Nommé sans langue, absent dans celle de l'application : ses langues à lui.
    const english = await checkTemplates(composer, (m) => checkEmail(m), {
      template: "english",
    });
    expect(english.map((r) => [r.locale, r.error, r.verdicts])).toEqual([
      ["en", null, []],
    ]);
    const [missing] = await checkTemplates(composer, (m) => checkEmail(m), {
      template: "nope",
    });
    expect(missing?.error?.code).toBe("NOTIFICATION_TEMPLATE_NOT_FOUND");
  });
});

describe("feuilles de l'application — elles partent sans commentaires", () => {
  it("_layout.css et style.css perdent leurs commentaires avant le courriel ; le contrôle n'a rien à redire", async () => {
    const { html } = await composer.compose("welcome", {
      data: { name: "Ada" },
    });
    expect(html).toContain("max-width: 480px");
    expect(html).not.toContain("/*");
  });
});

describe("describeChecks — sortie de notification:check", () => {
  const verdict = {
    code: "forbidden-element",
    message: "<svg> : retiré",
    excerpt: "<svg>",
    feature: "Embedded <svg> image",
    clients: [],
  } as const;

  it("0 quand tout passe, 1 dès un verdict ou un gabarit qui ne se rend pas — chacun nommé", () => {
    const clean = describeChecks(
      [{ ref: "welcome", locale: "fr", verdicts: [], error: null }],
      false,
    );
    expect(clean.exitCode).toBe(0);
    expect(clean.out).toContain("rien à redire");
    const red = describeChecks(
      [
        { ref: "welcome", locale: "fr", verdicts: [], error: null },
        { ref: "drawing", locale: "fr", verdicts: [verdict], error: null },
        {
          ref: "broken",
          locale: "fr",
          verdicts: [],
          error: new NotificationError(
            "variable absente",
            "NOTIFICATION_TEMPLATE_INVALID",
          ),
        },
      ],
      false,
    );
    expect(red.exitCode).toBe(1);
    expect(red.out).toContain("forbidden-element — <svg> : retiré");
    expect(red.out).toContain("NOTIFICATION_TEMPLATE_INVALID");
    expect(red.out).toContain("2 courriel(s) sur 3 à reprendre");
  });

  it("--json : un flux pur, l'erreur réduite à son code et son message", () => {
    const { out, exitCode } = describeChecks(
      [{ ref: "drawing", locale: "fr", verdicts: [verdict], error: null }],
      true,
    );
    expect(exitCode).toBe(1);
    const parsed: unknown = JSON.parse(out);
    expect(parsed).toEqual({
      ok: false,
      results: [
        { ref: "drawing", locale: "fr", verdicts: [verdict], error: null },
      ],
    });
  });

  it("aucun gabarit : le dit, sans échouer", () => {
    const { out, exitCode } = describeChecks([], false);
    expect(exitCode).toBe(0);
    expect(out).toContain("Aucun gabarit de courriel trouvé");
  });
});
