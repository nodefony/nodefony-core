import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { deflateSync, inflateSync } from "node:zlib";
import type { IMailInlineAttachment } from "../../nodefony/interfaces/IMailMessage";

/*
 * Facture de démonstration : le courriel (gabarit `invoice`) s'écrit avec les
 * seuls composants `nf-*` du layout, sans feuille propre ; son PDF joint
 * reprend la palette de la page d'accueil (`nodefony/views/index.eta`). Rien ici ne
 * dépend d'une bibliothèque : le PDF s'écrit à la main (ISO 32000-1), le logo
 * PNG se décode par `node:zlib` (RFC 2083). Les montants se calculent UNE fois
 * (`invoiceView`) et nourrissent le gabarit comme le PDF.
 */

const here = dirname(fileURLToPath(import.meta.url));

/** Logo publié avec le cœur (`nodefony/assets/nodefony-logo.png`). */
export const LOGO_PATH = join(
  here,
  "..",
  "..",
  "..",
  "..",
  "..",
  "nodefony",
  "assets",
  "nodefony-logo.png",
);

/** `cid` du logo : le HTML le cite par `<img src="cid:…">`. */
export const INVOICE_LOGO_CID = "logo@nodefony";

/**
 * `cid` du petit logo de la barre de marque : une partie À LUI, mêmes octets.
 * Apple Mail rattache chaque image à SA partie ; une partie citée deux fois y
 * perd les dimensions demandées et s’affiche deux fois en grand (161 × 256).
 */
export const INVOICE_BRAND_CID = "brand@nodefony";

/** Une ligne facturée ; les prix en centimes, jamais en flottant. */
export interface IInvoiceLine {
  readonly label: string;
  readonly detail: string;
  readonly quantity: number;
  readonly unitCents: number;
}

/** Une partie de la facture : son nom et son adresse, ligne par ligne. */
export interface IInvoiceParty {
  readonly name: string;
  readonly address: readonly string[];
}

/** La facture telle que l'application la connaît. */
export interface IInvoice {
  readonly number: string;
  readonly issuedAt: string;
  readonly dueAt: string;
  readonly period: string;
  readonly vatRate: number;
  readonly seller: IInvoiceParty;
  readonly customer: IInvoiceParty;
  readonly lines: readonly IInvoiceLine[];
  readonly legal: readonly string[];
}

/** Une facture fictive : noms et identifiants inventés, zéros à l'appui. */
export const INVOICE: IInvoice = {
  number: "2026-1042",
  issuedAt: "5 décembre 2026",
  dueAt: "20 décembre 2026",
  period: "décembre 2026",
  vatRate: 20,
  seller: {
    name: "Nodefony Cloud",
    address: ["12 rue des Modules", "75011 Paris", "TVA FR00 000000000"],
  },
  customer: {
    name: "Atelier Lumière SARL",
    address: ["Ada Lovelace", "8 quai des Ondes", "69002 Lyon"],
  },
  lines: [
    {
      label: "Nodefony Cloud — offre Pro",
      detail: "Abonnement mensuel, décembre 2026",
      quantity: 1,
      unitCents: 4900,
    },
    {
      label: "Pods supplémentaires",
      detail: "Mise à l’échelle horizontale, 31 jours",
      quantity: 2,
      unitCents: 1500,
    },
    {
      label: "Support prioritaire",
      detail: "Réponse sous 4 heures ouvrées",
      quantity: 1,
      unitCents: 1900,
    },
  ],
  legal: [
    "Nodefony Cloud — SAS au capital de 1 000 € · SIRET 000 000 000 00000 · RCS Paris",
    "Pénalités de retard : trois fois le taux d’intérêt légal · indemnité forfaitaire de recouvrement : 40 €",
  ],
};

const NBSP = " ";

/**
 * Montant en euros à la française : `1 234,56 €`, espaces INSÉCABLES.
 * Pas `Intl` : il rend une espace fine (U+202F) que la table WinAnsi du PDF
 * n'a pas.
 */
