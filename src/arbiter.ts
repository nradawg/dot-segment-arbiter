/**
 * The arbitration.
 *
 * The obvious implementation of this module picks one normalizer and reports its
 * output as the canonical path. That implementation cannot be correct, because
 * the normalizers in a single deployment do not agree, and the one that decides
 * whether a request is authorized is usually not the one that decides which file
 * gets opened. So this module runs the grammar, runs the models, and answers a
 * different question: is there exactly one meaning here? When there is not, it
 * refuses, and the refusal names the disagreement.
 *
 * Nothing here ever emits a path containing a parent reference. The only string
 * this module will hand back is the RFC 3986 result, and case A and case D of
 * the grammar guarantee that result never begins with one. When an input asks to
 * climb above its base, the answer is an error, never a cleaned up path.
 */

import { assertUsablePath, PathRefusedError, type RefusalReason } from './errors.js';
import { DEFAULT_PANEL, MODELS, modelById } from './models.js';
import { traceRemoveDotSegments, type RfcRun } from './rfc3986.js';
import type {
  Arbitration,
  ArbitrateOptions,
  Divergence,
  Hazard,
  NormalizerId,
  NormalizerReading,
  PathShape,
  Refusal,
} from './types.js';

/**
 * Break a rendered path into the parts the comparison cares about.
 *
 * Empty segments in the middle are kept. Dropping them would be the obvious
 * simplification and it would blind the report to `/a//b`, where the RFC keeps
 * the empty segment and every posix style normalizer collapses it. Only the
 * leading slash of an absolute path and one trailing slash are peeled off,
 * because those two carry their own flags.
 */
export function shapeOf(rendered: string): PathShape {
  const absolute = rendered.startsWith('/');
  const trailingSlash = rendered.length > 1 && rendered.endsWith('/');
  let core = absolute ? rendered.slice(1) : rendered;
  if (trailingSlash) core = core.slice(0, -1);
  const segments = core === '' ? [] : core.split('/');
  let parentSegments = 0;
  for (const segment of segments) if (segment === '..') parentSegments += 1;
  return { rendered, absolute, trailingSlash, segments, parentSegments };
}

/**
 * Segments that this module refuses to arbitrate.
 *
 * A divergence report can only speak for the readings it models. These patterns
 * are the ones where a consumer outside the panel, most often a filesystem or a
 * decoder that runs before normalization, reads the segment as a parent
 * reference while every modelled normalizer reads it as ordinary text. The panel
 * would then be unanimous and wrong, which is the worst answer this module could
 * give, so these refuse on sight.
 */
function scanHazards(path: string): Hazard[] {
  const hazards: Hazard[] = [];
  const segments = path.split('/');

  segments.forEach((segment, index) => {
    if (/^\.{3,}$/.test(segment)) {
      hazards.push({
        kind: 'dot-run',
        index,
        segment,
        detail:
          `the segment is ${segment.length} dots, which RFC 3986 treats as an ordinary name, ` +
          'while a single pass sanitizer can rewrite it into a parent reference and Windows ' +
          'trims the trailing dots before the path reaches the filesystem',
      });
    } else if (/^[. ]+$/.test(segment) && segment !== '.' && segment !== '..') {
      hazards.push({
        kind: 'windows-trailing-trim',
        index,
        segment,
        detail:
          'the segment is made only of dots and spaces, and Windows trims trailing dots and spaces ' +
          'from a path component, so it can become a bare parent reference at the filesystem layer ' +
          'after every normalizer modelled here has already read it as an ordinary name',
      });
    }

    if (/%2e/i.test(segment)) {
      hazards.push({
        kind: 'encoded-dot',
        index,
        segment,
        detail:
          'the segment contains a percent encoded dot, so whether it is a dot segment depends ' +
          'entirely on whether the consumer decodes before or after it normalizes',
      });
    }

    if (/%2f|%5c/i.test(segment)) {
      hazards.push({
        kind: 'encoded-separator',
        index,
        segment,
        detail:
          'the segment contains a percent encoded separator, so a consumer that decodes first ' +
          'sees a segment boundary here that this one does not',
      });
    }

    if (segment.includes('\\')) {
      hazards.push({
        kind: 'backslash',
        index,
        segment,
        detail:
          'the segment contains a backslash, which is a separator to a win32 normalizer and an ' +
          'ordinary character to a posix one, so the two disagree about how many segments the ' +
          'path even has',
      });
    }

    // A parent reference followed by a letter or a digit is an ordinary name
    // (`..bashrc` is a file, not a traversal). A parent reference followed by
    // punctuation, a percent escape or a space is the shape of every consumer
    // that strips something before it matches: path parameters after a
    // semicolon, a decoded escape, a trailing space trimmed by the filesystem.
    if (/^\.\.[^A-Za-z0-9_-]/.test(segment)) {
      hazards.push({
        kind: 'parent-prefix',
        index,
        segment,
        detail:
          'the segment begins with a parent reference followed by a character that some consumers ' +
          'strip, decode or trim away, so it can collapse into a bare parent reference after this ' +
          'check has already passed it',
      });
    }
  });

  return hazards;
}

