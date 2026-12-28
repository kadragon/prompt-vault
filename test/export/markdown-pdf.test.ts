import { describe, it, expect } from 'vitest';
import { Window } from 'happy-dom';
import { htmlToMarkdown } from '../../src/core/html-to-markdown';
import { escapeMarkdownBlock } from '../../src/core/markdown-escape';
import { renderMarkdown } from '../../src/export/markdown-pdf';

// The renderer's input is never hand-written Markdown in production — it is whatever
// `htmlToMarkdown` produced from the page. Cases that matter are therefore driven
// through the real serializer (`md(html)`), so a change on either side that pulls the
// two out of step fails here rather than in a user's PDF. Hand-written Markdown is
// used only where the point is a malformed/edge input the serializer cannot emit.
function md(html: string): string {
  const window = new Window();
  const container = window.document.createElement('div');
  container.innerHTML = html;
  return htmlToMarkdown(container as unknown as Element);
}

type Node = Record<string, unknown>;

const render = (body: string): Node[] => renderMarkdown(body) as unknown as Node[];

// Every string reachable from a content node, so a test can assert that a Markdown
// marker does not survive anywhere in the tree — including inside list items, table
// cells and blockquote stacks.
function allText(node: unknown): string {
  if (typeof node === 'string') return node;
  if (Array.isArray(node)) return node.map(allText).join('');
  if (node && typeof node === 'object') {
    const n = node as Node;
    return ['text', 'stack', 'ul', 'ol', 'table', 'body']
      .filter((k) => k in n)
      .map((k) => allText(n[k]))
      .join('');
  }
  return '';
}

// The inline runs of the first paragraph-ish node (anything carrying `text`).
function runs(body: string): unknown {
  const node = render(body).find((n) => 'text' in n);
  return node?.text;
}

