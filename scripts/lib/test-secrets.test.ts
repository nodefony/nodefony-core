/**
 * `test:all` pose les clés de l'application quand le poste ne les fournit pas
 * (#1148) — sans jamais remplacer celles du `.env`.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { provideApplicationSecrets } from "./test-secrets.ts";

const dossiers: string[] = [];
const appli = (dotenv: string | null): string => {
  const dir = mkdtempSync(join(tmpdir(), "nf-test-secrets-"));
  dossiers.push(dir);
  if (dotenv !== null) writeFileSync(join(dir, ".env"), dotenv);
  return dir;
};
afterAll(() => {
  for (const dir of dossiers) rmSync(dir, { recursive: true, force: true });
});

describe("provideApplicationSecrets", () => {
  it("🔴 sans .env (clone frais, worktree) : les trois clés sont tirées et posées", () => {
    const env: Record<string, string | undefined> = {};
    const tirees = provideApplicationSecrets(env, appli(null));
    expect(tirees).toEqual(["NF_TOTP_KEY", "NF_WEBHOOK_KEY", "NF_CSRF_SECRET"]);
    for (const k of tirees) {
      // Le format du cœur : 32 octets en base64.
      expect(Buffer.from(env[k] ?? "", "base64")).toHaveLength(32);
    }
    expect(new Set(tirees.map((k) => env[k])).size).toBe(3);
  });

  it("🔴 le .env du poste fournit les clés : RIEN n'est tiré, rien n'est posé", () => {
    const env: Record<string, string | undefined> = {};
    const tirees = provideApplicationSecrets(
      env,
      appli("NF_TOTP_KEY=a\nNF_WEBHOOK_KEY=b\nNF_CSRF_SECRET=c\n"),
    );
    expect(tirees).toEqual([]);
    expect(env).toEqual({});
  });

  it("une clé du .env n'est jamais remplacée : seule la manquante est tirée", () => {
    const env: Record<string, string | undefined> = {};
    const tirees = provideApplicationSecrets(
      env,
      appli("NF_TOTP_KEY=cle-de-l-auteur\nNF_CSRF_SECRET=c\n"),
    );
    expect(tirees).toEqual(["NF_WEBHOOK_KEY"]);
    expect(env.NF_TOTP_KEY).toBeUndefined();
  });

  it("une clé posée par le shell gagne, comme au démarrage de l'application", () => {
    const env: Record<string, string | undefined> = {
      NF_TOTP_KEY: "du-shell",
      NF_WEBHOOK_KEY: "w",
      NF_CSRF_SECRET: "c",
    };
    expect(provideApplicationSecrets(env, appli(null))).toEqual([]);
    expect(env.NF_TOTP_KEY).toBe("du-shell");
  });

  it("une clé VIDE dans le .env compte comme absente", () => {
    const env: Record<string, string | undefined> = {};
    const tirees = provideApplicationSecrets(
      env,
      appli("NF_TOTP_KEY=\nNF_WEBHOOK_KEY=w\nNF_CSRF_SECRET=c\n"),
    );
    expect(tirees).toEqual(["NF_TOTP_KEY"]);
  });
});
