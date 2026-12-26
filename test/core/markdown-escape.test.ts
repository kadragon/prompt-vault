import { describe, it, expect } from 'vitest';
import { escapeMarkdownBlock, escapeMarkdownText, splitEmphasisGuards } from '../../src/core/markdown-escape';

describe('splitEmphasisGuards', () => {
  it('keeps a file name that spells a guard, and is not misled by a backtick in one', () => {
    for (const title of ['it`s', 'a ``` b']) {
      const marker = `[File: draft<!-- -->final.txt]\n\n[Artifact: ${title} (MD)]`;
      const rest = '\n\n```\nx\n```\n\n`c`';
      expect(splitEmphasisGuards(`${marker}\n\n**a:**<!-- -->b${rest}`).text).toBe(`${marker}\n\n**a:**b${rest}`);
    }
  });

  it('keeps one in a code block that holds blank lines, in a list or not', () => {
    const block = '- item\n\n  ```js\n  *<!-- -->*\n\n  *<!-- -->*\n  ```\n\n```\n```\n\n````\n```\n\n*<!-- -->*\n````';
    expect(splitEmphasisGuards(`${block}\n\n이<!-- -->**“a”**`).text).toBe(`${block}\n\n이**“a”**`);
  });
});

describe('escapeMarkdownText', () => {
  describe('backslash', () => {
    it('escapes a literal backslash so it is not consumed as an escape', () => {
      // `a\*b` must survive as literal `a\*b`, not render `a*b`.
      expect(escapeMarkdownText('a\\*b')).toBe('a\\\\\\*b');
    });

    it('does not double a pre-existing backslash-bracket', () => {
      // `\[` used to become `\\[`; now the backslash is escaped first → `\\\[`,
      // which renders literal `\[`.
      expect(escapeMarkdownText('\\[')).toBe('\\\\\\[');
    });

    it('escapes a Windows path backslash', () => {
      expect(escapeMarkdownText('C:\\path')).toBe('C:\\\\path');
    });
  });

  it('escapes the opening of a literal comment or declaration, which would hide the text after it', () => {
    expect(escapeMarkdownText('a <!-- --> b')).toBe('a \\<!-- --> b');
    expect(escapeMarkdownText('a < b <!DOCTYPE html>')).toBe('a < b \\<!DOCTYPE html>');
    expect(escapeMarkdownText('a <', false, ' ', '!')).toBe('a \\<');
    expect(escapeMarkdownText('a < ! b <br>')).toBe('a < ! b \\<br>');
  });

  describe('inline structure characters', () => {
    it('escapes backtick, open and close brackets anywhere', () => {
      expect(escapeMarkdownText('see [1] and `x`')).toBe('see \\[1\\] and \\`x\\`');
    });

    it('escapes a pipe (GFM table cell delimiter) at the source', () => {
      expect(escapeMarkdownText('a | b')).toBe('a \\| b');
    });

    it('escapes a pipe after a backslash without double-escaping the backslash', () => {
      // `a\|b`: backslash escaped first, then the pipe — renders literal `a\|b`.
      expect(escapeMarkdownText('a\\|b')).toBe('a\\\\\\|b');
    });
  });

  describe('emphasis and strikethrough (flanking)', () => {
    it('escapes surrounding emphasis asterisks', () => {
      expect(escapeMarkdownText('*emph*')).toBe('\\*emph\\*');
    });

    it('escapes surrounding emphasis underscores', () => {
      expect(escapeMarkdownText('_emph_')).toBe('\\_emph\\_');
    });

    it('treats ^ as punctuation, so an underscore after it still opens emphasis', () => {
      // `^` is a Unicode symbol (Sk), not punctuation (P), so only the ASCII range
      // makes `^_a` read as an opener rather than an intraword underscore.
      expect(escapeMarkdownText('^_a')).toBe('^\\_a');
    });

    it('does NOT treat letters or digits as punctuation around an underscore', () => {
      expect(escapeMarkdownText('FOO_BAR')).toBe('FOO_BAR');
      expect(escapeMarkdownText('v1_2')).toBe('v1_2');
    });

    it('escapes a strikethrough run', () => {
      expect(escapeMarkdownText('~~strike~~')).toBe('\\~\\~strike\\~\\~');
    });

    it('does NOT escape an intraword underscore (snake_case)', () => {
      expect(escapeMarkdownText('snake_case')).toBe('snake_case');
      expect(escapeMarkdownText('a_b_c')).toBe('a_b_c');
    });

    it('escapes intraword asterisks that CommonMark would read as emphasis', () => {
      // `2*3*4` would otherwise render `2<em>3</em>4`; escaping keeps it literal.
      expect(escapeMarkdownText('2*3*4')).toBe('2\\*3\\*4');
    });

    it('escapes a lone glob asterisk (accepted flanking-only over-escape)', () => {
      // Renders identically to `*.txt`; documents the cosmetic backslash.
      expect(escapeMarkdownText('*.txt')).toBe('\\*.txt');
    });

    it('treats full-width CJK punctuation as flanking context', () => {
      // `（ ）` (U+FF08/FF09) count as punctuation so the underscores flank and
      // are escaped, instead of rendering `_literal_` as emphasis after export.
      expect(escapeMarkdownText('（_literal_）')).toBe('（\\_literal\\_）');
    });

    it('still leaves an intraword underscore alone between CJK letters', () => {
      expect(escapeMarkdownText('한글_variable')).toBe('한글_variable');
    });

    it('escapes an edge delimiter against a threaded neighbor char', () => {
      // `_<span>literal</span>_`: each `_` is its own text node. Threading the
      // real neighbor ('l') across the inline boundary makes both flank and escape,
      // instead of the whitespace-sentinel default leaving them as emphasis.
      expect(escapeMarkdownText('_', false, ' ', 'l')).toBe('\\_');
      expect(escapeMarkdownText('_', false, 'l', ' ')).toBe('\\_');
    });

    it('leaves an edge delimiter alone when the threaded neighbor is whitespace', () => {
      // Default sentinels (standalone edge) — no flanking, no escape. Regression
      // guard: threading must not escape a genuinely non-flanking delimiter.
      expect(escapeMarkdownText('_', false, ' ', ' ')).toBe('_');
    });
  });

  describe('leading block markers (atLineStart)', () => {
    it('escapes leading bullet and heading markers only at line start', () => {
      expect(escapeMarkdownText('- item', true)).toBe('\\- item');
      expect(escapeMarkdownText('# head', true)).toBe('\\# head');
      expect(escapeMarkdownText('> quote', true)).toBe('\\> quote');
      expect(escapeMarkdownText('1. list', true)).toBe('1\\. list');
    });

    it('does not escape a leading marker mid-line', () => {
      expect(escapeMarkdownText('- item', false)).toBe('- item');
      expect(escapeMarkdownText('~~~', false)).toBe('~~~');
    });

    it('leaves short tilde runs and existing inline escapes alone', () => {
      expect(escapeMarkdownText('~~', true)).toBe('~~');
      expect(escapeMarkdownText('~~~js', true)).toBe('\\~\\~\\~js');
    });

    it('leaves a decimal alone', () => {
      expect(escapeMarkdownText('1.23 is a float', true)).toBe('1.23 is a float');
    });

    it('escapes an ordered marker with nothing after it', () => {
      // A bare `1.` is an empty list item; the lookahead accepts end-of-run too.
      expect(escapeMarkdownText('1.', true)).toBe('1\\.');
      expect(escapeMarkdownText('2)', true)).toBe('2\\)');
    });
  });
});

