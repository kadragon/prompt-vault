import { describe, it, expect } from 'vitest';
import { Window } from 'happy-dom';
import { conversation } from '../fixtures/conversation';
import { createShareCopy, createShareCopyWithCount, findShareCandidates, prepareShareReview } from '../../src/core/share-copy';
import type { Conversation } from '../../src/core/conversation';
import { toMarkdown } from '../../src/export/markdown';
import { escapeMarkdownText } from '../../src/core/markdown-escape';
import { htmlToMarkdown } from '../../src/core/html-to-markdown';

const NEUTRAL = 'Shared conversation';

function single(content: string): Conversation {
  return conversation({ messages: [{ role: 'user', content }] });
}

function texts(content: string): string[] {
  return findShareCandidates(single(content)).map((c) => c.text);
}

function share(
  content: string,
  options: Partial<Parameters<typeof createShareCopy>[1]> = {},
): string {
  const copy = createShareCopy(single(content), {
    excluded: [],
    manualTerms: [],
    neutralTitle: NEUTRAL,
    ...options,
  });
  return copy.messages[0].content;
}

describe('findShareCandidates', () => {
  it('reports an email with its kind, text, message index and offsets', () => {
    const conv = conversation({
      messages: [
        { role: 'user', content: 'nothing here' },
        { role: 'assistant', content: 'mail jane.doe+x@example.co.kr now' },
      ],
    });
    expect(findShareCandidates(conv)).toEqual([
      { kind: 'email', text: 'jane.doe+x@example.co.kr', messageIndex: 1, start: 5, end: 29 },
    ]);
  });

  it.each(['José@example.com', 'Renée.Dubois@x.io', 'ǜ@x.io'])(
    'keeps the whole decomposed address %s as one selectable match',
    (composed) => {
      const address = composed.normalize('NFD');
      const prefix = '📩 메일은';
      const content = escapeMarkdownText(`${prefix}${address}입니다`);
      const input = single(content);
      expect(findShareCandidates(input)).toEqual([
        { kind: 'email', text: address, messageIndex: 0, start: prefix.length, end: prefix.length + address.length },
      ]);
      const review = prepareShareReview(input, NEUTRAL);
      expect(review.preview(new Set(), []).copy.messages[0].content).toBe(`${prefix}[EMAIL]입니다`);
      expect(review.preview(new Set(review.groups), []).copy.messages[0].content).toBe(content);
    },
  );

  it('does not include a trailing sentence period in an email', () => {
    expect(texts('Write to a@b.com.')).toEqual(['a@b.com']);
  });

  it.each([
    ['010-1234-5678'],
    ['02.123.4567'],
    ['010 1234 5678'],
    ['031-123-4567'],
    ['+82 10-1234-5678'],
    ['+1 415 555 2671'],
    ['+49 151 234 567 8901'],
    ['+1-800-555-0199'],
    ['+442071838750'],
    ['010-12345678'],
    ['(02) 123-4567'],
    ['(031)123-4567'],
    ['(415) 555-0123'],
    ['415-555-0123'],
    ['415.555.0123'],
    ['415 555 0123'],
    ['138 0013 8000'],
    ['138-0013-8000'],
  ])('detects the phone number %s', (phone) => {
    const found = findShareCandidates(single(`call ${phone} today`));
    expect(found).toEqual([
      { kind: 'phone', text: phone, messageIndex: 0, start: 5, end: 5 + phone.length },
    ]);
  });

  it.each([
    ['+82 10-1234-5678', '010-1234-5678'],
    ['+442071838750', '415 555 0123'],
    ['+1234567', '02 123 4567'],
    ['+1 415 555 2671', '138-0013-8000'],
  ])('masks %s and the following %s independently', (international, domestic) => {
    const review = prepareShareReview(single(`${international} ${domestic}`), NEUTRAL);
    expect(review.groups.map((group) => group.text)).toEqual([international, domestic]);
    const [first, second] = review.groups;
    expect(review.preview(new Set(), []).copy.messages[0].content).toBe('[PHONE] [PHONE]');
    expect(review.preview(new Set([first]), []).copy.messages[0].content).toBe(`${international} [PHONE]`);
    expect(review.preview(new Set([second]), []).copy.messages[0].content).toBe(`[PHONE] ${domestic}`);
  });

  it('does not split an international number when the following year completes a domestic pattern', () => {
    expect(texts('+44 207 183 8750 2026-10-27')).toEqual(['+44 207 183 8750 2026']);
  });

  it.each([
    ['a bare mobile digit run', '01012345678'],
    ['an ISO date', '2026-10-27'],
    ['a dotted date', '2026.10.27'],
    ['an order id', 'order 123456789012'],
    ['an amount', '1,234,567 KRW'],
    ['a version', 'v1.13.5'],
    ['an IPv4 address', '192.168.100.200'],
    ['an ISBN', 'ISBN 978-0-12-345678-9'],
    ['an SSN-shaped id', '123-45-6789'],
    ['a 3-3-4 run starting with 1', '123-456-7890'],
    ['a bare Chinese mobile run', '13800138000'],
    ['a 3-3-4 run inside a longer number', '9415-555-01234'],
    ['fraction digits after a decimal point', 'p=0.05 12345678'],
    ['a 00-prefixed id', 'id 00-1234567'],
  ])('leaves %s alone', (_label, content) => {
    expect(texts(content)).toEqual([]);
  });

  it('does not report a phone inside a longer digit run', () => {
    expect(texts('id 9010-1234-56789')).toEqual([]);
  });

  it.each([
    ['john_@corp.com'],
    ['__john__@corp.com'],
    ['kim~lee@corp.com'],
    ['x*y@corp.com'],
    ['a|b@corp.com'],
  ])('takes the whole escaped local part of %s as the adapter emits it', (raw) => {
    // Content is adapter Markdown: run the real escaper rather than hand-writing backslashes.
    const escaped = escapeMarkdownText(raw);
    expect(escaped).not.toBe(raw);
    expect(texts(`mail ${escaped} now`)).toEqual([escaped]);
    expect(share(`mail ${escaped} now`)).toBe('mail [EMAIL] now');
  });

  it('detects phones in CSV rows, where a digit and a comma precede the number', () => {
    expect(share('```csv\nid,phone\n1,010-1234-5678\n2,02-123-4567\n```')).toBe(
      '```csv\nid,phone\n1,[PHONE]\n2,[PHONE]\n```',
    );
  });

  it.each([
    ['x*y@corp.com'],
    ['kim~lee@corp.com'],
    ['a|b@corp.com'],
    ["o'brien@corp.com"],
    ['a**b@corp.com'],
    ['x||y@corp.com'],
  ])('takes the whole raw local part of %s inside a code block, where nothing is escaped', (raw) => {
    expect(share(`\`\`\`\nTO=${raw}\n\`\`\``)).toBe('```\nTO=[EMAIL]\n```');
  });

  it.each([
    ['**a@b.com**', '**[EMAIL]**'],
    ['~~a@b.com~~', '~~[EMAIL]~~'],
    ["'a@b.com'", "'[EMAIL]'"],
    ['|a@b.com|', '|[EMAIL]|'],
  ])('leaves the delimiters around %s outside the match', (content, expected) => {
    expect(share(content)).toBe(expected);
  });

  it.each([
    ['plain local-part characters', 'A'.repeat(200_000)],
    ['an intraword-delimiter run', 'a*'.repeat(100_000)],
    ['an escape run', 'a\\_'.repeat(66_000)],
    ["an apostrophe run", "a'".repeat(100_000)],
    ['a run of emphasis guards', 'a<!-- -->'.repeat(22_000)],
  ])('scans a long @-less run of %s in linear time', (_label, blob) => {
    // An unbounded local part retried at every offset made these quadratic: 40k chars took
    // ~2.6 s per call (200k: ~44 s), and the modal recomputes on every checkbox or term change.
    const started = performance.now();
    expect(texts(`${blob} then a@b.com`)).toEqual(['a@b.com']);
    expect(performance.now() - started).toBeLessThan(1000);
  });

  it.each([
    ['a@x.com.b@y.com', ['a@x.com', '.b@y.com']],
    ['a@x.com-b@y.com', ['a@x.com', '-b@y.com']],
    ['a@x.com,b@y.com', ['a@x.com', 'b@y.com']],
  ])('finds both of two touching addresses in %s', (content, expected) => {
    expect(texts(content)).toEqual(expected);
    expect(share(content)).not.toMatch(/@/);
  });

  it.each([
    ['aéb@x.io'],
    ['é@x.io'],
    ['Renée.Dubois@x.io'],
    ['a`b@x.io'],
    ['a\\qb@x.io'],
  ])('takes the whole local part of %s', (address) => {
    expect(share(`mail ${address} now`)).toBe('mail [EMAIL] now');
  });

  it.each([
    ['`a@b.com`', '`[EMAIL]`'],
    ['\\[a@b.com\\]', '\\[[EMAIL]\\]'],
    ['메일은a@b.com입니다', '메일은[EMAIL]입니다'],
  ])('keeps the delimiters and Hangul around %s outside the match', (content, expected) => {
    expect(share(content)).toBe(expected);
  });

  it.each([
    ['\\\\a@x.io', '\\\\[EMAIL]'],
    ['C:\\\\Users\\\\kim\\_@corp.com', 'C:\\\\Users\\\\[EMAIL]'],
    ['\\qb@x.io', '[EMAIL]'],
  ])('never starts a match on the second backslash of an escaped pair in %s', (content, expected) => {
    expect(share(content)).toBe(expected);
  });

  it('scans code blocks too', () => {
    expect(texts('```\nADMIN=ops@corp.test\n```')).toEqual(['ops@corp.test']);
  });

  it('does not scan the title', () => {
    const conv = conversation({ title: 'ping a@b.com', messages: [{ role: 'user', content: 'x' }] });
    expect(findShareCandidates(conv)).toEqual([]);
  });

  it('orders candidates by message, then by offset', () => {
    const conv = conversation({
      messages: [
        { role: 'user', content: '010-1111-2222 then a@b.com' },
        { role: 'assistant', content: 'c@d.com' },
      ],
    });
    expect(findShareCandidates(conv).map((c) => [c.messageIndex, c.start])).toEqual([
      [0, 0],
      [0, 19],
      [1, 0],
    ]);
  });
});