describe('inline formatting', () => {
  it('renders **strong** as a bold run and drops the markers', () => {
    const markdown = md('<p>a <strong>bold</strong> b</p>');
    expect(markdown).toBe('a **bold** b');
    expect(runs(markdown)).toEqual([{ text: 'a ' }, { text: 'bold', bold: true }, { text: ' b' }]);
  });

  it('renders *em* as an italic run and drops the markers', () => {
    const markdown = md('<p>a <em>soft</em> b</p>');
    expect(markdown).toBe('a *soft* b');
    expect(runs(markdown)).toEqual([
      { text: 'a ' },
      { text: 'soft', italics: true },
      { text: ' b' },
    ]);
  });

  it('nests emphasis inside strong', () => {
    const markdown = md('<p><strong>very <em>very</em> bold</strong></p>');
    expect(runs(markdown)).toEqual([
      { text: 'very ', bold: true },
      { text: 'very', bold: true, italics: true },
      { text: ' bold', bold: true },
    ]);
  });

  it('renders a link as a clickable, link-styled run without its brackets', () => {
    const markdown = md('<p>see <a href="https://example.com/a">the docs</a> now</p>');
    expect(markdown).toBe('see [the docs](https://example.com/a) now');
    expect(runs(markdown)).toEqual([
      { text: 'see ' },
      { text: 'the docs', link: 'https://example.com/a', style: 'link' },
      { text: ' now' },
    ]);
  });

  it.each([
    ['Fact!', 'Fact\\!'],
    ['Fact\\!', 'Fact\\\\\\!'],
    ['Fact! ', 'Fact! '],
  ])('keeps the punctuation and clickable citation after %s', (before, escaped) => {
    const markdown = md('<p>' + before + '<span><a href="https://example.org/a">Source</a></span></p>');
    expect(markdown).toBe(escaped + '[Source](https://example.org/a)');
    expect(runs(markdown)).toEqual([
      { text: before },
      { text: 'Source', link: 'https://example.org/a', style: 'link' },
    ]);
  });

  it('keeps a real image after an exclamation mark', () => {
    const markdown = md('<p>Look!<img src="https://example.org/p.png" alt="chart"></p>');
    expect(markdown).toBe('Look!![chart](https://example.org/p.png)');
    expect(allText(render(markdown))).toBe('Look!chart');
  });

  it('keeps a link clickable through surrounding strong', () => {
    const markdown = md('<p><strong>see <a href="https://example.com">here</a></strong></p>');
    expect(runs(markdown)).toEqual([
      { text: 'see ', bold: true },
      { text: 'here', bold: true, link: 'https://example.com', style: 'link' },
    ]);
  });

  // The shape a ChatGPT citation serializes to: a favicon <img> inside the <a>. No
  // image can be fetched into the PDF, so the markup goes and the label stays
  // clickable — the alternative is the raw `[![](…)…](…)` the reader saw before.
  it('drops the favicon image inside a citation link and links the label', () => {
    const markdown = md(
      '<p>근거. <a href="https://taxlaw.nts.go.kr/qt/USEQTA002P.do?id=1">' +
        '<img src="https://www.google.com/s2/favicons?domain=x&amp;sz=128">국세법령정보시스템+1</a></p>',
    );
    expect(markdown).toContain('[![](');
    expect(runs(markdown)).toEqual([
      { text: '근거. ' },
      {
        text: '국세법령정보시스템+1',
        link: 'https://taxlaw.nts.go.kr/qt/USEQTA002P.do?id=1',
        style: 'link',
      },
    ]);
  });

  it('falls back to the href when the link label renders to nothing', () => {
    expect(runs('[![](https://cdn.example/icon.png)](https://example.com/page)')).toEqual([
      { text: 'https://example.com/page', link: 'https://example.com/page', style: 'link' },
    ]);
  });

  it('drops a paragraph that renders to nothing rather than emitting a blank node', () => {
    const markdown = md('<p><img src="https://cdn.example/icon.png" alt=""></p>');
    expect(markdown).toBe('![](https://cdn.example/icon.png)');
    expect(render(markdown)).toEqual([]);
  });

  it('shows an href fallback label verbatim instead of re-parsing it as Markdown', () => {
    const url = 'http://x/a*b*c';
    expect(runs(`[](${url})`)).toEqual([{ text: url, link: url, style: 'link' }]);
  });

  it('keeps a standalone image as its alt text, without the markup', () => {
    const markdown = md('<p>before <img src="https://cdn.example/x.png" alt="a chart"> after</p>');
    expect(markdown).toBe('before ![a chart](https://cdn.example/x.png) after');
    expect(allText(render(markdown))).toBe('before a chart after');
  });

  it('keeps a URL containing parentheses whole', () => {
    const url = 'https://ex.com/wiki/Foo_(bar)';
    expect(runs(`see [Foo](${url}) now`)).toEqual([
      { text: 'see ' },
      { text: 'Foo', link: url, style: 'link' },
      { text: ' now' },
    ]);
  });

  it('leaves an unpaired or empty delimiter as literal text', () => {
    expect(runs('2 * 3 * 4')).toBe('2 * 3 * 4');
    expect(runs('a ** b')).toBe('a ** b');
    expect(runs('see [not a link] here')).toBe('see [not a link] here');
  });

  // A `<br>` inside emphasis serializes to a literal newline BETWEEN the delimiters,
  // and the paragraph keeps that soft break in one node — so refusing to pair across
  // it is what left `**` on the page. Pairing is still bounded by the paragraph: a
  // blank line ends the block upstream of the inline scan.
  it('pairs emphasis across the soft line break a <br> produces', () => {
    const markdown = md('<p><strong>alpha<br>beta</strong> tail</p>');
    expect(markdown).toBe('**alpha\nbeta** tail');
    expect(runs(markdown)).toEqual([{ text: 'alpha\nbeta', bold: true }, { text: ' tail' }]);
  });

  it('does not pair a delimiter whose body starts with whitespace', () => {
    expect(runs('a * b\nc * d')).toBe('a * b\nc * d');
  });

  // `<em>` wrapping `<strong>`: the closer must be a run of exactly the opening
  // length, or the inner `**` ends the italic span and its markers reach the page.
  it('nests strong inside emphasis', () => {
    const markdown = md('<p><em>a <strong>b</strong> c</em></p>');
    expect(markdown).toBe('*a **b** c*');
    expect(runs(markdown)).toEqual([
      { text: 'a ', italics: true },
      { text: 'b', bold: true, italics: true },
      { text: ' c', italics: true },
    ]);
  });

  it.each([
    ['<strong><em>first</em> rest</strong>', { bold: true }],
    ['<em><strong>first</strong> rest</em>', { italics: true }],
  ])('splits a shared opening run in %s when only the inner emphasis ends', (html, outer) => {
    expect(runs(md(`<p>${html} and <em>next</em></p>`))).toEqual([
      { text: 'first', bold: true, italics: true },
      { text: ' rest', ...outer },
      { text: ' and ' },
      { text: 'next', italics: true },
    ]);
  });

  it.each([
    ['<strong><em>a</em>b<em>c</em></strong>', { bold: true }],
    ['<em><strong>a</strong>b<strong>c</strong></em>', { italics: true }],
  ])('applies only the outer style between two nested spans in %s', (html, outer) => {
    expect(runs(md(`<p>${html}</p>`))).toEqual([
      { text: 'a', bold: true, italics: true },
      { text: 'b', ...outer },
      { text: 'c', bold: true, italics: true },
    ]);
  });

  it.each([
    ['<em><strong>first</strong>rest</em><em>last</em>', { italics: true }],
    ['<strong><em>first</em>rest</strong><strong>last</strong>', { bold: true }],
  ])('keeps consecutive spans with the same outer style in %s', (html, outer) => {
    expect(runs(md(`<p>${html}</p>`))).toEqual([
      { text: 'first', bold: true, italics: true },
      { text: 'rest', ...outer },
      { text: 'last', ...outer },
    ]);
  });

  it.each([
    ['<em><strong>d</strong>e</em>', { italics: true }],
    ['<strong><em>d</em>e</strong>', { bold: true }],
  ])('ends nested emphasis before a guarded sibling that also starts nested in %s', (sibling, outer) => {
    expect(runs(md(`<p><em><strong>a</strong>b</em>${sibling}</p>`))).toEqual([
      { text: 'a', bold: true, italics: true },
      { text: 'b', italics: true },
      { text: 'd', bold: true, italics: true },
      { text: 'e', ...outer },
    ]);
  });

  it.each([
    ['strong', 'em'],
    ['em', 'strong'],
  ])('keeps complete %s and %s pairs inside triple emphasis', (outer, inner) => {
    const html = `<p><strong><em>a(<${outer}>“b”<${inner}>c</${inner}>“d”</${outer}>)e</em></strong></p>`;
    expect(runs(md(html))).toEqual(['a(', '“b”', 'c', '“d”', ')e'].map((text) => ({
      text, bold: true, italics: true,
    })));
  });

  it.each([
    ['strong', 'em', { bold: true }],
    ['em', 'strong', { italics: true }],
  ])('ends a shared opening after punctuation before a guarded %s sibling', (outer, inner, marks) => {
    const html = `<p><${outer}><${inner}>“A”</${inner}>(a)</${outer}>/<${outer}>b<${inner}>“B”</${inner}></${outer}></p>`;
    const markdown = md(html);
    expect(markdown).toContain('b<!-- -->*');
    for (const source of [markdown, markdown.replaceAll('<!-- -->', '')]) {
      expect(runs(source)).toEqual([
        { text: '“A”', bold: true, italics: true },
        { text: '(a)', ...marks },
        { text: '/' },
        { text: 'b', ...marks },
        { text: '“B”', bold: true, italics: true },
      ]);
    }
  });

  it('ends shared-opening italics before plain text and a later bold span', () => {
    const html = '<p><em><strong>첫</strong>째</em>와<strong>둘째</strong></p>';
    expect(runs(md(html))).toEqual([
      { text: '첫', bold: true, italics: true },
      { text: '째', italics: true },
      { text: '와' },
      { text: '둘째', bold: true },
    ]);
  });

  it('leaves a letter unstyled between two bold phrases with different inner emphasis', () => {
    const html = '<p><strong><em>x</em>b</strong>y<strong>a<em>z</em></strong></p>';
    expect(runs(md(html))).toEqual([
      { text: 'x', bold: true, italics: true },
      { text: 'b', bold: true },
      { text: 'y' },
      { text: 'a', bold: true },
      { text: 'z', bold: true, italics: true },
    ]);
  });

  it('ends shared-opening bold before plain text and a later nested span', () => {
    const html = '<p><strong><em>첫</em>째</strong>와<em><strong>둘째</strong></em></p>';
    expect(runs(md(html))).toEqual([
      { text: '첫', bold: true, italics: true },
      { text: '째', bold: true },
      { text: '와' },
      { text: '둘째', bold: true, italics: true },
    ]);
  });

  it('keeps the outer bold style when the inner italic closes against a letter', () => {
    expect(runs(md('<p><strong><em>first</em>rest</strong></p>'))).toEqual([
      { text: 'first', bold: true, italics: true },
      { text: 'rest', bold: true },
    ]);
  });

  it.each(['strong', 'em'])('keeps a nested %s opener after punctuation inside triple emphasis', (tag) => {
    const html = `<p><em><strong>a(<${tag}>b</${tag}>)c</strong></em></p>`;
    expect(runs(md(html))).toEqual(['a(', 'b', ')c'].map((text) => ({ text, bold: true, italics: true })));
  });

  it('keeps nested emphasis between punctuation on both sides', () => {
    const page = '<p><strong><em>a(<em>“b”</em>)c</em></strong></p>';
    expect(runs(md(page))).toEqual(['a(', '“b”', ')c'].map((text) => ({ text, bold: true, italics: true })));
  });

  it.each([
    ['<strong>주의 <em>중요</em></strong>', { bold: true }],
    ['<em>주의 <strong>중요</strong></em>', { italics: true }],
  ])('closes both styles before a letter after %s', (html, outer) => {
    expect(runs(md(`<p>${html}는 필수</p>`))).toEqual([
      { text: '주의 ', ...outer },
      { text: '중요', bold: true, italics: true },
      { text: '는 필수' },
    ]);
  });

  it('keeps unguarded punctuation and shared closers when italics nest in italics', () => {
    const page = '<p><strong>Note:</strong>text <em>a <em>b</em></em></p>';
    expect(runs(md(page))).toEqual([
      { text: 'Note:', bold: true },
      { text: 'text ' },
      { text: 'a ', italics: true },
      { text: 'b', italics: true },
    ]);
  });

  it('keeps the second bold span after punctuation inside italics', () => {
    const html = '<p><em><strong>Note</strong> (<strong>b</strong>) c</em></p>';
    expect(runs(md(html))).toEqual([
      { text: 'Note', bold: true, italics: true },
      { text: ' (', italics: true },
      { text: 'b', bold: true, italics: true },
      { text: ') c', italics: true },
    ]);
  });

  it.each([
    ['<em><strong>x</strong>y</em><strong>z</strong>', { italics: true }, { bold: true }],
    ['<strong><em>x</em>y</strong><em>z</em>', { bold: true }, { italics: true }],
  ])('ends the outer span before its adjacent sibling in %s', (html, outer, sibling) => {
    expect(runs(md(`<p>${html}</p>`))).toEqual([
      { text: 'x', bold: true, italics: true },
      { text: 'y', ...outer },
      { text: 'z', ...sibling },
    ]);
  });

  it('renders a ***both*** run as bold and italic, with no stray asterisk', () => {
    const markdown = md('<p><strong><em>x</em></strong></p>');
    expect(markdown).toBe('***x***');
    expect(runs(markdown)).toEqual([{ text: 'x', bold: true, italics: true }]);
  });

  // Two adjacent inline elements with no text between them serialize to one merged
  // delimiter run: the `**` closing the strong and the `*` opening the em collide.
  it('splits the merged delimiter run of two adjacent emphasis elements', () => {
    const markdown = md('<p><strong>a</strong><em>b</em></p>');
    expect(markdown).toBe('**a***b*');
    expect(runs(markdown)).toEqual([{ text: 'a', bold: true }, { text: 'b', italics: true }]);
  });

  // The regression the two-pass scan this replaced introduced: an exact-width closer
  // search reached past the adjacent run into the closer of a LATER element.
  it('does not let a later element close an adjacent emphasis run', () => {
    const markdown = md('<p><strong>a</strong><em>b</em> <strong>c</strong></p>');
    expect(markdown).toBe('**a***b* **c**');
    expect(runs(markdown)).toEqual([
      { text: 'a', bold: true },
      { text: 'b', italics: true },
      { text: ' ' },
      { text: 'c', bold: true },
    ]);
  });

  it('keeps nesting intact when another emphasis follows in the same paragraph', () => {
    const markdown = md('<p><em>a <strong>b</strong> c</em> and <em>d</em></p>');
    expect(markdown).toBe('*a **b** c* and *d*');
    expect(runs(markdown)).toEqual([
      { text: 'a ', italics: true },
      { text: 'b', bold: true, italics: true },
      { text: ' c', italics: true },
      { text: ' and ' },
      { text: 'd', italics: true },
    ]);
  });

  // Emphasis closing at the very end of an outer span merges the two closers into one
  // run; the split has to leave the inner one its asterisks, not take them first.
  it.each([
    ['<p><em>a <strong>b</strong></em></p>', '*a **b***', { italics: true }, { bold: true, italics: true }],
    ['<p><strong>a <em>b</em></strong></p>', '**a *b***', { bold: true }, { bold: true, italics: true }],
  ])('closes %s without leaking the inner delimiters', (html, source, outer, inner) => {
    const markdown = md(html);
    expect(markdown).toBe(source);
    expect(runs(markdown)).toEqual([{ text: 'a ', ...outer }, { text: 'b', ...inner }]);
  });

  // The guard keeps the closer and opener of adjacent same-style spans separate.
  it.each([
    ['<p><strong>a</strong><strong>b</strong></p>', '**a**<!-- -->**b**', { bold: true }],
    ['<p><em>a</em><em>b</em></p>', '*a*<!-- -->*b*', { italics: true }],
  ])('splits the merged run of two adjacent %s elements', (html, source, marks) => {
    const markdown = md(html);
    expect(markdown).toBe(source);
    expect(runs(markdown)).toEqual([{ text: 'a', ...marks }, { text: 'b', ...marks }]);
  });

  // An asterisk divider line: `escapeMarkdownText` protects only the leading `*`, so
  // the rest arrives bare and used to be swallowed as delimiters.
  it('keeps an asterisk divider line intact', () => {
    const markdown = md('<p>**********</p>');
    expect(markdown).toBe('\\**********');
    expect(runs(markdown)).toBe('**********');
  });

  // An asterisk inside a code span, a URL or an image source is content. The
  // emphasis scan has to step over those atoms whole or it consumes the real closer.
  it.each([
    ['<p><strong>a <code>x*y</code> b</strong></p>', '**a `x*y` b**'],
    ['<p><em>a <code>p*q</code></em></p>', '*a `p*q`*'],
    ['<p><strong>a <a href="https://e.com/x*y">L</a> b</strong></p>', '**a [L](https://e.com/x*y) b**'],
  ])('does not read an asterisk inside %s as a delimiter', (html, source) => {
    const markdown = md(html);
    expect(markdown).toBe(source);
    const rendered = runs(markdown) as Array<Record<string, unknown>>;
    expect(rendered.every((r) => r.bold === true || r.italics === true)).toBe(true);
    expect(allText(rendered)).not.toContain('`');
    expect(allText(rendered)).not.toContain('](');
  });

  it('leaves the emphasis characters the serializer escaped as literal text', () => {
    const markdown = md('<p>2 * 3 and snake_case and *stars*</p>');
    expect(markdown).toContain('\\*');
    expect(allText(render(markdown))).toBe('2 * 3 and snake_case and *stars*');
  });

  it('still styles inline code and strips its backticks', () => {
    expect(runs(md('<p>call <code>reduce()</code> now</p>'))).toEqual([
      { text: 'call ' },
      { text: 'reduce()', style: 'inlineCode' },
      { text: ' now' },
    ]);
  });

  it.each([
    [' = ', '`  =  `'],
    ['  -  ', '`   -   `'],
    [' \t ', '` \t `'],
    [' \u00a0 ', '` \u00a0 `'],
    ['   ', '`   `'],
    [' x', '` x`'],
    ['x ', '`x `'],
    [' ` ', '``  `  ``'],
  ])('preserves inline code edge spaces in %j', (body, span) => {
    const markdown = md(`<p>a<code>${body}</code>b</p>`);
    expect(markdown).toBe(`a${span}b`);
    expect(runs(markdown)).toEqual([{ text: 'a' }, { text: body, style: 'inlineCode' }, { text: 'b' }]);
  });

  it.each(['[', ']', '](url)', '`]`'])('keeps the link target when its code label contains %j', (body) => {
    const href = 'https://example.com/guide';
    const markdown = md(`<p><a href="${href}"><code>${body}</code></a></p>`);
    expect(runs(markdown)).toEqual([{ text: body, link: href, style: ['inlineCode', 'link'] }]);
  });

  it('keeps backticks in image and link URLs separate from subsequent code', () => {
    const href = 'https://example.com/a(`b)';
    const markdown = md(`<p><a href="${href}"><img src="icon\`.png">guide</a><code>x</code></p>`);
    expect(runs(markdown)).toEqual([
      { text: 'guide', link: href, style: 'link' },
      { text: 'x', style: 'inlineCode' },
    ]);
  });

  it('carries both styles when inline code sits inside a link', () => {
    expect(runs('[`npm run test`](https://example.com)')).toEqual([
      {
        text: 'npm run test',
        link: 'https://example.com',
        style: ['inlineCode', 'link'],
      },
    ]);
  });
});

