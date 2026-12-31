/**
 * Les imports de la lib média, en UN endroit : ces scripts ne la nomment nulle part ailleurs.
 * Déplacés (scripts/figures/ du module), seule cette page change.
 *
 * La lib est en TypeScript : ce qui importe ce fichier se lance par tsx, ou sous vitest.
 */
export { FADER_UNITY, faderToDb } from "../model/faderLaw.ts";
export {
  ALIGNMENT_DBFS,
  METER_FLOOR_DBFS,
  PERMITTED_MAX_DBFS,
} from "../model/units.ts";
export { sphericalHarmonics } from "../model/spatial.ts";
export { KU100 } from "../web/spatial/ku100.ts";
export { TRANSITIONS, shareAlong } from "../switcher/transitions.ts";
export { layoutCells } from "../switcher/layouts.ts";
export { colorBars } from "../generate/bars.ts";
export {
  LED_THEME,
  ledThreshold,
  ledZone,
  litSegments,
} from "../web/ui/LedMeter.ts";
export {
  EQ_HIGH_SHELF_HZ,
  EQ_LOW_SHELF_HZ,
  EQ_MID_Q,
} from "../web/console/ChannelStrip.ts";
