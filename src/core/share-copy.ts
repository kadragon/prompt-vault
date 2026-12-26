// Share copy: turns a Conversation into a separate copy meant for handing to someone
// else, with detected emails/phone numbers and user-supplied terms masked
// (docs/design/share-copy-export.md). Pure, DOM-free and provider-agnostic — it maps
// a Conversation to a Conversation, so it sits beside the model, not in src/export/.
// Detection is best-effort; the caller's review step owns completeness, so nothing
// here may claim the result is anonymized.

import type { Conversation, Message } from './conversation';
import { EMPHASIS_GUARD, needsEmphasisGuard, splitEmphasisGuards } from './markdown-escape';

export type ShareCandidateKind = 'email' | 'phone';

/** A detected value in one message's `content` without its emphasis guards, as a half-open `[start, end)` span. */
export interface ShareCandidate {
  kind: ShareCandidateKind;
  text: string;
  messageIndex: number;
  start: number;
  end: number;
}

/** Identifies a candidate the user unchecked. */
export type ShareCandidateRef = Pick<ShareCandidate, 'messageIndex' | 'start' | 'end'>;

export interface ShareCopyOptions {
  /** Candidates to leave as-is (false positives the user unchecked). */
  excluded: readonly ShareCandidateRef[];
  /** Literal terms to mask, matched case-insensitively. Blank terms are ignored. */
  manualTerms: readonly string[];
  /** Replaces the original title wholesale; passed in because core cannot call chrome.i18n. */
  neutralTitle: string;
}

const TOKEN: Record<ShareCandidateKind | 'term', string> = {
  email: '[EMAIL]',
  phone: '[PHONE]',
  term: '[REDACTED]',
};

// The common `local@domain.tld` shape. Domain labels are dot-separated so a
// sentence-ending period is never swallowed into the match. The local part has to
// read two spellings of the same address, because content is adapter Markdown:
//   - prose is escaped by escapeMarkdownText (src/core/markdown-escape.ts), so
//     `john_@x.io` arrives as `john\_@x.io` — the local part takes those backslash
//     escapes, or `john` would be left unmasked in front of the token;
//   - code keeps its text raw, so `x*y@x.io` arrives as-is — the local part takes a
//     raw run of `* ~ | ' \`` too, but only between local-part characters, so the
//     delimiters around `**a@x.io**`, `~~a@x.io~~` or inline code stay outside the
//     match and still render. Any other backslash before a local-part character
//     (`a\qb@x.io`, raw text) is taken too; one before `[` is not, so the escaped
//     brackets of `\[a@x.io\]` stay balanced.
// A match never starts right after an odd run of backslashes: that backslash is the second
// half of an escaped `\\` pair (`C:\\Users\\kim@x.io`), and taking it would drop a
// backslash from the rendered text.
// Local-part characters include Latin-1 and Latin Extended letters (`Renée@x.io`), but
// not Hangul or CJK: those touch the address without a space (`메일은a@x.io`), and
// swallowing them would mask the surrounding sentence.
// The leading lookahead only lets a match start where an `@` follows within 128
// non-space characters (an RFC local part is at most 64; escapes can double it). Without
// it a long `@`-less run — a base64 blob, minified code, `a*a*a*…` — was rescanned from
// every offset to its end: quadratic, seconds per call on a 40k-char token, and the
// review modal recomputes on every change. A left-boundary lookbehind was tried first
// and dropped: it missed the second of two touching addresses (`a@x.com.b@y.com`) and
// left runs broken by `* ' \` quadratic.
// Keep accents attached to Latin letters without normalizing the message:
// review choices and masking both index the original UTF-16 string.
const LATIN_LETTERS = String.raw`A-Za-z\u00C0-\u00D6\u00D8-\u00F6\u00F8-\u024F`;
const COMBINING_MARKS = '[\\u0300-\\u036F]';
const LOCAL_ATOM = String.raw`(?:\\?[${LATIN_LETTERS}]${COMBINING_MARKS}*|\\?[0-9._%+\-]|\\[*~|'\`])+`;
const EMAIL = new RegExp(
  String.raw`(?=[^\s@]{1,128}@)(?<!(?:^|[^\\])(?:\\\\)*\\)${LOCAL_ATOM}(?:[*~|'\`]+${LOCAL_ATOM})*@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}`,
  'g',
);