describe('block formatting', () => {
  it('keeps prompt indentation after a line break and after a blank line', () => {
    const prompt = escapeMarkdownBlock('server:\n  port: 8080\n\n  host: localhost\n\nDone');
    const [server, host, done] = render(prompt);
    expect(server).toMatchObject({ text: 'server:\n  port: 8080', preserveLeadingSpaces: true });
    expect(host).toMatchObject({ text: '  host: localhost', preserveLeadingSpaces: true });
    expect(done).toEqual({ text: 'Done', margin: [0, 2, 0, 2] });
  });

  it('renders each ATX heading level as its own style', () => {
    const markdown = md('<h1>One</h1><h3>Three</h3><h6>Six</h6>');
    expect(render(markdown)).toEqual([
      { text: 'One', style: 'h1' },
      { text: 'Three', style: 'h3' },
      { text: 'Six', style: 'h6' },
    ]);
  });

  it('styles inline formatting inside a heading', () => {
    const [heading] = render(md('<h2>Plan <strong>B</strong></h2>'));
    expect(heading).toEqual({ text: [{ text: 'Plan ' }, { text: 'B', bold: true }], style: 'h2' });
  });

  it('keeps a heading with a <br> on one line, emphasis intact', () => {
    const markdown = md('<h2><strong>a<br>b</strong></h2>');
    expect(markdown).toBe('## **a b**');
    expect(render(markdown)).toEqual([{ text: [{ text: 'a b', bold: true }], style: 'h2' }]);
  });

  it('renders a blockquote as a left-barred block, marker dropped', () => {
    const markdown = md('<blockquote><p>수입인지 → <strong>국가의 인지세</strong> 납부</p></blockquote>');
    expect(markdown).toBe('> 수입인지 → **국가의 인지세** 납부');
    const [quote] = render(markdown);
    expect(allText(quote)).toBe('수입인지 → 국가의 인지세 납부');
    // The bar is drawn by the table layout, not by a `>` left in the text.
    expect(quote.table).toBeDefined();
    expect(allText(quote)).not.toContain('>');
  });

  it('keeps multiple blocks inside one blockquote', () => {
    const markdown = md('<blockquote><p>first</p><p>second</p></blockquote>');
    const [quote] = render(markdown);
    expect(allText(quote)).toBe('firstsecond');
  });

  it('renders a bullet list as a pdfmake ul', () => {
    const markdown = md('<ul><li>alpha</li><li><strong>beta</strong></li></ul>');
    const [list] = render(markdown);
    expect(list.ul).toEqual([
      { text: 'alpha', margin: [0, 2, 0, 2] },
      { text: [{ text: 'beta', bold: true }], margin: [0, 2, 0, 2] },
    ]);
  });

  it('renders an ordered list, carrying a non-default start', () => {
    const [plain] = render(md('<ol><li>one</li><li>two</li></ol>'));
    expect(plain.ol).toHaveLength(2);
    expect(plain.start).toBeUndefined();
    const [offset] = render(md('<ol start="3"><li>three</li></ol>'));
    expect(offset.start).toBe(3);
  });

  it('nests a sublist inside its parent item', () => {
    const markdown = md('<ul><li>parent<ul><li>child</li></ul></li></ul>');
    expect(markdown).toBe('- parent\n  - child');
    const [list] = render(markdown);
    const [item] = list.ul as Node[];
    const [inner] = (item.stack as Node[]).slice(1);
    expect(allText(item)).toBe('parentchild');
    expect(inner.ul).toBeDefined();
  });

  // The serializer emits a marker on its own line for an empty <li> and for an <li>
  // whose first content is a nested list. Requiring a space after the marker split
  // the list in two and printed the marker as prose.
  it('keeps a bare marker line inside its list', () => {
    const markdown = md('<ul><li><ul><li>child</li></ul></li></ul>');
    expect(markdown).toBe('-\n  - child');
    const nodes = render(markdown);
    expect(nodes).toHaveLength(1);
    expect(allText(nodes[0])).toBe('child');
    expect(JSON.stringify(nodes)).not.toContain('"text":"-"');
    expect(nodes[0].ul).toMatchObject([{ stack: [{ ul: [{ text: 'child' }] }] }]);
  });

  it.each([['ul', '-'], ['ol', '1.']])('counts an item holding only a nested %s before the next sibling', (tag, marker) => {
    const markdown = md(`<ol start="3"><li><${tag}><li>child</li></${tag}></li><li>four</li></ol>`);
    expect(markdown).toBe(`3.\n   ${marker} child\n4. four`);
    expect(render(markdown)).toMatchObject([{
      start: 3,
      ol: [{ stack: [{ [tag]: [{ text: 'child' }] }] }, { text: 'four' }],
    }]);
  });

  it.each(['ol', 'ul'])('keeps adjacent nested lists distinct when %s comes first', (first) => {
    const numbered = '<ol start="7"><li>seven</li></ol>';
    const bullets = '<ul><li>bullet</li></ul>';
    const children = first === 'ol' ? numbered + bullets : bullets + numbered;
    const markdown = md(`<ul><li>parent${children}</li></ul>`);
    const ol = { start: 7, ol: [{ text: 'seven' }] };
    const ul = { ul: [{ text: 'bullet' }] };
    const lists = first === 'ol' ? [ol, ul] : [ul, ol];
    expect(render(markdown)).toMatchObject([{ ul: [{ stack: [{ text: 'parent' }, ...lists] }] }]);
  });

  it('keeps an empty ordered item so the numbering does not restart', () => {
    const markdown = md('<ol><li></li><li>b</li></ol>');
    expect(markdown).toBe('1.\n2. b');
    const nodes = render(markdown);
    expect(nodes).toHaveLength(1);
    expect(nodes[0].ol).toHaveLength(2);
    expect(nodes[0].start).toBeUndefined();
  });

  it('renders a GFM table with a styled header row', () => {
    const markdown = md(
      '<table><tr><th>구분</th><th>납부</th></tr><tr><td>수입인지</td><td><strong>인지세</strong></td></tr></table>',
    );
    expect(markdown).toContain('| --- | --- |');
    const [table] = render(markdown);
    const body = (table.table as Node).body as Node[][];
    expect(body[0]).toEqual([
      { text: '구분', style: 'tableHeader' },
      { text: '납부', style: 'tableHeader' },
    ]);
    expect(body[1]).toEqual([{ text: '수입인지' }, { text: [{ text: '인지세', bold: true }] }]);
    expect(allText(table)).not.toContain('|');
  });

  it('keeps an escaped pipe inside a table cell as content', () => {
    const markdown = md('<table><tr><th>a</th></tr><tr><td>x | y</td></tr></table>');
    expect(markdown).toContain('\\|');
    const [table] = render(markdown);
    const body = (table.table as Node).body as Node[][];
    expect(body[1]).toEqual([{ text: 'x | y' }]);
  });

  it('keeps a literal underscore-only line as text, not a rule', () => {
    const markdown = md('<p>___</p>');
    expect(markdown).toBe('\\___');
    expect(render('___')).toEqual([{ text: '___', margin: [0, 2, 0, 2] }]);
    expect(render(markdown)).toEqual([{ text: '___', margin: [0, 2, 0, 2] }]);
  });

  it('renders a horizontal rule as a drawn line, not three dashes', () => {
    const [rule] = render(md('<hr>'));
    expect(rule.canvas).toBeDefined();
    expect(allText(rule)).toBe('');
  });

  it('still renders a fenced code block without its fences', () => {
    const nodes = render('before\n\n```py\nx = 1\n```\n\nafter');
    expect(nodes.map((n) => n.text)).toEqual(['before', 'x = 1', 'after']);
    expect(nodes[1].style).toBe('code');
  });

  it('leaves an unterminated fence as prose rather than swallowing the rest', () => {
    const nodes = render('```py\nx = 1');
    expect(nodes.every((n) => n.style !== 'code')).toBe(true);
    expect(allText(nodes)).toContain('x = 1');
  });
});