export function formatEuro(cents: number): string {
  const sign = cents < 0 ? "-" : "";
  const abs = Math.abs(Math.round(cents));
  const units = String(Math.trunc(abs / 100)).replace(
    /\B(?=(\d{3})+(?!\d))/g,
    NBSP,
  );
  return `${sign}${units},${String(abs % 100).padStart(2, "0")}${NBSP}€`;
}

/** Une ligne prête à afficher. */
export interface IInvoiceViewLine extends IInvoiceLine {
  readonly unit: string;
  readonly amount: string;
}

/** La facture prête à afficher : montants calculés et mis en forme. */
export interface IInvoiceView extends Omit<IInvoice, "lines"> {
  readonly lines: readonly IInvoiceViewLine[];
  readonly subtotalCents: number;
  readonly vatCents: number;
  readonly totalCents: number;
  readonly subtotal: string;
  readonly vat: string;
  readonly total: string;
  readonly vatLabel: string;
}

/** Calcule les montants UNE fois, pour le gabarit comme pour le PDF. */
export function invoiceView(invoice: IInvoice): IInvoiceView {
  const lines = invoice.lines.map((line) => ({
    ...line,
    unit: formatEuro(line.unitCents),
    amount: formatEuro(line.quantity * line.unitCents),
  }));
  const subtotalCents = invoice.lines.reduce(
    (sum, line) => sum + line.quantity * line.unitCents,
    0,
  );
  const vatCents = Math.round((subtotalCents * invoice.vatRate) / 100);
  const totalCents = subtotalCents + vatCents;
  return {
    ...invoice,
    lines,
    subtotalCents,
    vatCents,
    totalCents,
    subtotal: formatEuro(subtotalCents),
    vat: formatEuro(vatCents),
    total: formatEuro(totalCents),
    vatLabel: `TVA ${String(invoice.vatRate)}${NBSP}%`,
  };
}

/** Nom du PDF joint : accents, `°` et tiret long, encodés selon RFC 2231. */
export function invoiceFilename(invoice: IInvoice): string {
  return `Facture n°${invoice.number} — ${invoice.customer.name}.pdf`;
}

/** Taille lisible d'une pièce : `4,2 Ko`. */
export function formatSize(bytes: number): string {
  return `${(bytes / 1024).toFixed(1).replace(".", ",")}${NBSP}Ko`;
}

// ── PNG → image PDF ────────────────────────────────────────────────────────

/** Image décodée : couleurs et transparence séparées, comme le PDF les veut. */
export interface IDecodedPng {
  readonly width: number;
  readonly height: number;
  readonly rgb: Uint8Array;
  readonly alpha: Uint8Array;
}

/** Prédicteur de Paeth (RFC 2083 §6.6). */
function paeth(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

/**
 * Décode un PNG RGBA 8 bits non entrelacé — le format du logo — en plans RVB
 * et alpha. Tout autre format est refusé, nommé : une aide de test ne devine
 * pas.
 */
export function decodePng(bytes: Uint8Array): IDecodedPng {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 8;
  let width = 0;
  let height = 0;
  const idat: Uint8Array[] = [];
  while (offset < bytes.length) {
    const length = view.getUint32(offset);
    const type = String.fromCharCode(...bytes.subarray(offset + 4, offset + 8));
    const data = bytes.subarray(offset + 8, offset + 8 + length);
    if (type === "IHDR") {
      width = view.getUint32(offset + 8);
      height = view.getUint32(offset + 12);
      const [depth, color, , , interlace] = data.subarray(8, 13);
      if (depth !== 8 || color !== 6 || interlace !== 0) {
        throw new Error("PNG attendu : RGBA 8 bits, non entrelacé");
      }
    } else if (type === "IDAT") {
      idat.push(data);
    }
    offset += 12 + length;
  }
  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * 4;
  const pixels = new Uint8Array(stride * height);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)] ?? 0;
    const src = y * (stride + 1) + 1;
    const row = y * stride;
    for (let i = 0; i < stride; i++) {
      const a = i >= 4 ? (pixels[row + i - 4] ?? 0) : 0;
      const b = y > 0 ? (pixels[row - stride + i] ?? 0) : 0;
      const c = i >= 4 && y > 0 ? (pixels[row - stride + i - 4] ?? 0) : 0;
      const x = raw[src + i] ?? 0;
      const predicted =
        filter === 1
          ? a
          : filter === 2
            ? b
            : filter === 3
              ? (a + b) >> 1
              : filter === 4
                ? paeth(a, b, c)
                : 0;
      pixels[row + i] = (x + predicted) & 0xff;
    }
  }
  const rgb = new Uint8Array(width * height * 3);
  const alpha = new Uint8Array(width * height);
  for (let p = 0; p < width * height; p++) {
    rgb[p * 3] = pixels[p * 4] ?? 0;
    rgb[p * 3 + 1] = pixels[p * 4 + 1] ?? 0;
    rgb[p * 3 + 2] = pixels[p * 4 + 2] ?? 0;
    alpha[p] = pixels[p * 4 + 3] ?? 0;
  }
  return { width, height, rgb, alpha };
}