// One alternation so an international number is never reported twice (once whole,
// once as its domestic tail). A separator or a leading `+` is always required: bare
// digit runs collide with dates, ids and amounts. The digit guards on both ends stop
// a match from being carved out of a longer run or a decimal's fraction digits. A
// comma is deliberately not guarded: CSV rows (`1,010-1234-5678`) put a digit there.
//   - `+`-country-code international: `+82 10-1234-5678`, `+1 415 555 2671`, `+442071838750`
//   - Korean mobile/landline: `010-1234-5678`, `02.123.4567`, `010 1234 5678`,
//     `010-12345678`, and a parenthesized area code `(02) 123-4567`
//   - North-American `(415) 555-0123`, `415-555-0123`: the area code starts 2–9, as
//     NANP area codes do, which keeps `123-456-7890`-shaped ids out
//   - Chinese mobile `138 0013 8000`, `138-0013-8000`: 3-4-4 after a `1[3-9]` prefix
const INTERNATIONAL_PHONE = String.raw`\+\d{1,3}[-. ]?\d{1,4}(?:[-. ]?\d{3,4}){1,3}`;
const DOMESTIC_PHONE = [
  String.raw`0[1-9]\d?[-. ]\d{3,4}[-. ]?\d{4}`,
  String.raw`\(0[1-9]\d?\) ?\d{3,4}[-. ]\d{4}`,
  String.raw`\([2-9]\d{2}\) ?\d{3}[-. ]\d{4}`,
  String.raw`[2-9]\d{2}[-. ]\d{3}[-. ]\d{4}`,
  String.raw`1[3-9]\d[- ]\d{4}[- ]\d{4}`,
].join('|');

// Prefer ending before a complete domestic number. Otherwise the international
// pattern can consume its area code, leaving the rest unmasked on the next scan.
// Require at least seven digits before the space. With at least nine domestic
// digits, the pair cannot be a single international number of up to 15 digits.
const PHONE = new RegExp(
  String.raw`(?<![\d+]|\d\.)(?:` +
    String.raw`${INTERNATIONAL_PHONE}(?<=(?:\d[-. ]?){6}\d)(?= (?:${DOMESTIC_PHONE})(?!\d))|` +
    String.raw`${INTERNATIONAL_PHONE}|${DOMESTIC_PHONE})(?!\d)`,
  'g',
);

const DETECTORS: ReadonlyArray<[ShareCandidateKind, RegExp]> = [
  ['email', EMAIL],
  ['phone', PHONE],
];

/**
 * Detect emails and phone numbers in every message's `content`, code blocks
 * included. The title is not scanned — the share copy replaces it wholesale.
 * Ordered by message, then by offset. Candidates of different kinds may overlap;
 * `createShareCopy` resolves that.
 */
export function findShareCandidates(conversation: Conversation): ShareCandidate[] {
  const candidates: ShareCandidate[] = [];
  conversation.messages.forEach((message, messageIndex) => {
    const { text: content } = splitEmphasisGuards(message.content);
    for (const [kind, pattern] of DETECTORS) {
      for (const match of content.matchAll(pattern)) {
        const start = match.index;
        candidates.push({ kind, text: match[0], messageIndex, start, end: start + match[0].length });
      }
    }
  });
  return candidates.sort((a, b) => a.messageIndex - b.messageIndex || a.start - b.start);
}

export interface ShareGroup extends Pick<ShareCandidate, 'kind' | 'text'> {
  count: number;
}

/** Keep the checklist and every preview on the same extracted message snapshot. */
export function prepareShareReview(conversation: Conversation, neutralTitle: string) {
  const snapshot = {
    ...conversation,
    messages: conversation.messages.map(({ role, content }) => ({ role, content })),
  };
  const groups = new Map<string, ShareGroup>();
  const matches = findShareCandidates(snapshot).map((candidate) => {
    const { kind, text } = candidate;
    const key = `${kind}\u0000${text}`;
    let group = groups.get(key);
    if (!group) {
      group = { kind, text, count: 0 };
      groups.set(key, group);
    }
    group.count++;
    return { ...candidate, group };
  });

  return {
    groups: [...groups.values()],
    /** Exclude rows from this review by identity, leaving manual terms independent. */
    preview(excluded: ReadonlySet<ShareGroup>, manualTerms: readonly string[]) {
      const kept = matches.filter(({ group }) => !excluded.has(group));
      return maskCandidates(snapshot, kept, manualTerms, neutralTitle);
    },
  };
}