describe('escaped markers stay literal', () => {
  // `escapeMarkdownText` protects a leading block marker in page text; the renderer
  // classifies blocks BEFORE undoing those escapes, so the line stays a paragraph and
  // the backslash never reaches the page.
  it.each([
    ['<p># not a heading</p>', '# not a heading'],
    ['<p>- not a bullet</p>', '- not a bullet'],
    ['<p>&gt; not a quote</p>', '> not a quote'],
    ['<p>1. not a list</p>', '1. not a list'],
    ['<p>--- not a rule</p>', '--- not a rule'],
  ])('keeps %s as one prose paragraph', (html, expected) => {
    const markdown = md(html);
    expect(markdown).toContain('\\');
    const nodes = render(markdown);
    expect(nodes).toHaveLength(1);
    expect(nodes[0].text).toBe(expected);
  });
});

describe('the reported ChatGPT export', () => {
  // The body that produced the reported PDF: bold markers on the page, a quote block,
  // and a citation link with a favicon. Nothing Markdown-shaped may survive.
  const body = [
    '맞음. **아파트 분양계약을 체결할 때도 수입인지가 필요**함.',
    '',
    '> 수입인지 → **국가의 인지세** 납부',
    '',
    '- 계약금 납부',
    '- **전자수입인지 구매**',
    '',
    '[![](https://www.google.com/s2/favicons?domain=x&sz=128)국세법령정보시스템+1](https://taxlaw.nts.go.kr/qt/USEQTA002P.do?ntstDcmId=1)',
  ].join('\n');

  it('leaves no Markdown marker anywhere in the rendered tree', () => {
    const text = allText(render(body));
    for (const marker of ['**', '](', '![', '> ', '- ']) {
      expect(text).not.toContain(marker);
    }
  });

  it('carries the citation href onto a link run', () => {
    const flat = JSON.stringify(render(body));
    expect(flat).toContain('"link":"https://taxlaw.nts.go.kr/qt/USEQTA002P.do?ntstDcmId=1"');
    expect(flat).toContain('"bold":true');
  });

  it('is deterministic — the same body renders deep-equal twice', () => {
    expect(renderMarkdown(body)).toEqual(renderMarkdown(body));
  });
});

