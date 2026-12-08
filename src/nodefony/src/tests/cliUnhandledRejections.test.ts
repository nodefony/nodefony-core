/**
 * Le filet des rejets de promesse non gérés ne retient RIEN sans borne (#1155).
 *
 * `Cli.listenRejection` rangeait chaque promesse rompue, et sa raison, dans
 * `Cli.unhandledRejections` — une `Map` vidée seulement quand la promesse est
 * rattrapée plus tard, ce qui n'arrive presque jamais. Une application qui
 * oublie un `catch` sur un chemin appelé à chaque requête faisait grossir le
 * serveur sans limite (17 Ko par connexion mesurés au gate, #1153).
 *
 * On appelle ici le gestionnaire que le `Cli` pose sur `process`, sans émettre
 * de vrai événement : le runner de tests écoute lui aussi `unhandledRejection`,
 * et un rejet réel ferait échouer la suite.
 */
import { describe, it, afterEach, vi } from "vitest";
import { assert } from "vitest";
import Cli, { MAX_TRACKED_REJECTIONS } from "../Cli";

type OnUnhandled = (reason: unknown, promise: Promise<unknown>) => void;
type OnHandled = (promise: Promise<unknown>) => void;

let cli: Cli | null = null;

afterEach(() => {
  cli?.releaseProcessListeners();
  cli = null;
  vi.restoreAllMocks();
});

/** Le registre public — lu ici à dessein : c'est son contrat que ce test éprouve. */
function registry(c: Cli): Map<Promise<unknown>, string> {
  // oxlint-disable-next-line typescript/no-deprecated -- contrat public éprouvé jusqu'à son retrait, version 11
  return c.unhandledRejections;
}

/** Un `Cli` avec son filet armé, et les deux gestionnaires qu'il a posés. */
function armed(): { cli: Cli; onUnhandled: OnUnhandled; onHandled: OnHandled } {
  const before = new Set(process.listeners("unhandledRejection"));
  const beforeHandled = new Set(process.listeners("rejectionHandled"));
  const instance = new Cli("rejections", {
    autostart: false,
    asciify: false,
    signals: false,
    autoLogger: false,
    promiseRejection: true,
    warning: false,
    clear: false,
    version: "1.0.0",
    pid: false,
  });
  cli = instance;
  const [onUnhandled, ...extra] = process
    .listeners("unhandledRejection")
    .filter((l) => !before.has(l));
  const onHandled = process
    .listeners("rejectionHandled")
    .find((l) => !beforeHandled.has(l));
  assert.lengthOf(extra, 0, "un seul gestionnaire par instance");
  assert.isFunction(onUnhandled);
  assert.isFunction(onHandled);
  return {
    cli: instance,
    onUnhandled: onUnhandled as OnUnhandled,
    onHandled: onHandled as OnHandled,
  };
}

describe("Cli.listenRejection — un registre BORNÉ", () => {
  it("🔴 10 000 rejets non rattrapés : le registre reste à sa borne, le plus ancien sort", () => {
    const { cli: c, onUnhandled } = armed();
    vi.spyOn(c, "log").mockImplementation(() => null as never);
    vi.spyOn(console, "trace").mockImplementation(() => undefined);
    const promises: Promise<unknown>[] = [];
    for (let i = 0; i < 10_000; i++) {
      const p = Promise.resolve();
      promises.push(p);
      onUnhandled(new Error(`rejet ${i}`), p);
    }
    assert.strictEqual(registry(c).size, MAX_TRACKED_REJECTIONS);
    assert.isFalse(registry(c).has(promises[0]!), "le plus ancien est sorti");
    assert.isTrue(registry(c).has(promises[9_999]!), "le plus récent est là");
  });

  it("🔴 le registre garde un TEXTE, jamais la raison brute (sa pile, son graphe)", () => {
    const { cli: c, onUnhandled } = armed();
    vi.spyOn(c, "log").mockImplementation(() => null as never);
    const p = Promise.resolve();
    onUnhandled(new Error("raison"), p);
    assert.strictEqual(registry(c).get(p), "raison");
  });

  it("une valeur levée qui n'est PAS une Error ne fait pas lever le gestionnaire", () => {
    const { cli: c, onUnhandled } = armed();
    const log = vi.spyOn(c, "log").mockImplementation(() => null as never);
    const piege = {
      toString(): string {
        throw new Error("toString piégé");
      },
    };
    for (const value of [piege, null, undefined, 42, "texte", Symbol("s")]) {
      assert.doesNotThrow(
        () => onUnhandled(value, Promise.resolve()),
        typeof value,
      );
    }
    assert.strictEqual(registry(c).size, 6);
    for (const text of registry(c).values()) {
      assert.isString(text);
    }
    assert.strictEqual(log.mock.calls.length, 6);
  });

  it("🔴 aucune trace sur la sortie standard : une ligne de journal, la pile en debug seulement", () => {
    const { cli: c, onUnhandled } = armed();
    const trace = vi
      .spyOn(console, "trace")
      .mockImplementation(() => undefined);
    const log = vi.spyOn(c, "log").mockImplementation(() => null as never);
    onUnhandled(new Error("sans pile"), Promise.resolve());
    assert.strictEqual(trace.mock.calls.length, 0);
    const [line, severity] = log.mock.calls[0] ?? [];
    assert.strictEqual(severity, "WARNING");
    assert.include(String(line), "sans pile");
    assert.notMatch(String(line), /\n\s+at /u);

    c.debug = true;
    onUnhandled(new Error("avec pile"), Promise.resolve());
    assert.match(String(log.mock.calls[1]?.[0]), /\n\s+at /u);
  });

  it("un rejet rattrapé APRÈS coup sort du registre", () => {
    const { cli: c, onUnhandled, onHandled } = armed();
    vi.spyOn(c, "log").mockImplementation(() => null as never);
    const p = Promise.resolve();
    onUnhandled(new Error("tard"), p);
    onHandled(p);
    assert.strictEqual(registry(c).size, 0);
  });
});
