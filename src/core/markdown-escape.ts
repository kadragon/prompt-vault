// Escapes Markdown-significant characters in *raw source text* so that literal
// text survives export as literal text instead of turning into Markdown
// structure (a heading, a list item, a link reference, emphasis). Applied ONLY
// to text-node / title content — never to the delimiters the serializers
// themselves emit (`**`, `[](…)`, `#`, `- `, `1.`) and never to code bodies,
// which carry their own fencing. Pure and deterministic (no Date/randomness),
// consistent with the DOM→Markdown and export determinism contracts.
//
// Scope:
//   - inline anywhere: backslash (escaped FIRST so the backslashes added below
//     are not themselves re-doubled), backtick, `[`, `]`, and `|` (a GFM table
//     cell delimiter — escaping it here, at the text-node source where backslash
//     is already escaped first, keeps table cells intact without a second,
//     backslash-unaware escaping pass downstream)
//   - emphasis/strikethrough runs `*`, `_`, `~` — escaped per CommonMark
//     *flanking* rules so real formatting is preserved while `snake_case` (an
//     intraword `_`) and non-flanking delimiters are left alone. `*`/`~` runs
//     escape when left- OR right-flanking; `_` uses the stricter intraword rule.
//     Trade-off (flanking-only, no delimiter pairing): a lone `*` in a glob
//     (`*.txt`) is escaped to `\*.txt` — renders identically, just an extra
//     backslash in source.
//   - leading (only when the text starts a line — `atLineStart`): `#`, `>`, `-`,
//     `*`, `+` (all three CommonMark bullet markers), and an ordered-list marker
//     `\d+.` / `\d+)` that is actually followed by whitespace or end-of-run (so a
//     decimal like `1.23` is left alone)
//   - the `<` of a literal `<!`, which opens a comment or declaration: a reader would hide the
//     text up to the next `>`, and an EMPHASIS_GUARD later in the paragraph supplies one
//
// `atLineStart` matters because inline serialization escapes each text node
// independently: a run after an inline element (`**bold** - x`) is NOT at a line
// start, so its leading `-` must not be treated as a bullet. Callers pass true
// only for text that genuinely begins a line/heading.

/**
 * An empty HTML comment the serializer puts between an emphasis delimiter and a letter.
 * CommonMark cannot close `**“단어”**` before `를` (nor open one after a letter), because
 * the delimiter then sits between punctuation and a letter. The comment's `<` and `>` are
 * punctuation to the parser and nothing to the reader, so the emphasis renders and the
 * visible text stays the page's own.
 */
export const EMPHASIS_GUARD = '<!-- -->';

/** Whether a `*` run at the junction of two emitted pieces needs an EMPHASIS_GUARD there. */
export function needsEmphasisGuard(before: string, after: string): boolean {
  let end = before.length;
  while (before[end - 1] === '*') end--;
  let slashes = 0;
  while (before[end - 1 - slashes] === '\\') slashes++;
  // An escaped star is page text, not the start of the delimiter run behind it.
  if (end < before.length && slashes % 2 === 1) end++;
  const start = /^\**/.exec(after)![0].length;
  // Two code units hold one whole code point: half an emoji classifies as nothing.
  const left = [...before.slice(Math.max(0, end - 2), end)].at(-1) ?? ' ';
  const right = [...after.slice(start, start + 2)][0] ?? ' ';
  const closing = before.length - end;
  const opening = start;
  // Two touching runs (`**a****b**`) read as one, which a parser need not split where they met.
  // It does for a single and a double one with nothing nested in the second (`**a***b*`).
  if (closing > 0 && opening > 0 && !(closing + opening === 3 && /^\*+[^*]*\*+$/.test(after))) return true;
  return (closing > 0 && isEdge(left) && !isBoundary(right)) || (opening > 0 && isEdge(right) && !isBoundary(left));
}

