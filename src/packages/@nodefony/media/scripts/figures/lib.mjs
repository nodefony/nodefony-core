/**
 * Les imports de la lib média, en UN endroit : ces scripts ne la nomment nulle part ailleurs.
 * Déplacés (scripts/figures/ du module), seule cette page change.
 *
 * La lib est en TypeScript : ce qui importe ce fichier se lance par tsx, ou sous vitest.
 */
export { FADER_UNITY, faderToDb } from "../../src/model/faderLaw.ts";
export {
  ALIGNMENT_DBFS,
  METER_FLOOR_DBFS,
  PERMITTED_MAX_DBFS,
} from "../../src/model/units.ts";
export { sphericalHarmonics } from "../../src/model/spatial.ts";
export { KU100 } from "../../src/web/spatial/ku100.ts";
export { TRANSITIONS, shareAlong } from "../../src/switcher/transitions.ts";
export { layoutCells } from "../../src/switcher/layouts.ts";
export { colorBars } from "../../src/generate/bars.ts";
export {
  LED_THEME,
  ledThreshold,
  ledZone,
  litSegments,
} from "../../src/web/ui/LedMeter.ts";
export {
  EQ_HIGH_SHELF_HZ,
  EQ_LOW_SHELF_HZ,
  EQ_MID_Q,
} from "../../src/web/console/ChannelStrip.ts";
