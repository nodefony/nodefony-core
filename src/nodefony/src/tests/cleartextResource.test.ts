import { describe, it, expect } from "vitest";
import {
  PROTECTED_RESOURCE_CLEARTEXT,
  cleartextResourceNotice,
  isCleartextResource,
} from "../oauth/cleartextResource";
import { mergeProtectedResources } from "../oauth/protectedResourceScan";

const porte = (resource: string, additionalResources?: readonly string[]) => ({
  resource,
  authorizationServers: ["https://auth.example"],
  additionalResources,
});

describe("isCleartextResource — le secret traverse-t-il le réseau en clair ?", () => {
  it.each([
    "http://monsite.fr/mcp",
    "http://192.168.1.20:5151/nodefony/mcp",
    "HTTP://Monsite.fr/mcp",
    "http://localhost.evil.example/mcp",
    "http://0.0.0.0:5151/mcp",
  ])("🔴 %s : oui", (uri) => {
    expect(isCleartextResource(uri)).toBe(true);
  });

  it.each([
    "https://monsite.fr/mcp",
    "http://localhost:5151/nodefony/mcp",
    "http://127.0.0.1:5151/nodefony/mcp",
    "http://[::1]:5151/nodefony/mcp",
    "pas une adresse",
  ])("%s : non", (uri) => {
    expect(isCleartextResource(uri)).toBe(false);
  });
});

describe("cleartextResourceNotice — le bilan de démarrage", () => {
  it("🔴 nomme l'adresse en clair, avertit sans bloquer", () => {
    const notice = cleartextResourceNotice([
      porte("https://monsite.fr/mcp"),
      porte("http://monsite.fr/admin-mcp"),
    ]);
    expect(notice?.code).toBe(PROTECTED_RESOURCE_CLEARTEXT);
    expect(notice?.level).toBe("warning");
    expect(notice?.message).toContain("http://monsite.fr/admin-mcp");
    expect(notice?.message).not.toContain("https://monsite.fr/mcp");
  });

  it("🔴 un mot de passe écrit dans l'adresse n'entre pas au journal", () => {
    const message = cleartextResourceNotice([
      porte("http://robot:secret@monsite.fr/mcp"),
    ])?.message;
    expect(message).toContain("http://monsite.fr/mcp");
    expect(message).not.toContain("secret");
  });

  it("🔴 une adresse secondaire en clair compte, fusion comprise", () => {
    const merged = mergeProtectedResources([
      porte("https://monsite.fr/mcp"),
      porte("https://monsite.fr/mcp", ["http://monsite.fr/mcp"]),
    ]);
    expect(cleartextResourceNotice(merged)?.message).toContain(
      "http://monsite.fr/mcp",
    );
  });

  it("se tait en développement local et en https", () => {
    expect(
      cleartextResourceNotice([
        porte("http://localhost:5151/nodefony/mcp", [
          "https://localhost:5152/nodefony/mcp",
        ]),
        porte("https://monsite.fr/mcp"),
      ]),
    ).toBe(null);
    expect(cleartextResourceNotice([])).toBe(null);
  });
});