// ── Texte PDF ──────────────────────────────────────────────────────────────

/** Hors Latin-1, les seuls caractères que la table WinAnsi place ailleurs. */
const WIN_ANSI: Readonly<Record<string, number>> = {
  "€": 0x80,
  "…": 0x85,
  "’": 0x92,
  "–": 0x96,
  "—": 0x97,
};

/**
 * Chaîne littérale PDF en WinAnsi : ASCII tel quel, le reste en octal. Un
 * caractère absent de la table est REFUSÉ — il s'imprimerait en charabia.
 */
export function pdfString(text: string): string {
  let out = "(";
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0;
    if (ch === "\\" || ch === "(" || ch === ")") out += `\\${ch}`;
    else if (code >= 0x20 && code < 0x7f) out += ch;
    else {
      const win = WIN_ANSI[ch] ?? (code >= 0xa0 && code <= 0xff ? code : -1);
      if (win < 0) throw new Error(`caractère hors WinAnsi : « ${ch} »`);
      out += `\\${win.toString(8).padStart(3, "0")}`;
    }
  }
  return `${out})`;
}

/**
 * Chasses Helvetica (AFM Adobe, millièmes de cadratin) des seuls caractères
 * qu'on aligne à droite : montants et en-têtes en capitales.
 */
const DIGIT = 556;
const WIDTHS: Readonly<Record<"F1" | "F2", Readonly<Record<string, number>>>> =
  {
    F1: { ",": 278, ".": 278, " ": 278, [NBSP]: 278, "€": 556, "%": 889 },
    F2: {
      ",": 278,
      ".": 278,
      " ": 278,
      [NBSP]: 278,
      "€": 556,
      "%": 889,
      A: 722,
      C: 722,
      D: 722,
      E: 667,
      É: 667,
      H: 722,
      I: 278,
      L: 611,
      M: 833,
      N: 722,
      O: 778,
      P: 667,
      Q: 778,
      R: 722,
      S: 667,
      T: 611,
      U: 722,
      X: 667,
    },
  };

function textWidth(
  text: string,
  font: "F1" | "F2",
  size: number,
  spacing = 0,
): number {
  let width = 0;
  let count = 0;
  for (const ch of text) {
    width += WIDTHS[font][ch] ?? DIGIT;
    count++;
  }
  return (width * size) / 1000 + spacing * Math.max(0, count - 1);
}

/** `#rrggbb` → opérandes PDF « r g b ». */
function rgb(hex: string): string {
  const n = Number.parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
    .map((c) => (c / 255).toFixed(3))
    .join(" ");
}

/** Palette de la page d'accueil (feuille du gabarit `showcase`). */
const C = {
  page: "#fafbfd",
  card: "#ffffff",
  ink: "#0e1726",
  muted: "#5b6b84",
  border: "#e3e9f2",
  kicker: "#0c4173",
  blue: "#096bbf",
  cyan: "#1ea0ec",
  bandText: "#d9e6f5",
  bandMuted: "#93a1ba",
} as const;

const PAGE_W = 595;
const PAGE_H = 842;
const LEFT = 48;
const RIGHT = PAGE_W - 48;

/** Opérations de dessin, en coordonnées « depuis le HAUT » comme une page web. */
class Canvas {
  readonly ops: string[] = [];