/**
 * Count the parent references the caller actually wrote.
 *
 * The comparison for a manufactured traversal has to be against the input, not
 * against the RFC result. The grammar never emits a parent reference at all, so
 * comparing to it would report every normalizer that merely fails to apply a
 * `..` the caller did write as though it had invented one, and the sharpest
 * error message in this module would fire on the dullest input in the world.
 * What matters is the difference between a reading that loses a traversal and a
 * reading that creates one.
 */
function countWrittenParents(path: string): number {
  let count = 0;
  for (const segment of path.split('/')) if (segment === '..') count += 1;
  return count;
}

function classify(reference: PathShape, produced: PathShape, writtenParents: number): Divergence['kind'] {
  if (produced.parentSegments > writtenParents) return 'manufactured-parent';
  if (produced.absolute !== reference.absolute) return 'rootedness';
  if (produced.segments.length !== reference.segments.length) return 'segment-count';
  if (produced.trailingSlash !== reference.trailingSlash) return 'trailing-slash';
  return 'segment-text';
}

function detailFor(
  kind: Divergence['kind'],
  reference: PathShape,
  produced: PathShape,
  writtenParents: number,
): string {
  switch (kind) {
    case 'manufactured-parent':
      return (
        `it produces ${produced.parentSegments} parent reference(s) where the input as written contains ` +
        `${writtenParents}, so this reading invents a climb the caller never asked for`
      );
    case 'rootedness':
      return produced.absolute
        ? 'it returns an absolute path where the RFC result is relative, so the two resolve against different bases'
        : 'it returns a relative path where the RFC result is absolute, so the two resolve against different bases';
    case 'segment-count':
      return (
        `it returns ${produced.segments.length} segment(s) where the RFC result has ` +
        `${reference.segments.length}, so the two disagree about how deep the path goes`
      );
    case 'trailing-slash':
      return produced.trailingSlash
        ? 'it keeps a trailing slash the RFC result drops, which is the difference between a directory and a file to most origins'
        : 'it drops a trailing slash the RFC result keeps, which is the difference between a directory and a file to most origins';
    case 'segment-text':
      return 'the segments differ in text, so the two readings name different resources at the same depth';
  }
}

/**
 * Run every model, compare against the grammar, and decide.
 *
 * Every model runs, including the ones outside the panel, because the report is
 * more useful than the verdict when something goes wrong at three in the
 * morning. The panel only controls which disagreements are allowed to refuse.
 */
export function arbitrate(path: string, options: ArbitrateOptions = {}): Arbitration {
  assertUsablePath(path);

  const panel = resolvePanel(options.panel);
  const run = traceRemoveDotSegments(path);
  const referenceShape = shapeOf(run.output);

  const readings: NormalizerReading[] = MODELS.map((model) => {
    const shape = shapeOf(model.id === 'rfc3986' ? run.output : model.normalize(path));
    return {
      id: model.id,
      title: model.title,
      role: model.role,
      note: model.note,
      shape,
      agreesWithReference: shape.rendered === referenceShape.rendered,
    };
  });

  const writtenParents = countWrittenParents(path);
  const divergences: Divergence[] = [];
  for (const reading of readings) {
    if (reading.agreesWithReference) continue;
    const inPanel = panel.includes(reading.id);
    const manufactures = reading.shape.parentSegments > writtenParents;
    // An advisory model that merely loses information is your bug to fix and not
    // a property of this path, so it is reported but does not refuse. An advisory
    // model that invents a parent reference is a different thing entirely: the
    // input contained no traversal and one reading of it does, which is an
    // exploit against whatever runs that code regardless of whether the caller
    // told us it was there.
    if (!inPanel && !manufactures) continue;
    const kind = classify(referenceShape, reading.shape, writtenParents);
    divergences.push({
      kind,
      model: reading.id,
      role: reading.role,
      reference: referenceShape.rendered,
      produced: reading.shape.rendered,
      detail: detailFor(kind, referenceShape, reading.shape, writtenParents),
    });
  }

  const hazards = scanHazards(path);
  const distinctOutputs = [
    ...new Set(readings.filter((r) => panel.includes(r.id)).map((r) => r.shape.rendered)),
  ].sort();

  const refusal = decide(path, referenceShape, divergences, hazards, run.absorbedEscapes, panel);

  return {
    input: path,
    reference: run.output,
    panel,
    readings,
    distinctOutputs,
    divergences,
    hazards,
    absorbedEscapes: run.absorbedEscapes,
    verdict: refusal === null ? 'unanimous' : 'refused',
    refusal,
  };
}

