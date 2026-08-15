/**
 * dot-segment-arbiter
 *
 * RFC 3986 remove_dot_segments implemented exactly, plus a divergence report
 * against the normalizers that actually run in production, plus a refusal for
 * any path whose meaning depends on which of them runs first.
 *
 * The three entry points, in the order most callers want them:
 *
 *   canonicalize(path)   the safe one, returns the RFC result or throws
 *   arbitrate(path)      the whole picture, never throws on a well formed string
 *   removeDotSegments()  the grammar on its own, for URI resolution
 */

export {
  arbitrate,
  canonicalize,
  explain,
  explainGrammar,
  shapeOf,
  REFUSAL_REASONS,
} from './arbiter.js';
export { removeDotSegments, traceRemoveDotSegments } from './rfc3986.js';
export type { RfcRun, RfcStep, RfcStepRecord } from './rfc3986.js';
export {
  DEFAULT_PANEL,
  MODELS,
  modelById,
  posixNormalize,
  win32Normalize,
  decodeThenPosixNormalize,
  decodeStructuralEscapes,
  stripParentRefs,
  stripToFixpoint,
  splitFilterJoin,
} from './models.js';
export { InvalidPathInputError, PathRefusedError } from './errors.js';
export type { RefusalReason } from './errors.js';
export type {
  Arbitration,
  ArbitrateOptions,
  Divergence,
  DivergenceKind,
  Hazard,
  HazardKind,
  NormalizerId,
  NormalizerModel,
  NormalizerReading,
  NormalizerRole,
  PathShape,
  Refusal,
} from './types.js';