// The renderer half of the PR #77/#78 fidelity fixes. Driven through the real
// serializer wherever it can emit the shape, per the note at the top of this file.
describe('serializer/renderer fidelity', () => {
  it('keeps line-leading wide inline code separate from a following block', () => {
    const markdown = md('<p><code>``</code> marks a double backtick.</p><pre><code class="language-js">alert(1)</code></pre>');
    expect(render(markdown)).toMatchObject([
      { text: [{ text: '``', style: 'inlineCode' }, { text: ' marks a double backtick.' }] },
      { text: 'alert(1)', style: 'code' },
    ]);
  });

  it('pairs an inline code span whose source held a newline', () => {
    const markdown = md('<p>x <code>a\nb</code> y</p>');
    expect(markdown).toBe('x `a b` y');
    expect(runs(markdown)).toEqual([
      { text: 'x ' },
      { text: 'a b', style: 'inlineCode' },
      { text: ' y' },
    ]);
  });

  it('keeps two touching code spans as one code run instead of splitting them', () => {
    const markdown = md('<p><code>k</code><code>k</code></p>');
    expect(runs(markdown)).toEqual([{ text: 'kk', style: 'inlineCode' }]);
  });

  it('keeps a pipe inside inline code inside a table cell in its own column', () => {
    const markdown = md('<table><tr><th>h</th></tr><tr><td><code>a|b</code></td></tr></table>');
    const [table] = render(markdown);
    const body = (table.table as Node).body as Node[][];
    // One column, not two: the escaped pipe is content, and the backslash the escape
    // added is table syntax that must not reach the page.
    expect(body[1]).toHaveLength(1);
    expect(allText(table)).toBe('ha|b');
  });

  it('follows a link destination that holds an unbalanced paren to its full length', () => {
    const markdown = md('<p><a href="https://e.com/a)b">t</a></p>');
    expect(markdown).toBe('[t](<https://e.com/a)b>)');
    expect(runs(markdown)).toEqual([{ text: 't', link: 'https://e.com/a)b', style: 'link' }]);
  });

  it('preserves repeated and Unicode spaces in the PDF link target', () => {
    const markdown = md('<p><a href="https://e.com/a  b\u3000c.pdf">t</a></p>');
    expect(runs(markdown)).toEqual([{ text: 't', link: 'https://e.com/a%20%20b%E3%80%80c.pdf', style: 'link' }]);
  });

  it('reads the percent-encodings the serializer puts inside an angle destination back verbatim', () => {
    // `linkDestination` percent-encodes `<`, `>` and `\` rather than backslash-escaping
    // them, on the stated invariant that neither reader unescapes a destination on the
    // way back in. Pin it: the renderer must hand pdfmake the encoded characters
    // untouched, so the URL the reader clicks is the one the page had.
    const markdown = md('<p><a href="https://e.com/a)b\\">t</a></p>');
    expect(markdown).toBe('[t](<https://e.com/a)b%5C>)');
    expect(runs(markdown)).toEqual([{ text: 't', link: 'https://e.com/a)b%5C', style: 'link' }]);

    const angled = md('<p><a href="https://e.com/a>b)c">t</a></p>');
    expect(runs(angled)).toEqual([{ text: 't', link: 'https://e.com/a%3Eb)c', style: 'link' }]);
  });

  it('shows a table whose every cell is empty instead of dropping it', () => {
    // `tableNode` cannot build a grid with zero columns, but a silently vanished
    // block is the empty output Golden Principle #4 rules out — so the rows fall
    // through to prose and the reader still sees them. Hand-written: the serializer
    // does not emit this shape.
    const nodes = render('|\n| --- |');
    expect(nodes).toHaveLength(1);
    expect(allText(nodes)).toContain('|');
  });
});