/**
 * Pick the refusal reason.
 *
 * Order is by how much the reason tells the reader, not by how it was found. A
 * manufactured traversal is the sharpest thing that can be said about a path, so
 * it wins over the divergence it also happens to cause.
 */
function decide(
  path: string,
  reference: PathShape,
  divergences: readonly Divergence[],
  hazards: readonly Hazard[],
  absorbedEscapes: number,
  panel: readonly NormalizerId[],
): Refusal | null {
  const manufactured = divergences.find((d) => d.kind === 'manufactured-parent');
  if (manufactured !== undefined) {
    const model = modelById(manufactured.model);
    return {
      reason: 'manufactured-traversal',
      message:
        `Refusing the path ${quote(path)} because the ${model?.title ?? manufactured.model} reading ` +
        `turns it into ${quote(manufactured.produced)}, which contains more parent directory references ` +
        `than the path as written, while the RFC 3986 result is ${quote(reference.rendered)}. ` +
        'That means a traversal is being created out of an input that did not ask for one, so anything ' +
        'in your stack running that normalizer will follow the path somewhere the caller never named, ' +
        'and it will do so while returning a string that looks perfectly ordinary in a log. ' +
        'Reject this request rather than cleaning it up, and if the segment was meant literally, rename ' +
        'it or percent encode it so that no reading of the path yields a parent reference.',
    };
  }

  const hazard = hazards[0];
  if (hazard !== undefined) {
    return {
      reason: 'unarbitrable-segment',
      message:
        `Refusing the path ${quote(path)} because segment ${hazard.index} (${quote(hazard.segment)}) ` +
        `cannot be arbitrated: ${hazard.detail}. ` +
        'This module can only compare the readings it models, and this segment has a reading outside ' +
        'that set, so a unanimous verdict here would be a statement about the normalizers rather than ' +
        'about the path. ' +
        'Reject the request, or decode and validate the segment upstream so that what arrives here is ' +
        'already unambiguous.',
    };
  }

  if (absorbedEscapes > 0) {
    return {
      reason: 'absorbed-escape',
      message:
        `Refusing the path ${quote(path)} because remove_dot_segments applied ${absorbedEscapes} parent ` +
        'directory reference(s) with nothing left in the output buffer to remove, so the RFC result ' +
        `${quote(reference.rendered)} silently reports the base itself as the answer. ` +
        'The climb above the base leaves no trace in that string, which is exactly how a traversal ' +
        'attempt reaches production looking like an ordinary request for a file that happens to exist. ' +
        'Treat the input as an escape attempt and reject it, or resolve the reference against an ' +
        'explicit base first so that the climb has somewhere real to go.',
    };
  }

  if (divergences.length > 0) {
    const listed = divergences
      .map((d) => `${d.model} returns ${quote(d.produced)} because ${d.detail}`)
      .join('; ');
    return {
      reason: 'panel-divergence',
      message:
        `Refusing the path ${quote(path)} because the normalizers in the panel do not agree on what it ` +
        `means. The RFC 3986 result is ${quote(reference.rendered)}, and ${listed}. ` +
        'The meaning of this path therefore depends on which module happens to run first, so any single ' +
        'string returned here would be correct in one half of your stack and wrong in the other, ' +
        'including in the half that decides whether the caller is allowed to read the file. ' +
        'Reject the input, or settle on one normalizer, apply it everywhere including the authorization ' +
        `check, and re-run this call with panel set to that one identifier (currently ${panel.join(', ')}).`,
    };
  }

  return null;
}

function quote(value: string): string {
  return JSON.stringify(value);
}

function resolvePanel(requested: readonly NormalizerId[] | undefined): NormalizerId[] {
  if (requested === undefined) return [...DEFAULT_PANEL];
  const unknown = requested.filter((id) => modelById(id) === undefined);
  const firstUnknown = unknown[0];
  if (firstUnknown !== undefined) {
    throw new RangeError(
      `Unknown normalizer ${quote(String(firstUnknown))} in the panel. ` +
        'The panel names the normalizers that must agree, so a name this module does not model would ' +
        'silently be treated as agreeing with everything and would weaken the check instead of ' +
        `tightening it. Use one of: ${MODELS.map((m) => m.id).join(', ')}.`,
    );
  }
  // The reference is always consulted. A panel that excluded it would be
  // comparing implementations to each other with nothing to be right about.
  return requested.includes('rfc3986') ? [...requested] : ['rfc3986', ...requested];
}

