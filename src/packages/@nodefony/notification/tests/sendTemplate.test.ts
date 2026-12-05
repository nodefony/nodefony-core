import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { Container, type Module } from "nodefony";
import NotificationService from "../nodefony/service/NotificationService";
import { MemoryChannel } from "../nodefony/src/channels/MemoryChannel";
import type { IMailMessage } from "../nodefony/interfaces/IMailMessage";

let root = "";

/** Service monté sur un faux kernel : un module `demo` qui porte le gabarit. */
function buildService(extra: Record<string, unknown> = {}): {
  svc: NotificationService;
  mail: MemoryChannel<IMailMessage> & { readonly name: "mail" };
} {
  const container = new Container();
  const handlers: Record<string, () => void> = {};
  const kernel = {
    container,
    environment: "test",
    once(event: string, cb: () => void) {
      handlers[event] = cb;
    },
    getModules: () => ({}),
    getModule: (name: string) => (name === "demo" ? { path: root } : undefined),
    registerStoreResolution() {},
  };
  container.set("kernel", kernel);
  const module = {
    container,
    notificationsCenter: false,
    options: {
      store: "memory",
      publicUrl: "https://app.example.org",
      ...extra,
    },
  } as unknown as Module;
  const svc = new NotificationService(module);
  const mail = new MemoryChannel<IMailMessage>(
    "mail",
  ) as MemoryChannel<IMailMessage> & {
    readonly name: "mail";
  };
  svc.registerChannel(mail);
  handlers["onBoot"]?.();
  return { svc, mail };
}

beforeAll(async () => {
  root = await mkdtemp(path.join(tmpdir(), "nf-notif-send-"));
  const dir = path.join(root, "nodefony", "notifications", "welcome");
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, "en.subject.eta"), "Welcome <%= name %>");
  await writeFile(path.join(dir, "en.text.eta"), "Open <%= link('/start') %>");
  await writeFile(path.join(dir, "de.subject.eta"), "Willkommen <%= name %>");
  await writeFile(
    path.join(dir, "de.text.eta"),
    "Öffnen <%= link('/start') %>",
  );
});

afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("NotificationService.sendTemplate — composer et déposer en une ligne (#85)", () => {
  it("dépose le message fusionné : destinataire de l'appelant, sujet et corps du gabarit", async () => {
    const { svc, mail } = buildService();
    const id = await svc.sendTemplate(
      "mail",
      "demo:welcome",
      { to: "ada@example.org" },
      { locale: "de-AT", data: { name: "Ada" } },
    );
    expect(id).toMatch(/[0-9a-f-]{36}/);
    await vi.waitFor(() => expect(mail.deliveries).toHaveLength(1));
    expect(mail.deliveries[0]?.message).toEqual({
      to: "ada@example.org",
      subject: "Willkommen Ada",
      text: "Öffnen https://app.example.org/start\n",
    });
  });

  it("transporte les pièces jointes données à l'appel, signature inchangée (N13-D5)", async () => {
    const { svc, mail } = buildService();
    const pdf = new Uint8Array([37, 80, 68, 70]);
    await svc.sendTemplate(
      "mail",
      "demo:welcome",
      {
        to: "ada@example.org",
        attachments: [{ filename: "Facture 1042.pdf", content: pdf }],
      },
      { locale: "de-AT", data: { name: "Ada" } },
    );
    await vi.waitFor(() => expect(mail.deliveries).toHaveLength(1));
    expect(mail.deliveries[0]?.message.attachments).toEqual([
      { filename: "Facture 1042.pdf", content: pdf },
    ]);
  });

  it("inscrit le lecteur « disk » quand notification.mail.attachments.root est posé ; un second du même nom est refusé", () => {
    const reader = {
      name: "disk" as const,
      read: () => Promise.resolve(null),
    };
    const { svc } = buildService({ mail: { attachments: { root } } });
    expect(() => svc.registerAttachmentSource(reader)).toThrow(
      expect.objectContaining({ code: "NOTIFICATION_ATTACHMENT_SOURCE_TAKEN" }),
    );
    const { svc: bare } = buildService();
    expect(() => bare.registerAttachmentSource(reader)).not.toThrow();
  });

  it("un gabarit introuvable ne dépose RIEN", async () => {
    const { svc, mail } = buildService();
    await expect(
      svc.sendTemplate("mail", "demo:absent", { to: "ada@example.org" }),
    ).rejects.toMatchObject({ code: "NOTIFICATION_TEMPLATE_NOT_FOUND" });
    expect(svc.status().pending + svc.status().inFlight).toBe(0);
    expect(mail.deliveries).toHaveLength(0);
  });
});
