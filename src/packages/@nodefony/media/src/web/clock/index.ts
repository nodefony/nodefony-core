/**
 * `@nodefony/media/web/clock` — l'horloge de la régie, le « temps de la régie » (ADR D18 ; entrée nommée `web/regie` jusqu'au 2026-12-18) : une heure
 * battue par la carte son, ses états, ses calages et son journal.
 */
export {
  FLOOR_MS,
  FRESH_MS,
  GLIDE,
  HOLD_MS,
  JOURNAL_SIZE,
  MIN_SLIP_S,
  POLL_MS,
  REVERT_MS,
  STALE_MS,
  WARMUP_MS,
  createRegie,
  timecodeOf,
  timecodeToSeconds,
} from "./clock";
export type {
  IRegie,
  IRegieEvent,
  IRegieInfo,
  IRegieOptions,
  RegieOrigin,
  RegieState,
} from "./clock";