/**
 * The safe entry point: return the RFC 3986 result, or throw.
 *
 * This is the function to call from request handling code. It returns a string
 * only when the grammar and every consulted normalizer agree on what the path
 * means, when nothing in the path is unarbitrable, and when no part of the input
 * tried to climb above its base. Anything else throws, and the error carries the
 * whole arbitration so the log entry can say which normalizer disagreed and how.
 */
export function canonicalize(path: string, options: ArbitrateOptions = {}): string {
  const arbitration = arbitrate(path, options);
  const refusal = arbitration.refusal;
  if (refusal !== null) {
    throw new PathRefusedError(refusal.reason, path, arbitration, refusal.message);
  }
  return arbitration.reference;
}

/** Reasons in the order `decide` considers them, exported for callers that branch on them. */
export const REFUSAL_REASONS: readonly RefusalReason[] = [
  'manufactured-traversal',
  'unarbitrable-segment',
  'absorbed-escape',
  'panel-divergence',
];

/* ------------------------------------------------------------------ *
 * The divergence report.
 *
 * Plain text rather than a formatted table with box drawing characters. The
 * place this ends up is a log line or an incident ticket, and both of those are
 * read through tooling that will not preserve alignment. Every line stands on
 * its own and names the model it is talking about.
 * ------------------------------------------------------------------ */

/**
 * Render an arbitration as text.
 *
 * The readings are printed even when the verdict is unanimous, because the value
 * of the report is largely in showing a reader that the four normalizers really
 * do agree on the path in front of them rather than asking them to take it on
 * faith.
 */
export function explain(arbitration: Arbitration): string {
  const lines: string[] = [];
  lines.push(`path: ${JSON.stringify(arbitration.input)}`);
  lines.push(`verdict: ${arbitration.verdict}`);
  if (arbitration.refusal !== null) {
    lines.push(`reason: ${arbitration.refusal.reason}`);
  }
  lines.push(`rfc 3986 result: ${JSON.stringify(arbitration.reference)}`);
  lines.push(
    `panel: ${arbitration.panel.join(', ')} (${arbitration.distinctOutputs.length} distinct result(s))`,
  );

  lines.push('readings:');
  const width = Math.max(...arbitration.readings.map((reading) => reading.id.length));
  for (const reading of arbitration.readings) {
    const marker = reading.agreesWithReference ? '=' : '!';
    const inPanel = arbitration.panel.includes(reading.id) ? 'panel' : reading.role;
    lines.push(
      `  ${marker} ${reading.id.padEnd(width)}  ${JSON.stringify(reading.shape.rendered)}  [${inPanel}]`,
    );
  }

  if (arbitration.divergences.length > 0) {
    lines.push('divergences:');
    for (const divergence of arbitration.divergences) {
      lines.push(`  ${divergence.kind} in ${divergence.model}: ${divergence.detail}`);
    }
  }

  if (arbitration.hazards.length > 0) {
    lines.push('hazards:');
    for (const hazard of arbitration.hazards) {
      lines.push(
        `  ${hazard.kind} at segment ${hazard.index} ${JSON.stringify(hazard.segment)}: ${hazard.detail}`,
      );
    }
  }

  if (arbitration.absorbedEscapes > 0) {
    lines.push(
      `absorbed escapes: ${arbitration.absorbedEscapes} parent reference(s) applied with nothing to remove`,
    );
  }

  if (arbitration.refusal !== null) {
    lines.push(`refusal: ${arbitration.refusal.message}`);
  }

  return lines.join('\n');
}

/**
 * Render the grammar's own step trace.
 *
 * Useful when someone does not believe the RFC result, which happens more often
 * than it should, because two of the grammar's cases produce output that looks
 * like a bug until you follow the buffers. Printing the case letter next to what
 * it consumed settles the argument without anyone having to reread section 5.2.4
 * from the top.
 */
export function explainGrammar(path: string): string {
  const run: RfcRun = traceRemoveDotSegments(path);
  const lines: string[] = [`input: ${JSON.stringify(path)}`];
  for (const [index, step] of run.steps.entries()) {
    const parts = [
      `${String(index).padStart(2)} case ${step.step}`,
      `consumed ${JSON.stringify(step.consumed)}`,
    ];
    if (step.moved !== '') parts.push(`moved ${JSON.stringify(step.moved)}`);
    if (step.popped !== null) parts.push(`removed ${JSON.stringify(step.popped)}`);
    if (step.underflow) parts.push('removed nothing, the output buffer was already empty');
    parts.push(`output ${JSON.stringify(step.outputAfter)}`);
    lines.push(`  ${parts.join('  ')}`);
  }
  lines.push(`output: ${JSON.stringify(run.output)}`);
  lines.push(`segments removed: ${run.pops}, absorbed escapes: ${run.absorbedEscapes}`);
  return lines.join('\n');
}
