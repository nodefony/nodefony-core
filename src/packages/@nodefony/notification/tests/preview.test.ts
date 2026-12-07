import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Module } from "nodefony";
import { Router } from "@nodefony/framework";
import { NotificationError } from "../nodefony/src/errors/NotificationError";
import {
  TemplateComposer,
  type ITemplateComposerOptions,
  type ITemplatePreview,
} from "../nodefony/src/templates/TemplateComposer";
import {
  PREVIEW_CSP,
  PREVIEW_PATH,
  previewUrl,
  readPreviewTheme,
  renderPreviewError,
  renderPreviewIndex,
  renderPreviewPage,
} from "../nodefony/src/preview/previewPage";
import PreviewController, {
  PREVIEW_INDEX_ROUTE,
  PREVIEW_TEMPLATE_ROUTE,
  mountPreviewRoutes,
} from "../nodefony/controller/PreviewController";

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
    defaultLocale: "fr",
    publicUrl: "https://app.example.org",
    cache: false,
    appDir,
    moduleDir: (name) => (name === "security" ? moduleRoot : null),
    modules: () => ["security", "absent"],
    ...overrides,
  });
}

async function failure(promise: Promise<unknown>): Promise<NotificationError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof NotificationError) return error;
    throw error;
  }
  throw new Error("aucune erreur levée");
}

beforeAll(async () => {
  root = await mkdtemp(path.join(tmpdir(), "nf-notif-preview-"));
  appDir = path.join(root, "app", "nodefony", "notifications");
  moduleRoot = path.join(root, "security", "nodefony", "notifications");
  const welcome = path.join(appDir, "welcome");
  await put(path.join(welcome, "fr.subject.eta"), "Bienvenue <%= user.name %>");
  await put(path.join(welcome, "fr.text.eta"), "Bonjour <%= user.name %>");
  await put(
    path.join(welcome, "fr.html.eta"),
    `<% layout("@layout") %><p>Bonjour <%= user.name %></p>`,
  );
  await put(path.join(welcome, "en.subject.eta"), "Welcome <%= user.name %>");
  await put(path.join(welcome, "en.text.eta"), "Hello <%= user.name %>");
  await put(
    path.join(welcome, "preview.json"),
    JSON.stringify({ user: { name: "Ada" } }),
  );
  // Sans preview.json : la variable manque, l'erreur doit se voir.
  const bare = path.join(appDir, "bare");
  await put(path.join(bare, "fr.subject.eta"), "Salut");
  await put(
    path.join(bare, "fr.text.eta"),
    "ligne 1\nBonjour <%= user.name %>",
  );
  // Données fautives.
  await put(path.join(appDir, "bad-json", "fr.text.eta"), "t");
  await put(path.join(appDir, "bad-json", "preview.json"), "{ nope");
  await put(path.join(appDir, "array-json", "fr.text.eta"), "t");
  await put(path.join(appDir, "array-json", "preview.json"), "[1]");
  await put(path.join(appDir, "syntax", "fr.text.eta"), "<%= 'ouvert %>");
  await put(path.join(appDir, "misnamed", "fr.subjet.eta"), "s");
  // Gabarit de module, traduit en français par l'application, qui pose aussi
  // ses données : les siennes passent devant celles du module.
  const reset = path.join(moduleRoot, "password-reset");
  await put(path.join(reset, "en.text.eta"), "reset <%= code %>");
  await put(
    path.join(reset, "preview.json"),
    JSON.stringify({ code: "module" }),
  );
  const override = path.join(appDir, "security", "password-reset");
  await put(path.join(override, "fr.text.eta"), "réinitialiser <%= code %>");
  await put(
    path.join(override, "preview.json"),
    JSON.stringify({ code: "app" }),
  );
  // Traduction seule d'un gabarit absent du module : listée quand même.
  await put(path.join(appDir, "security", "app-only", "fr.text.eta"), "x");
  // Dossier d'un module NON chargé, sans .eta : ignoré.
  await put(path.join(appDir, "ghost", "orphan", "fr.text.eta"), "x");
});

afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("aperçu — liste des gabarits (#1090)", () => {
  it("application d'abord, puis modules (traductions de l'application comprises), avec langues ou erreur", async () => {
    const list = await composer().list();
    expect(list.map((t) => t.ref)).toEqual([
      "array-json",
      "bad-json",
      "bare",
      "misnamed",
      "syntax",
      "welcome",
      "security:app-only",
      "security:password-reset",
    ]);
    const byRef = new Map(list.map((t) => [t.ref, t]));
    expect(byRef.get("welcome")).toMatchObject({
      locales: ["en", "fr"],
      error: null,
    });
    expect(byRef.get("security:password-reset")?.locales).toEqual(["en", "fr"]);
    expect(byRef.get("misnamed")?.error?.code).toBe(
      "NOTIFICATION_TEMPLATE_INVALID",
    );
    expect(byRef.get("misnamed")?.locales).toEqual([]);
  });

  it("sans dossier d'application ni module : liste vide, aucune erreur", async () => {
    const list = await composer({
      appDir: path.join(root, "nowhere"),
      modules: () => [],
    }).list();
    expect(list).toEqual([]);
  });
});

describe("aperçu — composer avec les données d'exemple (#1090)", () => {
  it("lit preview.json à côté du gabarit et passe par compose", async () => {
    const preview = await composer().preview("welcome", "fr");
    expect(preview.error).toBeNull();
    expect(preview.dataFile).toBe(path.join(appDir, "welcome", "preview.json"));
    expect(preview.locale).toBe("fr");
    expect(preview.locales).toEqual(["en", "fr"]);
    expect(preview.message?.subject).toBe("Bienvenue Ada");
    expect(preview.message?.text).toBe("Bonjour Ada\n");
    expect(preview.message?.html).toContain("<p>Bonjour Ada</p>");
    // Même résultat que compose avec les mêmes données : ce qui part.
    expect(preview.message).toEqual(
      await composer().compose("welcome", {
        locale: "fr",
        data: { user: { name: "Ada" } },
      }),
    );
  });

  it("langue absente du gabarit : celle de l'application, par la règle de compose", async () => {
    const preview = await composer().preview("welcome", "de-CH");
    expect(preview.locale).toBe("fr");
  });

  it("les données de l'application passent devant celles du module", async () => {
    const preview = await composer().preview("security:password-reset", "fr");
    expect(preview.message?.text).toBe("réinitialiser app\n");
    const en = await composer().preview("security:password-reset", "en");
    // La langue vient du module, les données du dossier le plus prioritaire.
    expect(en.message?.text).toBe("reset app\n");
  });

  it("variable absente (pas de preview.json) : erreur lisible — code, fichier, ligne — jamais levée", async () => {
    const preview = await composer().preview("bare", "fr");
    expect(preview.dataFile).toBeNull();
    expect(preview.data).toEqual({});
    expect(preview.message).toBeNull();
    expect(preview.error?.code).toBe("NOTIFICATION_TEMPLATE_INVALID");
    expect(preview.error?.context).toMatchObject({
      template: "bare",
      locale: "fr",
      part: "text",
      file: path.join(appDir, "bare", "fr.text.eta"),
    });
    expect(preview.error?.message).toContain("user is not defined");
    expect(preview.error?.message).toMatch(/>> 2\| Bonjour <%= user.name %>/);
  });

  it.each([
    ["bad-json", "preview.json"],
    ["array-json", "preview.json"],
  ])(
    "%s : preview.json illisible → NOTIFICATION_TEMPLATE_INVALID nommant le fichier",
    async (ref, file) => {
      const error = await failure(composer().preview(ref));
      expect(error.code).toBe("NOTIFICATION_TEMPLATE_INVALID");
      expect(error.context?.file).toBe(path.join(appDir, ref, file));
    },
  );

  it("introuvable → NOTIFICATION_TEMPLATE_NOT_FOUND", async () => {
    expect((await failure(composer().preview("nope"))).code).toBe(
      "NOTIFICATION_TEMPLATE_NOT_FOUND",
    );
  });
});