describe('prepareShareReview', () => {
  it('keeps first-seen groups and applies each choice to all its occurrences across previews', () => {
    const input = conversation({
      messages: [
        { role: 'user', content: 'a@acme.test, 010-1234-5678, a@acme.test' },
        { role: 'assistant', content: 'A@acme.test and a@acme.test' },
      ],
    });
    const original = structuredClone(input);
    const review = prepareShareReview(input, NEUTRAL);
    expect(review.groups).toEqual([
      { kind: 'email', text: 'a@acme.test', count: 3 },
      { kind: 'phone', text: '010-1234-5678', count: 1 },
      { kind: 'email', text: 'A@acme.test', count: 1 },
    ]);
    const excluded = new Set([review.groups[0]]);
    const kept = review.preview(excluded, []);
    expect(kept.masked).toBe(2);
    expect(kept.copy.messages.map((m) => m.content)).toEqual([
      'a@acme.test, [PHONE], a@acme.test',
      '[EMAIL] and a@acme.test',
    ]);
    const manualTerms = ['acme'];
    expect(review.preview(excluded, manualTerms)).toEqual(createShareCopyWithCount(input, {
      excluded: findShareCandidates(input).filter((c) => c.text === 'a@acme.test'),
      manualTerms,
      neutralTitle: NEUTRAL,
    }));
    excluded.clear();
    expect(review.preview(excluded, manualTerms)).toEqual(createShareCopyWithCount(input, {
      excluded: [], manualTerms, neutralTitle: NEUTRAL,
    }));
    expect(input).toEqual(original);
  });
});

