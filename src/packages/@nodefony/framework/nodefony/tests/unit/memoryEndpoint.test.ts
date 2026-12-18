import { describe, expect, it } from "vitest";
import type { IAdminRequest, IAdminResponse, IKernel } from "nodefony";
import { createKernelAdminApi } from "../../src/KernelAdminApi.js";

/**
 * `GET /nodefony/kernel/api/memory` (#1293) : la porte d'administration de
 * la répartition mémoire. Le producteur vit au cœur (`readMemoryFootprint`) ;
 * ce banc tient le CÂBLAGE : l'inclusion, le refus, et le profil du processus.
 */

type Handler = (r: IAdminRequest) => Promise<IAdminResponse>;

const handlerFor = (servers: boolean): Handler => {
  const api = createKernelAdminApi({
    environment: "production",
    debug: false,
    runProfile: { servers, lifetime: "longrunning", interactive: false },
    getModules: () => ({}),
  } as unknown as IKernel);
  const ep = api.adminEndpoints().find((e) => e.path === "memory");
  if (!ep) throw new Error("endpoint memory introuvable");
  return ep.handler as Handler;
};

const req = (query: Record<string, string>): IAdminRequest =>
  ({ params: {}, query, body: null, user: null, roles: [] }) as IAdminRequest;

describe("plan d'administration — mémoire du processus", () => {
  it("répond SANS relevé de fichiers par défaut, en disant qui il mesure", async () => {
    const out = await handlerFor(true)(req({}));
    expect(out).toMatchObject({ serving: true, modules: null });
    expect(out).toHaveProperty("usage.rssBytes");
  });

  it("relève les fichiers par paquet sur ?include=modules", async () => {
    const out = await handlerFor(false)(req({ include: "modules" }));
    expect(out).toMatchObject({ serving: false, modules: { supported: true } });
  });

  it("refuse une inclusion inconnue en 400, avec ce qui est accepté", async () => {
    const out = await handlerFor(true)(req({ include: "snapshot" }));
    expect(out).toMatchObject({
      status: 400,
      body: { accepted: ["modules"] },
    });
  });
});
