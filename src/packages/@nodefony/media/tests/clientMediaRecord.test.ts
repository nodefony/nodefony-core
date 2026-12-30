/**
 * L'enregistreur de segments (D17, étape 3b) : dépose la section
 * d'initialisation, les segments et le manifeste sur un support, dans
 * l'ordre ; réessaie quand le support ne répond plus ; refuse (codé) quand la
 * file est pleine ou que le support refuse pour de bon. Et le support « dépôt
 * HTTP » (`PUT`).
 */
import { describe, expect, it } from "vitest";
import type { IRecordedSegment } from "../src/format/core/index";
import {
  RECORDING_INDEX,
  RECORDING_INIT,
  RecordError,
  httpTarget,
  segmentKey,
  segmentRecorder,
} from "../src/record/index";
import type {
  IRecordingLayout,
  IRecordingTarget,
} from "../src/record/index";

const init = (): IRecordedSegment => ({
  kind: "init",
  sequence: 0,
  bytes: new Uint8Array(100),
  startS: 0,
  durationS: 0,
  independent: true,
});
const media = (sequence: number, size = 1000): IRecordedSegment => ({
  kind: "media",
  sequence,
  bytes: new Uint8Array(size).fill(sequence),
  startS: (sequence - 1) * 6,
  durationS: 6,
  independent: true,
});

/** Un support en mémoire, qui peut tomber puis revenir, ou tenir un dépôt en suspens. */
class Store implements IRecordingTarget {
  readonly objects = new Map<string, Uint8Array>();
  /** Chaque dépôt, dans l'ordre, avec la liste des objets PRÉSENTS quand le manifeste est déposé. */
  readonly log: string[] = [];
  /** Le manifeste a-t-il jamais nommé un segment absent ? */
  readonly dangling: string[] = [];
  down = 0;
  hold: Promise<void> | null = null;
  async put(key: string, bytes: Uint8Array): Promise<void> {
    if (this.hold !== null) await this.hold;
    if (this.down > 0) {
      this.down--;
      throw new Error("support injoignable");
    }
    if (key === RECORDING_INDEX)
      for (const uri of new TextDecoder().decode(bytes).split("\n"))
        if (uri.endsWith(".m4s") && !this.objects.has(uri))
          this.dangling.push(uri);
    this.objects.set(key, bytes);
    this.log.push(key);
  }
}

const noWait = (): Promise<void> => Promise.resolve();