describe('createShareCopy', () => {
  it('replaces emails and phones with their tokens', () => {
    expect(share('Mail a@b.com or call 010-1234-5678.')).toBe('Mail [EMAIL] or call [PHONE].');
  });

  it('replaces every manual term case-insensitively with [REDACTED]', () => {
    expect(share('Kim Minsu met KIM MINSU and kim minsu', { manualTerms: ['Kim Minsu'] })).toBe(
      '[REDACTED] met [REDACTED] and [REDACTED]',
    );
  });

  it('treats manual terms as literals, not patterns', () => {
    expect(share('a.b and axb and (x)', { manualTerms: ['a.b', '(x)'] })).toBe(
      '[REDACTED] and axb and [REDACTED]',
    );
  });

  it('prefers the longest manual term at a position', () => {
    expect(share('Acme Corp and Acme', { manualTerms: ['Acme', 'Acme Corp'] })).toBe(
      '[REDACTED] and [REDACTED]',
    );
  });

  it('ignores empty and whitespace-only terms', () => {
    expect(share('keep  this', { manualTerms: ['', '   '] })).toBe('keep  this');
  });

  it('leaves an excluded candidate untouched and masks the rest', () => {
    const conv = single('sample 010-0000-0000 real 010-1234-5678');
    const [sample] = findShareCandidates(conv);
    const copy = createShareCopy(conv, {
      excluded: [{ messageIndex: sample.messageIndex, start: sample.start, end: sample.end }],
      manualTerms: [],
      neutralTitle: NEUTRAL,
    });
    expect(copy.messages[0].content).toBe('sample 010-0000-0000 real [PHONE]');
  });

  it('does not let a term that spells a token match the inserted token', () => {
    expect(share('email a@b.com, phone 010-1234-5678', { manualTerms: ['email', 'phone'] })).toBe(
      '[REDACTED] [EMAIL], [REDACTED] [PHONE]',
    );
  });

  it.each([
    ['John Smith & Co', ['John Smith', 'Smith & Co'], '[REDACTED]'],
    // Hangul terms match as substrings (no spaces between words), so they exercise overlap.
    ['삼성전자', ['삼성전', '성전자'], '[REDACTED]'],
    ['아아아', ['아아'], '[REDACTED]'],
  ])('masks every overlapping manual-term match in %s', (content, manualTerms, expected) => {
    expect(share(content, { manualTerms })).toBe(expected);
  });

  it('matches a term against the escaped Markdown the adapter emits', () => {
    // Content is adapter Markdown: run the real escaper rather than hand-writing backslashes.
    const content = escapeMarkdownText('Project [Falcon] and Acme_ and ~Acme and a|b and C:\\dir');
    expect(content).toContain('\\[Falcon\\]');
    expect(
      share(content, { manualTerms: ['[Falcon]', 'Acme_', '~Acme', 'a|b', 'C:\\dir'] }),
    ).toBe('Project [REDACTED] and [REDACTED] and [REDACTED] and [REDACTED] and [REDACTED]');
  });

  it.each([
    ['Lee sleeps; lee. LEE!', ['Lee'], '[REDACTED] sleeps; [REDACTED]. [REDACTED]!'],
    ['Acme2 and Acme', ['Acme'], 'Acme2 and [REDACTED]'],
    ['Renée and Renéeville', ['Renée'], '[REDACTED] and Renéeville'],
    ["Acme's deal", ['Acme'], "[REDACTED]'s deal"],
  ])('matches a Latin-script term only as a whole word in %s', (content, manualTerms, expected) => {
    expect(share(content, { manualTerms })).toBe(expected);
  });

  it.each([
    ['<p>Hi <em>John</em> Smith</p>', 'Hi *[REDACTED]*'],
    ['<p>Hi <strong>John</strong> <em>Smith</em> here</p>', 'Hi **[REDACTED]** here'],
    ['<p>Hi <strong><em>John</em></strong> Smith</p>', 'Hi ***[REDACTED]***'],
    ['<p>Hi John <strong>Smith</strong></p>', 'Hi **[REDACTED]**'],
    ['<p>Hi <em>김</em> 철수</p>', 'Hi *[REDACTED]*'],
    ['<p>Hi `<em>John</em> Smith`</p>', 'Hi \\`*[REDACTED]*\\`'],
    ['<p><em>김</em> 철수님</p>', '[REDACTED]님'],
    // An emphasis element holding the word gap: the serializer keeps the space outside it.
    ['<p><em>김</em><strong> 철수</strong>님</p>', '[REDACTED]님'],
    // A code span's edge inside the term.
    ['<p><code>*김</code> 철수*님</p>', '`*`[REDACTED]\\*님'],
    ['<p><em>김</em> <code>철수</code>님</p>', '[REDACTED]님'],
    ['<p>김<strong> </strong>철수님</p>', '[REDACTED]님'],
  ])('matches a multi-word term across the emphasis the serializer emits in %s', (html, expected) => {
    // Content is serializer output: run the real converter rather than hand-writing `*`.
    const container = new Window().document.createElement('div');
    container.innerHTML = html;
    const content = htmlToMarkdown(container as unknown as Element);
    expect(share(content, { manualTerms: ['John Smith', '김 철수'] })).toBe(expected);
  });

  it.each([
    ['*John* Smith said *hi*', ['John Smith'], '*[REDACTED]* said *hi*'],
    ['John *Smith* said', ['John Smith'], '*[REDACTED]* said'],
    ['**John** **Smith**', ['John Smith'], '**[REDACTED]**'],
    ['*Hi John* *Smith and* x', ['John Smith'], '*Hi [REDACTED] and* x'],
    // A pair opened and closed inside the span leaves nothing behind.
    ['Ann *Lee* Smith said', ['Ann Lee Smith'], '[REDACTED] said'],
    // Overlapping spans merge first, so their delimiters balance across both terms.
    ['*John* Smith *Jr* x', ['John Smith', 'Smith Jr'], '*[REDACTED]* x'],
    // An escaped `\*` is text the term spelled, not a delimiter the span swallowed.
    [String.raw`a\* b said`, ['a* b'], '[REDACTED] said'],
    // A `*` with whitespace on both sides, as raw code keeps it, is a literal, not a delimiter.
    ['```\nx = a * b\n```', ['a * b'], '```\nx = [REDACTED]\n```'],
    ['a ** b c', ['a ** b'], '[REDACTED] c'],
    // So is a `*` the term itself starts or ends with.
    ['* x y', ['* x'], '[REDACTED] y'],
    // So is a `*` the term spells in raw code: only the word gap's `*` are delimiters.
    ['`a* b` ok', ['a* b'], '`[REDACTED]` ok'],
    ['```\nint* p = q;\nFoo* ptr;\n```', ['int* p', 'Foo* ptr'], '```\n[REDACTED] = q;\n[REDACTED];\n```'],
    // Touching spans net their delimiters across both tokens.
    ['*김* 철수박 *영희* 끝', ['김 철수', '박 영희'], '*[REDACTED][REDACTED]* 끝'],
    ['**김** 철수박 *영희* 끝', ['김 철수', '박 영희'], '**[REDACTED][REDACTED]** 끝'],
    ['*김* 철수박 **영희** 끝', ['김 철수', '박 영희'], '**[REDACTED][REDACTED]** 끝'],
    // A closer against the next emphasis's opener cancels with it instead of forming `**`.
    ['*김* 철수*박* 영희 끝', ['김 철수', '박 영희'], '*[REDACTED][REDACTED]* 끝'],
    ['*안녕*김 *철수* 님', ['김 철수'], '*안녕[REDACTED]* 님'],
    // An escaped `\*` before the span is text, so a re-emitted opener can follow it.
    [String.raw`x\*John *Smith* y`, ['John Smith'], String.raw`x\**[REDACTED]* y`],
    // A `*` the gap swallowed inside code is text: nothing is re-emitted there.
    ['`a* b` ok', ['a b'], '`[REDACTED]` ok'],
    ['```js\nfoo(a*  b)\n```', ['a b'], '```js\nfoo([REDACTED])\n```'],
    // An adjacent run of a different length is not the swallowed delimiter's partner.
    ['*김* 철수**박** 끝', ['김 철수'], '*[REDACTED]**박** 끝'],
    ['**안녕**김 *철수* 님', ['김 철수'], '**안녕**[REDACTED]* 님'],
    // A partner that the token's bracket would stop from flanking drops the re-emit too. The
    // opener-side one after a letter may have closed earlier emphasis, so it stays; the
    // closer-side one before a letter still closes the swallowed opener, so it goes with it.
    ['x*John* Smith', ['John Smith'], 'x*[REDACTED]'],
    ['John *Smith*x', ['John Smith'], '[REDACTED]x'],
    // A term that spells an unescaped `*` leaves the count unknowable: drop, as before.
    ['*John* Smith *Jr*', ['John Smith', 'Smith *Jr'], '*[REDACTED]*'],
    // Against a letter a re-emitted `*` could not flank, so the swallowed delimiter's
    // partner — the lone equal run touching the span, which it must have paired with — goes too.
    ['안녕김 *철수* 님', ['김 철수'], '안녕[REDACTED] 님'],
    ['*김* 철수님이 왔다', ['김 철수'], '[REDACTED]님이 왔다'],
    ['(**김** 철수님)', ['김 철수'], '([REDACTED]님)'],
    ['안녕김 **철수**.', ['김 철수'], '안녕[REDACTED].'],
    // The nearest opener pairs with the closer even after an unclosed `*`.
    ['*a *김* 철수님', ['김 철수'], '*a [REDACTED]님'],
    // A partner that may have closed earlier emphasis instead stays, as in v1.15.0.
    ['*a*김* 철수님', ['김 철수'], '*a*[REDACTED]님'],
    // Between two punctuation marks the partner can close too, and here closes `*a`: it stays.
    ['*a (*(김* 철수님', ['(김 철수'], '*a (*[REDACTED]님'],
    // An escaped `\*` before the span is text, not the closer's pair: it stays.
    [String.raw`*a \*김* 철수님`, ['김 철수'], String.raw`*a \*[REDACTED]님`],
    // An emoji-led term is judged by its whole code point, so `(*😀` still reads as both-flanking.
    ['*a (*😀김* 철수님', ['😀김 철수'], '*a (*[REDACTED]님'],
    // An escaped backslash leaves the partner a real delimiter, so it still drops.
    [String.raw`\\*김* 철수님`, ['김 철수'], String.raw`\\[REDACTED]님`],
    // The backtick after escaped ones opens a real code span, where `*` is text: the literal
    // twin goes with the span, where prose would have re-emitted `*[REDACTED]*`.
    ['a \\``*김* 철수 님`', ['김 철수'], 'a \\``[REDACTED] 님`'],
    ['a \\`\\``*김* 철수 님`', ['김 철수'], 'a \\`\\``[REDACTED] 님`'],
    // A character beside a partner is judged by its whole code point: an emoji is a symbol,
    // so the run beside it still flanks (re-emit) or the pair still drops.
    ['😀*김* 철수님', ['김 철수'], '😀[REDACTED]님'],
    ['김 *철수*😀', ['김 철수'], '*[REDACTED]*😀'],
    ['*김* 철수😀', ['김 철수'], '*[REDACTED]*😀'],
    // A closer-side partner between two word characters can open too, but as a closer it
    // reaches the swallowed opener first, so it is still the pair.
    ['김 *철수*님은', ['김 철수'], '[REDACTED]님은'],
    // A partner run longer than the swallowed one: its rest pairs with the run on the span's
    // other side, so all three go.
    ['***홍* 길동**님', ['홍 길동'], '[REDACTED]님'],
    ['**홍 *길동***님', ['홍 길동'], '[REDACTED]님'],
    // Rule of 3: `**`+`*` cannot pair when one run can both open and close, so the trailing
    // `*` opens instead — it is not the rest's pair, and the old handling stands.
    ['**홍* 길동*님', ['홍 길동'], '**[REDACTED]님'],
    // An adjacent run after a word character may close earlier emphasis: it stays.
    ['안녕**홍 *길동***', ['홍 길동'], '안녕**[REDACTED]***'],
    // Inside code `*` is text, but a literal pair around the term would leave half behind.
    ['`*김* 철수` x', ['김 철수'], '`[REDACTED]` x'],
    ['`김 *철수*` x', ['김 철수'], '`[REDACTED]` x'],
    ['`**김* 철수` x', ['김 철수'], '`**[REDACTED]` x'],
    // Away from the backtick a `*` in code may be an operator or part of a word: it stays.
    ['`x = a *b* c`', ['a b'], '`x = [REDACTED]* c`'],
    ['`a*김* 철수` x', ['김 철수'], '`a*[REDACTED]` x'],
    ['`김 *철수*a` x', ['김 철수'], '`[REDACTED]*a` x'],
    // A swallowed run with no `*` anywhere else in its paragraph is unpaired: never re-emitted,
    // whatever flanks it — an emoji or punctuation.
    ['a김* 철수😀', ['김 철수'], 'a[REDACTED]😀'],
    ['김* 철수( x', ['김 철수'], '[REDACTED]( x'],
    ['x 김 *철수', ['김 철수'], 'x [REDACTED]'],
    // …but a `*` further off in the paragraph may be its pair, so the re-emit stands.
    ['*a b 김* 철수😀', ['김 철수'], '*a b [REDACTED]*😀'],
    // More than one swallowed run: the pairing is not checked, so the partner stays.
    ['*A* *B* C님', ['A B C'], '*[REDACTED]님'],
    // An escaped prose backtick does not open a code span, so the span still re-balances.
    [String.raw`\` *John* Smith \``, ['John Smith'], String.raw`\` *[REDACTED]* \``],
    // An escaped backslash before a backtick leaves the backtick a real code-span opener.
    [String.raw`\\` + '`*John* Smith`', ['John Smith'], String.raw`\\` + '`[REDACTED]`'],
  ])('keeps emphasis balanced when a masked term spans its delimiters in %j', (content, manualTerms, expected) => {
    expect(share(content, { manualTerms })).toBe(expected);
  });

  it.each([
    // The backlog's two leaks: the term crossed a code span's edge and was never matched.
    ['`*김` 철수*님', '`*`[REDACTED]*님'],
    ['*김* `철수`님', '[REDACTED]님'],
    // A swallowed fence lets the emphasis handling see the real neighbour past it.
    ['*김* `철수` and *hello*', '*[REDACTED]* and *hello*'],
    // A code span the term fills is swallowed whole, fences and all.
    ['`김` 철수', '[REDACTED]'],
    ['`김` `철수` x', '[REDACTED] x'],
    // Code left on the far side of the token is closed or reopened against it.
    ['`a 김` 철수 x', '`a `[REDACTED] x'],
    ['김 `철수 b` x', '[REDACTED]` b` x'],
    ['x `a 김` `철수 b` y', 'x `a `[REDACTED]` b` y'],
    ['``a 김`` 철수', '``a ``[REDACTED]'],
    // Backticks on the far side of the gap's `*`.
    ['*`김`* 철수', '*[REDACTED]*'],
    ['김 *`철수`*님', '[REDACTED]*님'],
    // A term wholly inside one code span is untouched by the fence handling.
    ['`a 김 철수 b`', '`a [REDACTED] b`'],
    // A fenced block entered at its opening line gets its fence back on a line of its own.
    ['김\n```철수\ncode\n```\nrest', '[REDACTED]\n```\ncode\n```\nrest'],
  ])('masks a term across a code span boundary in %j and keeps the fences balanced', (content, expected) => {
    expect(share(content, { manualTerms: ['김 철수'] })).toBe(expected);
  });

  it('closes a code span another masked term already reached into', () => {
    expect(share('`이 김` 철수 and `x` y', { manualTerms: ['이', '김 철수'] })).toBe(
      '`[REDACTED] `[REDACTED] and `x` y',
    );
  });

  it.each([
    // A closer and an opener swallowed from one gap, each partner touching its side.
    ['*김* **철수**님', '[REDACTED]님'],
    ['*김* *철수*님', '[REDACTED]님'],
    // Where the far partner can still close after the token, both stay, as before.
    ['**John** **Smith**', '**[REDACTED]**'],
    // A near partner after a word character may close earlier emphasis: nothing is dropped.
    ['안녕*김* **철수**님', '안녕*[REDACTED]**님'],
  ])('drops both partners of a closer-opener pair swallowed from one gap in %j', (content, expected) => {
    expect(share(content, { manualTerms: ['김 철수', 'John Smith'] })).toBe(expected);
  });

  it('stays fast on a long backtick run after the first word of a term', () => {
    // Two backtick runs that could meet made this ~3 s (quadratic); one run is linear.
    const content = `김${'`'.repeat(80_000)}x`;
    const started = performance.now();
    expect(share(content, { manualTerms: ['김 철수'] })).toBe(content);
    expect(performance.now() - started).toBeLessThan(500);
  });

  it('counts a span that re-emits emphasis delimiters once', () => {
    const { masked } = createShareCopyWithCount(single('*John* Smith said *hi*'), {
      excluded: [],
      manualTerms: ['John Smith'],
      neutralTitle: NEUTRAL,
    });
    expect(masked).toBe(1);
  });

  it('matches a multi-word term across a line break or a run of spaces', () => {
    expect(share('John\nSmith and John   Smith', { manualTerms: ['John  Smith'] })).toBe(
      '[REDACTED] and [REDACTED]',
    );
  });

  it.each([
    [' John', 'Hi John and **Hi** John\n\nJohn', 'Hi[REDACTED] and **Hi**[REDACTED]\n\nJohn'],
    ['John ', 'John is; **John** x\n\nJohn x', '[REDACTED]is; **John** x\n\n[REDACTED]x'],
  ])('keeps whitespace at the ends of term %j literal', (term, content, expected) => {
    expect(share(content, { manualTerms: [term] })).toBe(expected);
  });

  it('stays linear on a long whitespace run for a term with leading whitespace', () => {
    const content = `${' '.repeat(200_000)}x`;
    const started = performance.now();
    expect(share(content, { manualTerms: [' Smith'] })).toBe(content);
    expect(performance.now() - started).toBeLessThan(1000);
  });

  it('does not let the word gap match emphasis without whitespace or across other text', () => {
    expect(share('John**Smith** and John x Smith', { manualTerms: ['John Smith'] })).toBe(
      'John**Smith** and John x Smith',
    );
  });

  it('still matches a Hangul or CJK term inside a longer run, where words are not space-separated', () => {
    expect(share('김철수님과 田中さん', { manualTerms: ['김철수', '田中'] })).toBe('[REDACTED]님과 [REDACTED]さん');
    // Mixed: the Latin edge is bounded, the Hangul edge is not.
    expect(share('xKim철수님 Kim철수님', { manualTerms: ['Kim철수'] })).toBe('xKim철수님 [REDACTED]님');
  });

  it.each([
    ['İstanbul office', ['istanbul'], '[REDACTED] office'],
    ['STRASSE and STRAẞE and Straße', ['straße'], '[REDACTED] and [REDACTED] and [REDACTED]'],
    ['IŞIK geldi', ['ışık'], '[REDACTED] geldi'],
    ['Rene\u0301e and Renée', ['Renée'], '[REDACTED] and [REDACTED]'],
    ['Renée and Rene\u0301e', ['Rene\u0301e'], '[REDACTED] and [REDACTED]'],
    ['José, Jose\u0301, Joséphine and Jose\u0301phine', ['José'], '[REDACTED], [REDACTED], Joséphine and Jose\u0301phine'],
    ['KİM, kİm and kım', ['KIM'], '[REDACTED], [REDACTED] and [REDACTED]'],
    ['KİM and kım', ['kim'], '[REDACTED] and [REDACTED]'],
    ['Işık Kaya and IŞIK', ['ışık'], '[REDACTED] Kaya and [REDACTED]'],
    ['Işık Kaya', ['IŞIK'], '[REDACTED] Kaya'],
  ])('matches a term across Unicode case and normalization forms in %s', (content, manualTerms, expected) => {
    expect(share(content, { manualTerms })).toBe(expected);
  });

  it.each([
    ['a 😀 b 😀', ['😀'], 'a [REDACTED] b [REDACTED]'],
    ['𠮷田さんと𠮷田', ['𠮷田'], '[REDACTED]さんと[REDACTED]'],
    ['👍🏽 ok', ['🏽'], '👍[REDACTED] ok'],
  ])('terminates on a term that starts outside the BMP (%s)', (content, manualTerms, expected) => {
    // A code-unit step into a surrogate pair under the `u` flag rematched the same spot forever.
    expect(share(content, { manualTerms })).toBe(expected);
  });

  it('does not let a term match inside an inserted token', () => {
    expect(share('see a@b.com', { manualTerms: ['MAIL', 'redacted'] })).toBe('see [EMAIL]');
  });

  it('resolves a term overlapping a candidate into one token, no nesting', () => {
    expect(share('jane@acme.com', { manualTerms: ['acme'] })).toBe('[EMAIL]');
  });

  it('masks the union of overlapping spans so the later span leaks no tail', () => {
    // The term starts first and wins the token, but the email it overlaps is still fully covered.
    expect(share('Jane Doe jane@x.io ok', { manualTerms: ['Doe jane'] })).toBe(
      'Jane [REDACTED] ok',
    );
  });

  it('counts one masked value per inserted token, after overlaps merge, ignoring literal tokens in the text', () => {
    const input = conversation({
      messages: [
        { role: 'user', content: 'jane@acme.test and [EMAIL] literally' },
        { role: 'assistant', content: 'call 010-1234-5678 or Acme' },
      ],
    });
    const { copy, masked } = createShareCopyWithCount(input, {
      excluded: [],
      manualTerms: ['acme', 'Acme'],
      neutralTitle: NEUTRAL,
    });
    // jane@acme.test (term overlap merged into it) + phone + Acme = 3; the literal [EMAIL] is not counted.
    expect(masked).toBe(3);
    expect(copy).toEqual(createShareCopy(input, { excluded: [], manualTerms: ['acme', 'Acme'], neutralTitle: NEUTRAL }));
  });

  it('builds a fresh copy with a neutral title, no url, no timestamp and no message ids', () => {
    const input = conversation({
      title: 'Acme deal with a@b.com',
      createdAt: '2026-10-27T00:00:00Z',
      messages: [
        { role: 'user', content: 'hi a@b.com', id: 'm1' },
        { role: 'assistant', content: 'ok', id: 'm2' },
      ],
    });
    const before = structuredClone(input);
    const copy = createShareCopy(input, {
      excluded: [],
      manualTerms: ['hi'],
      neutralTitle: NEUTRAL,
    });

    expect(input).toEqual(before);
    expect(copy).toEqual({
      title: NEUTRAL,
      provider: 'chatgpt',
      url: '',
      messages: [
        { role: 'user', content: '[REDACTED] [EMAIL]' },
        { role: 'assistant', content: 'ok' },
      ],
    });
    expect(copy).not.toHaveProperty('createdAt');
    for (const message of copy.messages) expect(message).not.toHaveProperty('id');
    expect(copy.messages).not.toBe(input.messages);
  });

  it('leaves no synthetic value in the rendered Markdown', () => {
    const secrets = ['jane.doe@acme.test', '010-9876-5432', '+1 415 555 2671', 'Acme Widgets'];
    const input = conversation({
      title: 'Acme Widgets escalation for jane.doe@acme.test',
      url: 'https://chatgpt.com/c/secret-thread',
      createdAt: '2026-10-27T09:00:00Z',
      messages: [
        { role: 'user', content: `Contact jane.doe@acme.test or 010-9876-5432 at Acme Widgets.` },
        {
          role: 'assistant',
          content: '```env\nOWNER=jane.doe@acme.test\nUS=+1 415 555 2671\n```\nacme widgets noted.',
          id: 'msg-secret-id',
        },
      ],
    });
    const md = toMarkdown(
      createShareCopy(input, { excluded: [], manualTerms: ['Acme Widgets'], neutralTitle: NEUTRAL }),
    );

    for (const secret of [...secrets, 'secret-thread', 'msg-secret-id', '2026-10-27']) {
      expect(md.toLowerCase()).not.toContain(secret.toLowerCase());
    }
    expect(md).toContain(`# ${NEUTRAL}`);
    expect(md).toContain('[EMAIL]');
    expect(md).toContain('[PHONE]');
    expect(md).toContain('[REDACTED]');
  });
});

