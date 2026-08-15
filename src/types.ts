/**
 * Shared vocabulary.
 *
 * These types live in their own module because the error classes need to carry
 * an `Arbitration` and the arbiter needs to throw the error classes. Putting the
 * shapes here keeps that from becoming a circular import at runtime.
 */

import type { RefusalReason } from './errors.js';

/** Identifiers for the normalizers this module models. */
export type NormalizerId =
  | 'rfc3986'
  | 'posix-normalize'
  | 'win32-normalize'
  | 'decode-then-posix'
  | 'strip-parent-refs'
  | 'strip-to-fixpoint'
  | 'split-filter-join';

/**
 * How a normalizer participates.
 *
 * `reference` is the RFC grammar itself. `panel` members are normalizers that
 * are faithful implementations of some defensible reading, so a disagreement
 * between them is a genuine ambiguity in the input. `advisory` members are the
 * broken ones: they are modelled because they are common in real codebases, but
 * a disagreement with them usually means the other implementation is wrong
 * rather than that the path is ambiguous. Advisory readings are always reported
 * and, when they manufacture a parent reference, always refuse.
 */
export type NormalizerRole = 'reference' | 'panel' | 'advisory';

export interface NormalizerModel {
  readonly id: NormalizerId;
  /** Human readable name used in reports. */
  readonly title: string;
  readonly role: NormalizerRole;
  /** One sentence on what real implementation this models and why it is here. */
  readonly note: string;
  /**
   * Normalize and render the result in posix form, with `/` as the separator.
   *
   * Rendering every model into one separator is what makes the comparison a
   * comparison of meaning rather than of spelling. A win32 normalizer that
   * returns `a\b` and a posix one that returns `a/b` agree about the segments,
   * and reporting that as a divergence would bury the real disagreements under
   * noise from every path on the planet.
   */
  normalize(path: string): string;
}

/** The structure of a rendered path, used to compare readings. */
export interface PathShape {
  readonly rendered: string;
  readonly absolute: boolean;
  readonly trailingSlash: boolean;
  readonly segments: readonly string[];
  /** How many segments are exactly `..` after normalization. */
  readonly parentSegments: number;
}

export interface NormalizerReading {
  readonly id: NormalizerId;
  readonly title: string;
  readonly role: NormalizerRole;
  readonly note: string;
  readonly shape: PathShape;
  /** True when this reading renders identically to the RFC 3986 result. */
  readonly agreesWithReference: boolean;
}

export type DivergenceKind =
  | 'rootedness'
  | 'trailing-slash'
  | 'segment-count'
  | 'segment-text'
  | 'manufactured-parent';

export interface Divergence {
  readonly kind: DivergenceKind;
  readonly model: NormalizerId;
  readonly role: NormalizerRole;
  readonly reference: string;
  readonly produced: string;
  /** One sentence naming the concrete difference, for the report and the error. */
  readonly detail: string;
}

export type HazardKind =
  | 'dot-run'
  | 'windows-trailing-trim'
  | 'encoded-dot'
  | 'encoded-separator'
  | 'backslash'
  | 'parent-prefix';

export interface Hazard {
  readonly kind: HazardKind;
  /** Index of the segment within the raw input, counting from zero. */
  readonly index: number;
  readonly segment: string;
  readonly detail: string;
}

export interface Refusal {
  readonly reason: RefusalReason;
  readonly message: string;
}

export interface Arbitration {
  readonly input: string;
  /** The exact RFC 3986 section 5.2.4 result. */
  readonly reference: string;
  /** Which normalizers were treated as authoritative for divergence. */
  readonly panel: readonly NormalizerId[];
  readonly readings: readonly NormalizerReading[];
  /** Every distinct rendering produced by the panel, sorted, including the reference. */
  readonly distinctOutputs: readonly string[];
  readonly divergences: readonly Divergence[];
  readonly hazards: readonly Hazard[];
  /**
   * How many times remove_dot_segments applied a parent reference with nothing
   * left in the output buffer to remove. Each one is a climb above the base that
   * the RFC result does not show.
   */
  readonly absorbedEscapes: number;
  readonly verdict: 'unanimous' | 'refused';
  readonly refusal: Refusal | null;
}

export interface ArbitrateOptions {
  /**
   * Which normalizers must agree. Defaults to the reference plus every model
   * whose role is `panel`. Narrow this when you know exactly which normalizer
   * runs in your stack, including the one used by the code that performs the
   * authorization check.
   */
  readonly panel?: readonly NormalizerId[];
}
