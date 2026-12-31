/**
 * Contrôle la vitesse, l'accessibilité, les bonnes pratiques et le
 * référencement du site bâti, avec Lighthouse, en téléphone simulé.
 *
 * Le site doit être ASSEMBLÉ (`assemble-site.mjs`) : chaque page demande
 * `versions.json`, que seul l'assemblage pose. Il est servi compressé, comme
 * GitHub Pages le fait : sans cela le poids mesuré n'est pas celui du lecteur.
 *
 * Sortie 1 sous un seuil bloquant (`lib/lighthouse-verdict.mjs#THRESHOLDS`).
 *
 * @usage node scripts/site/check-site-lighthouse.mjs <site assemblé> [--runs 3] [--out <dossier>] [/page/ …]
 */
import { execFile } from "node:child_process";
import {
  appendFileSync,
  createReadStream,
  existsSync,
  mkdirSync,
  readFileSync,
  statSync,
} from "node:fs";
import http from "node:http";
import { createRequire } from "node:module";
import path from "node:path";
import { parseArgs, promisify } from "node:util";
import { createGzip } from "node:zlib";
import { judge, readReport, THRESHOLDS } from "./lib/lighthouse-verdict.mjs";

/** L'accueil, l'entrée de la doc, une page longue, une page à schémas. */
const DEFAULT_PAGES = [
  "/",
  "/docs/",
  "/docs/modules/security/firewall/",
  "/docs/guides/kubernetes/",
];

/** Type servi, et si GitHub Pages le compresse. */
const TYPES = new Map([
  [".html", ["text/html; charset=utf-8", true]],
  [".css", ["text/css; charset=utf-8", true]],
  [".js", ["text/javascript; charset=utf-8", true]],
  [".json", ["application/json; charset=utf-8", true]],
  [".svg", ["image/svg+xml", true]],
  [".txt", ["text/plain; charset=utf-8", true]],
  [".xml", ["application/xml", true]],
  [".md", ["text/markdown; charset=utf-8", true]],
  [".webp", ["image/webp", false]],
  [".png", ["image/png", false]],
  [".woff2", ["font/woff2", false]],
]);

const { values: options, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    runs: { type: "string", default: "3" },
    out: { type: "string", default: "tmp/browser/lighthouse" },
  },
});
const [site, ...asked] = positionals;
const runs = Number(options.runs);
if (!site || !Number.isInteger(runs) || runs < 1) {
  console.error(
    "Usage : check-site-lighthouse.mjs <site assemblé> [--runs 3] [--out dossier] [/page/ …]",
  );
  process.exit(64);
}
const root = path.resolve(site);
const pages = asked.length > 0 ? asked : DEFAULT_PAGES;
const missing = [
  "versions.json",
  ...pages.map((page) => path.join(page, "index.html")),
].filter((file) => !existsSync(path.join(root, file)));
if (missing.length > 0) {
  console.error(`✗ absent de ${site} : ${missing.join(", ")}`);
  console.error(
    "  Le site doit être assemblé : scripts/site/assemble-site.mjs",
  );
  process.exit(66);
}

/** Sert le site comme GitHub Pages : dossier → index, texte compressé. */
const server = http.createServer((request, response) => {
  const { pathname } = new URL(request.url ?? "/", "http://localhost");
  let file = path.join(root, decodeURIComponent(pathname));
  const inside = file === root || file.startsWith(root + path.sep);
  if (inside && existsSync(file) && statSync(file).isDirectory())
    file = path.join(file, "index.html");
  if (!inside || !existsSync(file)) {
    response.writeHead(404).end();
    return;
  }
  const [type, compressed] = TYPES.get(path.extname(file)) ?? [
    "application/octet-stream",
    false,
  ];
  response.setHeader("content-type", type);
  response.setHeader("cache-control", "max-age=600");
  if (!compressed) {
    createReadStream(file).pipe(response);
    return;
  }
  response.setHeader("content-encoding", "gzip");
  createReadStream(file).pipe(createGzip()).pipe(response);
});
await new Promise((resolve) => {
  server.listen(0, "127.0.0.1", () => resolve(undefined));
});
const address = server.address();
if (address === null || typeof address === "string")
  throw new Error("le serveur n'a pas de port");

const require = createRequire(import.meta.url);
const cli = path.join(
  path.dirname(require.resolve("lighthouse/package.json")),
  "cli",
  "index.js",
);
const run = promisify(execFile);
const out = path.resolve(options.out);
mkdirSync(out, { recursive: true });

/**
 * Un passage de Lighthouse, dans un navigateur neuf.
 *
 * @param {string} page - chemin de la page.
 * @param {number} index - rang du passage.
 * @returns {Promise<ReturnType<typeof readReport>>} le relevé.
 */
async function measure(page, index) {
  const name = page.replaceAll("/", "-").replace(/^-|-$/g, "") || "accueil";
  const report = path.join(out, `${name}-${index}.json`);
  await run(process.execPath, [
    cli,
    `http://127.0.0.1:${address.port}${page}`,
    "--quiet",
    "--output=json",
    `--output-path=${report}`,
    "--only-categories=performance,accessibility,best-practices,seo",
    "--chrome-flags=--headless=new",
  ]);
  return readReport(JSON.parse(readFileSync(report, "utf8")));
}

let failed = false;
const header = THRESHOLDS.map(({ label }) => label);
const table = [
  `| page | ${header.join(" | ")} |`,
  `| --- | ${header.map(() => "---").join(" | ")} |`,
];
try {
  for (const page of pages) {
    const reports = [];
    // L'un après l'autre : deux navigateurs à la fois se voleraient le processeur.
    for (let i = 0; i < runs; i++) reports.push(await measure(page, i));
    const { medians, errors, warnings } = judge(reports);
    const cells = THRESHOLDS.map(({ key }) =>
      String(Math.round(medians[key] * 1000) / 1000),
    );
    table.push(`| ${page} | ${cells.join(" | ")} |`);
    console.log(
      `${errors.length > 0 ? "✗" : "✓"} ${page}  ` +
        header.map((label, i) => `${label} ${cells[i]}`).join(" · "),
    );
    for (const error of errors) console.error(`    ${error}`);
    for (const warning of warnings) {
      console.log(`    ⚠️  ${warning}`);
      if (process.env.GITHUB_ACTIONS)
        console.log(`::warning title=Lighthouse ${page}::${warning}`);
    }
    if (errors.length > 0) failed = true;
  }
} finally {
  server.closeAllConnections();
  server.close();
}
if (process.env.GITHUB_STEP_SUMMARY)
  appendFileSync(
    process.env.GITHUB_STEP_SUMMARY,
    `### Lighthouse — téléphone, médiane de ${runs}\n\n${table.join("\n")}\n`,
  );
console.log(`rapports : ${path.relative(process.cwd(), out)}`);
if (failed) process.exit(1);
