# dot-segment-arbiter

RFC 3986 remove_dot_segments implemented exactly, next to models of the normalizers that actually run in production, with a report on where they disagree. When they disagree, this refuses instead of picking a winner.

```ts
import { canonicalize, arbitrate, explain, PathRefusedError } from 'dot-segment-arbiter';

canonicalize('/assets/img/../css/site.css');   // '/assets/css/site.css'

try {
  canonicalize('/pages/2024/..');
} catch (error) {
  if (error instanceof PathRefusedError) {
    error.reason;                 // 'panel-divergence'
    error.arbitration.reference;  // '/pages/'   the RFC result
    console.error(explain(error.arbitration));
  }
}
```

```
path: "/pages/2024/.."
verdict: refused
reason: panel-divergence
rfc 3986 result: "/pages/"
panel: rfc3986, posix-normalize, win32-normalize, decode-then-posix (2 distinct result(s))
readings:
  = rfc3986            "/pages/"          [panel]
  ! posix-normalize    "/pages"           [panel]
  ! win32-normalize    "/pages"           [panel]
  ! decode-then-posix  "/pages"           [panel]
  ! strip-parent-refs  "/pages/2024/.."   [advisory]
  ! strip-to-fixpoint  "/pages/2024/.."   [advisory]
  ! split-filter-join  "/pages/2024"      [advisory]
divergences:
  trailing-slash in posix-normalize: it drops a trailing slash the RFC result keeps,
  which is the difference between a directory and a file to most origins
```

## Deleting the traversal is what creates the traversal

The sanitizer everyone writes first:

```js
const clean = path.replace(/\.\.\//g, '');
```

Give it `....//`. That string contains no dot segment at all. Under RFC 3986 it is one segment named `....` followed by two empty ones, and it stays exactly as it was written. The regular expression does not see segments, it sees three characters, and the third, fourth and fifth characters of `....//` are `.`, `.` and `/`. It deletes them, and what is left is `../`, a real parent reference, in a string the function has just certified as clean. No error is raised. Nothing in the output looks unusual.

The same thing happens mid path. `/tmp/....//x` becomes `/tmp/../x`.

The fix everyone writes second is to loop until the string stops changing. That closes this hole and opens another one: the loop eats `....` entirely, so `/tmp/....//x` becomes `/tmp/x`, and a request for a directory legitimately named `....` is served from somewhere else without anyone being told.

```ts
import { stripParentRefs, stripToFixpoint, removeDotSegments } from 'dot-segment-arbiter';

stripParentRefs('....//');    // '../'    a traversal that was not in the input
stripToFixpoint('....//');    // ''       a segment that was in the input, gone
removeDotSegments('....//');  // '....//' what the grammar actually says
```

Both sanitizers are modelled in `src/models.ts`, both are exported, and both are tested against those exact outputs, so the failure is visible in this repo rather than described in it.

## The grammar, exactly, including the two places it looks wrong

`src/rfc3986.ts` is section 5.2.4 written the way the document writes it: an input buffer, an output buffer, and five ordered cases labelled A through E. That is not the shortest way to express it, and a segment based rewrite would read better. It is kept because the ordering of the cases is the specification. Case A matches only a leading `../` or `./`. Case C matches only when `..` is a complete segment. Case E moves exactly one segment with its preceding slash. Merge or reorder any of that and you have a different function on some input.

Two of its results look like bugs until you follow the buffers, and both are places where `path.posix.normalize` gives a different answer:

**A trailing parent reference keeps the slash.** Case C replaces the prefix `/..` with `/`, and case E then moves that slash into the output. So `/pages/2024/..` is `/pages/` under the RFC and `/pages` under posix. To most origins those are two different resources: one is a directory listing, the other is a file.

**A relative path can come back rooted.** `a/../b` moves `a` into the output, then case C pops it and leaves the input as `/b`, which case E moves into an empty output buffer. The result is `/b`. Posix says `b`. One of those is resolved against the site root and the other against the current directory.

Neither implementation is wrong. That is the problem this module exists for.

The grammar also never emits a parent reference. Case A discards a leading `../` outright and case D discards a bare `..`, so no input produces an output with a `..` segment in it. That is asserted over the whole corpus in `test/grammar.test.ts`, and it is the property that lets `canonicalize` promise it will never hand back a traversal: the only string it ever returns is an RFC result.

## The panel, and why the answer is a set

`arbitrate` runs seven readings and compares them by meaning rather than by spelling. Every model renders with `/` as the separator, because a win32 normalizer returning `a\b` and a posix one returning `a/b` agree about the path, and reporting that as a divergence would bury the real disagreements under noise from every path on the planet.

Four readings are faithful implementations of some defensible rule, and disagreement between them is a property of the input:

- `rfc3986`, the grammar above
- `posix-normalize`, modelling `path.posix.normalize`
- `win32-normalize`, modelling `path.win32.normalize`, which treats a backslash as a separator
- `decode-then-posix`, modelling a proxy or framework that percent decodes before it normalizes

Three are bugs that ship, modelled so the report can name them: the two strip sanitizers above and the split, filter and join that deletes parent references instead of applying them.

