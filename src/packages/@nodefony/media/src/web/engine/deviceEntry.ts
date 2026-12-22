/**
 * Le peu qu'il faut savoir des appareils sans charger leurs listes : une
 * entrée de liste, l'appareil par défaut, la capture exclusive de WebKit.
 * Interne ; `AudioOutputs.ts` et `Devices.ts` en exportent le public.
 */
import type { IDeviceInfo, IOutputDevice } from "./AudioOutputs";

export const deviceEntry = (d: IDeviceInfo, label: string): IOutputDevice =>
  d.groupId === undefined || d.groupId === ""
    ? { id: d.deviceId, label }
    : { id: d.deviceId, label, groupId: d.groupId };

/**
 * L'appareil du système : la valeur `""` de `setSinkId` (Audio Output Devices
 * API) ; pour une entrée, c'est l'absence de contrainte `deviceId`.
 */
export const DEFAULT_DEVICE = "";

/** La valeur de `navigator.vendor` sous WebKit (HTML Living Standard). */
const WEBKIT_VENDOR = "Apple Computer, Inc.";
export const isWebKit = (
  nav: { readonly vendor: string } = navigator,
): boolean => nav.vendor === WEBKIT_VENDOR;

/**
 * Le navigateur ne tient-il qu'UNE capture par type à la fois (WebKit) ? Vrai :
 * n'ouvrir aucun 2ᵉ micro (ni 2ᵉ caméra) pendant que le premier sert — un
 * essai couperait celui qui est à l'antenne.
 */
export const exclusiveCapture = isWebKit;