describe("compose — une erreur de gabarit est une NotificationError nommant son fichier", () => {
  it("variable absente à l'envoi : NOTIFICATION_TEMPLATE_INVALID, plus une ReferenceError nue", async () => {
    const error = await failure(composer().compose("bare", { locale: "fr" }));
    expect(error.code).toBe("NOTIFICATION_TEMPLATE_INVALID");
    expect(error.context?.file).toBe(path.join(appDir, "bare", "fr.text.eta"));
  });

  it("syntaxe fautive : refusée à la compilation, fichier nommé", async () => {
    const error = await failure(composer().compose("syntax", { locale: "fr" }));
    expect(error.code).toBe("NOTIFICATION_TEMPLATE_INVALID");
    expect(error.context).toMatchObject({
      part: "text",
      file: path.join(appDir, "syntax", "fr.text.eta"),
    });
  });
});

function previewOf(
  overrides: Partial<ITemplatePreview> = {},
): ITemplatePreview {
  return {
    ref: "welcome",
    locales: ["en", "fr"],
    locale: "fr",
    dataFile: null,
    data: {},
    message: {
      subject: `Bienvenue <b>"Ada"</b>`,
      text: "Bonjour <Ada>\n",
      html: `<html><body><p style="color:red">Bonjour & "Ada"</p><script>alert(1)</script></body></html>`,
    },
    error: null,
    ...overrides,
  };
}