// Plain page text an adapter read with `textContent`. `Message.content` is Markdown by
// contract, so this text has to survive as the literal characters the reader saw.
describe('escapeMarkdownBlock', () => {
  it('escapes processing instructions so plain PHP cannot hide later turns', () => {
    expect(escapeMarkdownBlock('<?php\necho 1;')).toBe('\\<?php\necho 1;');
  });

  it('keeps a literal host placeholder visible after a scheme', () => {
    expect(escapeMarkdownBlock('https://<host>/path')).toBe('https://\\<host>/path');
  });

  it('keeps literal HTML tags from opening raw HTML in the exported conversation', () => {
    expect(escapeMarkdownBlock('<pre>\n<TEXTAREA rows="2">\n<div>text</div>'))
      .toBe('\\<pre>\n\\<TEXTAREA rows="2">\n\\<div>text\\</div>');
    expect(escapeMarkdownBlock('1 < 2 > 0 <https://example.org> <a@example.org>'))
      .toBe('1 < 2 > 0 <https://example.org> <a@example.org>');
  });

  it('keeps literal character references visible without escaping ordinary ampersands', () => {
    expect(escapeMarkdownBlock('R&D && &lt;&nbsp; &#65; &#x41; &#X1F600; &amp'))
      .toBe('R&D && \\&lt;\\&nbsp; \\&#65; \\&#x41; \\&#X1F600; &amp');
  });

  it('keeps character reference escapes out of autolinks', () => {
    const urls = 'https://example.org/?a=1&amp;b=2 www.example.org/&#65; <mailto:a@b.org?subject=&lt;>';
    expect(escapeMarkdownBlock(`&lt; ${urls} &gt;`)).toBe(`\\&lt; ${urls} \\&gt;`);
  });

  it('keeps query parameters intact after an underscore or digit before the scheme', () => {
    const url = 'https://example.org/?a=1&amp;b=2';
    expect(escapeMarkdownBlock(`_${url} note_`)).toBe(`\\_${url} note\\_`);
    expect(escapeMarkdownBlock(`2${url}`)).toBe(`2${url}`);
  });

  it('escapes an underscore rule only on a line of its own', () => {
    expect(escapeMarkdownBlock('___\n  _ _ _\n__\n___ here\ninline ___'))
      .toBe('\\___\n  \\_ _ _\n__\n___ here\ninline ___');
  });

  it('distinguishes a self-closing tag from a slash in an email autolink', () => {
    expect(escapeMarkdownBlock('<br/> <a/b@example.org>')).toBe('\\<br/> <a/b@example.org>');
  });

  it('keeps a tag escape out of the preceding GFM autolink', () => {
    for (const url of ['https://api.example.com/users/', 'http://example.org/', 'ftp://example.org/', 'www.example.org/']) {
      expect(escapeMarkdownBlock('GET ' + url + '<id>')).toBe('GET ' + url + '<id>');
      expect(escapeMarkdownBlock(url + ' <pre>')).toBe(url + ' \\<pre>');
    }
  });

  it('escapes emphasis a user typed literally', () => {
    expect(escapeMarkdownBlock('**literal**')).toBe('\\*\\*literal\\*\\*');
  });

  it('escapes a block marker on every line, not just the first', () => {
    // The single-call form treats only the first line as a line start, which is right
    // for inline serialization and wrong for a multi-line pre-wrap block.
    expect(escapeMarkdownBlock('- one\n- two')).toBe('\\- one\n\\- two');
  });

  it('escapes a heading marker and an ordered-list marker per line', () => {
    expect(escapeMarkdownBlock('# note\n1. first')).toBe('\\# note\n1\\. first');
  });

  it('keeps a literal tilde fence from swallowing later messages', () => {
    expect(escapeMarkdownBlock('separator\n~~~')).toBe('separator\n\\~~~');
    expect(escapeMarkdownBlock('   ~~~~ js')).toBe('   \\~~~~ js');
    expect(escapeMarkdownBlock('inline ~~~ separator')).toBe('inline ~~~ separator');
  });

  it('preserves blank lines so paragraph breaks survive', () => {
    expect(escapeMarkdownBlock('one\n\ntwo')).toBe('one\n\ntwo');
  });

  it('leaves text with nothing significant unchanged', () => {
    expect(escapeMarkdownBlock('just words\nand more')).toBe('just words\nand more');
  });
});