  rect(
    x: number,
    top: number,
    w: number,
    h: number,
    r: number,
    fill: string,
    stroke: string | null = null,
  ): void {
    const y = PAGE_H - top - h;
    const k = r * 0.5523;
    this.ops.push(
      `${rgb(fill)} rg`,
      ...(stroke === null ? [] : [`${rgb(stroke)} RG 0.75 w`]),
      `${x + r} ${y} m ${x + w - r} ${y} l`,
      `${x + w - r + k} ${y} ${x + w} ${y + r - k} ${x + w} ${y + r} c`,
      `${x + w} ${y + h - r} l`,
      `${x + w} ${y + h - r + k} ${x + w - r + k} ${y + h} ${x + w - r} ${y + h} c`,
      `${x + r} ${y + h} l`,
      `${x + r - k} ${y + h} ${x} ${y + h - r + k} ${x} ${y + h - r} c`,
      `${x} ${y + r} l`,
      `${x} ${y + r - k} ${x + r - k} ${y} ${x + r} ${y} c h`,
      stroke === null ? "f" : "B",
    );
  }

  line(x1: number, x2: number, top: number, color: string): void {
    const y = PAGE_H - top;
    this.ops.push(`${rgb(color)} RG 0.75 w ${x1} ${y} m ${x2} ${y} l S`);
  }

  text(
    x: number,
    top: number,
    size: number,
    font: "F1" | "F2",
    color: string,
    value: string,
    spacing = 0,
  ): void {
    this.ops.push(
      `BT /${font} ${size} Tf ${spacing} Tc ${rgb(color)} rg ${x} ${(PAGE_H - top).toFixed(2)} Td ${pdfString(value)} Tj ET`,
    );
  }

  textRight(
    right: number,
    top: number,
    size: number,
    font: "F1" | "F2",
    color: string,
    value: string,
    spacing = 0,
  ): void {
    const x = right - textWidth(value, font, size, spacing);
    this.text(Number(x.toFixed(2)), top, size, font, color, value, spacing);
  }

  image(x: number, top: number, w: number, h: number): void {
    this.ops.push(`q ${w} 0 0 ${h} ${x} ${PAGE_H - top - h} cm /Logo Do Q`);
  }
}

/** Petit titre en capitales espacées, la « kicker » de la page d'accueil. */
function kicker(canvas: Canvas, x: number, top: number, value: string): void {
  canvas.text(x, top, 7.5, "F2", C.kicker, value, 1.2);
}