// CommonMark 0.31 counts symbols (`✅`, `₩`) as punctuation and earlier versions do not. Take
// the stricter reading on each side, so the emphasis renders under both.
function isEdge(ch: string): boolean {
  return isPunctuation(ch) || /\p{S}/u.test(ch);
}

function isBoundary(ch: string): boolean {
  return isWhitespace(ch) || isPunctuation(ch);
}

// Escapes and code are consumed whole, so the page's own `<!-- -->` stays: it is behind a
// backslash, inside code, or, in a file name an adapter wrote as it is, not beside a `*` run as
// every guard is. A fenced block starts a line and may hold blank lines. An inline span may not
// hold one, so a stray backtick run in such a name reaches no further than its own paragraph.
const TOKEN_SCAN =
  /\\[\s\S]|(?=`{3})(?<=^[ \t>]*(?:(?:[-*+]|\d+[.)])[ \t]+)*)(`{3,})[^`\n]*(?:\n[\s\S]*?)??\n[ \t>]*\1(?!`)|(`+)(?!`)(?:(?!\n\s*\n)[\s\S])*?(?<!`)\2(?!`)|`+|(?<=\*)<!-- -->|<!-- -->(?=\*)|\*+/gm;

/**
 * Every `*` run a parser reads as a delimiter: not an escaped `*`, and not one inside code.
 * `twoWay` marks a run that may both open and close: no space beside it, and not punctuation on
 * one side only. A symbol counts as either, since CommonMark versions disagree on it.
 */
export function delimiterRuns(markdown: string): Array<{ twoWay: boolean }> {
  return [...markdown.matchAll(TOKEN_SCAN)]
    .filter(([token]) => token[0] === '*')
    .map(({ 0: run, index }) => {
      const end = index + run.length;
      const left = [...markdown.slice(Math.max(0, index - 2), index)].at(-1) ?? ' ';
      const right = [...markdown.slice(end, end + 2)][0] ?? ' ';
      const oneSided = (isPunctuation(left) && !isEdge(right)) || (isPunctuation(right) && !isEdge(left));
      return { twoWay: !isWhitespace(left) && !isWhitespace(right) && !oneSided };
    });
}

/**
 * `markdown` without its emphasis guards, for a reader that is no CommonMark parser, and where in
 * that text each one stood. The same characters written by the page itself stay — see TOKEN_SCAN.
 */
export function splitEmphasisGuards(markdown: string): { text: string; guards: number[] } {
  let text = '';
  let from = 0;
  const guards: number[] = [];
  for (const { 0: token, index } of markdown.matchAll(TOKEN_SCAN)) {
    if (token !== EMPHASIS_GUARD) continue;
    text += markdown.slice(from, index);
    from = index + token.length;
    guards.push(text.length);
  }
  return { text: text + markdown.slice(from), guards };
}

/**
 * Backslash-escape Markdown-significant characters in plain source text.
 *
 * `prevChar`/`nextChar` supply the visible flow character immediately before/after
 * this text in the final output, so a delimiter at a text-node edge is classified
 * against its real neighbor across an inline-element boundary (e.g. the two `_` in
 * `_<span>literal</span>_`) instead of a start/end-of-string whitespace sentinel.
 * Both default to `' '` (a whitespace neighbor) — the standalone/edge behavior.
 */
export function escapeMarkdownText(
  text: string,
  atLineStart = false,
  prevChar = ' ',
  nextChar = ' ',
): string {
  let out = escapeInline(text, prevChar, nextChar, atLineStart);
  if (atLineStart) {
    // Block markers only matter at the very start of a line (optional leading
    // whitespace tolerated). A leading `*` that was already escaped by the inline
    // pass now begins with `\`, so these regexes cannot double-escape it.
    // Three or more tildes can open a fence even without adjacent text.
    out = out.replace(/^(\s*)([#>\-*+]|~{3})/, '$1\\$2');
    // Three or more underscores alone form a thematic break, even with gaps.
    if (/^[ \t]*(?:_[ \t]*){3,}$/.test(out)) out = out.replace('_', '\\_');
    // Ordered-list marker: digits + `.`/`)` only form a list when followed by a
    // space or end-of-run — otherwise it is a decimal (`1.23`), not a marker.
    out = out.replace(/^(\s*)(\d+)([.)])(?=\s|$)/, '$1$2\\$3');
  }
  return out;
}

/**
 * Escape a block of *plain page text* — text an adapter read straight off the page
 * with `textContent`, never markup it serialized — so it survives export as the
 * literal text the reader saw. `Message.content` is documented as Markdown, so an
 * unescaped `**literal**` or `- item` from a pre-wrap block would otherwise be
 * re-read as formatting by every exporter downstream.
 *
 * Every non-blank line is escaped as a line start, because each one genuinely begins
 * a line in the emitted document — unlike inline serialization, where only the first
 * text node of a run is. Blank lines pass through untouched so paragraph breaks
 * survive.
 */
export function escapeMarkdownBlock(text: string): string {
  return text
    .split('\n')
    .map((line) => (line.trim() ? escapeBlockLine(line) : line))
    .join('\n');
}

// Two block constructs only a whole line can form, so `escapeMarkdownText` — which
// escapes leading markers but sees each text node, not each line — does not cover
// them. They become reachable the moment literal page text is routed through here.
const SETEXT_UNDERLINE = /^[ \t]*(=+|-+)[ \t]*$/;
const INDENTED_CODE = /^(?: {4}| {0,3}\t)/;

function escapeBlockLine(line: string): string {
  // A line of only `=` under a line of text is a setext H1, and one of only `-` a
  // setext H2. The `-` form already comes back escaped as a bullet marker; `=` has no
  // inline meaning at all, so escaping the first character is what makes the run
  // literal.
  const escaped = SETEXT_UNDERLINE.test(line) && line.trimStart().startsWith('=')
    ? line.replace('=', '\\=')
    : escapeMarkdownText(line, true);
  // Four leading columns open an indented code block, which would swallow the line's
  // own escaping and print it as code. A tab advances to the next multiple of four, so
  // up to three spaces followed by one reaches the same column as four spaces do. The
  // indent is presentation the page already rendered, so a non-breaking space keeps
  // the visual offset without the block.
  return INDENTED_CODE.test(escaped) ? escaped.replace(INDENTED_CODE, '\u00a0   ') : escaped;
}

// A literal tag can start a raw HTML block that consumes every following turn.
// Match the tag name boundary so angle autolinks (<https:...>, <a@...>) stay intact.
const HTML_TAG_START = /^<\/?[a-z][a-z0-9-]*(?=\s|\/?>|$)/i;

// GFM absorbs the added backslash into a bare URL (as %5C) and still reads
// the tag. Keep the original spelling there. A scheme alone has no host to link.
function followsBareUrl(text: string, at: number): boolean {
  let start = at;
  while (start > 0 && !/[\s<>]/.test(text[start - 1])) start--;
  return /\b(?:(?:https?|ftp):\/\/.|www\.)/i.test(text.slice(start, at));
}

// A Markdown reader decodes these in prose. Escape the shape of a reference
// rather than maintaining a second copy of the HTML named character table.
const CHARACTER_REFERENCE = /^&(?:[a-z][a-z0-9]{1,31}|#[0-9]{1,7}|#x[0-9a-f]{1,6});/i;

// Single left-to-right scan over the ORIGINAL text so the backslashes we add
// never perturb the neighbor lookups used for flanking classification. Escapes
// `\`, `` ` ``, `[`, `]`, `|`, HTML openers and flanking `*`/`_`/`~` runs.
// Backslash is handled by the same branch, so it is always escaped as it is
// read — no separate char is ever escaped ahead of its own backslash.
function escapeInline(text: string, prevChar: string, nextChar: string, atLineStart: boolean): string {
  // GFM links URLs even after underscores and digits. A backslash inside
  // the query becomes %5C. Walk the URLs once for adjacent references.
  const urls = /(?<![a-z])(?:(?:https?|ftp):\/\/|www\.)[^\s<>]*|(?<=<)[a-z][a-z0-9+.-]{1,31}:[^\s<>]*(?=>)/gi;
  let url = text.includes('&') ? urls.exec(text) : null;
  // A text node can start halfway through a URL. With only one preceding
  // character available, keep the adjoining token as written until a gap.
  const continuation = atLineStart || /\s/.test(prevChar) ? 0 : /^\S*/.exec(text)![0].length;
  function inUrl(at: number): boolean {
    while (url && url.index + url[0].length <= at) url = urls.exec(text);
    return url !== null && url.index < at;
  }

  let out = '';
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (
      ch === '\\' ||
      ch === '`' ||
      ch === '[' ||
      ch === ']' ||
      ch === '|' ||
      (ch === '&' && i >= continuation && CHARACTER_REFERENCE.test(text.slice(i)) && !inUrl(i)) ||
      (ch === '<' && ((text[i + 1] ?? nextChar) === '!' ||
        (((text[i + 1] ?? nextChar) === '?' || HTML_TAG_START.test(text.slice(i))) && !followsBareUrl(text, i))))
    ) {
      out += `\\${ch}`;
      i++;
      continue;
    }
    if (ch === '*' || ch === '_' || ch === '~') {
      // Consume the whole run of this delimiter and classify it as a unit.
      let j = i + 1;
      while (j < text.length && text[j] === ch) j++;
      const before = i > 0 ? text[i - 1] : prevChar;
      const after = j < text.length ? text[j] : nextChar;
      const piece = shouldEscapeDelimiter(ch, before, after) ? `\\${ch}` : ch;
      out += piece.repeat(j - i);
      i = j;
      continue;
    }
    out += ch;
    i++;
  }
  return out;
}

