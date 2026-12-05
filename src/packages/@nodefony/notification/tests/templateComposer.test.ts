import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RequestContext } from "nodefony";
import {
  TemplateComposer,
  createLinkBuilder,
  type ITemplateComposerOptions,
} from "../nodefony/src/templates/TemplateComposer";
import { NotificationError } from "../nodefony/src/errors/NotificationError";

let root = "";
let appDir = "";
let moduleRoot = "";

async function put(file: string, content: string): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, content, "utf8");
}

function composer(
  overrides: Partial<ITemplateComposerOptions> = {},
): TemplateComposer {
  return new TemplateComposer({
    defaultLocale: "en",
    publicUrl: "https://app.example.org/base",
    cache: false,
    appDir,
    moduleDir: (name) => (name === "security" ? moduleRoot : null),
    ...overrides,
  });
}

async function codeOf(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof NotificationError) return error.code;
    throw error;
  }
  return "aucune erreur";
}

beforeAll(async () => {
  root = await mkdtemp(path.join(tmpdir(), "nf-notif-tpl-"));
  appDir = path.join(root, "app", "nodefony", "notifications");
  moduleRoot = path.join(root, "security", "nodefony", "notifications");
  const welcome = path.join(appDir, "welcome");
  await put(path.join(welcome, "en.subject.eta"), "Welcome <%= name %>\n");
  await put(
    path.join(welcome, "en.text.eta"),
    "<% layout('@layout') %>Hello <%= name %>,\r\nopen <%= link('/start') %>\n\n\n",
  );
  await put(
    path.join(welcome, "en.html.eta"),
    "<% layout('@layout') %><p>Hello <%= name %></p>",
  );
  await put(path.join(welcome, "de.subject.eta"), "Willkommen <%= name %>");
  await put(path.join(welcome, "de.text.eta"), "Hallo <%= name %>");
  await put(path.join(welcome, "de.html.eta"), "<p>Hallo <%= name %></p>");
  await put(path.join(welcome, "ar.subject.eta"), "مرحبا");
  await put(path.join(welcome, "ar.text.eta"), "<% layout('@layout') %>مرحبا");
  await put(
    path.join(welcome, "ar.html.eta"),
    "<% layout('@layout') %><p>مرحبا</p>",
  );
  await put(path.join(welcome, "README.md"), "non lu : pas un .eta");
  // Gabarit du module security, remplacé en français par l'application.
  const reset = path.join(moduleRoot, "password-reset");
  await put(path.join(reset, "en.subject.eta"), "Reset (module)");
  await put(path.join(reset, "en.text.eta"), "module en");
  await put(path.join(reset, "fr.subject.eta"), "Réinitialiser (module)");
  await put(path.join(reset, "fr.text.eta"), "module fr");
  await put(
    path.join(appDir, "security", "password-reset", "fr.subject.eta"),
    "Réinitialiser (application)",
  );
  await put(
    path.join(appDir, "security", "password-reset", "fr.text.eta"),
    "application fr",
  );
  // Gabarits fautifs, un par règle.
  await put(path.join(appDir, "html-only", "en.subject.eta"), "s");
  await put(path.join(appDir, "html-only", "en.html.eta"), "<p>h</p>");
  await put(path.join(appDir, "misnamed", "en.subjet.eta"), "s");
  await put(path.join(appDir, "two-lines", "en.subject.eta"), "a\n<%= b %>");
  await put(path.join(appDir, "two-lines", "en.text.eta"), "t");
  await put(path.join(appDir, "link", "en.text.eta"), "<%= link(target) %>");
});

afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("composer un message depuis un gabarit traduit (#85)", () => {
  it("rend le gabarit de la langue du destinataire, au plus proche (de-CH → de)", async () => {
    const out = await composer().compose("welcome", {
      locale: "de-CH",
      data: { name: "Ada" },
    });
    expect(out).toEqual({
      subject: "Willkommen Ada",
      text: "Hallo Ada\n",
      html: "<p>Hallo Ada</p>",
    });
  });

  it("retombe sur la langue de l'application pour une langue absente ou invalide", async () => {
    for (const locale of ["ja", "pas une langue", null, undefined]) {
      const out = await composer().compose("welcome", {
        locale,
        data: { name: "Ada" },
      });
      expect(out.subject).toBe("Welcome Ada");
    }
  });

  it("suit l'ordre de préférence : la première langue disponible gagne", async () => {
    const out = await composer().compose("welcome", {
      locale: ["pt-BR", null, "de"],
      data: { name: "Ada" },
    });
    expect(out.subject).toBe("Willkommen Ada");
  });

  it("échappe une valeur dans le HTML, jamais dans le sujet ni le texte", async () => {
    const out = await composer().compose("welcome", {
      data: { name: "<script>O'Brien</script>" },
    });
    expect(out.html).toContain(
      // L'inlining resérialise le document (WHATWG) : `'` n'a pas à être
      // échappé dans un texte ; `<` et `>` le restent.
      "<p>Hello &lt;script&gt;O'Brien&lt;/script&gt;</p>",
    );
    expect(out.html).not.toContain("<script>");
    expect(out.subject).toBe("Welcome <script>O'Brien</script>");
    expect(out.text).toContain("Hello <script>O'Brien</script>,");
  });

  it("normalise le texte : fins de ligne LF, une seule fin de ligne finale", async () => {
    const out = await composer().compose("welcome", { data: { name: "Ada" } });
    expect(out.text).toBe(
      "Hello Ada,\nopen https://app.example.org/base/start\n",
    );
  });

  it("garde le saut de ligne après une valeur en texte ; seule une balise de contrôle « -%> » efface le sien", async () => {
    await put(
      path.join(appDir, "lines", "en.text.eta"),
      '<% layout("@layout") %>\n<% for (const l of lines) { -%>\n- <%= l %>\n<% } -%>\n\nTotal: <%= total %>\nDue: <%= due %>\n',
    );
    const out = await composer().compose("lines", {
      data: { lines: ["a", "b"], total: "3 €", due: "today" },
    });
    // Le réglage par défaut d'Eta rendait « - a- bTotal: 3 €Due: today ».
    expect(out.text).toBe("- a\n- b\n\nTotal: 3 €\nDue: today\n");
  });

  it("habille le HTML du gabarit de mise en page : document complet, titre = sujet, langue et sens", async () => {
    const en = await composer().compose("welcome", { data: { name: "Ada" } });
    expect(en.html).toMatch(/^<!DOCTYPE html>\s*<html lang="en" dir="ltr"/);
    expect(en.html).toContain("<title>Welcome Ada</title>");
    expect(en.html).toContain(
      '<meta name="color-scheme" content="light dark">',
    );
    expect(en.html).toContain("@media (prefers-color-scheme: dark)");
    const ar = await composer().compose("welcome", { locale: "ar-EG" });
    expect(ar.html).toContain('<html lang="ar" dir="rtl"');
  });

  it("le gabarit de mise en page de l'application remplace celui du module", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "nf-notif-layout-"));
    try {
      await put(
        path.join(dir, "_layout.html.eta"),
        "[<%= subject %>|<%~ body %>]",
      );
      // Le texte rend ses sauts de ligne tels qu'écrits : la ligne vide entre
      // le corps et la signature arrive dans le courriel.
      await put(
        path.join(dir, "_layout.text.eta"),
        "<%~ body %>\n\n-- signature",
      );
      await put(path.join(dir, "hi", "en.subject.eta"), "S");
      await put(
        path.join(dir, "hi", "en.text.eta"),
        "<% layout('@layout') %>T",
      );
      await put(
        path.join(dir, "hi", "en.html.eta"),
        "<% layout('@layout') %><b>H</b>",
      );
      const out = await composer({ appDir: dir }).compose("hi");
      expect(out).toEqual({
        subject: "S",
        text: "T\n\n-- signature\n",
        html: "[S|<b>H</b>]",
      });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("recopie en ligne la feuille du layout, de l'application (_layout.css) puis du gabarit (style.css)", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "nf-notif-css-"));
    try {
      await put(path.join(dir, "_layout.css"), ".brand { color: #111111; }");
      await put(
        path.join(dir, "promo", "style.css"),
        [
          ".brand { color: #222222; }",
          ".box { padding: 7px; }",
          "@media (prefers-color-scheme: dark) { .box { color: #eeeeee !important; } }",
        ].join("\n"),
      );
      await put(path.join(dir, "promo", "en.subject.eta"), "S");
      await put(path.join(dir, "promo", "en.text.eta"), "T");
      await put(
        path.join(dir, "promo", "en.html.eta"),
        '<% layout("@layout", { width: 720 }) %><p class="brand box">H</p>',
      );
      const { html = "" } = await composer({ appDir: dir }).compose("promo");
      // Cascade : le gabarit, venu en dernier, l'emporte sur l'application.
      expect(html).toMatch(
        /<p class="brand box" style="color:#222222;padding:7px;?">/,
      );
      expect(html).toMatch(/class="nf-card" style="[^"]*max-width:\s*720px/);
      const sheet = /<style>([\s\S]*?)<\/style>/.exec(html)?.[1] ?? "";
      expect(sheet).toContain(".box { color: #eeeeee !important; }");
      expect(sheet).not.toContain(".brand");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("l'application remplace un gabarit de module LANGUE PAR LANGUE", async () => {
    const fr = await composer().compose("security:password-reset", {
      locale: "fr",
    });
    expect(fr).toEqual({
      subject: "Réinitialiser (application)",
      text: "application fr\n",
    });
    const en = await composer().compose("security:password-reset", {
      locale: "en",
    });
    expect(en).toEqual({ subject: "Reset (module)", text: "module en\n" });
  });

  it("refuse ce qu'un courriel conforme ne peut pas être", async () => {
    const c = composer();
    expect(await codeOf(c.compose("html-only"))).toBe(
      "NOTIFICATION_TEMPLATE_INVALID",
    );
    expect(await codeOf(c.compose("misnamed"))).toBe(
      "NOTIFICATION_TEMPLATE_INVALID",
    );
    expect(await codeOf(c.compose("two-lines", { data: { b: "x" } }))).toBe(
      "NOTIFICATION_TEMPLATE_INVALID",
    );
    expect(await codeOf(c.compose("welcome", { data: { link: "x" } }))).toBe(
      "NOTIFICATION_TEMPLATE_INVALID",
    );
    // `width` atteindrait le layout (Eta lui passe les données du gabarit).
    expect(await codeOf(c.compose("welcome", { data: { width: 5 } }))).toBe(
      "NOTIFICATION_TEMPLATE_INVALID",
    );
    expect(await codeOf(c.compose("../welcome"))).toBe(
      "NOTIFICATION_TEMPLATE_INVALID",
    );
    expect(await codeOf(c.compose("absent"))).toBe(
      "NOTIFICATION_TEMPLATE_NOT_FOUND",
    );
    expect(await codeOf(c.compose("inconnu:welcome"))).toBe(
      "NOTIFICATION_TEMPLATE_NOT_FOUND",
    );
    expect(
      await codeOf(
        composer({ defaultLocale: "it" }).compose("welcome", { locale: "ja" }),
      ),
    ).toBe("NOTIFICATION_TEMPLATE_NOT_FOUND");
  });

  it("garde les gabarits compilés en production, les relit ailleurs", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "nf-notif-cache-"));
    try {
      const file = path.join(dir, "c", "en.text.eta");
      await put(file, "v1");
      const cached = composer({ appDir: dir, cache: true });
      const fresh = composer({ appDir: dir, cache: false });
      expect((await cached.compose("c")).text).toBe("v1\n");
      await put(file, "v2");
      expect((await cached.compose("c")).text).toBe("v1\n");
      expect((await fresh.compose("c")).text).toBe("v2\n");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("liens : l'adresse configurée, jamais l'hôte de la requête (S-notif-18)", () => {
  it("un lien construit pendant une requête à l'en-tête Host forgé pointe vers l'adresse configurée", async () => {
    const forged = {
      requestId: "r-forged",
      scheme: "https",
      context: {
        hostname: "evil.example",
        request: { headers: { host: "evil.example" } },
      },
    };
    const out = await RequestContext.run(forged, () =>
      composer().compose("link", { data: { target: "/reset?t=abc" } }),
    );
    expect(out.text).toBe("https://app.example.org/base/reset?t=abc\n");
  });

  it("sans adresse configurée, un lien est refusé — aucun repli sur l'hôte", async () => {
    expect(
      await codeOf(
        composer({ publicUrl: null }).compose("link", {
          data: { target: "/x" },
        }),
      ),
    ).toBe("NOTIFICATION_PUBLIC_URL_MISSING");
  });

  it("refuse tout chemin qui sortirait de l'origine configurée", () => {
    const link = createLinkBuilder("https://app.example.org");
    for (const target of [
      "//evil.example/x",
      "https://evil.example",
      "/\\evil.example",
      "reset",
      "",
    ]) {
      expect(() => link(target)).toThrow(NotificationError);
    }
    expect(link("/a/b?c=1#d")).toBe("https://app.example.org/a/b?c=1#d");
  });
});