// Regressions the PR #82 review panel found in the first pass of these fixes.
describe('serializer/renderer fidelity — review-panel regressions', () => {
  it('keeps a backslash that precedes a pipe inside table-cell code', () => {
    // The first pass escaped over the finished cell string, which cannot tell a
    // backslash escapeMarkdownText added from one the page showed — the renderer then
    // stripped the page's own backslash. Escape and undo now mirror each other.
    const markdown = md('<table><tr><th>h</th></tr><tr><td><code>a\\|b</code></td></tr></table>');
    const [table] = render(markdown);
    const body = (table.table as Node).body as Node[][];
    expect(body[1]).toHaveLength(1);
    expect(allText(table)).toBe('ha\\|b');
  });

  it('keeps a backslash that precedes no pipe inside table-cell code', () => {
    const markdown = md('<table><tr><th>h</th></tr><tr><td><code>C:\\path</code></td></tr></table>');
    expect(allText(render(markdown))).toBe('hC:\\path');
  });

  it('keeps two backslashes before a pipe inside table-cell code', () => {
    const markdown = md('<table><tr><th>h</th></tr><tr><td><code>a\\\\|b</code></td></tr></table>');
    const [table] = render(markdown);
    expect((((table.table as Node).body as Node[][])[1])).toHaveLength(1);
    expect(allText(table)).toBe('ha\\\\|b');
  });

  it('leaves a code span outside a table unescaped', () => {
    const markdown = md('<p><code>a\\|b</code></p>');
    expect(runs(markdown)).toEqual([{ text: 'a\\|b', style: 'inlineCode' }]);
  });

  it('does not print the delimiter row when an unbuildable table falls back to prose', () => {
    // `| --- |` is layout, not content — the fallback must leave it out the way the
    // table path does.
    const nodes = render('|\n| --- |');
    expect(nodes).toHaveLength(1);
    expect(allText(nodes)).toBe('|');
  });

  it('merges code spans a provider wrapped in spans', () => {
    const markdown = md('<p><span><code>k</code></span><span><code>k</code></span></p>');
    expect(runs(markdown)).toEqual([{ text: 'kk', style: 'inlineCode' }]);
  });

  it('consumes an angle-wrapped image destination whole', () => {
    // The serializer wraps an unbalanced-paren src the way it wraps an href; the
    // renderer must follow it to the closing `)` instead of stopping inside the URL
    // and leaking `>)` into the prose.
    const markdown = md('<p>before <img src="https://e.com/a)b" alt="a chart"> after</p>');
    expect(markdown).toBe('before ![a chart](<https://e.com/a)b>) after');
    expect(allText(render(markdown))).toBe('before a chart after');
  });

  it('keeps a code span whose body ends with a backslash', () => {
    // CommonMark has no escapes inside a code span, so the closing backtick pairs even
    // when a backslash precedes it. Hits Windows paths, LaTeX and regexes.
    const markdown = md('<p>path <code>C:\\</code> end</p>');
    expect(runs(markdown)).toEqual([
      { text: 'path ' },
      { text: 'C:\\', style: 'inlineCode' },
      { text: ' end' },
    ]);
  });

  it('still refuses to open a span on an escaped backtick', () => {
    // `\`` in prose is a literal backtick the reader saw, not a delimiter.
    expect(allText(render('a \\` b \\` c'))).toBe('a ` b ` c');
  });

  it('lets an escaped backtick close a span, as CommonMark requires', () => {
    // The other half of the rule the lookbehind used to break: a code span has no
    // escapes inside it, so the `\`` that ends this body is the closing fence.
    expect(runs('a `b \\` c')).toEqual([{ text: 'a ' }, { text: 'b \\', style: 'inlineCode' }, { text: ' c' }]);
  });

  it('still refuses a closing run longer than the opening one', () => {
    // CommonMark pairs equal-length runs only; `` ` `` never closes against ``` `` ```.
    expect(allText(render('a `b`` c'))).toBe('a `b`` c');
  });
});