/** Dessine la facture sur une page A4, design de la page d'accueil. */
function drawInvoice(canvas: Canvas, view: IInvoiceView): void {
  canvas.rect(0, 0, PAGE_W, PAGE_H, 0, C.page);

  // Barre de marque
  canvas.image(LEFT, 36, 19, 30);
  canvas.text(LEFT + 28, 56, 15, "F2", C.ink, "Nodefony");
  canvas.rect(LEFT + 112, 44, 52, 16, 8, C.card, C.border);
  canvas.text(LEFT + 121, 55.5, 8, "F2", C.muted, "Facture");
  canvas.textRight(RIGHT, 50, 7.5, "F2", C.kicker, "FACTURE", 1.2);
  canvas.textRight(RIGHT, 64, 11, "F2", C.ink, `N° ${view.number}`);
  canvas.line(LEFT, RIGHT, 84, C.border);

  // Bandeau
  canvas.text(LEFT, 128, 26, "F2", C.ink, `Facture n°${view.number}`);
  canvas.text(
    LEFT,
    150,
    11,
    "F1",
    C.muted,
    `Émise le ${view.issuedAt} · échéance le ${view.dueAt} · période : ${view.period}`,
  );

  // Émetteur et client
  const half = (RIGHT - LEFT - 16) / 2;
  for (const [i, party, label] of [
    [0, view.seller, "ÉMETTEUR"],
    [1, view.customer, "CLIENT"],
  ] as const) {
    const x = LEFT + i * (half + 16);
    canvas.rect(x, 174, half, 96, 12, C.card, C.border);
    kicker(canvas, x + 20, 196, label);
    canvas.text(x + 20, 214, 11.5, "F2", C.ink, party.name);
    party.address.forEach((line, n) => {
      canvas.text(x + 20, 230 + n * 13, 9.5, "F1", C.muted, line);
    });
  }

  // Détail
  const top = 290;
  const rowH = 42;
  const cardH = 44 + view.lines.length * rowH + 62;
  const qtyX = 330;
  const unitX = 430;
  const amountX = RIGHT - 20;
  canvas.rect(LEFT, top, RIGHT - LEFT, cardH, 14, C.card, C.border);
  kicker(canvas, LEFT + 20, top + 26, "DÉSIGNATION");
  canvas.textRight(qtyX, top + 26, 7.5, "F2", C.kicker, "QTÉ", 1.2);
  canvas.textRight(unitX, top + 26, 7.5, "F2", C.kicker, "PRIX UNITAIRE", 1.2);
  canvas.textRight(amountX, top + 26, 7.5, "F2", C.kicker, "MONTANT HT", 1.2);
  canvas.line(LEFT + 20, RIGHT - 20, top + 38, C.border);
  view.lines.forEach((line, n) => {
    const row = top + 38 + n * rowH;
    canvas.text(LEFT + 20, row + 19, 10.5, "F2", C.ink, line.label);
    canvas.text(LEFT + 20, row + 32, 8.5, "F1", C.muted, line.detail);
    canvas.textRight(qtyX, row + 25, 10, "F1", C.ink, String(line.quantity));
    canvas.textRight(unitX, row + 25, 10, "F1", C.ink, line.unit);
    canvas.textRight(amountX, row + 25, 10, "F2", C.ink, line.amount);
    canvas.line(LEFT + 20, RIGHT - 20, row + rowH, C.border);
  });
  const sums = top + 38 + view.lines.length * rowH;
  canvas.text(qtyX - 40, sums + 22, 10, "F1", C.muted, "Sous-total HT");
  canvas.textRight(amountX, sums + 22, 10, "F1", C.ink, view.subtotal);
  canvas.text(qtyX - 40, sums + 42, 10, "F1", C.muted, view.vatLabel);
  canvas.textRight(amountX, sums + 42, 10, "F1", C.ink, view.vat);

  // Total, dans le bandeau sombre de la commande d'installation
  const band = top + cardH + 18;
  canvas.rect(LEFT, band, RIGHT - LEFT, 62, 12, C.ink);
  canvas.text(LEFT + 22, band + 27, 12, "F2", C.bandText, "Total TTC à régler");
  canvas.text(
    LEFT + 22,
    band + 44,
    9,
    "F1",
    C.bandMuted,
    `Prélèvement SEPA le ${view.dueAt} — aucune action de votre part`,
  );
  canvas.textRight(RIGHT - 22, band + 39, 22, "F2", C.cyan, view.total);

  // Pied
  canvas.line(LEFT, RIGHT, PAGE_H - 92, C.border);
  view.legal.forEach((line, n) => {
    canvas.text(LEFT, PAGE_H - 72 + n * 13, 7.5, "F1", C.muted, line);
  });
  canvas.text(
    LEFT,
    PAGE_H - 72 + view.legal.length * 13,
    7.5,
    "F1",
    C.blue,
    "nodefony.net — licence Apache 2.0, open source depuis 2017.",
  );
}

/** Texte PDF « UTF-16BE avec BOM » pour les métadonnées (ISO 32000-1 §7.9.2.2). */
function pdfUnicode(text: string): string {
  // Unités UTF-16 : un caractère hors du plan de base part en paire de
  // substitution, comme la norme le veut.
  let hex = "";
  for (let k = 0; k < text.length; k++) {
    hex += text.charCodeAt(k).toString(16).padStart(4, "0");
  }
  return `<FEFF${hex}>`;
}

/**
 * Le PDF de la facture : une page A4, design de la page d'accueil, logo en
 * image avec masque alpha. Déterministe — aucune date de génération — pour
 * qu'un test compare des octets.
 *
 * @returns les octets du document, prêts à joindre.
 */