// Block constructs only a whole line can form, so escapeMarkdownText does not cover
// them — they became reachable when literal page text started routing through
// escapeMarkdownBlock. Found by the PR #82 review panel.
describe('escapeMarkdownBlock — whole-line constructs', () => {
  it('escapes a setext underline so a typed line does not become a heading', () => {
    expect(escapeMarkdownBlock('Title\n===')).toBe('Title\n\\===');
    // The `-` form is already covered by the bullet-marker escape.
    expect(escapeMarkdownBlock('Title\n---')).toBe('Title\n\\---');
  });

  it('leaves an equals sign that is not a whole-line run alone', () => {
    expect(escapeMarkdownBlock('a = b')).toBe('a = b');
    expect(escapeMarkdownBlock('=== not alone')).toBe('=== not alone');
  });

  it('keeps a four-space indent from opening a code block', () => {
    expect(escapeMarkdownBlock('    indented')).toBe('\u00a0   indented');
    expect(escapeMarkdownBlock('   three spaces')).toBe('   three spaces');
  });

  it('keeps the escape on an indented setext underline out of a code block', () => {
    expect(escapeMarkdownBlock('Title\n\n    ====')).toBe('Title\n\n\u00a0   \\====');
  });

  it('keeps a leading tab from opening a code block', () => {
    // A tab advances to the next multiple of four columns, so these all reach the
    // same indent four spaces do.
    expect(escapeMarkdownBlock('\tindented')).toBe('\u00a0   indented');
    expect(escapeMarkdownBlock(' \tindented')).toBe('\u00a0   indented');
    expect(escapeMarkdownBlock('   \tindented')).toBe('\u00a0   indented');
  });
});