describe('emphasis guards in the share copy', () => {
  function prose(html: string): string {
    const container = new Window().document.createElement('div');
    container.innerHTML = html;
    return htmlToMarkdown(container as unknown as Element);
  }

  it.each([
    ['<em>a</em><em>김철수</em><em>b</em>', '*a*<!-- -->*[REDACTED]*<!-- -->*b*'],
    ['<a href="https://x.co/?q=a*김철수*b">link</a>', '[link](https://x.co/?q=a*[REDACTED]*b)'],
    ['<strong>가 <strong>나</strong>김철수<strong>다</strong> 라</strong>', '**가 **나**[REDACTED]**다** 라**'],
    ['<strong>김철수</strong>님', '**[REDACTED]**<!-- -->님'],
    ['앞<em>김철수</em>님', '앞<!-- -->*[REDACTED]*<!-- -->님'],
    ['<code>**김철수**님</code>', '`**[REDACTED]**님`'],
  ])('keeps masked emphasis readable in exported Markdown for %s', (html, expected) => {
    const copy = createShareCopy(single(prose(`<p>${html}</p>`)), {
      excluded: [],
      manualTerms: ['김철수'],
      neutralTitle: NEUTRAL,
    });
    expect(toMarkdown(copy)).toContain(expected);
  });

  it('masks a term beside a guard and keeps the guard', () => {
    const content = prose('<p><strong>“김철수”</strong>는</p>');
    expect(share(content, { manualTerms: ['김철수'] })).toBe('**“[REDACTED]”**<!-- -->는');
  });

  it('masks a whole email whose local part holds a guard', () => {
    for (const html of ['<p><strong>john.</strong>doe@x.io</p>', '<p>john<em>.d</em>oe@x.io</p>']) {
      const content = prose(html);
      expect(content).toContain('<!-- -->');
      expect(createShareCopyWithCount(single(content), { excluded: [], manualTerms: [], neutralTitle: NEUTRAL }).masked).toBe(1);
      expect(share(content)).not.toMatch(/john|oe/);
      expect(texts(content)[0]).not.toContain('<!--');
    }
  });

  it('leaves the guard out of a candidate that starts inside a code span', () => {
    const content = prose('<p><strong><code>kim</code></strong>john<code>.a@x.io</code></p>');
    expect(content).toBe('**`kim`**<!-- -->john`.a@x.io`');
    expect(texts(content)).toEqual(['kim`**john`.a@x.io']);
  });

  it('never matches a term inside a guard, but still matches the same text on the page', () => {
    const content = prose('<p><strong>a-b!</strong>c <code>&lt;!-- --&gt;</code></p>');
    expect(share(content, { manualTerms: ['-'] })).toBe(
      '**a[REDACTED]b!**<!-- -->c `<![REDACTED][REDACTED] [REDACTED][REDACTED]>`',
    );
  });

  it('drops a guard with the emphasis it guarded', () => {
    const before = prose('<p>님<em><code>김 </code></em>철수</p>');
    expect(before).toBe('님<!-- -->*`김 `*<!-- -->철수');
    expect(share(before, { manualTerms: ['김 철수'] })).toBe('님[REDACTED]');
    const after = prose('<p>김<em><code> 철수</code></em>님</p>');
    expect(after).toBe('김<!-- -->*` 철수`*<!-- -->님');
    expect(share(after, { manualTerms: ['김 철수'] })).toBe('[REDACTED]님');
  });

  it('does not step over the same characters when the page shows them in code', () => {
    const email = prose('<p><strong>“a”</strong>b <code>foo&lt;!-- --&gt;bar@x.io</code></p>');
    expect(share(email)).toBe('**“a”**<!-- -->b `foo<!-- -->[EMAIL]`');
    const term = prose('<p><code>foo&lt;!-- --&gt; bar</code></p>');
    expect(share(term, { manualTerms: ['foo bar'] })).toBe(term);
  });

  it('masks a term whose word gap holds a guard', () => {
    const closing = prose('<p><strong><code>홍 </code></strong>길동</p>');
    expect(closing).toBe('**`홍 `**<!-- -->길동');
    expect(share(closing, { manualTerms: ['홍 길동'] })).toContain('[REDACTED]');
    const between = prose('<p><em>홍</em><em><code> 길동</code></em></p>');
    expect(between).toBe('*홍*<!-- -->*` 길동`*');
    expect(share(between, { manualTerms: ['홍 길동'] })).not.toMatch(/홍|길동/);
    const both = prose('<p>홍<strong><em><code> 길동</code></em>와<em>“나”</em></strong></p>');
    expect(both).toBe('홍<!-- -->**<!-- -->*` 길동`*<!-- -->와<!-- -->*“나”***');
    expect(share(both, { manualTerms: ['홍 길동'] })).not.toMatch(/홍|길동/);
  });
});