describe("record — l'enregistreur de segments (D17)", () => {
  it("dépose l'initialisation, chaque segment puis le manifeste `EVENT` ; à la fermeture, le manifeste final (`EXT-X-ENDLIST`)", async () => {
    const store = new Store();
    const rec = segmentRecorder(store, { targetS: 6, wait: noWait });
    await rec.segment(init());
    await rec.segment(media(1));
    await rec.segment(media(2));
    await rec.close();
    expect([...store.objects.keys()].toSorted()).toEqual(
      [RECORDING_INDEX, RECORDING_INIT, "000001.m4s", "000002.m4s"].toSorted(),
    );
    const index = new TextDecoder().decode(store.objects.get(RECORDING_INDEX));
    expect(index).toContain('#EXT-X-MAP:URI="init.mp4"');
    expect(index).toContain("#EXT-X-PLAYLIST-TYPE:EVENT");
    expect(index.match(/\.m4s/g)).toHaveLength(2);
    expect(index.endsWith("#EXT-X-ENDLIST\n")).toBe(true);
    expect(store.dangling).toEqual([]);
    expect(rec.state).toMatchObject({
      segments: 2,
      sent: 2,
      queuedBytes: 0,
      done: true,
    });
  });

  it("le manifeste ne nomme jamais un segment pas encore déposé, et seul le dernier attend dans la file", async () => {
    const store = new Store();
    let release: () => void = () => undefined;
    store.hold = new Promise((r) => (release = r));
    const rec = segmentRecorder(store, { targetS: 6, wait: noWait });
    await rec.segment(init());
    for (let i = 1; i <= 5; i++) await rec.segment(media(i));
    store.hold = null;
    release();
    await rec.close();
    expect(store.dangling).toEqual([]);
    // Pendant l'attente, cinq manifestes se sont remplacés : un seul est parti avant la fin.
    expect(
      store.log.filter((k) => k === RECORDING_INDEX).length,
    ).toBeLessThanOrEqual(2);
    expect(store.log.filter((k) => k.endsWith(".m4s"))).toEqual(
      [1, 2, 3, 4, 5].map(segmentKey),
    );
  });

  it("support injoignable : les segments attendent et repartent, dans l'ordre, délai doublé à chaque échec (borné)", async () => {
    const store = new Store();
    store.down = 6;
    const waits: number[] = [];
    const states: (string | null)[] = [];
    const rec = segmentRecorder(store, {
      targetS: 6,
      retryMs: 1000,
      maxRetryMs: 8000,
      wait: (ms) => {
        waits.push(ms);
        return Promise.resolve();
      },
      onState: (s) => states.push(s.retrying?.message ?? null),
    });
    await rec.segment(init());
    await rec.segment(media(1));
    await rec.close();
    expect(waits).toEqual([1000, 2000, 4000, 8000, 8000, 8000]);
    expect(states).toContain("support injoignable");
    expect(rec.state.retrying).toBeNull();
    expect(store.objects.has("000001.m4s")).toBe(true);
    expect(store.dangling).toEqual([]);
  });

  it("file pleine : refus codé `queue-full` ; ce qui est en file reste déposé, et le manifeste final aussi", async () => {
    const store = new Store();
    let release: () => void = () => undefined;
    store.hold = new Promise((r) => (release = r));
    const rec = segmentRecorder(store, {
      targetS: 6,
      maxQueueBytes: 3000,
      wait: noWait,
    });
    await rec.segment(init());
    await rec.segment(media(1));
    await rec.segment(media(2));
    const refused = await rec.segment(media(3)).catch((e: unknown) => e);
    expect(refused).toBeInstanceOf(RecordError);
    expect((refused as RecordError).reason).toBe("queue-full");
    store.hold = null;
    release();
    await rec.close();
    expect(store.objects.has("000002.m4s")).toBe(true);
    expect(store.objects.has("000003.m4s")).toBe(false);
    expect(
      new TextDecoder().decode(store.objects.get(RECORDING_INDEX)),
    ).toContain("#EXT-X-ENDLIST");
  });

  it("refus définitif du support (`refused`) : plus aucun essai, `segment` et `close` le rendent", async () => {
    let calls = 0;
    const rec = segmentRecorder(
      {
        put: () => {
          calls++;
          return Promise.reject(new RecordError("refused", 413));
        },
      },
      { targetS: 6, wait: noWait },
    );
    await rec.segment(init());
    await expect(rec.close()).rejects.toMatchObject({
      reason: "refused",
      status: 413,
    });
    await expect(rec.segment(media(1))).rejects.toMatchObject({
      reason: "refused",
    });
    expect(calls).toBe(1);
  });

  it("`abort` : la file est abandonnée, `close` rend `aborted`", async () => {
    const store = new Store();
    store.down = Number.POSITIVE_INFINITY;
    const rec = segmentRecorder(store, {
      targetS: 6,
      wait: () => new Promise((r) => setTimeout(r, 1)),
    });
    await rec.segment(init());
    rec.abort();
    await expect(rec.close()).rejects.toMatchObject({ reason: "aborted" });
    expect(rec.state.queuedBytes).toBe(0);
  });

  it("`startedAt` : l'heure réelle du premier segment (`EXT-X-PROGRAM-DATE-TIME`)", async () => {
    const store = new Store();
    const rec = segmentRecorder(store, {
      targetS: 6,
      startedAt: new Date("2026-12-12T15:00:00.000Z"),
      wait: noWait,
    });
    await rec.segment(init());
    await rec.segment(media(1));
    await rec.close();
    expect(
      new TextDecoder().decode(store.objects.get(RECORDING_INDEX)),
    ).toContain("#EXT-X-PROGRAM-DATE-TIME:2026-12-12T15:00:00.000Z");
  });
});