The win32 entry is there because of one line that appears in a great deal of server code:

```js
import path from 'node:path';
```

That resolves to the win32 module on Windows and the posix module everywhere else. `a\..\b` is one opaque segment to posix and a two level climb to win32, so the number of segments in a path, and therefore whether a prefix check passes, depends on where the process happens to be running. A check written on a Windows laptop and deployed to a Linux container is running against a different parser.

The models are reimplementations rather than wrappers around `node:path`. Wrapping would pin the report to the installed Node version, drag in drive letter and UNC handling that has nothing to do with URL paths, and make the win32 reading unavailable anywhere but Node. `test/models.test.ts` pins each model against the real `node:path` function across the corpus instead, so the decision stays honest without the coupling.

## Four ways to be refused

`canonicalize` returns a string only when there is exactly one meaning. Otherwise it throws `PathRefusedError` with one of four reasons, chosen by which one says the most about the path rather than by which was found first.

**manufactured-traversal.** Some reading produces more parent references than the caller wrote. This is the `....//` case, and it also catches `%2e%2e/a`, where the decoding reading produces `../a` from a path that contains no dot segment. This one refuses whether or not the offending model is in the panel. A broken sanitizer that loses information is a bug in your code. One that invents a traversal out of an input that had none is an exploit against whoever runs it, and the caller does not have to have declared it for that to be true.

**unarbitrable-segment.** The segment has a reading outside the modelled set, so a unanimous verdict would be a statement about the normalizers rather than about the path. A backslash, a percent encoded dot or separator, a run of three or more dots, a segment of only dots and spaces (Windows trims trailing dots and spaces from a component, so `.. ` reaches the filesystem as `..`), or a parent reference followed by punctuation such as `..;`. A name that merely starts with two dots, like `..bashrc`, is a file and passes.

**absorbed-escape.** The grammar applied a parent reference with nothing left in the output buffer to remove. `/uploads/../../etc/passwd` returns `/etc/passwd`, and so does a request that simply asked for `/etc/passwd`. The climb above the base leaves no trace at all in the returned string, which is exactly how a traversal attempt reaches production looking like an ordinary request for a file that happens to exist. The step trace counts these, `explainGrammar` prints them, and `canonicalize` refuses them.

**panel-divergence.** The consulted normalizers do not agree. `/pages/2024/..`, `a/../b`, `/a//b`. The meaning of the path depends on which module runs first, so any single string returned here would be correct in one half of a stack and wrong in the other, including the half that decides whether the caller may read the file.

The panel is configurable, and narrowing it is the honest escape hatch. If nothing in your stack normalizes except the RFC resolver, there is no second opinion to disagree with:

```ts
canonicalize('/pages/2024/..', { panel: ['rfc3986'] });  // '/pages/'
```

It widens too. If you know a hand rolled sanitizer is in the request path, name it and find out what it does to your traffic:

```ts
canonicalize('/a/../b');                                            // '/b'
canonicalize('/a/../b', { panel: ['rfc3986', 'split-filter-join'] }); // throws
```

## Known limitations

**This normalizes, it does not confine.** A unanimous verdict means every consulted reading agrees on what the path says. It does not mean the path stays inside a base directory. Checking containment is a separate step, and doing it by string prefix on the result is its own well known mistake.

**The path component only.** No scheme, authority, query or fragment, and no implementation of section 5.3 reference resolution or of `merge`. If you need to resolve a relative reference against a base, `removeDotSegments` is the piece of that algorithm this package provides.

**The win32 model covers paths that are neither UNC nor drive rooted.** `//host/share/..` and `C:\x\..` go through a different code path in the real `path.win32.normalize`, and the model does not reproduce it. Those inputs are excluded from the equivalence test rather than quietly passing it.

**Percent decoding is modelled once, and only for the escapes that change segment structure.** `%2e`, `%2f` and `%5c`. A consumer that decodes twice sees `%252e` as a dot and this module does not, though the encoded dot hazard fires on the second pass rather than the first.

**Unicode is not folded.** A full width dot (U+FF0E), a one dot leader, and similar lookalikes are ordinary characters here. A consumer that applies a compatibility normalization before it splits the path has a reading this module does not model.

**Windows short names, symlinks, case insensitive filesystems and alternate data streams are all outside the model.** `PROGRA~1`, a symlinked directory, and `file.txt::$DATA` are ordinary segments to every reading here.

**The refusal is deliberately broad, and it will reject paths you may consider fine.** A filename containing a backslash, an encoded slash, or three dots is refused even though nothing is attacking you. So is `/../a`, which every modelled normalizer turns into `/a` without complaint, and which a browser will send you after a relative link on a page one level too shallow. If your namespace legitimately contains those shapes, this is the wrong tool: use `removeDotSegments` directly and accept that you own the ambiguity.

**Refusals are computed, not cached.** Every call runs all seven models. That is a handful of string passes over a short string, which is fine at request rates, but it is not free and it is not memoized.

## Test

```bash
npm install
npm test   # 105 tests: the grammar against the RFC's own examples, the models against
           # node:path, manufactured traversal, absorbed escapes, unarbitrable segments
```

## License

MIT