/**
 * Build the share copy: a new Conversation with kept candidates and manual terms
 * replaced by their tokens, the neutral title, no source url, no timestamp and no
 * message ids. The input is never mutated.
 */
export function createShareCopy(conversation: Conversation, options: ShareCopyOptions): Conversation {
  return createShareCopyWithCount(conversation, options).copy;
}

/**
 * `createShareCopy`, plus how many tokens it inserted — one per masked span after
 * overlaps merge — so the review UI can summarize the copy without re-parsing it
 * (the original text may itself contain a literal `[EMAIL]`).
 */
export function createShareCopyWithCount(
  conversation: Conversation,
  options: ShareCopyOptions,
): { copy: Conversation; masked: number } {
  const excluded = new Set(options.excluded.map(refKey));
  const kept = findShareCandidates(conversation).filter((c) => !excluded.has(refKey(c)));
  return maskCandidates(conversation, kept, options.manualTerms, options.neutralTitle);
}

function maskCandidates(
  conversation: Conversation,
  kept: ShareCandidate[],
  manualTerms: readonly string[],
  neutralTitle: string,
): { copy: Conversation; masked: number } {
  const termPatterns = manualTermPatterns(manualTerms);
  const spansByMessage = conversation.messages.map((): Span[] => []);
  for (const { messageIndex, start, end, kind } of kept) {
    spansByMessage[messageIndex].push({ start, end, token: TOKEN[kind] });
  }

  let masked = 0;
  const messages: Message[] = conversation.messages.map((message, messageIndex) => {
    const spans = spansByMessage[messageIndex];
    const { text: content, guards } = splitEmphasisGuards(message.content);
    for (const pattern of termPatterns) spans.push(...termSpans(content, pattern));
    const replaced = replaceSpans(content, spans, guards);
    masked += replaced.count;
    return { role: message.role, content: replaced.text };
  });

  return { copy: { title: neutralTitle, provider: conversation.provider, url: '', messages }, masked };
}

interface Span {
  start: number;
  end: number;
  token: string;
  /** Emphasis runs a term's word gap swallowed, as [offset, length]: + opener, − closer. */
  gapStars?: ReadonlyArray<readonly [number, number]>;
}

function refKey(ref: ShareCandidateRef): string {
  return `${ref.messageIndex}:${ref.start}:${ref.end}`;
}

// One case-insensitive literal pattern per distinct non-blank term spelling. Kept
// separate, not joined into one alternation: an alternation only reports
// non-overlapping matches, so a term overlapping an earlier match (`Smith & Co` after
// `John Smith`) would never become a span and its tail would survive.
function manualTermPatterns(terms: readonly string[]): RegExp[] {
  const usable = new Set(terms.filter((t) => t.trim() !== '').flatMap(termSpellings));
  return [...usable].map((spelling) => new RegExp(termSource(spelling), 'dgiu'));
}

// The spellings of one term to search for. The text is never normalized — offsets must
// keep pointing into the original — so the term is expanded instead:
//   - NFC and NFD, for text that carries `é` as one code point or as `e` + U+0301;
//   - full upper-casing, which the `iu` flags' simple case folding cannot do:
//     `straße` → `STRASSE` (`ẞ` already folds to `ß` under `u`);
//   - Turkish casing, whose dotted/dotless i never fold to ASCII `i`/`I`, applied to the
//     term as typed and to its upper and lower forms so it is symmetric: `istanbul` →
//     `İSTANBUL`, `ışık` → `IŞIK`, and `KIM` → `KİM` as well as `kim` → `kım`.
function termSpellings(term: string): string[] {
  const cased = [term, term.toUpperCase(), term.toLowerCase()].flatMap((t) => [
    t,
    t.toLocaleUpperCase('tr'),
    t.toLocaleLowerCase('tr'),
  ]);
  return [...new Set(cased.flatMap((t) => [t.normalize('NFC'), t.normalize('NFD')]))];
}

