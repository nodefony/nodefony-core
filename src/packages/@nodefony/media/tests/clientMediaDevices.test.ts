/**
 * Les entrées (`engine/Devices.ts`) : listes, branchements, capture
 * exclusive de WebKit, qualité réelle d'un micro, caméra bornée — sans
 * navigateur, par des faux qui n'ont que ce que la lib lit.
 */
import { describe, expect, it } from "vitest";
import {
  cameraConstraints,
  deviceOf,
  exclusiveCapture,
  inputQuality,
  listVideoDevices,
  openCamera,
  watchDevices,
} from "../src/web/engine/Devices";

const info = (kind: MediaDeviceKind, deviceId: string, label = "") => ({
  kind,
  deviceId,
  label,
});

describe("entrées : micros et caméras", () => {
  it("les caméras : nommées, sans le micro ; cachées tant que la caméra n'est pas accordée", async () => {
    const granted = await listVideoDevices({
      enumerateDevices: () =>
        Promise.resolve([
          info("audioinput", "m1", "Micro"),
          info("videoinput", "c1", "FaceTime HD Camera"),
          info("videoinput", "c2", ""),
        ]),
    });
    expect(granted).toEqual({
      devices: [
        { id: "c1", label: "FaceTime HD Camera" },
        { id: "c2", label: "Caméra 2" },
      ],
      hidden: false,
      defaultLabel: "",
    });
    const hidden = await listVideoDevices({
      enumerateDevices: () => Promise.resolve([info("videoinput", "")]),
    });
    expect(hidden).toEqual({ devices: [], hidden: true, defaultLabel: "" });
  });

  it("l'appareil réel derrière une piste : le sien, ou celui du même groupe (Chrome ouvre « default ») ; introuvable : null", () => {
    const devices = [
      { id: "m1", label: "MacBook Pro Microphone", groupId: "g1" },
      { id: "m2", label: "Scarlett 2i2", groupId: "g2" },
    ];
    const track = (s: MediaTrackSettings) => ({ getSettings: () => s });
    expect(deviceOf(track({ deviceId: "m2", groupId: "g2" }), devices)).toBe(
      "m2",
    );
    expect(
      deviceOf(track({ deviceId: "default", groupId: "g1" }), devices),
    ).toBe("m1");
    expect(
      deviceOf(track({ deviceId: "default", groupId: "g9" }), devices),
    ).toBeNull();
    expect(deviceOf(track({ deviceId: "default" }), devices)).toBeNull();
  });

  it("les branchements : chaque devicechange appelle, et plus rien une fois arrêté", () => {
    const listeners = new Set<() => void>();
    const media = {
      addEventListener: (_: "devicechange", l: () => void) => listeners.add(l),
      removeEventListener: (_: "devicechange", l: () => void) =>
        listeners.delete(l),
    };
    let calls = 0;
    const stop = watchDevices(() => (calls += 1), media);
    for (const l of listeners) l();
    stop();
    expect(calls).toBe(1);
    expect(listeners.size).toBe(0);
  });

  it("capture exclusive : WebKit seul (navigator.vendor normé par HTML §8.10.1.1)", () => {
    expect(exclusiveCapture({ vendor: "Apple Computer, Inc." })).toBe(true);
    expect(exclusiveCapture({ vendor: "Google Inc." })).toBe(false);
    expect(exclusiveCapture({ vendor: "" })).toBe(false);
  });

  it("la qualité d'un micro : 48 kHz stéréo ; un casque Bluetooth en mode téléphone (16 kHz) ; rien d'inventé quand le navigateur se tait", () => {
    const track = (label: string, s: MediaTrackSettings) => ({
      label,
      getSettings: () => s,
    });
    expect(
      inputQuality(
        track("Scarlett 2i2", { sampleRate: 48_000, channelCount: 2 }),
      ),
    ).toEqual({
      sampleRate: 48_000,
      channels: 2,
      telephone: false,
      bluetooth: false,
    });
    expect(
      inputQuality(
        track("AirPods (Bluetooth)", { sampleRate: 16_000, channelCount: 1 }),
      ),
    ).toEqual({
      sampleRate: 16_000,
      channels: 1,
      telephone: true,
      bluetooth: true,
    });
    expect(inputQuality(track("Micro", {}))).toEqual({
      sampleRate: null,
      channels: null,
      telephone: false,
      bluetooth: false,
    });
  });

  it("une caméra bornée à la taille de l'antenne ; au plus proche si l'appareil n'a rien dessous ; les autres refus remontent", async () => {
    expect(cameraConstraints("c1")).toEqual({
      video: {
        deviceId: { exact: "c1" },
        width: { ideal: 1280, max: 1280 },
        height: { ideal: 720, max: 720 },
        frameRate: { ideal: 25, max: 25 },
      },
    });
    expect(
      cameraConstraints("", { width: 320, height: 180, frameRate: 15 }, false),
    ).toEqual({
      video: {
        width: { ideal: 320 },
        height: { ideal: 180 },
        frameRate: { ideal: 15 },
      },
    });
    const asked: MediaStreamConstraints[] = [];
    const stream = {} as MediaStream;
    const overconstrained = {
      getUserMedia: (c: MediaStreamConstraints) => {
        asked.push(c);
        return asked.length === 1
          ? Promise.reject(new DOMException("trop", "OverconstrainedError"))
          : Promise.resolve(stream);
      },
    };
    expect(await openCamera("c1", {}, overconstrained)).toBe(stream);
    expect(asked.map((c) => JSON.stringify(c.video).includes("max"))).toEqual([
      true,
      false,
    ]);
    const denied = {
      getUserMedia: () =>
        Promise.reject(new DOMException("non", "NotAllowedError")),
    };
    await expect(openCamera("c1", {}, denied)).rejects.toThrow("non");
  });
});