describe("record — le dépôt HTTP (`PUT`, RFC 9110 §9.3.4)", () => {
  const server = (status: number) => {
    const seen: {
      url: string;
      method: string;
      type: string | null;
      size: number;
    }[] = [];
    const fake: typeof fetch = async (input, request) => {
      const body = request?.body;
      seen.push({
        url: input instanceof Request ? input.url : input.toString(),
        method: request?.method ?? "GET",
        type: new Headers(request?.headers).get("content-type"),
        size: body instanceof Blob ? body.size : 0,
      });
      return new Response(null, { status });
    };
    return { seen, fake };
  };

  it("un objet = un `PUT base/clé`, son type et sa taille", async () => {
    const { seen, fake } = server(201);
    await httpTarget("/api/prises/p1", { fetch: fake }).put(
      "000001.m4s",
      new Uint8Array(42),
      "video/iso.segment",
    );
    expect(seen).toEqual([
      {
        url: "/api/prises/p1/000001.m4s",
        method: "PUT",
        type: "video/iso.segment",
        size: 42,
      },
    ]);
  });

  it("4xx : refus définitif (`refused`, statut) ; 408, 429 et 5xx : une erreur ordinaire, réessayée", async () => {
    for (const status of [400, 403, 413]) {
      const { fake } = server(status);
      await expect(
        httpTarget("/b", { fetch: fake }).put("k", new Uint8Array(1), "t"),
      ).rejects.toMatchObject({
        reason: "refused",
        status,
      });
    }
    for (const status of [408, 429, 500, 502]) {
      const { fake } = server(status);
      const error = await httpTarget("/b", { fetch: fake })
        .put("k", new Uint8Array(1), "t")
        .catch((e: unknown) => e);
      expect(error).toBeInstanceOf(Error);
      expect(error).not.toBeInstanceOf(RecordError);
    }
  });
});

describe("record — l'organisation est un réglage (D17)", () => {
  it("une autre organisation (WebM en dossier, sans index) : ses noms, ses types, aucun index déposé", async () => {
    const types = new Map<string, string>();
    const store: IRecordingTarget = {
      put: (key, _bytes, type) => {
        types.set(key, type);
        return Promise.resolve();
      },
    };
    const folder: IRecordingLayout = {
      init: { key: "head.webm", type: "video/webm" },
      segmentType: "video/webm",
      segmentKey: (n) => `cluster-${n}.webm`,
      index: () => null,
    };
    const rec = segmentRecorder(store, { layout: folder, wait: noWait });
    await rec.segment(init());
    await rec.segment(media(1));
    await rec.segment(media(2));
    await rec.close();
    expect([...types]).toEqual([
      ["head.webm", "video/webm"],
      ["cluster-1.webm", "video/webm"],
      ["cluster-2.webm", "video/webm"],
    ]);
    expect(rec.state).toMatchObject({ segments: 2, sent: 2, done: true });
  });

  it("l'organisation par défaut (HLS + fMP4) : les types IANA de chaque objet", async () => {
    const types = new Map<string, string>();
    const rec = segmentRecorder(
      {
        put: (key, _bytes, type) => {
          types.set(key, type);
          return Promise.resolve();
        },
      },
      { wait: noWait },
    );
    await rec.segment(init());
    await rec.segment(media(1));
    await rec.close();
    expect(Object.fromEntries(types)).toEqual({
      [RECORDING_INIT]: "video/mp4",
      [segmentKey(1)]: "video/iso.segment",
      [RECORDING_INDEX]: "application/vnd.apple.mpegurl",
    });
  });

  it("longue durée : 20 000 segments (33 h à 6 s), dans l'ordre, l'index final les nomme tous, aucun absent", async () => {
    const store = new Store();
    const rec = segmentRecorder(store, { wait: noWait });
    await rec.segment(init());
    const one = new Uint8Array(8);
    for (let i = 1; i <= 20_000; i++)
      await rec.segment({
        kind: "media",
        sequence: i,
        bytes: one,
        startS: (i - 1) * 6,
        durationS: 6,
        independent: true,
      });
    await rec.close();
    expect(store.dangling).toEqual([]);
    const index = new TextDecoder().decode(store.objects.get(RECORDING_INDEX));
    expect(index.match(/\.m4s/g)).toHaveLength(20_000);
    expect(rec.state).toMatchObject({
      segments: 20_000,
      sent: 20_000,
      queuedBytes: 0,
      done: true,
    });
  });
});