// A term is typed as plain text, but content is adapter Markdown in which
// escapeMarkdownText may have put a backslash before any ASCII punctuation
// (`[Falcon]` arrives as `\[Falcon\]`, `Acme_` as `Acme\_`). Each punctuation
// character therefore also matches with that optional backslash in front.
// A term edge that is a Latin letter or digit only matches at a word boundary, so
// `Lee` masks `Lee.` but not `sleeps`. Hangul and CJK edges stay unbounded: those
// scripts attach particles without a space (`김철수님`, `田中さん`). The end edge looks
// past trailing combining marks, so the NFD spelling `Jose\u0301` is bounded like `José`
// and leaves a decomposed `Joséphine` alone.
// A whitespace run between two words of the term matches any whitespace run in the
// content, with emphasis delimiters and code-span backticks allowed on either side:
// `<em>John</em> Smith` arrives as `*John* Smith`, and a line break or double space between the words is still the same
// name. Whitespace at the term's ends stays literal: a leading gap would have no fixed
// character to anchor on and rescan a long space run from every position in it.
function termSource(term: string): string {
  const chars = [...term];
  const first = chars.findIndex((char) => !WHITESPACE.test(char));
  const last = chars.length - 1 - [...chars].reverse().findIndex((char) => !WHITESPACE.test(char));
  let source = LATIN_WORD_CHAR.test(chars[0] ?? '') ? `(?<!${LATIN_WORD_CLASS})` : '';
  for (const [i, char] of chars.entries()) {
    if (i > first && i < last && WHITESPACE.test(char)) {
      if (!WHITESPACE.test(chars[i - 1])) source += TERM_WORD_GAP;
    } else if (TURKISH_I.has(char)) source += '[iIıİ]';
    else source += ASCII_PUNCTUATION.test(char) ? `\\\\?${escapeRegExp(char)}` : escapeRegExp(char);
  }
  const lastBase = [...chars].reverse().find((char) => !COMBINING_MARK.test(char)) ?? '';
  return LATIN_WORD_CHAR.test(lastBase) ? `${source}(?!${COMBINING_MARKS}*${LATIN_WORD_CLASS})` : source;
}

// Combining Diacritical Marks: what NFD splits off Latin letters (`é` → `e` + U+0301).
const COMBINING_MARK = new RegExp(`^${COMBINING_MARKS}$`);