describe('list, table and atom edge shapes', () => {
  // Hand-written Markdown below: each shape is one the serializer does not emit today
  // (a tab indent, a row with no closing pipe) but that a list/table must still read.

  it('keeps a loose item whose continuation follows a blank line in one list', () => {
    const nodes = render('- a\n\n  second paragraph\n- b');
    const [list] = nodes as unknown as Array<{ ul: unknown[] }>;
    expect(nodes).toHaveLength(1);
    expect(list.ul).toHaveLength(2);
    expect(allText(list.ul[0])).toBe('asecond paragraph');
  });

  it('ends a list cleanly when the text trails off in blank lines', () => {
    const nodes = render('- a\n- b\n\n\n');
    expect(nodes).toHaveLength(1);
    expect(allText(nodes)).toBe('ab');
  });

  it('strips a tab continuation indent from a fenced block inside a list item', () => {
    const [list] = render('1. step\n\n\t```\n\tcode\n\t```') as Array<{ ol: Array<{ stack: Node[] }> }>;
    expect(list.ol[0].stack[1]).toEqual({ text: 'code', style: 'code' });
  });

  it('keeps the last cell of a row that has no closing pipe', () => {
    const [table] = render('| a | b |\n|---|---|\n| 1 | 2') as Array<{ table: { body: Node[][] } }>;
    expect(table.table.body[1].map((c) => c.text)).toEqual(['1', '2']);
  });

  it('leaves an empty backtick run as literal text', () => {
    // Four backticks pair as an empty span; showing nothing would eat what the page showed.
    expect(allText(render('a ```` b'))).toBe('a ```` b');
  });

  it('does not let a stray backtick inside emphasis break the span', () => {
    expect(runs('**a ` b**')).toEqual([{ text: 'a ` b', bold: true }]);
  });

  it('treats an asterisk in a link label inside bold text as content', () => {
    expect(runs('**a [x*y](https://e.com) b**')).toEqual([
      { text: 'a ', bold: true },
      { text: 'x*y', bold: true, link: 'https://e.com', style: 'link' },
      { text: ' b', bold: true },
    ]);
  });

  it('treats an asterisk in a link label as content when the link opens the bold span', () => {
    // With text before the link, a scan that misreads the preceding word as an atom start
    // happens to land on the link's end anyway; a link at the very start of the body cannot.
    expect(runs('**[x*y](https://e.com)**')).toEqual([
      { text: 'x*y', bold: true, link: 'https://e.com', style: 'link' },
    ]);
  });

  it('treats an asterisk in an image alt inside bold text as content', () => {
    // An empty src is an image but not a link, so only the image atom shields the `*`.
    expect(runs('**a ![x*y]() b**')).toEqual([{ text: 'a x*y b', bold: true }]);
  });
});

