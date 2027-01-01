import { describe, expect, it } from "vitest";
import {
  hlsRenditionOf,
  hlsVariantOf,
} from "../src/model/hlsPlaylist";

describe("ce qu'annonce un manifeste HLS (RFC 8216 §4.3.4)", () => {
  it("une variante ; sans BANDWIDTH, ce n'en est pas une", () => {
    expect(
      hlsVariantOf({
        BANDWIDTH: "3000000",
        RESOLUTION: "720x576",
        "FRAME-RATE": "25.000",
        AUDIO: "aud",
      }),
    ).toEqual({
      bandwidth: 3_000_000,
      averageBandwidth: null,
      codecs: null,
      resolution: { width: 720, height: 576 },
      frameRate: 25,
      audio: "aud",
    });
    expect(hlsVariantOf({})).toBeNull();
    // Illisible : comme absente, jamais NaN.
    expect(hlsVariantOf({ BANDWIDTH: "x" })).toBeNull();
    expect(
      hlsVariantOf({ BANDWIDTH: "1", RESOLUTION: "grand", "FRAME-RATE": "" }),
    ).toMatchObject({
      resolution: null,
      frameRate: null,
    });
  });
  it("un rendu son : absents, DEFAULT et AUTOSELECT valent NO", () => {
    expect(
      hlsRenditionOf({
        "GROUP-ID": "a",
        NAME: "VO",
        CHANNELS: "6/-/BINAURAL",
        CHARACTERISTICS: "x,y",
      }),
    ).toEqual({
      groupId: "a",
      name: "VO",
      language: null,
      isDefault: false,
      autoselect: false,
      characteristics: ["x", "y"],
      channels: 6,
    });
  });
});