const ASCII_PUNCTUATION = /^[!-/:-@[-`{-~]$/;
const WHITESPACE = /^\s$/;
// Up to three `*` each side: the adapter emits `*em*`, `**strong**`, and both nested. The
// bounded counts keep a failed match linear in the whitespace run. The two groups capture
// the closers and openers the gap swallowed, for replaceSpans to re-balance; they are the
// pattern's only capturing groups.
// A code span's backticks may sit in the gap too — `` `*김` 철수 `` or ``*김* `철수` `` show
// the reader `김 철수` all the same. A backtick run may come before the `*` run and, only
// when that `*` run is not empty, after it as well: two runs that could meet would let a
// failed match try every split of a long backtick run.
const TERM_GAP_SIDE = '`*(\\*{0,3})(?:(?<=\\*)`+)?';
const TERM_WORD_GAP = `${TERM_GAP_SIDE}\\s+${TERM_GAP_SIDE}`;
// The four i letters match one another per character: whole-term casing alone cannot reach a
// mixed form like `Işık` from `ışık` or `IŞIK`, and a Turkish name is often written that way.
const TURKISH_I = new Set(['i', 'I', 'ı', 'İ']);
// ASCII letters and digits plus Latin-1 Supplement and Latin Extended-A/B letters.
const LATIN_WORD_CLASS = `[${LATIN_LETTERS}0-9]`;
const LATIN_WORD_CHAR = new RegExp(`^${LATIN_WORD_CLASS}$`);

// Every occurrence of one term, overlapping ones included (`아아` twice in `아아아`):
// the scan restarts one code unit past each match start instead of past its end.
function termSpans(content: string, pattern: RegExp): Span[] {
  const spans: Span[] = [];
  pattern.lastIndex = 0;
  for (let match = pattern.exec(content); match; match = pattern.exec(content)) {
    // Only the gap's own `*` are delimiters: a `*` the term spells (`int* p` in code) is text.
    const gapStars: Array<[number, number]> = [];
    for (let g = 1; g < match.length; g += 2) {
      if (match[g]) gapStars.push([match.indices![g]![0], -match[g].length]);
      if (match[g + 1]) gapStars.push([match.indices![g + 1]![0], match[g + 1].length]);
    }
    spans.push({ start: match.index, end: match.index + match[0].length, token: TOKEN.term, gapStars });
    // Step one code point, not one code unit: under the `u` flag a lastIndex inside a
    // surrogate pair snaps back to the pair's start, so `+ 1` on a match that starts with an
    // emoji or `𠮷` would rematch the same spot forever.
    pattern.lastIndex = match.index + (content.codePointAt(match.index)! > 0xffff ? 2 : 1);
  }
  return spans;
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// Single pass over the ORIGINAL text: every span was matched against `content`
// before any replacement, so a term like `email` can never hit an inserted
// `[EMAIL]` and nest tokens. Overlapping spans collapse into one token — the
// earliest start wins, then the longer span — covering the union of the overlap,
// so a later span is never left with an unmasked tail.
// A term's word gap may swallow emphasis delimiters (`*John* Smith` masks `John* Smith`),
// leaving their partners outside the span unpaired: `*[REDACTED] said *hi*` would italicize
// the wrong text. The swallowed delimiters net out over a run of touching tokens — a pair
// inside it, or a closer then an opener, leaves nothing — and the rest is re-emitted,
// openers before the run and closers after it, so `*John* Smith` reads `*[REDACTED]*`.
// Re-emitting is only safe where CommonMark still reads every `*` involved as a delimiter,
// so anything less certain drops them, exactly as before this re-balancing:
//   - outside code, where `*` is text, and only when every unescaped `*` in the span is one
//     the gap swallowed (a term that spells `*` makes the count unknowable);
//   - the re-emitted run must touch whitespace, punctuation or a text edge, or join a `*` run
//     pointing the same way (`**[REDACTED]**`), or cancel an equal run pointing the other way;
//   - a partner run touching the span must still flank once the token's bracket replaces the
//     letter beside it — `x*John* Smith` drops, since `x*[` cannot open.
// Where the re-emit would not flank (`*김* 철수님`, `]*님`), the swallowed run's partner is
// dropped with it instead — only when it is provably that run's CommonMark pair: the span
// swallowed exactly one run and the partner touches the span. An opener-side partner must
// sit between a flanking character and a word one, so it can only open and cannot have
// closed earlier emphasis; a closer-side partner only needs a word character before it,
// since as a closer it reaches the swallowed opener before it could open anything. A partner
// longer than the swallowed run drops too when its rest is exactly the run touching the
// span's other side (`***홍* 길동**님`), which then provably pairs with that rest — both runs
// one-way where they must be, and the rule of 3 checked wherever a run could both open and
// close. Anything else keeps the partner, as before.
// Inside code `*` is text, so nothing pairs; a lone swallowed run whose equal literal twin
// touches the span's other side within the same code span, against its backtick, goes with
// it instead (`` `*김* 철수` ``), since half a literal wrapper is the same stray `*` to a
// reader. A twin anywhere else may be an operator (`` `x = a *b* c` ``) and stays.
// Every rule here reads the text without its emphasis guards. `guards` says where they were, and
// one goes back only between two characters that both stay: beside a token's bracket, which is
// punctuation, a `*` run needs none.
function replaceSpans(content: string, spans: Span[], guards: readonly number[]): { text: string; count: number } {
  const merged: Array<Omit<Span, 'gapStars'> & { stars: Map<number, number> }> = [];
  for (const span of [...spans].sort((a, b) => a.start - b.start || b.end - a.end)) {
    const last = merged.at(-1);
    if (last && span.start < last.end) {
      last.end = Math.max(last.end, span.end);
      // Keyed by offset: overlapping matches of one gap count it once.
      for (const [at, count] of span.gapStars ?? []) last.stars.set(at, count);
    } else merged.push({ start: span.start, end: span.end, token: span.token, stars: new Map(span.gapStars) });
  }
  const code = codeRanges(content);
  let out = '';
  let cursor = 0;
  let guard = 0;
  const kept = (from: number, to: number): string => {
    let text = '';
    let at = from;
    for (; guards[guard] < to; guard++) {
      if (guards[guard] <= from) continue;
      text += content.slice(at, guards[guard]) + EMPHASIS_GUARD;
      at = guards[guard];
    }
    return text + content.slice(at, to);
  };
  for (let i = 0; i < merged.length; ) {
    let j = i;
    while (merged[j + 1]?.start === merged[j].end) j++;
    const run = merged.slice(i, j + 1);
    const limit = merged[j + 1]?.start ?? content.length;
    // A neighbour already replaced, or the next run's token, is unknown here: treat it as a
    // letter, so nothing is re-emitted against it. Both read a whole code point: half an
    // emoji's surrogate pair matches no category and would pass as a letter.
    const charBefore = (at: number): string | undefined =>
      at > cursor || cursor === 0 ? codePointBefore(content, at) : 'a';
    const charAfter = (at: number): string | undefined =>
      at < limit || limit === content.length ? codePointFrom(content, at) : 'a';
    const starsBefore = (at: number): number => {
      let n = 0;
      while (charBefore(at - n) === '*') n++;
      return n;
    };
    const starsAfter = (at: number): number => {
      let n = 0;
      while (charAfter(at + n) === '*') n++;
      return n;
    };
    const backslashesBefore = (at: number): number => {
      let n = 0;
      while (charBefore(at - n) === '\\') n++;
      return n;
    };

    let head = run[0].start;
    let tail = run.at(-1)!.end;
    let openers = 0;
    let closers = 0;

    // A term across a code span's edge (`` `*김` 철수 ``) takes one of its backticks with it,
    // and a lone backtick left behind would open a code span over the rest of the paragraph.
    // Where the span's code part is all the code span held, its other fence goes too, and the
    // emphasis handling below then sees the span's real neighbours; otherwise the code that is
    // left is closed (or reopened) against the token, and no `*` is re-emitted beside that
    // fence. A fence that lies past a neighbouring run is closed or reopened, never swallowed.
    // A fenced block can only be entered at its opening line, whose fence is put back on a
    // line of its own after the token.
    let fenceBefore = '';
    let fenceAfter = '';
    for (const [start, end, fence] of code) {
      if (fence === 0) {
        if (head <= start && start < tail && tail < end) {
          const marker = /^ {0,3}(?:`{3,}|~{3,})/.exec(content.slice(start))![0];
          const lineEnd = content.indexOf('\n', start);
          fenceAfter = `\n${marker}${lineEnd !== -1 && tail > lineEnd ? '\n' : ''}`;
        }
        continue;
      }
      if (start < head && head < end && end <= tail) {
        if (head <= start + fence && start >= cursor) head = start;
        else fenceBefore = '`'.repeat(fence);
      }
      if (start < tail && tail < end && head <= start) {
        if (tail >= end - fence && end <= limit) tail = end;
        else fenceAfter = '`'.repeat(fence);
      }
    }

    const safeBalance = fenceBefore || fenceAfter ? null : swallowedBalance(content, run, code);
    const balance = safeBalance ?? 0;
    // One swallowed run only: then no `*` lies between it and the partner run touching the span.
    const single = run.reduce((n, span) => n + span.stars.size, 0) === 1;
    // The span's own edge characters, never a token: the word character before a closer-side
    // partner also rules out a `\` escaping its first `*`.
    const startsWord = wordChar(codePointFrom(content, head));
    const endsWord = wordChar(codePointBefore(content, tail));
    // An odd `\` run before a run escapes its first `*`: then it is text, not the pair.
    const unescaped = (at: number): boolean => backslashesBefore(at) % 2 === 0;
    // With no touching partner, the swallowed run can only pair with a `*` further off in the
    // same paragraph; where there is none it is unpaired, and re-emitting it would only put a
    // stray `*` back (`a김* 철수😀`), so it is dropped as before. Any `*` at all, escaped or
    // not, keeps the re-emit: this only rules out the case that is certain.
    const paragraphStart = content.lastIndexOf('\n\n', head) + 1;
    const paragraphEnd = content.indexOf('\n\n', tail);
    const starBefore = content.slice(paragraphStart, head).includes('*');
    const starAfter = content.slice(tail, paragraphEnd === -1 ? content.length : paragraphEnd).includes('*');
    // Two swallowed runs, a closer then an opener — one word gap between two emphasised words,
    // `*김* **철수**님` — each pairing with the run touching its side of the span. Keeping both
    // partners only works where the far one can still close after the token's `]`; before a
    // word character it cannot (`*[REDACTED]**님`), so both partners go with the span when each
    // is provably its swallowed run's pair: the near one between a flanking character and the
    // span's first word character (it can only open, and nothing lies between), the far one
    // after the span's last word character, past the rule of 3.
    const swallowedRuns = run.flatMap((span) => [...span.stars.entries()]).sort((a, b) => a[0] - b[0]);
    const closerRun = -(swallowedRuns[0]?.[1] ?? 0);
    const openerRun = swallowedRuns[1]?.[1] ?? 0;
    if (
      safeBalance !== null &&
      swallowedRuns.length === 2 &&
      closerRun > 0 &&
      openerRun > 0 &&
      startsWord &&
      endsWord &&
      starsBefore(head) === closerRun &&
      unescaped(head - closerRun) &&
      flanks(charBefore(head - closerRun)) &&
      starsAfter(tail) === openerRun &&
      !flanks(charAfter(tail + openerRun)) &&
      pairs(openerRun, openerRun, true)
    ) {
      head -= closerRun;
      tail += openerRun;
    } else if (balance > 0) {
      const partner = starsAfter(tail);
      const adjacent = starsBefore(head);
      const partnerFlanks = partner === 0 || flanks(charAfter(tail + partner));
      // The partner closes the swallowed opener, then its rest the adjacent run. Followed by a
      // word character it could also open, which brings in the rule of 3 for both pairings.
      const partnerBoth = !partnerFlanks;
      if (
        partnerFlanks &&
        (partner > 0 || starAfter) &&
        (adjacent === 0 ? flanks(charBefore(head)) : flanks(charBefore(head - adjacent)))
      ) {
        openers = balance;
      } else if (partnerFlanks && adjacent === balance) head -= adjacent;
      else if (
        single &&
        endsWord &&
        partner === balance + adjacent &&
        pairs(balance, partner, partnerBoth) &&
        (adjacent === 0 ||
          (startsWord && flanks(charBefore(head - adjacent)) && unescaped(head - adjacent) && pairs(adjacent, partner, partnerBoth)))
      ) {
        head -= adjacent;
        tail += partner;
      }
    } else if (balance < 0) {
      const partner = starsBefore(head);
      if (partner === 0 || flanks(charBefore(head - partner))) {
        const adjacent = starsAfter(tail);
        if ((partner > 0 || starBefore) && (adjacent === 0 ? flanks(charAfter(tail)) : flanks(charAfter(tail + adjacent)))) {
          closers = -balance;
        }
        // The swallowed closer closes the partner, then the adjacent run its rest. Reached
        // only where the adjacent run does not flank outward, so it could also open.
        else if (
          single &&
          startsWord &&
          partner === -balance + adjacent &&
          unescaped(head - partner) &&
          (adjacent === 0 || (endsWord && pairs(partner, adjacent, true)))
        ) {
          head -= partner;
          tail += adjacent;
        } else if (adjacent === -balance) tail += adjacent;
      }
    } else if (single && inOneRange(code, head, tail)) {
      const swallowed = run.reduce((n, span) => n + [...span.stars.values()].reduce((a, b) => a + b, 0), 0);
      const literalStars = run.reduce((n, span) => n + (content.slice(span.start, span.end).match(/\*/g)?.length ?? 0), 0);
      if (literalStars === Math.abs(swallowed)) {
        // Only a twin against the span's own backtick reads as a wrapper (`` `*김* 철수` ``);
        // anywhere else a `*` in code may be an operator or a pointer, so it stays.
        if (
          swallowed < 0 &&
          starsBefore(head) === -swallowed &&
          content[head + swallowed - 1] === '`' &&
          inOneRange(code, head + swallowed, tail)
        ) {
          head += swallowed;
        } else if (
          swallowed > 0 &&
          starsAfter(tail) === swallowed &&
          content[tail + swallowed] === '`' &&
          inOneRange(code, head, tail + swallowed)
        ) {
          tail += swallowed;
        }
      }
    }

    const token = run.map((span) => span.token).join('');
    // A bracketed mask can turn either end of an intact emphasis pair into
    // punctuation. Separate its delimiters from the surrounding prose.
    const width = starsBefore(head);
    const before = head - width;
    const after = tail + width;
    if (
      width > 0 &&
      width === starsAfter(tail) &&
      swallowedRuns.length === 0 &&
      safeBalance === 0 &&
      unescaped(before) &&
      !inOneRange(code, head, tail) &&
      !guards.some((at) => before <= at && at <= after) &&
      // Serialized destinations contain no whitespace. Stars there are URL data.
      !/\]\(\S*$/.test(content.slice(paragraphStart, before))
    ) {
      const stars = '*'.repeat(width);
      const left = needsEmphasisGuard(charBefore(before) ?? '', stars + token);
      const right = needsEmphasisGuard(token + stars, charAfter(after) ?? '');
      // Between two other spans these can instead be their closer and opener.
      // Keep the original delimiters when both readings are possible.
      const ambiguous = left && right && content.slice(paragraphStart, before).includes('*') &&
        content.slice(after, paragraphEnd === -1 ? content.length : paragraphEnd).includes('*');
      if (!ambiguous && (left || right)) {
        out += kept(cursor, before) + (left ? EMPHASIS_GUARD : '') + stars + token + stars;
        if (right) out += EMPHASIS_GUARD;
        cursor = after;
        i = j + 1;
        continue;
      }
    }
    out += kept(cursor, head) + fenceBefore + '*'.repeat(openers) + token;
    out += '*'.repeat(closers) + fenceAfter;
    cursor = tail;
    i = j + 1;
  }
  return { text: out + kept(cursor, content.length), count: merged.length };
}