describe('emphasis guards', () => {
  it('draws the text as the page showed it', () => {
    expect(runs(md('<p>이<strong>“단어”</strong>를</p>'))).toEqual([
      { text: '이' },
      { text: '“단어”', bold: true },
      { text: '를' },
    ]);
  });

  it('finds the guard past a literal backtick that touches a code span', () => {
    const page = '<p>백틱`<code>x</code>는 <strong>“단어”</strong>를 <code>y</code></p>';
    expect(allText(render(md(page)))).toBe('백틱`x는 “단어”를 y');
  });

  it('hides a guard that ends the body of an emphasis span', () => {
    const page = '<p><strong><em>(</em>“x”</strong>“y<strong><em>(a)</em><em>/</em></strong></p>';
    expect(allText(render(md(page)))).toBe('(“x”“y(a)/');
  });

  it('keeps an empty comment the page showed at the end of bold text', () => {
    expect(allText(render(md('<p><strong>x &lt;!-- --&gt;</strong></p>')))).toBe('x <!-- -->');
    expect(allText(render(md('<p><strong>x <code>&lt;!-- --&gt;</code></strong></p>')))).toBe('x <!-- -->');
  });

  it('keeps star-adjacent comments inside code literal', () => {
    const page = '<p><code>*&lt;!-- --&gt;*</code></p><pre><code>**&lt;!-- --&gt;**</code></pre>';
    expect(allText(render(md(page)))).toBe('*<!-- -->***<!-- -->**');
  });

  it('keeps an empty comment the page itself showed, in prose and in code', () => {
    const page = '<p>&lt;!-- --&gt; <code>&lt;!-- --&gt;</code></p><pre><code>&lt;!-- --&gt;</code></pre>';
    expect(allText(render(md(page)))).toBe('<!-- --> <!-- --><!-- -->');
  });
});
