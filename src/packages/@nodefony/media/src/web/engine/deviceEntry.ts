/**
 * Une entrée de liste d'appareils, construite d'un coup (sans objet étalé) :
 * interne à `AudioOutputs.ts` et `Devices.ts`, hors de l'API publique.
 */
import type { IDeviceInfo, IOutputDevice } from "./AudioOutputs";

export const deviceEntry = (d: IDeviceInfo, label: string): IOutputDevice =>
  d.groupId === undefined || d.groupId === ""
    ? { id: d.deviceId, label }
    : { id: d.deviceId, label, groupId: d.groupId };