// Openers minus closers a run of touching spans swallowed, or null when re-emitting them is
// not safe: a swallowed `*` inside code, or an unescaped `*` in the spans the gap did not
// capture (a code part's literal `*` counts as one, so it keeps the null).
function swallowedBalance(
  content: string,
  run: ReadonlyArray<{ start: number; end: number; stars: ReadonlyMap<number, number> }>,
  code: ReadonlyArray<CodeRange>,
): number | null {
  let balance = 0;
  let captured = 0;
  let unescaped = 0;
  for (const span of run) {
    for (const [at, count] of span.stars) {
      if (code.some(([start, end]) => start < at + Math.abs(count) && at < end)) return null;
    }
    for (const count of span.stars.values()) {
      balance += count;
      captured += Math.abs(count);
    }
    for (const [token] of content.slice(span.start, span.end).matchAll(/\\[\s\S]|\*+/g)) {
      if (token[0] === '*') unescaped += token.length;
    }
  }
  return unescaped === captured ? balance : null;
}

// Whether a `*` run beside a token (`[` or `]`, both punctuation) can still open or close
// when `char` sits on its other side: whitespace, punctuation or a text edge, not a letter.
function flanks(char: string | undefined): boolean {
  return char === undefined || (char !== '*' && /[\s\p{P}\p{S}]/u.test(char));
}

