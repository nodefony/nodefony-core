import { describe, expect, it } from "vitest";
import "reflect-metadata";
import {
  IsGranted,
  RequireAuthentication,
  RequireScope,
  routeHasOwnGuard,
} from "../../decorators/routerDecorators.js";

/**
 * `routeHasOwnGuard` — une route WebSocket a-t-elle un vigile de PLUS que sa
 * zone ? Lu par le temps réel au démarrage (ADR-0022 §11) : un contrôleur
 * ainsi gardé ne partage pas sa socket — ni il ne joint, ni il n'est joint.
 */

class Open {
  realtime(): void {}
}

@IsGranted("ROLE_ADMIN")
class GuardedClass {
  realtime(): void {}
}

class GuardedMethod {
  @IsGranted("ROLE_ADMIN")
  realtime(): void {}
}

class Scoped {
  @RequireScope("tv:write")
  realtime(): void {}
}

class Strong {
  @RequireAuthentication({ maxAge: 300 })
  realtime(): void {}
}

describe("routeHasOwnGuard — garde propre d'une route (partage de zone)", () => {
  it("sans décorateur de garde → false : la zone seule décide", () => {
    expect(
      routeHasOwnGuard({ controller: Open, classMethod: "realtime" }),
    ).toBe(false);
  });

  it.each([
    ["@IsGranted sur la CLASSE (`--role` du générateur)", GuardedClass],
    ["@IsGranted sur la méthode", GuardedMethod],
    ["@RequireScope", Scoped],
    ["@RequireAuthentication", Strong],
  ])("%s → true", (_label, controller) => {
    expect(routeHasOwnGuard({ controller, classMethod: "realtime" })).toBe(
      true,
    );
  });

  it("route sans contrôleur ni méthode → false", () => {
    expect(routeHasOwnGuard({})).toBe(false);
  });
});
