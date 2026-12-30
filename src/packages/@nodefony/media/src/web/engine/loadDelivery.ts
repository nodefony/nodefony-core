/** La diffusion d'une sortie (`delivery.ts`), chargée à la demande : `const { openDelivery } = await loadDelivery()`. */
export const loadDelivery = (): Promise<typeof import("./delivery")> =>
  import("./delivery");