// Neither whitespace, punctuation nor a text edge: a `*` run between this and a flanking
// character can only open (or only close), never both. Takes a whole code point: half a
// surrogate pair (an emoji's) matches no category and would pass as a word character.
function wordChar(char: string | undefined): boolean {
  return char !== undefined && !/[\s\p{P}\p{S}]/u.test(char);
}

// CommonMark's rule of 3: where either run can both open and close, an opener and a closer
// whose run lengths sum to a multiple of 3 do not pair unless both lengths are.
function pairs(opener: number, closer: number, eitherBoth: boolean): boolean {
  return !eitherBoth || (opener + closer) % 3 !== 0 || (opener % 3 === 0 && closer % 3 === 0);
}

// The code point ending at `at` (undefined at the text start). Slices two code units, not the
// whole prefix: this runs several times per masked span.
function codePointBefore(text: string, at: number): string | undefined {
  return [...text.slice(Math.max(0, at - 2), at)].at(-1);
}

// The code point starting at `at` (undefined at the text end).
function codePointFrom(text: string, at: number): string | undefined {
  const cp = text.codePointAt(at);
  return cp === undefined ? undefined : String.fromCodePoint(cp);
}

function inOneRange(ranges: ReadonlyArray<CodeRange>, start: number, end: number): boolean {
  return ranges.some(([from, to]) => from <= start && end <= to);
}