export function invoicePdf(
  invoice: IInvoice,
  logoBytes: Uint8Array,
): Uint8Array {
  const view = invoiceView(invoice);
  const logo = decodePng(logoBytes);
  const canvas = new Canvas();
  drawInvoice(canvas, view);
  const content = Buffer.from(canvas.ops.join("\n"), "latin1");
  const enc = (s: string) => Buffer.from(s, "latin1");
  const stream = (dict: string, data: Uint8Array) =>
    Buffer.concat([
      enc(`<< ${dict} /Length ${String(data.length)} >>\nstream\n`),
      data,
      enc("\nendstream"),
    ]);
  const objects: Buffer[] = [
    enc("<< /Type /Catalog /Pages 2 0 R /Lang (fr-FR) >>"),
    enc("<< /Type /Pages /Kids [3 0 R] /Count 1 >>"),
    enc(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${String(PAGE_W)} ${String(PAGE_H)}] ` +
        "/Resources << /Font << /F1 5 0 R /F2 6 0 R >> /XObject << /Logo 7 0 R >> >> /Contents 4 0 R >>",
    ),
    stream("/Filter /FlateDecode", deflateSync(content)),
    enc(
      "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>",
    ),
    enc(
      "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>",
    ),
    stream(
      `/Type /XObject /Subtype /Image /Width ${String(logo.width)} /Height ${String(logo.height)} ` +
        "/ColorSpace /DeviceRGB /BitsPerComponent 8 /SMask 8 0 R /Filter /FlateDecode",
      deflateSync(logo.rgb),
    ),
    stream(
      `/Type /XObject /Subtype /Image /Width ${String(logo.width)} /Height ${String(logo.height)} ` +
        "/ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /FlateDecode",
      deflateSync(logo.alpha),
    ),
    enc(
      `<< /Title ${pdfUnicode(`Facture n°${invoice.number}`)} /Author ${pdfUnicode(invoice.seller.name)} /Producer (Nodefony) >>`,
    ),
  ];
  const parts: Buffer[] = [enc("%PDF-1.4\n%âãÏÓ\n")];
  let size = parts[0]?.length ?? 0;
  const offsets: number[] = [];
  objects.forEach((body, i) => {
    offsets.push(size);
    const chunk = Buffer.concat([
      enc(`${String(i + 1)} 0 obj\n`),
      body,
      enc("\nendobj\n"),
    ]);
    parts.push(chunk);
    size += chunk.length;
  });
  const count = objects.length + 1;
  parts.push(
    enc(
      `xref\n0 ${String(count)}\n0000000000 65535 f \n` +
        offsets
          .map((n) => `${String(n).padStart(10, "0")} 00000 n \n`)
          .join("") +
        `trailer\n<< /Size ${String(count)} /Root 1 0 R /Info ${String(objects.length)} 0 R >>\n` +
        `startxref\n${String(size)}\n%%EOF\n`,
    ),
  );
  return new Uint8Array(Buffer.concat(parts));
}

/** Octets du logo, lus une fois par appel. */
export function readLogo(): Uint8Array {
  return new Uint8Array(readFileSync(LOGO_PATH));
}

/** Les pièces du courriel : le logo et le petit logo EN LIGNE (un cid chacun), le PDF joint. */
export function invoiceAttachments(
  invoice: IInvoice,
  logo: Uint8Array,
  pdf: Uint8Array,
): readonly IMailInlineAttachment[] {
  return [
    {
      filename: "nodefony-logo.png",
      content: logo,
      contentType: "image/png",
      cid: INVOICE_LOGO_CID,
    },
    {
      filename: "nodefony-brand.png",
      content: logo,
      contentType: "image/png",
      cid: INVOICE_BRAND_CID,
    },
    {
      filename: invoiceFilename(invoice),
      content: pdf,
      contentType: "application/pdf",
    },
  ];
}

/** Données du gabarit `invoice`. */
export function invoiceTemplateData(
  invoice: IInvoice,
  pdfBytes: number,
): Record<string, unknown> {
  return {
    name: invoice.customer.address[0] ?? invoice.customer.name,
    invoice: invoiceView(invoice),
    logoCid: INVOICE_LOGO_CID,
    brandCid: INVOICE_BRAND_CID,
    filename: invoiceFilename(invoice),
    fileSize: formatSize(pdfBytes),
  };
}