describe("aperçu — page (#1090)", () => {
  it("HTML dans un cadre sandbox SANS script ni origine, srcdoc échappé ; texte et sujet échappés", () => {
    const html = renderPreviewPage({
      preview: previewOf(),
      theme: "auto",
      appName: "app",
      verdicts: null,
    });
    const frame = /<iframe ([^>]*)>/.exec(html)?.[1] ?? "";
    const sandbox = /sandbox="([^"]*)"/.exec(frame)?.[1];
    expect(sandbox).toBeDefined();
    expect(sandbox).not.toContain("allow-scripts");
    expect(sandbox).not.toContain("allow-same-origin");
    expect(frame).toContain(
      `srcdoc="&lt;html&gt;&lt;body&gt;&lt;p style=&quot;color:red&quot;&gt;Bonjour &amp; &quot;Ada&quot;`,
    );
    expect(html).not.toContain("<script>");
    expect(html).toContain("Bienvenue &lt;b&gt;&quot;Ada&quot;&lt;/b&gt;");
    expect(html).toContain("<pre>Bonjour &lt;Ada&gt;\n</pre>");
  });

  it("thème imposé : color-scheme posé sur la page, hérité par le cadre ; choix de langue et de thème", () => {
    const dark = renderPreviewPage({
      preview: previewOf(),
      theme: "dark",
      appName: "app",
      verdicts: null,
    });
    expect(dark).toContain(`<html lang="fr" data-theme="dark">`);
    expect(dark).toContain(`<option value="fr" selected>fr</option>`);
    expect(dark).toContain(`<option value="dark" selected>Sombre</option>`);
    expect(
      renderPreviewPage({
        preview: previewOf(),
        theme: "auto",
        appName: "a",
        verdicts: null,
      }),
    ).toContain(`<html lang="fr">`);
    expect(readPreviewTheme("dark")).toBe("dark");
    expect(readPreviewTheme("<x>")).toBe("auto");
    expect(readPreviewTheme(["dark"])).toBe("auto");
  });

  it("erreur de composition : code, message et fichier dans la page", () => {
    const error = new NotificationError(
      "gabarit « bare » : /x/fr.text.eta\nuser is not defined",
      "NOTIFICATION_TEMPLATE_INVALID",
      { file: "/x/fr.text.eta" },
    );
    const html = renderPreviewPage({
      preview: previewOf({ message: null, error }),
      theme: "auto",
      appName: "app",
      verdicts: null,
    });
    expect(html).toContain(`role="alert"`);
    expect(html).toContain("NOTIFICATION_TEMPLATE_INVALID");
    expect(html).toContain("user is not defined");
    expect(html).toContain("<code>/x/fr.text.eta</code>");
    expect(html).not.toContain("<iframe");
  });

  it("liste : un lien par gabarit et par langue, l'erreur d'un gabarit fautif ; nom échappé", () => {
    const html = renderPreviewIndex({
      appName: "app",
      templates: [
        { ref: "security:password-reset", locales: ["en", "fr"], error: null },
        {
          ref: "<b>",
          locales: [],
          error: new NotificationError("x", "NOTIFICATION_TEMPLATE_INVALID"),
        },
      ],
    });
    expect(html).toContain(
      `href="${PREVIEW_PATH}/security%3Apassword-reset?locale=fr"`,
    );
    expect(html).toContain("NOTIFICATION_TEMPLATE_INVALID");
    expect(html).toContain("&lt;b&gt;");
    expect(html).not.toContain("<code><b></code>");
    expect(previewUrl("welcome", "en", "dark")).toBe(
      `${PREVIEW_PATH}/welcome?locale=en&theme=dark`,
    );
  });

  it("gabarit introuvable : page d'erreur, jamais une 500 nue", () => {
    const html = renderPreviewError({
      ref: "nope",
      error: new NotificationError("absent", "NOTIFICATION_TEMPLATE_NOT_FOUND"),
      appName: "app",
    });
    expect(html).toContain("NOTIFICATION_TEMPLATE_NOT_FOUND");
    expect(html).toContain(`href="${PREVIEW_PATH}"`);
  });

  it("bandeau du contrôle hors ligne : rien à redire, ou chaque défaut échappé avec son code", () => {
    const ok = renderPreviewPage({
      preview: previewOf(),
      theme: "auto",
      appName: "app",
      verdicts: [],
    });
    expect(ok).toContain('class="check ok"');
    expect(ok).toContain("Rien à redire");
    const ko = renderPreviewPage({
      preview: previewOf(),
      theme: "dark",
      appName: "app",
      verdicts: [
        {
          code: "forbidden-element",
          message: "<svg> : retiré",
          excerpt: '<svg width="1">',
          feature: "Embedded <svg> image",
          clients: ["gmail/ios"],
        },
      ],
    });
    expect(ko).toContain('class="check ko"');
    expect(ko).toContain("1 défaut(s)");
    expect(ko).toContain("<code>forbidden-element</code>");
    expect(ko).toContain("&lt;svg width=&quot;1&quot;&gt;");
    expect(ko).not.toContain('<svg width="1">');
    // Rien rendu (erreur de composition) : pas de bandeau.
    expect(
      renderPreviewPage({
        preview: previewOf({ message: null }),
        theme: "auto",
        appName: "app",
        verdicts: null,
      }),
    ).not.toContain('class="check');
  });

  it("politique propre : aucun script, ni cadré ailleurs", () => {
    expect(PREVIEW_CSP).toContain("default-src 'none'");
    expect(PREVIEW_CSP).not.toMatch(/script-src/);
    expect(PREVIEW_CSP).toContain("frame-ancestors 'none'");
  });
});

describe("aperçu — montage : développement seulement (#1090)", () => {
  const module = { name: "notification", log() {} } as unknown as Module;

  it.each(["production", "prod", undefined])(
    "environnement %s : aucune route montée (404)",
    (environment) => {
      expect(mountPreviewRoutes(module, environment)).toBe(false);
      expect(Router.getRoutesForController(PreviewController)).toHaveLength(0);
    },
  );

  it("développement : liste et aperçu, GET HEAD, sous le pare-feu ; montées une seule fois", () => {
    expect(mountPreviewRoutes(module, "development")).toBe(true);
    expect(mountPreviewRoutes(module, "dev")).toBe(true);
    const routes = Router.getRoutesForController(PreviewController);
    expect(routes).toHaveLength(2);
    expect(routes.map((r) => [r.name, r.path])).toEqual([
      [PREVIEW_INDEX_ROUTE, PREVIEW_PATH],
      [PREVIEW_TEMPLATE_ROUTE, `${PREVIEW_PATH}/{template}`],
    ]);
    for (const route of routes) {
      expect(route.requirements?.methods).toEqual(["GET", "HEAD"]);
      expect(route.bypassFirewall).not.toBe(true);
    }
  });
});