// `[start, end, fence]`: the fence is an inline span's backtick-run length, 0 for a fenced block.
type CodeRange = readonly [number, number, number];

// Fenced blocks and inline code spans, where `*` is text, never emphasis. Approximate on
// purpose: in a range it misses, a span re-balances (or drops a partner) where `*` is text —
// cosmetic, never a leak, since the token still replaces the whole term.
function codeRanges(content: string): CodeRange[] {
  const ranges: CodeRange[] = [];
  for (const match of content.matchAll(/^ {0,3}(`{3,}|~{3,})[^\n]*(?:\n[\s\S]*?\n {0,3}\1[ \t]*(?=\n|$)|[\s\S]*$)/gm)) {
    ranges.push([match.index, match.index + match[0].length, 0]);
  }
  // A backtick escaped by an odd backslash run (`\``) is prose, but the backticks after any
  // run of escapes still open a span, as in `` \``code` `` or `` \`\``code` ``. Inside the span
  // a backslash is literal, so the closer needs no such check.
  for (const match of content.matchAll(/(?<=(?:^|[^\\`])(?:\\[\\`])*)(`+)(?!`)[\s\S]*?(?<!`)\1(?!`)/g)) {
    if (!ranges.some(([start, end]) => start <= match.index && match.index < end)) {
      ranges.push([match.index, match.index + match[0].length, match[1].length]);
    }
  }
  return ranges;
}