// Decide whether a `*`/`_`/`~` delimiter run is emphasis-capable in its context
// (CommonMark 6.2). Start/end of string are passed in as a space, so they read
// as whitespace neighbors.
function shouldEscapeDelimiter(ch: string, before: string, after: string): boolean {
  const leftFlanking =
    !isWhitespace(after) &&
    (!isPunctuation(after) || isWhitespace(before) || isPunctuation(before));
  const rightFlanking =
    !isWhitespace(before) &&
    (!isPunctuation(before) || isWhitespace(after) || isPunctuation(after));
  if (ch === '_') {
    // An intraword `_` (both neighbors word chars → flanking both sides without a
    // punctuation neighbor) can neither open nor close, so `snake_case` is safe.
    const canOpen = leftFlanking && (!rightFlanking || isPunctuation(before));
    const canClose = rightFlanking && (!leftFlanking || isPunctuation(after));
    return canOpen || canClose;
  }
  return leftFlanking || rightFlanking;
}

function isWhitespace(ch: string): boolean {
  return /\s/.test(ch);
}

// CommonMark punctuation: ASCII punctuation OR any Unicode punctuation (P*).
// The Unicode arm matters for CJK text — e.g. full-width parens `（ ）` around
// `_literal_` must count as punctuation so the underscores read as flanking and
// get escaped, instead of round-tripping into emphasis after export.
function isPunctuation(ch: string): boolean {
  const c = ch.charCodeAt(0);
  if (
    (c >= 0x21 && c <= 0x2f) || // ! " # $ % & ' ( ) * + , - . /
    (c >= 0x3a && c <= 0x40) || // : ; < = > ? @
    (c >= 0x5b && c <= 0x60) || // [ \ ] ^ _ `
    (c >= 0x7b && c <= 0x7e) //    { | } ~
  ) {
    return true;
  }
  return /\p{P}/u.test(ch);
}
