import { afterEach, describe, it, expect, vi } from 'vitest';
import { Window } from 'happy-dom';
import { collectVirtualizedTurns, extract } from '../../../src/adapters/claude';
import { ExtractionError } from '../../../src/core/errors';
import { selectors } from '../../../src/adapters/claude/selectors';
import {
  ERR_CLAUDE_COMPLETION_MARKER_MISSING,
  ERR_CLAUDE_CONVERSATION_CHANGED,
  ERR_CLAUDE_STREAMING_SETTLE_TIMED_OUT,
  ERR_CLAUDE_TURN_INDEX_MISSING,
  ERR_TURNS_UNREADABLE,
  errClaudeUnreadableRowsMessage,
} from '../../../src/strings';

// Model Claude's *recycling* virtualization, the shape live measurement found on
// 2026-07-25 (docs/live-dom-verification.md → Claude): the container reports its full
// height up front, but only the turn nodes whose fixed-height band intersects the current
// viewport exist in the DOM — earlier AND later turns are removed, not merely emptied.
// This is the worst case for the walk: a single jump to either end renders only that
// window, so the walk must STEP through every window to see every turn.
//
// Each turn sits in its own `[data-index]` row, and its `data-index` is its conversation
// position (live: contiguous, 0-based, and stable across a full up-then-down walk — zero
// index→role conflicts).
//
// One turn node per row is the COMMON case, not a guarantee: a 56-row conversation measured
// live 2026-07-25 held 54 such rows, one row with four turn nodes, and one with none (an
// attachment-only user turn). The `extraNodes` and `attachments` flags below model those two
// shapes, so the default 1:1 turn here is a convenience, not an assumption under test.
interface Turn {
  role: 'user' | 'assistant';
  content: string;
  /** Renders hollow until fully inside the viewport — content arrives on a later sighting. */
  skeleton?: boolean;
  /**
   * Renders a TRUNCATED prefix for the first few record() rounds, then the whole thing —
   * the shape of a response still streaming when the export started. Deliberately keyed to
   * elapsed rounds, NOT to scroll position: a real response grows with wall time whether or
   * not the walk is looking at it, and a position-keyed fake can miss the bug entirely
   * (a turn whose first sighting already lands fully inside the viewport is never seen
   * mid-stream).
   */
  partial?: boolean;
  /** Empty at every scroll position: genuinely unreadable, must fail loud. */
  neverFills?: boolean;
  /** Row renders without a `data-index`, so the turn has no stable key. */
  unindexed?: boolean;
  /** A user turn holding only a pasted image: no text node, but an `<img>`. */
  imageOnly?: boolean;
  /** Extra turn nodes rendered inside the SAME indexed row as this turn. */
  extraNodes?: string[];
  /** Row renders with this index instead of its position — used to punch a hole. */
  indexOverride?: number;
  /**
   * A user turn holding ONLY file attachments. Live (2026-07-25, row 50 of 56): such a row
   * renders NO `user-message` node — the tiles sit beside the action bar — so the turn query
   * matches nothing and the row must be read off its thumbnails instead. Values are the
   * `alt` texts; an empty string models a tile that rendered without one.
   *
   * Shorthand for `tiles` in the preview-tile shape; give `tiles` directly to model the file
   * card, or to interleave the two.
   */
  attachments?: string[];
  /**
   * Attachment tiles on this row in DOCUMENT order, across BOTH shapes Claude was measured
   * rendering (2026-07-29). Combining them in one ordered list is the point: a row can hold
   * either shape, and the adapter must report them in the order they appear rather than
   * grouping by shape.
   *
   * A tile row that ALSO has `content` models a mixed turn — text plus a file, which renders
   * a `user-message` node AND tiles beside it.
   */
  tiles?: Tile[];
  /**
   * Suppress the user-exclusive edit control on an `attachments` row, so it cannot be
   * attributed to the user. Such a row must stay unclaimed and fail loud, not be guessed at.
   */
  noEditBar?: boolean;
  /**
   * An EXPANDED extended-thinking block: a second `.standard-markdown` in the same row,
   * holding this text and rendered BEFORE the answer (live 2026-07-29: `md[0]` thinking,
   * `md[1]` answer). It is distinguished by an ancestor carrying `data-timeline-text`.
   */
  thinking?: string;
  /** Render the thinking block as the row's ONLY turn node — a turn still generating. */
  thinkingOnly?: boolean;
  /**
   * Render thinking-only for the first N record() rounds, then thinking AND the answer — the
   * TRANSITION a fixed `thinkingOnly` flag cannot express. Keyed to elapsed rounds rather than
   * scroll position for the same reason `partial` is: a response finishes on wall time whether
   * or not the walk happens to be looking at that row.
   *
   * Put it on the LAST turn. Round-keying alone does not make a turn observable: the walk starts
   * at the bottom, so an early-index row is off-screen for the first rounds and is not seen until
   * well past N — by which time the fake already renders the settled shape and the test passes
   * against broken code. Same trap `partial` documents at its own test below; it caught this flag
   * too, on its first draft.
   */
  thinkingUntilRound?: number;
  /** Omit the measured stream wrapper from the assistant row. */
  streamMissing?: boolean;
  /** Keep the measured stream wrapper true forever to exercise the bounded wait. */
  streamNeverSettles?: boolean;
  /**
   * Marked as generating with no `.standard-markdown` at all for the first N record() rounds,
   * then the finished answer. Whether the live page passes through this state is unmeasured.
   */
  noTextUntilRound?: number;
  /** The row exists but renders nothing at all, marker included, for the first N record() rounds. */
  bareUntilRound?: number;
  /** Stays rendered at every scroll position, as the row being written does live (2026-08-09). */
  alwaysRendered?: boolean;
  /** A measured assistant artifact card outside `.standard-markdown`. */
  artifact?: { title: string; kind: string };
}

/**
 * One attachment tile. `tile` is the preview shape (name on the thumbnail's `alt`), `card`
 * the file-card shape (name in the card's `h3`, and no `<img>` in the row at all). Live
 * measurement could not establish what selects between them — a PNG produced each — so both
 * must be read (docs/live-dom-verification.md → Claude → 2026-07-29).
 */
interface Tile {
  shape: 'tile' | 'card';
  name: string;
}

/** The combined query the adapter runs against a row to find tiles of either shape. */
const ATTACHMENT_TILES = 'button > img[alt], [data-testid="file-thumbnail"] h3';

const tilesOf = (t: Turn): Tile[] =>
  t.tiles ?? (t.attachments ?? []).map((name) => ({ shape: 'tile' as const, name }));

const hasTiles = (t: Turn): boolean => tilesOf(t).length > 0;

const TURN_H = 100;
// How many record() rounds a `partial` turn stays mid-stream. Kept low enough that the
// walk is guaranteed to see the turn again after it finishes.
const STREAMING_ROUNDS = 2;

/**
 * How many rows the conversation declares in total, via the `aria-setsize` every live row
 * carries (2026-07-25: 112/112 rows across four conversations). A function of the round
 * number models a total that CHANGES mid-walk, which happens when a message lands while the
 * export is running. `null` (the default) models rows that declare nothing, so every test
 * predating the oracle keeps exercising the un-declared path.
 */
type SetSize = number | null | ((round: number) => number | null);

function makeWindowedDoc({
  turns,
  clientHeight = 250,
  stuckScroll = false,
  startAtBottom = true,
  setSize = null,
}: {
  turns: Turn[];
  clientHeight?: number;
  stuckScroll?: boolean;
  startAtBottom?: boolean;
  setSize?: SetSize;
}): Document {
  const scrollHeight = turns.length * TURN_H;
  let top = startAtBottom ? Math.max(0, scrollHeight - clientHeight) : 0;
  // One `record()` call = one `querySelectorAll` that returns turn nodes = one round.
  let rounds = 0;
  const container = {
    clientHeight,
    scrollHeight,
    // Every row sits inside the scroll container, as it does live.
    contains: (): boolean => true,
    get scrollTop(): number {
      return top;
    },
    set scrollTop(v: number) {
      // A stuck container ignores scroll writes (never advances toward either end).
      // Clamped like a real scroll port: a walk waiting at the bottom must not scroll past the rows.
      if (!stuckScroll) top = Math.max(0, Math.min(v, container.scrollHeight - clientHeight));
    },
  };

  const intersects = (i: number): boolean => {
    if (turns[i].alwaysRendered) return true;
    const t = i * TURN_H;
    return t < container.scrollTop + container.clientHeight && t + TURN_H > container.scrollTop;
  };
  const fullyInside = (i: number): boolean => {
    const t = i * TURN_H;
    return t >= container.scrollTop && t + TURN_H <= container.scrollTop + container.clientHeight;
  };

  // The virtualizer row wrapping turn `i`. Rows are what carry `data-index`; the adapter
  // reads them both directly (to learn which positions rendered at all) and via
  // `turnNode.closest('[data-index]')`.
  const declaredTotal = (): number | null =>
    typeof setSize === 'function' ? setSize(rounds) : setSize;

  const isBare = (t: Turn): boolean => t.bareUntilRound !== undefined && rounds <= t.bareUntilRound;
  const awaitingText = (t: Turn): boolean =>
    isBare(t) || (t.noTextUntilRound !== undefined && rounds <= t.noTextUntilRound);

  const streamValue = (t: Turn): 'true' | 'false' => {
    if (t.streamNeverSettles || awaitingText(t)) return 'true';
    const generating =
      (t.partial && rounds <= STREAMING_ROUNDS) ||
      t.thinkingOnly === true ||
      (t.thinkingUntilRound !== undefined && rounds <= t.thinkingUntilRound);
    return generating ? 'true' : 'false';
  };

  // One row OBJECT per position, shared by every node in it. Identity matters: the real
  // `closest('[data-index]')` returns the same element from every node in a row, and code that
  // groups nodes by row (the thinking-block filter) compares those references. Handing out a
  // fresh object per call would make two nodes in one row look like two rows.
  const rowCache = new Map<number, ReturnType<typeof buildRow>>();
  const makeRow = (t: Turn, i: number): ReturnType<typeof buildRow> => {
    let row = rowCache.get(i);
    if (!row) {
      row = buildRow(t, i);
      rowCache.set(i, row);
    }
    return row;
  };

  const buildRow = (t: Turn, i: number) => ({
    // The virtualizer row is a wrapper, never a turn node itself.
    matches: (): boolean => false,
    getAttribute: (name: string): string | null =>
      name === 'data-index' && !t.unindexed ? String(t.indexOverride ?? i) : null,
    // Only an attachment row carries tiles and the user-exclusive edit control; every other
    // row answers both queries empty, exactly as a prose row does live. The `role="article"`
    // wrapper is the reverse: live, EVERY row has one, so it answers on any row that declares
    // a total at all.
    querySelector: (sel: string): unknown => {
      if (sel === '[role="article"][aria-setsize]') {
        const total = declaredTotal();
        return total === null
          ? null
          : {
              getAttribute: (name: string): string | null =>
                name === 'aria-setsize' ? String(total) : null,
            };
      }
      if (sel === '[data-testid="action-bar-edit"]') return hasTiles(t) && !t.noEditBar ? {} : null;
      const holdsTurn = !awaitingText(t) && !(hasTiles(t) && !t.content);
      if (sel === selectors.turn) return holdsTurn ? {} : null;
      if (sel === `${selectors.messageArticle}, ${selectors.turn}`) {
        return holdsTurn || declaredTotal() !== null ? {} : null;
      }
      if (sel === `${selectors.turn}, ${selectors.userActionBar}`) {
        return holdsTurn || (hasTiles(t) && !t.noEditBar) ? {} : null;
      }
      if (sel === selectors.assistantMarkdown) return t.role === 'assistant' && !awaitingText(t) ? {} : null;
      if (sel === selectors.streamMarker && t.role === 'assistant' && !t.streamMissing && !isBare(t)) {
        return {
          getAttribute: (name: string): string | null =>
            name === selectors.streamStateAttr ? streamValue(t) : null,
          querySelector: (nested: string): unknown =>
            nested === selectors.assistantMarkdown && !awaitingText(t) ? {} : null,
        };
      }
      return null;
    },
    // Both tile shapes come back from ONE query, in the order they were declared — so an
    // adapter that grouped by shape instead of preserving document order is visible here.
    querySelectorAll: (sel: string): unknown[] => {
      if (sel === selectors.turn) return awaitingText(t) || !t.content ? [] : [{ textContent: t.content, closest: () => null }];
      if (sel === ATTACHMENT_TILES) {
        return tilesOf(t).map((tile) => ({
          matches: (s: string): boolean => s === 'button > img[alt]' && tile.shape === 'tile',
          getAttribute: (name: string): string | null =>
            name === 'alt' && tile.shape === 'tile' ? tile.name : null,
          // The card carries its name as the `h3`'s text, not an attribute.
          textContent: tile.shape === 'card' ? tile.name : '',
        }));
      }
      if (sel === selectors.artifactCard && t.artifact) {
        return [
          {
            querySelectorAll: (nested: string): unknown[] => {
              if (nested === selectors.artifactTitle) return [{ textContent: t.artifact?.title ?? '' }];
              if (nested === selectors.artifactKind) return [{ textContent: t.artifact?.kind ?? '' }];
              return [];
            },
          },
        ];
      }
      return [];
    },
  });

  const makeNode = (t: Turn, i: number, override?: string, thinking = false) => {
    const hydrated = (): boolean => (t.skeleton ? fullyInside(i) : true);
    const text = (): string => {
      if (override !== undefined) return override;
      if (t.neverFills || t.imageOnly) return '';
      // Still streaming for the first `STREAMING_ROUNDS` rounds, regardless of scroll.
      if (t.partial && rounds <= STREAMING_ROUNDS) return t.content.slice(0, 4);
      return hydrated() ? t.content : '';
    };
    const row = makeRow(t, i);
    // The turn node itself: a user bubble matches `[data-testid="user-message"]`; an
    // assistant node is the `.standard-markdown` container and matches neither.
    return {
      matches: (sel: string): boolean => sel === '[data-testid="user-message"]' && t.role === 'user',
      closest: (sel: string) => {
        // The measured discriminator for an extended-thinking block: an ancestor carrying
        // `data-timeline-text`, which the answer container does not have.
        if (sel === '[data-timeline-text]') return thinking ? ({} as Element) : null;
        return sel === '[data-index]' && !t.unindexed ? row : null;
      },
      // `readUserContent` walks `children`; giving it none makes it fall back to textContent.
      children: [] as Element[],
      // Consulted only when a user turn has no readable text: an image-only turn must be
      // described rather than left empty (an empty turn fails the whole export).
      querySelector: (sel: string) => (sel === 'img' && t.imageOnly ? ({} as Element) : null),
      get textContent(): string {
        return text();
      },
      // `htmlToMarkdown` (assistant path) walks childNodes; a single text node is enough.
      get childNodes(): unknown[] {
        return [{ nodeType: 3, textContent: text() }];
      },
    };
  };

  // The turn nodes row `i` currently renders, including any `extraNodes` sharing its row and
  // any expanded thinking block. An attachment turn with no text contributes NO turn node —
  // that is the whole point of the shape; one that HAS text is a mixed turn and renders both.
  const nodesIn = (t: Turn, i: number): unknown[] => {
    if (!intersects(i)) return [];
    if (hasTiles(t) && !t.content) return [];
    if (awaitingText(t)) return [];
    const nodes: unknown[] = [];
    // Thinking first: live 2026-07-29 measured `md[0]` as the thinking text and `md[1]` as
    // the answer, which is why an unfiltered join PREPENDS the reasoning to the message.
    if (t.thinking !== undefined) nodes.push(makeNode(t, i, t.thinking, true));
    const thinkingOnlyNow =
      t.thinkingOnly === true ||
      (t.thinkingUntilRound !== undefined && rounds <= t.thinkingUntilRound);
    if (!thinkingOnlyNow) {
      nodes.push(makeNode(t, i), ...(t.extraNodes ?? []).map((c) => makeNode(t, i, c)));
    }
    return nodes;
  };

  const visibleNodes = (): unknown[] => turns.flatMap((t, i) => nodesIn(t, i));

  return {
    querySelector: (sel: string) => {
      if (sel === '[data-autoscroll-container]') return container;
      // The marker-absence watchdog asks the DOCUMENT whether the measured stream marker exists
      // anywhere, which is how it tells a renamed attribute from a row still mounting. Answering
      // null unconditionally would make it fire on every conversation, so the fake resolves the
      // query the same way a real document would — through the rendered rows.
      if (sel === selectors.streamMarker) {
        return (
          turns.flatMap((t, i) => (intersects(i) ? [makeRow(t, i)] : [])).map((row) => row.querySelector(sel)).find(Boolean) ??
          null
        );
      }
      return null;
    },
    querySelectorAll: (sel: string) => {
      // Rows carry data-index; the adapter reads them to learn which positions rendered.
      if (sel === '[data-index]') {
        return turns.flatMap((t, i) => (intersects(i) && !t.unindexed ? [makeRow(t, i)] : []));
      }
      // The adapter asks for rows and turns together and relies on the DOM returning them in
      // document order — a row immediately before the nodes inside it. Modelled here so the
      // one-shot fallback the walk takes when there is no scroll container (or it has zero
      // height, a background tab) is exercised against the same recycling fake as the walk.
      if (sel === '[data-index], [data-testid="user-message"], .standard-markdown') {
        rounds++;
        return turns.flatMap((t, i) => {
          if (!intersects(i)) return [];
          return [...(t.unindexed ? [] : [makeRow(t, i)]), ...nodesIn(t, i)];
        });
      }
      if (sel !== '[data-testid="user-message"], .standard-markdown') return [];
      rounds++;
      return visibleNodes();
    },
    // One record() call = one query for turn nodes, so this counts the walk's rounds. Read by
    // the early-termination test, which has no other way to see that the walk stopped sooner.
    get __rounds(): number {
      return rounds;
    },
  } as unknown as Document;
}

const roundsOf = (doc: Document): number => (doc as unknown as { __rounds: number }).__rounds;

const fast = { stepDelayMs: 0 };

const alternating = (n: number): Turn[] =>
  Array.from({ length: n }, (_, i) => ({
    role: i % 2 === 0 ? ('user' as const) : ('assistant' as const),
    content: `content ${i}`,
  }));

describe('collectVirtualizedTurns — recycling message list', () => {
  it('accumulates every turn across the walk though only a few exist in the DOM at once', async () => {
    const turns = alternating(20);
    const doc = makeWindowedDoc({ turns });

    // Sanity: the fake really does window — a one-shot read sees a fraction of the list.
    const rendered = doc.querySelectorAll('[data-testid="user-message"], .standard-markdown').length;
    expect(rendered).toBeLessThan(turns.length);

    const messages = await collectVirtualizedTurns(doc, fast);
    expect(messages).toHaveLength(20);
    expect(messages.map((m) => m.content)).toEqual(turns.map((t) => t.content));
  });

  it('returns turns in conversation order even though the walk starts at the bottom', async () => {
    const messages = await collectVirtualizedTurns(makeWindowedDoc({ turns: alternating(20) }), fast);
    // Live-verified: roles strictly alternate, starting with the user (roleSeq "uauaua…").
    expect(messages.slice(0, 6).map((m) => m.role)).toEqual([
      'user',
      'assistant',
      'user',
      'assistant',
      'user',
      'assistant',
    ]);
    expect(messages[0].content).toBe('content 0');
    expect(messages[19].content).toBe('content 19');
  });

  it('upgrades a turn first captured before its content rendered', async () => {
    const turns = alternating(12);
    turns[5] = { ...turns[5], skeleton: true };
    const messages = await collectVirtualizedTurns(makeWindowedDoc({ turns }), fast);
    expect(messages).toHaveLength(12);
    expect(messages[5].content).toBe('content 5');
  });

  // Upgrading only from *empty* would pin the fragment captured while the response was
  // still streaming: the walk goes on to see the finished turn and would still export the
  // truncated text — a silent content truncation, which is worse than a visible failure.
  it('replaces a partially-rendered turn once a fuller sighting appears', async () => {
    // The last turn is the one that can still be streaming when an export starts, and the
    // walk begins at the bottom — so it is observed mid-stream on the very first round.
    const turns = alternating(12);
    turns[11] = { ...turns[11], partial: true };
    const messages = await collectVirtualizedTurns(makeWindowedDoc({ turns }), fast);
    expect(messages).toHaveLength(12);
    expect(messages[11].content).toBe('content 11');
  });

  it('keeps an artifact marker on its assistant row while recycling the message list', async () => {
    const turns = alternating(12);
    turns[11] = { ...turns[11], artifact: { title: 'Pv probe artifact', kind: '코드 · HTML' } };
    const messages = await collectVirtualizedTurns(makeWindowedDoc({ turns }), fast);
    expect(messages[11]).toEqual({
      role: 'assistant',
      content: '[Artifact: Pv probe artifact (HTML)]\n\ncontent 11',
    });
  });

  // `role: artifact ? 'assistant' : 'user'` is only sound because the two markers are mutually
  // exclusive in the measured DOM — a DOM invariant, not one the adapter used to enforce. A row
  // carrying both would have exported the user's `[File: …]` markers as ASSISTANT content:
  // silently wrong attribution rather than a visible failure (AGENTS.md #4).
  it('fails loud when one row carries both an artifact card and an attachment', async () => {
    const turns = alternating(12);
    turns[11] = {
      ...turns[11],
      artifact: { title: 'Pv probe artifact', kind: '코드 · HTML' },
      tiles: [{ shape: 'tile', name: 'notes.txt' }],
    };
    await expect(collectVirtualizedTurns(makeWindowedDoc({ turns }), fast)).rejects.toThrow(
      /artifact card and a file attachment/,
    );
  });

  it('keeps each marker kind on its own measured role when they appear separately', async () => {
    const turns = alternating(12);
    turns[11] = { ...turns[11], artifact: { title: 'Pv probe artifact', kind: '코드 · HTML' } };
    turns[10] = { ...turns[10], content: '', tiles: [{ shape: 'tile', name: 'notes.txt' }] };
    const messages = await collectVirtualizedTurns(makeWindowedDoc({ turns }), fast);
    expect(messages[10]).toEqual({ role: 'user', content: '[File: notes.txt]' });
    expect(messages[11].role).toBe('assistant');
    expect(messages[11].content).toContain('[Artifact: Pv probe artifact (HTML)]');
  });

  // A marker missing from the NEWEST row is a wrapper still mounting and must keep waiting. A
  // marker present on NO row is the attribute itself being gone, which never settles — the walk
  // used to spend `STREAM_SETTLE_MAX_STEPS` (~60s live) reaching a correct error.
  it('fails fast when the stream marker is absent from every row, not just the newest', async () => {
    const turns = alternating(12).map((t) => ({ ...t, streamMissing: true }));
    const doc = makeWindowedDoc({ turns });
    await expect(collectVirtualizedTurns(doc, fast)).rejects.toThrow(/message-completion marker/);
    // Far below the settle bound the un-watched walk would have run to.
    expect(roundsOf(doc)).toBeLessThan(60);
  });

  // Pins the bound itself (STREAM_MARKER_ABSENT_MAX_ROUNDS = 20): the walk starts parked at the
  // bottom, so every round counts, and the export must fail on the 20th — not the 21st.
  it('gives up on a missing stream marker after exactly the bounded number of bottom rounds', async () => {
    const turns = alternating(12).map((t) => ({ ...t, streamMissing: true }));
    const doc = makeWindowedDoc({ turns });
    // Each bottom-parked round asks the document once whether the marker exists anywhere.
    let lookups = 0;
    const ask = doc.querySelector.bind(doc);
    doc.querySelector = (sel: string) => {
      if (sel === selectors.streamMarker) lookups++;
      return ask(sel);
    };
    await expect(collectVirtualizedTurns(doc, fast)).rejects.toThrow(/message-completion marker/);
    expect(lookups).toBe(20);
  });

  // Also pins the watchdog's lower edge: a marker missing only from the NEWEST row is a wrapper
  // still mounting (~1.2s live — docs/live-dom-verification.md → Claude → 2026-07-29), and every
  // other assistant row still carries it, so the attribute is intact. Asserting the settle-bound
  // wording rather than the watchdog's proves it did not fire early.
  it('does not treat a missing stream marker as completion and fails within the supplied bound', async () => {
    const turns = alternating(12);
    turns[11] = { ...turns[11], streamMissing: true };
    await expect(
      collectVirtualizedTurns(makeWindowedDoc({ turns }), { stepDelayMs: 0, maxSteps: 20 }),
    ).rejects.toThrow(/streaming state/);
  });

  it('fails loud when the stream marker never reaches false', async () => {
    const turns = alternating(12);
    turns[11] = { ...turns[11], streamNeverSettles: true };
    await expect(
      collectVirtualizedTurns(makeWindowedDoc({ turns }), { stepDelayMs: 0, maxSteps: 20 }),
    ).rejects.toThrow(/streaming state/);
  });

  // The newest row can carry `true` before it holds any answer text. Judging only rows that hold
  // `.standard-markdown` skipped it, so the older answers read as settled and the export failed
  // with the unreadable-message error (#194).
  it('waits for a newest answer that is marked streaming before it holds any text', async () => {
    const turns = alternating(4);
    turns[3] = { ...turns[3], noTextUntilRound: 40 };
    const doc = makeWindowedDoc({ turns, setSize: 4 });
    const messages = await collectVirtualizedTurns(doc, fast);
    expect(messages.map((m) => m.content)).toEqual(alternating(4).map((t) => t.content));
    expect(roundsOf(doc)).toBeGreaterThan(40);
  });

  it('names the unfinished answer when a streaming row never gets any text', async () => {
    const turns = alternating(4);
    turns[3] = { ...turns[3], noTextUntilRound: Number.POSITIVE_INFINITY };
    await expect(
      collectVirtualizedTurns(makeWindowedDoc({ turns, setSize: 4 }), { stepDelayMs: 0, maxSteps: 20 }),
    ).rejects.toThrow(ERR_CLAUDE_STREAMING_SETTLE_TIMED_OUT);
  });

  // Live, the answer's row exists for ~1.2s before its marker does (docs/live-dom-verification.md →
  // Claude → 2026-07-29), so a bare newest row is first waited for (#197).
  it.each([
    ['older answers carry the marker', 4],
    ['it is the first answer, so no row carries the marker', 2],
  ])('waits for a newest row that has neither a marker nor text when %s', async (_case, count) => {
    const turns = alternating(count);
    turns[count - 1] = { ...turns[count - 1], bareUntilRound: 10 };
    const messages = await collectVirtualizedTurns(makeWindowedDoc({ turns, setSize: count }), fast);
    expect(messages.map((m) => m.content)).toEqual(alternating(count).map((t) => t.content));
  });

  // A one-row viewport recycles every older row away, so nothing beside the bare row vouches for it.
  it('waits for a bare newest row that is the only row rendered', async () => {
    const turns = alternating(4);
    turns[3] = { ...turns[3], bareUntilRound: 25 };
    const messages = await collectVirtualizedTurns(makeWindowedDoc({ turns, clientHeight: 100 }), fast);
    expect(messages.map((m) => m.content)).toEqual(alternating(4).map((t) => t.content));
  });

  it.each([4, 2])('soon names a newest row that stays unreadable, in a conversation of %i', async (count) => {
    const turns = alternating(count);
    turns[count - 1] = { ...turns[count - 1], bareUntilRound: Number.POSITIVE_INFINITY };
    const doc = makeWindowedDoc({ turns, setSize: count });
    await expect(collectVirtualizedTurns(doc, fast)).rejects.toThrow(/could not read/);
    // The mount bound is 20 rounds; the 60s stream bound would be 400.
    expect(roundsOf(doc)).toBeLessThan(40);
  });

  // Scrolling this many windows takes most of the step cap, which the mount wait must not spend.
  it('still names an unreadable newest row at the end of a very long conversation', async () => {
    const turns = alternating(200);
    turns[199] = { ...turns[199], bareUntilRound: Number.POSITIVE_INFINITY };
    const doc = makeWindowedDoc({ turns, clientHeight: 100, setSize: 200 });
    await expect(collectVirtualizedTurns(doc, fast)).rejects.toThrow(/could not read/);
  });

  // With no declared total, only the row itself says a message is missing: the file would end at the
  // user's question (#199).
  describe('a newest row that stays empty when no row declares a total', () => {
    const row = (index: number, body: string): string => `<div data-index="${index}">${body}</div>`;
    const question = row(0, '<div data-testid="user-message"><p>a question</p></div>');
    const answer = row(
      1,
      '<div data-is-streaming="false"><div class="standard-markdown"><p>an answer</p></div></div>',
    );
    const page = (list: string, clientHeight: number, inContainer = '', outside = ''): Document => {
      const doc = new Window({ url: 'https://claude.ai/chat/a' }).document as unknown as Document;
      doc.body.innerHTML = `<div data-autoscroll-container><div>${list}</div>${inContainer}</div>${outside}`;
      Object.defineProperties(doc.querySelector(selectors.scrollContainer)!, {
        clientHeight: { value: clientHeight },
        scrollHeight: { value: 100 },
      });
      return doc;
    };
    const paths: [string, number][] = [
      ['the scrolling walk', 100],
      ['the one-shot read', 0],
    ];

    it.each(paths)('fails loud on %s', async (_path, clientHeight) => {
      await expect(collectVirtualizedTurns(page(question + row(1, ''), clientHeight), fast)).rejects.toThrow(
        clientHeight ? errClaudeUnreadableRowsMessage([1]) : ERR_TURNS_UNREADABLE,
      );
    });

    // Older rows are recycled away, so only earlier rounds show which list the bare row belongs to.
    it('fails loud on the walk when it is the only row rendered', async () => {
      const turns = alternating(4);
      turns[3] = { ...turns[3], bareUntilRound: Number.POSITIVE_INFINITY };
      await expect(collectVirtualizedTurns(makeWindowedDoc({ turns, clientHeight: 100 }), fast)).rejects.toThrow(
        errClaudeUnreadableRowsMessage([3]),
      );
    });

    const stray = '<nav><div data-index="7">Another chat</div></nav>';
    it.each(
      paths.flatMap(([path, clientHeight]) => [
        [path, 'outside the scroll container', page(question + answer, clientHeight, '', stray)] as const,
        [path, 'beside the message list', page(question + answer, clientHeight, stray)] as const,
        [
          path,
          'inside a message',
          page(question + answer.replace('an answer', 'an answer<span data-index="7"></span>'), clientHeight),
        ] as const,
      ]),
    )('exports on %s with an indexed element %s', async (_path, _where, doc) => {
      expect(await collectVirtualizedTurns(doc, fast)).toHaveLength(2);
    });

    it.each(paths)('exports on %s when only an indexed element holds the edit control', async (_path, clientHeight) => {
      const control = row(9, '<b data-testid="action-bar-edit"></b>');
      const nested = page(question.replace(/<\/div>$/, `${control}</div>`), clientHeight);
      expect(await collectVirtualizedTurns(nested, fast)).toHaveLength(1);
      const beside = page(question + answer, clientHeight, `<nav>${control}</nav>`);
      expect(await collectVirtualizedTurns(beside, fast)).toHaveLength(2);
    });

    it.each(paths)('fails loud on %s when the known message starts with an empty block', async (_path, clientHeight) => {
      const blocks = '<div class="standard-markdown"></div><div class="standard-markdown"><p>text</p></div>';
      const doc = page(row(0, `<div data-is-streaming="false">${blocks}</div>`) + row(1, ''), clientHeight);
      await expect(collectVirtualizedTurns(doc, fast)).rejects.toThrow(
        clientHeight ? errClaudeUnreadableRowsMessage([1]) : ERR_TURNS_UNREADABLE,
      );
    });

    // Without a declared total these rows are told apart only by where they stand.
    const wrap = (html: string): string => `<div data-index="7"><div>${html}</div></div>`;
    const foreign = (body: string): string =>
      `<nav><div data-index="8"><div role="article" aria-setsize="-1">${body}</div></div><div data-index="9"></div></nav>`;
    it.each([
      ['the scrolling walk', 'a list elsewhere has an article of unknown size', 100, question + answer, foreign('')],
      ['the scrolling walk', 'a list beside the messages has an article of unknown size', 100, question + answer + foreign(''), ''],
      ['the scrolling walk', 'the whole list stands in an indexed element', 100, wrap(question + answer), ''],
      ['the one-shot read', 'the whole list stands in an indexed element', 0, wrap(question + answer), ''],
      ['the one-shot read', 'an answer stands in a nested row', 0, question + row(1, answer.replace('"1"', '"9"') + row(8, '')), ''],
      ['the scrolling walk', 'a list child has a negative index', 100, question + answer + row(-1, ''), ''],
      ['the one-shot read', 'a list child has a negative index', 0, question + answer + row(-1, ''), ''],
    ])('exports on %s when %s', async (_path, _shape, clientHeight, list, outside) => {
      expect(await collectVirtualizedTurns(page(list, clientHeight, '', outside), fast)).toHaveLength(2);
    });

    it.each(paths)('exports on %s when every message holds a nested row and an empty one beside it', async (_path, clientHeight) => {
      const inner = (html: string, index: number): string => row(index, html + row(9, ''));
      const doc = page(inner(question, 0) + inner(answer, 1), clientHeight);
      expect(await collectVirtualizedTurns(doc, fast)).toHaveLength(2);
    });

    const empty = '<p class="standard-markdown"></p>';
    it.each([
      ['an empty preview', empty],
      ['an empty preview beside a thinking block', `${empty}<div data-timeline-text>${empty.replace('></', '>t</')}</div>`],
    ])('exports on the walk when another list holds %s', async (_shape, preview) => {
      const doc = page(question + answer, 100, `<nav>${row(0, preview)}${row(9, '')}</nav>`);
      expect(await collectVirtualizedTurns(doc, fast)).toHaveLength(2);
    });

    // A second element for a position that was read is not a missing message.
    it.each(paths)('exports on %s when an empty row repeats a position that was read', async (_path, clientHeight) => {
      expect(await collectVirtualizedTurns(page(question + answer + row(0, ''), clientHeight), fast)).toHaveLength(2);
    });
  });

  // The smallest total still names the rows that were there at the start, so rows that arrive during
  // the walk lie past it (#203).
  describe('a question sent during the walk when every row declares a total', () => {
    afterEach(() => vi.useRealTimers());

    const row = (index: number, total: number, body: string): string =>
      `<div data-index="${index}"><div role="article" aria-setsize="${total}">${body}</div></div>`;
    const message = (index: number): string =>
      index % 2 === 0
        ? `<div data-testid="user-message"><p>content ${index}</p></div>`
        : `<div data-is-streaming="false"><div class="standard-markdown"><p>content ${index}</p></div></div>`;
    const list = (count: number, total: number): string =>
      Array.from({ length: count }, (_, i) => row(i, total, message(i))).join('');

    /** Exports a chat of four messages whose list turns into `later` during the first rounds. */
    const readWhile = async (later: string, outside = ''): Promise<string[]> => {
      vi.useFakeTimers();
      const doc = new Window({ url: 'https://claude.ai/chat/a' }).document as unknown as Document;
      doc.body.innerHTML = `<div data-autoscroll-container><div>${list(4, 4)}</div></div>${outside}`;
      const container = doc.querySelector(selectors.scrollContainer)!;
      Object.defineProperties(container, { clientHeight: { value: 100 }, scrollHeight: { value: 100 } });
      setTimeout(() => (container.firstElementChild!.innerHTML = later), 100);
      const reading = collectVirtualizedTurns(doc).then(
        (messages) => messages.map((m) => m.content),
        (error: Error) => [`error: ${error.message}`],
      );
      await vi.runAllTimersAsync();
      return reading;
    };

    it('fails loud when its answer stays empty', async () => {
      expect(await readWhile(list(5, 6) + row(5, 6, ''))).toEqual([`error: ${errClaudeUnreadableRowsMessage([5])}`]);
    });

    it('fails loud when only its empty row is rendered, so no message declares the new total', async () => {
      expect(await readWhile(row(4, 5, ''))).toEqual([`error: ${errClaudeUnreadableRowsMessage([4])}`]);
    });

    // Where the rows stand on the live page is not recorded, so a row's own total has to be enough.
    it.each([
      ['each row has a wrapper of its own', (rows: string) => rows.replace(/<div data-index/g, '</section><section>$&')],
      ['the rows stand in another indexed element', (rows: string) => `<div data-index="7"><div>${rows}</div></div>`],
    ])('fails loud when its answer stays empty and %s', async (_case, layout) => {
      expect(await readWhile(layout(list(5, 6) + row(5, 6, '')))).toEqual([
        `error: ${errClaudeUnreadableRowsMessage([5])}`,
      ]);
    });

    it.each([
      ['its answer finishes', list(6, 6), '', 6],
      ['an indexed element outside the message list is empty', list(6, 6), '<nav><div data-index="5"></div></nav>', 6],
      [
        'another list in the scroll container declares a larger total',
        `${list(4, 4)}<section>${row(5, 10, '')}</section><div data-index="4"></div>`,
        '',
        4,
      ],
      ['the list holds an empty element past every declared total', list(4, 4) + '<div data-index="4"></div>', '', 4],
    ])('exports when %s', async (_case, later, outside, count) => {
      expect(await readWhile(later, outside)).toEqual(Array.from({ length: count }, (_, i) => `content ${i}`));
    });
  });

  // The scrolling alone takes 400 rounds each way here, so a bound shared with it left almost nothing
  // for the wait at the bottom (#200).
  describe('a running answer at the end of a very long conversation', () => {
    afterEach(() => vi.useRealTimers());

    /** Runs the walk on fake time; `onBottom` fires once, when the downward pass arrives. */
    const longChat = (
      onBottom: (last: Turn, container: { scrollHeight: number }) => void,
      {
        count = 500,
        firstHeight,
        alwaysRendered,
        onStart,
      }: {
        count?: number;
        firstHeight?: number;
        alwaysRendered?: boolean;
        onStart?: (container: { scrollTop: number; scrollHeight: number }) => void;
      } = {},
    ) => {
      vi.useFakeTimers();
      const turns = alternating(count);
      const last = (turns[count - 1] = { ...turns[count - 1], streamNeverSettles: true, alwaysRendered });
      const doc = makeWindowedDoc({ turns, clientHeight: 250 });
      const container = doc.querySelector(selectors.scrollContainer) as unknown as { -readonly [K in keyof HTMLElement]: HTMLElement[K] };
      expect(container.scrollHeight / (container.clientHeight / 2)).toBeGreaterThanOrEqual(400);
      if (firstHeight) container.scrollHeight = firstHeight;
      let sawTop = false;
      const watch = setInterval(() => {
        if (container.scrollTop === 0) sawTop = true;
        if (!sawTop || container.scrollTop + container.clientHeight < container.scrollHeight) return;
        clearInterval(watch);
        onBottom(last, container);
      }, 50);
      onStart?.(container);
      return collectVirtualizedTurns(doc).finally(() => clearInterval(watch));
    };

    it.each([
      ['keeps its height', 0],
      ['grows on every round', 2],
    ])('waits for an answer that finishes 10 s after the bottom and %s', async (_case, growth) => {
      const reading = longChat((last, container) => {
        const grow = setInterval(() => (container.scrollHeight += growth), 150);
        setTimeout(() => {
          clearInterval(grow);
          last.streamNeverSettles = false;
        }, 10_000);
      });
      const read = expect(reading).resolves.toHaveLength(500);
      await vi.runAllTimersAsync();
      await read;
    });

    // 225 px a round outruns the 125 px step, so the walk never comes near the bottom again (#204).
    it.each([
      ['keeps its height', 0],
      ['grows faster than the walk scrolls', 225],
    ])('still fails about 60 s after the bottom when the answer never finishes and %s', async (_case, growth) => {
      let arrived = 0;
      let failed = 0;
      const reading = longChat(
        (_last, container) => {
          arrived = Date.now();
          const grow = setInterval(() => (container.scrollHeight += growth), 150);
          setTimeout(() => clearInterval(grow), 400_000);
        },
        { alwaysRendered: true },
      );
      reading.catch(() => (failed = Date.now()));
      const failure = expect(reading).rejects.toThrow(ERR_CLAUDE_STREAMING_SETTLE_TIMED_OUT);
      await vi.runAllTimersAsync();
      await failure;
      expect(arrived).toBeGreaterThan(0);
      expect(Math.abs(failed - arrived - 60_000)).toBeLessThan(1000);
    });

    // The walk never reaches the bottom here, so the bound above cannot start (#206).
    it.each([
      ['steadily', 225, 150],
      ['in bursts', 900, 600],
    ])('fails about 60 s after falling behind an answer that outruns it from the start %s', async (_case, growth, every) => {
      let leftTop = 0;
      let failed = 0;
      const reading = longChat(() => expect.unreachable('the walk must not reach the bottom'), {
        alwaysRendered: true,
        onStart: (container) => {
          const grow = setInterval(() => (container.scrollHeight += growth), every);
          setTimeout(() => clearInterval(grow), 600_000);
          const watchTop = setInterval(() => {
            if (container.scrollTop > 0) return;
            leftTop = Date.now();
            clearInterval(watchTop);
          }, 50);
        },
      });
      reading.catch(() => (failed = Date.now()));
      const failure = expect(reading).rejects.toThrow(ERR_CLAUDE_STREAMING_SETTLE_TIMED_OUT);
      await vi.advanceTimersByTimeAsync(700_000);
      await failure;
      expect(leftTop).toBeGreaterThan(0);
      expect(Math.abs(failed - leftTop - 60_000)).toBeLessThan(2000);
    });

    it('exports when the answer stops growing just before the walk has been behind for 60 s', async () => {
      const reading = longChat((last) => setTimeout(() => (last.streamNeverSettles = false), 10_000), {
        alwaysRendered: true,
        onStart: (container) => {
          const watchTop = setInterval(() => {
            if (container.scrollTop > 0) return;
            clearInterval(watchTop);
            const grow = setInterval(() => (container.scrollHeight += 225), 150);
            setTimeout(() => clearInterval(grow), 58_500);
          }, 50);
        },
      });
      const read = expect(reading).resolves.toHaveLength(500);
      await vi.runAllTimersAsync();
      await read;
    });

    // Regaining the distance takes 480 rounds, more than the 400 that falling behind may last.
    // A second correction in that time, small or larger than the distance regained, must not pass for
    // an answer that is still outrunning the walk.
    it.each([
      ['once', 700, 700],
      ['twice', 690, 700],
      ['twice by a lot', 700, 1300],
    ])('exports a list whose height is corrected %s on the way down while the answer runs', async (_case, firstCount, count) => {
      const reading = longChat((last) => setTimeout(() => (last.streamNeverSettles = false), 10_000), {
        count,
        firstHeight: 100 * TURN_H,
        alwaysRendered: true,
        onStart: (container) => {
          let sawTop = false;
          const correct = setInterval(() => {
            if (container.scrollTop === 0) sawTop = true;
            if (!sawTop || container.scrollTop < 50 * TURN_H) return;
            clearInterval(correct);
            container.scrollHeight = firstCount * TURN_H;
            setTimeout(() => (container.scrollHeight = count * TURN_H), 65_000);
          }, 50);
        },
      });
      const read = expect(reading).resolves.toHaveLength(count);
      await vi.runAllTimersAsync();
      await read;
    });

    // The rest of the list takes 480 more rounds, which the 400-round wait must not pay for.
    it.each([
      ['a finished answer', 0],
      ['an answer that finishes 10 s later', 10_000],
    ])('exports a list whose height is corrected at the bottom, with %s', async (_case, finishAfter) => {
      const reading = longChat(
        (last, container) => {
          container.scrollHeight = 700 * TURN_H;
          setTimeout(() => (last.streamNeverSettles = false), finishAfter);
        },
        { count: 700, firstHeight: 100 * TURN_H, alwaysRendered: true },
      );
      const read = expect(reading).resolves.toHaveLength(700);
      await vi.runAllTimersAsync();
      await read;
    });
  });

  // A file-only row has no turn node either, but its edit control already says who sent it.
  it('does not wait on a newest message that holds only a file', async () => {
    const turns = alternating(3);
    turns[2] = { role: 'user', content: '', attachments: ['a.pdf'] };
    const doc = makeWindowedDoc({ turns, clientHeight: 300 });
    expect(await collectVirtualizedTurns(doc, fast)).toHaveLength(3);
    expect(roundsOf(doc)).toBeLessThan(10);
  });

  it('returns nothing, rather than a turn-index error, when the only turn seen has no index', async () => {
    // With no collected message there is nothing to be partial about; the caller's empty-
    // conversation error is the accurate one, so the unindexed-turn error must not pre-empt it.
    const turns: Turn[] = [{ role: 'assistant', content: 'only turn', unindexed: true }];
    const doc = makeWindowedDoc({ turns });
    // The fake never lists an unindexed row, which would leave the walk waiting for a settled
    // newest row forever; expose one so it can finish.
    const settledRow = {
      getAttribute: (): string | null => null,
      querySelectorAll: (): unknown[] => [],
      querySelector: (sel: string): unknown => {
        if (sel === selectors.assistantMarkdown) return {};
        if (sel === selectors.streamMarker) {
          return {
            getAttribute: (): string => 'false',
            querySelector: (nested: string): unknown => (nested === selectors.assistantMarkdown ? {} : null),
          };
        }
        return null;
      },
    };
    const all = doc.querySelectorAll.bind(doc);
    doc.querySelectorAll = ((sel: string) =>
      sel === '[data-index]' ? [settledRow] : all(sel)) as typeof doc.querySelectorAll;
    await expect(collectVirtualizedTurns(doc, fast)).resolves.toEqual([]);
  });

  it('fails loud when a turn never yields content (never silently drops it)', async () => {
    const turns = alternating(12);
    turns[4] = { ...turns[4], neverFills: true };
    await expect(collectVirtualizedTurns(makeWindowedDoc({ turns }), fast)).rejects.toBeInstanceOf(
      ExtractionError,
    );
  });

  // The whole design keys one turn per indexed row, which live data confirmed for a
  // conversation with no extended-thinking or artifact turns. If a row ever holds two turn
  // nodes, keeping only the longer would silently drop the other.
  it('joins several turn nodes rendered inside one indexed row instead of dropping one', async () => {
    const turns = alternating(12);
    turns[3] = { ...turns[3], extraNodes: ['a second block in the same row'] };
    const messages = await collectVirtualizedTurns(makeWindowedDoc({ turns }), fast);
    expect(messages).toHaveLength(12);
    expect(messages[3].content).toBe('content 3\n\na second block in the same row');
  });

  it('describes a user turn holding only an image rather than failing the whole export', async () => {
    // An empty turn fails the ENTIRE conversation, so one image-only message would block it.
    const turns = alternating(12);
    turns[2] = { ...turns[2], imageOnly: true };
    const messages = await collectVirtualizedTurns(makeWindowedDoc({ turns }), fast);
    expect(messages).toHaveLength(12);
    expect(messages[2].content).toBe('[Image]');
  });

  // A gap has two very different causes, and the wrong message sends the user in circles.
  it('blames the walk when the missing position never rendered', async () => {
    const turns = alternating(12);
    for (let i = 8; i < turns.length; i++) turns[i] = { ...turns[i], indexOverride: i + 1 };
    await expect(collectVirtualizedTurns(makeWindowedDoc({ turns }), fast)).rejects.toThrow(
      /Scroll through the whole conversation/,
    );
  });

  it('blames unreadable markup when the missing position DID render as a row', async () => {
    // Position 8's row renders (so it is in seenRowIndices) but holds no recognizable turn.
    const turns = alternating(12);
    const unreadable: Turn = { role: 'assistant', content: '', neverFills: true };
    turns.splice(8, 0, unreadable);
    const doc = makeWindowedDoc({ turns });
    // Neutralize only the turn-node side for that row, leaving its row visible.
    const original = doc.querySelectorAll.bind(doc);
    (doc as unknown as { querySelectorAll: (sel: string) => unknown[] }).querySelectorAll = (
      sel: string,
    ) => {
      const out = original(sel) as unknown as {
        closest?: (s: string) => { getAttribute(n: string): string | null } | null;
      }[];
      if (sel === '[data-index]') return out;
      return out.filter((n) => n.closest?.('[data-index]')?.getAttribute('data-index') !== '8');
    };
    await expect(collectVirtualizedTurns(doc, fast)).rejects.toThrow(/could not read/);
  });

  it('fails loud when a turn has no stable index to dedupe on', async () => {
    const turns = alternating(12);
    turns[7] = { ...turns[7], unindexed: true };
    await expect(collectVirtualizedTurns(makeWindowedDoc({ turns }), fast)).rejects.toBeInstanceOf(
      ExtractionError,
    );
  });

  // The turn above also leaves a hole at its own position, so the gap check would catch it
  // alone. Past the last indexed row there is no hole, and only the missing index gives it away.
  // The viewport holds the whole list, so an indexed row stays on screen while the walk settles.
  it('fails loud when the turn without an index comes after every indexed row', async () => {
    const turns = alternating(5);
    turns.push({ role: 'user', content: 'a trailing turn', unindexed: true });
    const doc = makeWindowedDoc({ turns, clientHeight: turns.length * TURN_H });
    await expect(collectVirtualizedTurns(doc, fast)).rejects.toThrow(ERR_CLAUDE_TURN_INDEX_MISSING);
  });

  // The completeness oracle: a hole in the index range proves turns were missed. This is
  // the guarantee the ChatGPT adapter cannot make (see the residual in its review backlog).
  it('fails loud on a gap in the index range rather than returning a partial conversation', async () => {
    const turns = alternating(12);
    // Push the tail's indices up by one, leaving position 8 unclaimed by any turn.
    for (let i = 8; i < turns.length; i++) turns[i] = { ...turns[i], indexOverride: i + 1 };
    await expect(collectVirtualizedTurns(makeWindowedDoc({ turns }), fast)).rejects.toBeInstanceOf(
      ExtractionError,
    );
  });

  it('names the positions the gap falls between, so the error is actionable', async () => {
    const turns = alternating(12);
    for (let i = 8; i < turns.length; i++) turns[i] = { ...turns[i], indexOverride: i + 1 };
    await expect(collectVirtualizedTurns(makeWindowedDoc({ turns }), fast)).rejects.toThrow(
      /between positions 8 and 10/,
    );
  });

  // Contiguity alone cannot see a range that is complete but starts late: turns 1..n are as
  // contiguous as 0..n. Claude numbers rows from zero (live 2026-07-25: `minIndex` 0 on a
  // 56-row conversation), so position 0 missing is a hole, not an offset.
  it('fails loud when the collected range never reaches position 0', async () => {
    const turns = alternating(12);
    // Every row reports one position higher than it holds, so 0 is unclaimed while the rest
    // stays contiguous — the exact shape a contiguity-only check waves through.
    for (let i = 0; i < turns.length; i++) turns[i] = { ...turns[i], indexOverride: i + 1 };
    await expect(collectVirtualizedTurns(makeWindowedDoc({ turns }), fast)).rejects.toThrow(
      /first turn never loaded/,
    );
  });

  // A leading hole splits the same two ways an interior one does, and pointing the user at
  // the top of a conversation they already scrolled through would send them in circles.
  it('blames unreadable markup when position 0 DID render as a row', async () => {
    const turns = alternating(12);
    turns.unshift({ role: 'user', content: '', neverFills: true });
    const doc = makeWindowedDoc({ turns });
    // Leave row 0 visible (so it lands in seenRowIndices) but hide its turn node, the shape
    // of a row holding something the adapter does not recognize at all.
    const original = doc.querySelectorAll.bind(doc);
    (doc as unknown as { querySelectorAll: (sel: string) => unknown[] }).querySelectorAll = (
      sel: string,
    ) => {
      const out = original(sel) as unknown as {
        closest?: (s: string) => { getAttribute(n: string): string | null } | null;
      }[];
      if (sel === '[data-index]') return out;
      return out.filter((n) => n.closest?.('[data-index]')?.getAttribute('data-index') !== '0');
    };
    await expect(collectVirtualizedTurns(doc, fast)).rejects.toThrow(/position 1 that this/); // row 0, shown one-based
  });

  // The failure this shape used to cause was total: one attachment-only turn made the whole
  // conversation unexportable, because its row claimed a position no turn could fill.
  it('describes an attachment-only user turn instead of failing the whole export', async () => {
    const turns = alternating(9);
    turns[4] = { role: 'user', content: '', attachments: ['report.pdf'] };
    const messages = await collectVirtualizedTurns(makeWindowedDoc({ turns }), fast);
    expect(messages).toHaveLength(9);
    expect(messages[4]).toEqual({ role: 'user', content: '[File: report.pdf]' });
  });

  it('lists every attachment on a turn holding several', async () => {
    const turns = alternating(9);
    turns[4] = { role: 'user', content: '', attachments: ['a.pdf', 'b.png'] };
    const messages = await collectVirtualizedTurns(makeWindowedDoc({ turns }), fast);
    expect(messages[4].content).toBe('[File: a.pdf]\n\n[File: b.png]');
  });

  // The recognizer is deliberately narrow: it claims a row only on the evidence that was
  // actually measured. Anything else keeps the old loud failure rather than being guessed at.
  it('leaves a turnless row unclaimed when it cannot be attributed to the user', async () => {
    const turns = alternating(9);
    turns[4] = { role: 'user', content: '', attachments: ['report.pdf'], noEditBar: true };
    await expect(collectVirtualizedTurns(makeWindowedDoc({ turns }), fast)).rejects.toThrow(
      /could not read/,
    );
  });

  it('leaves a turnless row unclaimed when its tiles carry no name to report', async () => {
    const turns = alternating(9);
    turns[4] = { role: 'user', content: '', attachments: [''] };
    await expect(collectVirtualizedTurns(makeWindowedDoc({ turns }), fast)).rejects.toThrow(
      /could not read/,
    );
  });

  // Claude renders attachments in TWO shapes and only the preview tile was ever matched, so
  // the SECOND — the file card, which puts no `<img>` in the row at all — reproduced the
  // pre-PR #35 failure in full: measured live 2026-07-29 on a 10-row conversation, rows 10,
  // claimed 9. One `.txt` made the whole conversation unexportable.
  it('describes an attachment-only turn whose file renders as a card, not a tile', async () => {
    const turns = alternating(9);
    turns[4] = { role: 'user', content: '', tiles: [{ shape: 'card', name: 'pv-probe-note.txt' }] };
    const messages = await collectVirtualizedTurns(makeWindowedDoc({ turns }), fast);
    expect(messages).toHaveLength(9);
    expect(messages[4]).toEqual({ role: 'user', content: '[File: pv-probe-note.txt]' });
  });

  // What selects one shape over the other was NOT established — a PNG produced each — so the
  // adapter must read both from one row and keep them in document order rather than grouping
  // by shape. The card is declared first here precisely so a `[...tiles, ...cards]` reading
  // would flip the output and fail.
  it('reports both tile shapes in one row, in document order', async () => {
    const turns = alternating(9);
    turns[4] = {
      role: 'user',
      content: '',
      tiles: [
        { shape: 'card', name: 'notes.txt' },
        { shape: 'tile', name: 'report.pdf' },
      ],
    };
    const messages = await collectVirtualizedTurns(makeWindowedDoc({ turns }), fast);
    expect(messages[4].content).toBe('[File: notes.txt]\n\n[File: report.pdf]');
  });

  // Skipping is per TILE, not per row: a row that renders one nameless card beside a named one
  // still reports the named file. Only a row whose tiles are ALL nameless yields nothing and
  // falls through to the loud failure below.
  it('skips only the nameless tile on a row that also carries a named one', async () => {
    const turns = alternating(9);
    turns[4] = {
      role: 'user',
      content: '',
      tiles: [
        { shape: 'card', name: '' },
        { shape: 'card', name: 'notes.txt' },
      ],
    };
    const messages = await collectVirtualizedTurns(makeWindowedDoc({ turns }), fast);
    expect(messages[4].content).toBe('[File: notes.txt]');
  });

  it('leaves a turnless card row unclaimed when its card carries no name', async () => {
    const turns = alternating(9);
    turns[4] = { role: 'user', content: '', tiles: [{ shape: 'card', name: '' }] };
    await expect(collectVirtualizedTurns(makeWindowedDoc({ turns }), fast)).rejects.toThrow(
      /could not read/,
    );
  });

  it('leaves a card row unclaimed when it cannot be attributed to the user', async () => {
    const turns = alternating(9);
    turns[4] = {
      role: 'user',
      content: '',
      tiles: [{ shape: 'card', name: 'notes.txt' }],
      noEditBar: true,
    };
    await expect(collectVirtualizedTurns(makeWindowedDoc({ turns }), fast)).rejects.toThrow(
      /could not read/,
    );
  });

  // A MIXED turn used to export its text and say nothing about the file, because the row scan
  // ran only on rows the turn query had not claimed — a silent omission rather than a failure.
  // Scanning claimed rows is safe: live 2026-07-29 measured `imgsInsideUserMessage` 0 in every
  // row, attached or pasted, so a row-level query cannot reach turn-body content.
  it('reports the attachment on a mixed turn instead of exporting the text alone', async () => {
    const turns = alternating(9);
    turns[4] = {
      role: 'user',
      content: 'have a look at this',
      tiles: [{ shape: 'card', name: 'notes.txt' }],
    };
    const messages = await collectVirtualizedTurns(makeWindowedDoc({ turns }), fast);
    expect(messages).toHaveLength(9);
    // Marker FIRST: live measurement put the tile ahead of the text body in document order.
    expect(messages[4]).toEqual({
      role: 'user',
      content: '[File: notes.txt]\n\nhave a look at this',
    });
  });

  // The row scan iterates row ELEMENTS, so two rows carrying the same `data-index` in one round
  // would each contribute the row's markers to the same accumulated turn. Whether Claude's
  // recycling virtualizer ever passes through that state is UNMEASURED — this pins the scan as
  // idempotent per index so the shape cannot produce a duplicated `[File: …]` if it does.
  it('reports a file once when two rows carry the same index in one round', async () => {
    // Six rows, the last overriding its index to 4: the collected range stays contiguous at
    // 0…4, so `buildMessages` passes and the assertion isolates the duplication.
    const turns = alternating(6);
    turns[4] = { role: 'user', content: '', attachments: ['notes.txt'] };
    turns[5] = { role: 'user', content: '', attachments: ['notes.txt'], indexOverride: 4 };
    const messages = await collectVirtualizedTurns(makeWindowedDoc({ turns }), fast);
    expect(messages).toHaveLength(5);
    expect(messages[4]).toEqual({ role: 'user', content: '[File: notes.txt]' });
  });

  // Same unmeasured shape, split across the two rows: the text in one, the file in the other.
  it('puts the file before the text when rows sharing an index hold one each', async () => {
    const turns = alternating(6);
    turns[4] = { role: 'user', content: 'have a look at this' };
    turns[5] = { role: 'user', content: '', attachments: ['notes.txt'], indexOverride: 4 };
    const messages = await collectVirtualizedTurns(makeWindowedDoc({ turns }), fast);
    expect(messages).toHaveLength(5);
    expect(messages[4]).toEqual({ role: 'user', content: '[File: notes.txt]\n\nhave a look at this' });
  });

  it('keeps the first row\'s file when rows sharing an index name different ones', async () => {
    const turns = alternating(6);
    turns[4] = { role: 'user', content: '', attachments: ['first.txt'] };
    turns[5] = { role: 'user', content: '', attachments: ['second.txt'], indexOverride: 4 };
    const doc = makeWindowedDoc({ turns, clientHeight: turns.length * TURN_H });
    const messages = await collectVirtualizedTurns(doc, fast);
    expect(messages[4]).toEqual({ role: 'user', content: '[File: first.txt]' });
  });

  // `data-index` is a generic virtualizer attribute. A row whose index is not a number has no
  // position in the conversation, so its markers must not be able to abort the walk. This one
  // carries both marker kinds, which fails the export on any row that is read.
  it('does not read markers off a row that has no numeric index', async () => {
    const turns = alternating(5);
    turns.push({
      role: 'assistant',
      content: '',
      artifact: { title: 'Widget', kind: 'Code · JSX' },
      attachments: ['notes.txt'],
      indexOverride: Number.NaN,
    });
    const messages = await collectVirtualizedTurns(makeWindowedDoc({ turns }), fast);
    expect(messages.map((m) => m.content)).toEqual(alternating(5).map((t) => t.content));
  });

  // No measured page puts `data-index` on a turn node. If Claude ever does, the walk has to keep
  // reading that node as a turn: treating it as a row alone would drop its text with no error.
  const walkMarkup = (rows: string): Promise<unknown> => {
    const doc = new Window().document as unknown as Document;
    doc.body.innerHTML = `<div data-autoscroll-container>
      <div data-index="0"><div data-testid="user-message"><p>q</p></div></div>${rows}</div>`;
    const container = doc.querySelector(selectors.scrollContainer)!;
    Object.defineProperties(container, { clientHeight: { value: 100 }, scrollHeight: { value: 100 } });
    return collectVirtualizedTurns(doc, fast);
  };

  it('reads a turn node that carries the index of its own row', async () => {
    const messages = await walkMarkup(`<div data-index="1">
      <div data-testid="user-message"><p>one</p></div>
      <div data-testid="user-message" data-index="1"><p>two</p></div></div>`);
    expect(messages).toEqual([
      { role: 'user', content: 'q' },
      { role: 'user', content: 'one\n\ntwo' },
    ]);
  });

  it('fails loud when a turn node carries an index that is not a number', async () => {
    const rows = `<div data-index="1"><button><img alt="b.txt"></button><div data-testid="action-bar-edit"></div>
      <div data-testid="user-message" data-index="x"><p>text</p></div></div>`;
    await expect(walkMarkup(rows)).rejects.toThrow(ERR_CLAUDE_TURN_INDEX_MISSING);
  });

  // The walk and the one-shot fallback read the same page. A file marker once reached only the
  // walk, and the fallback dropped the turn with no error (PR #52), so every measured row shape
  // is held to one expected message on both paths.
  it.each<[string, Turn, { role: string; content: string }]>([
    [
      'attachment-only',
      { role: 'user', content: '', attachments: ['a.pdf'] },
      { role: 'user', content: '[File: a.pdf]' },
    ],
    [
      'text plus a file',
      { role: 'user', content: 'see this', tiles: [{ shape: 'card', name: 'a.txt' }] },
      { role: 'user', content: '[File: a.txt]\n\nsee this' },
    ],
    [
      'thinking plus an answer',
      { role: 'assistant', content: 'yes', thinking: 'a much longer line of reasoning' },
      { role: 'assistant', content: 'yes' },
    ],
    [
      'several nodes',
      { role: 'assistant', content: 'one', extraNodes: ['two', 'three'] },
      { role: 'assistant', content: 'one\n\ntwo\n\nthree' },
    ],
    [
      'an artifact card',
      { role: 'assistant', content: 'done', artifact: { title: 'Widget', kind: 'Code · JSX' } },
      { role: 'assistant', content: '[Artifact: Widget (JSX)]\n\ndone' },
    ],
  ])('reads a row holding %s the same on the walk and the one-shot path', async (_shape, turn, expected) => {
    const turns = alternating(4);
    turns[2] = turn;
    const walked = await collectVirtualizedTurns(makeWindowedDoc({ turns }), fast);
    const rendered = makeWindowedDoc({ turns, clientHeight: 400 });
    const noContainer = {
      querySelector: () => null,
      querySelectorAll: (sel: string) => rendered.querySelectorAll(sel),
    } as unknown as Document;
    const snapshot = await collectVirtualizedTurns(noContainer, fast);
    expect(walked[2]).toEqual(expected);
    expect(snapshot).toEqual(walked);
  });

  // Expanding a turn's thinking chip adds a second, un-nested `.standard-markdown` to the row,
  // and every turn node in a row is joined — so the exported text silently depended on whether
  // the user happened to have the block open.
  it('excludes an expanded extended-thinking block from the assistant message', async () => {
    const turns = alternating(12);
    turns[3] = { ...turns[3], thinking: 'the user wants X, so I should…' };
    const messages = await collectVirtualizedTurns(makeWindowedDoc({ turns }), fast);
    expect(messages).toHaveLength(12);
    expect(messages[3].content).toBe('content 3');
  });

  // The exclusion must not convert a working export into a hard failure. A turn caught while
  // it is still generating can render its thinking block and no answer yet; dropping that node
  // unconditionally would leave the row unclaimed, and an unclaimed row fails the WHOLE export.
  it('keeps a thinking block when it is the only turn node in its row', async () => {
    const turns = alternating(12);
    turns[3] = { ...turns[3], thinking: 'still reasoning', thinkingOnly: true };
    const messages = await collectVirtualizedTurns(makeWindowedDoc({ turns }), fast);
    expect(messages).toHaveLength(12);
    expect(messages[3].content).toBe('still reasoning');
  });

  // …and keeping it must not make it STICK. The cross-round upgrade rule keeps the longest
  // sighting, justified by "a fuller render is a superset of a partial one" — which the thinking
  // filter breaks: a row first seen thinking-only records the whole reasoning, and the later
  // sighting that finally catches the answer is the answer ALONE, which is routinely SHORTER.
  // Length alone would then pin Claude's internal reasoning and silently discard the real
  // answer. The transition is the whole point here; the fixed-flag test above cannot see it.
  it('replaces a thinking-only sighting once the answer renders, even if the answer is shorter', async () => {
    const reasoning = 'the user is asking about X, so the relevant consideration is Y and then Z';
    const answer = 'yes';
    // The regression only exists when the answer loses a length comparison — pin that premise
    // rather than trusting the two literals to stay this way.
    expect(reasoning.length).toBeGreaterThan(answer.length);

    // The LAST turn, for the same reason the streaming test uses it: the walk starts at the
    // bottom, so this is the one row observed on the very first rounds — while it is still
    // thinking — and re-observed on the downward pass once the answer has landed. Any earlier
    // index is off-screen until well past `thinkingUntilRound` and never seen mid-thought,
    // which makes the test pass against the broken code.
    const turns = alternating(12);
    turns[11] = { ...turns[11], content: answer, thinking: reasoning, thinkingUntilRound: 2 };
    const messages = await collectVirtualizedTurns(makeWindowedDoc({ turns }), fast);
    expect(messages).toHaveLength(12);
    expect(messages[11].content).toBe(answer);
  });

  // The trailing end — the one direction the index checks are blind to. Contiguity plus the
  // starts-at-0 rule prove the collected range is exactly 0…n-1, but nothing establishes that
  // n-1 is the LAST row, so a walk that stopped short exported a plausible partial. Claude
  // declares the conversation's row count on every row (live 2026-07-25: present on 112/112
  // rows in four conversations, constant across each walk, always equal to maxIndex + 1).
  it('fails loud when fewer rows were collected than Claude declares', async () => {
    // Ten rows render; the conversation declares twelve. Both existing checks pass — 0…9 is
    // contiguous and starts at zero — which is exactly why this used to export as complete.
    const doc = makeWindowedDoc({ turns: alternating(10), setSize: 12 });
    await expect(collectVirtualizedTurns(doc, fast)).rejects.toThrow(/last 2 turns never loaded/);
  });

  // The trailing split's other half: the last declared row rendered but held nothing readable.
  // Pins the one-based position end to end — the trailing caller builds its own index list.
  it('names the last row one-based when it rendered but could not be read', async () => {
    const doc = makeWindowedDoc({ turns: alternating(12), setSize: 12 });
    const original = doc.querySelectorAll.bind(doc);
    (doc as unknown as { querySelectorAll: (sel: string) => unknown[] }).querySelectorAll = (
      sel: string,
    ) => {
      const out = original(sel) as unknown as {
        closest?: (s: string) => { getAttribute(n: string): string | null } | null;
      }[];
      if (sel === '[data-index]') return out;
      return out.filter((n) => n.closest?.('[data-index]')?.getAttribute('data-index') !== '11');
    };
    await expect(collectVirtualizedTurns(doc, fast)).rejects.toThrow(/position 12 that this/);
  });

  // The same shape with nothing declared must behave exactly as it did before. A markup
  // change has to degrade to the old behavior, never turn every export into a failure.
  it('exports the rows it collected when no row declares a total', async () => {
    const messages = await collectVirtualizedTurns(makeWindowedDoc({ turns: alternating(10) }), fast);
    expect(messages).toHaveLength(10);
  });

  // The declared total is an oracle, NOT a termination condition, and this is the test that
  // keeps it that way. Ending the walk once every declared position is filled looks safe and
  // is not: a position being FILLED is not a turn being FINISHED. The bottom turn of a
  // still-streaming response is captured as a fragment in the first round, then RECYCLED out
  // of the DOM as the walk moves up — after which no later round can grow it, because the
  // adapter can only re-read rows that are rendered. A walk that stopped on the count would
  // therefore never return to the bottom, and would export the fragment with no error
  // (AGENTS.md #4). Reviewers caught exactly this: an earlier revision of this branch ended at
  // round 17 exporting "the", where the undeclared path ran 32 rounds and exported the whole
  // answer.
  //
  // The geometry matters — 20 turns against a 250px viewport genuinely recycles. A shape where
  // every row stays rendered cannot reproduce it, which is why the first attempt at this test
  // passed against the broken code.
  it('does not let the declared total shorten the walk past a still-streaming turn', async () => {
    const turns = alternating(20);
    turns[19] = { ...turns[19], partial: true, content: 'the complete assistant answer' };
    const declared = makeWindowedDoc({ turns, setSize: 20 });
    const messages = await collectVirtualizedTurns(declared, fast);
    expect(messages[19].content).toBe('the complete assistant answer');
  });

  // The same invariant stated directly: knowing the total must not change how far the walk
  // goes. Any future attempt to end early on the count trips this, whatever shape it takes.
  it('walks exactly as far with a declared total as without one', async () => {
    const declared = makeWindowedDoc({ turns: alternating(20), setSize: 20 });
    const undeclared = makeWindowedDoc({ turns: alternating(20) });
    expect(await collectVirtualizedTurns(declared, fast)).toHaveLength(20);
    expect(await collectVirtualizedTurns(undeclared, fast)).toHaveLength(20);
    expect(roundsOf(declared)).toBe(roundsOf(undeclared));
  });

  // The declared total tracks the live list (live 2026-07-25: 2 -> 4 across one exchange), so
  // a message landing mid-export raises it. Reading the LARGEST declaration would then fail
  // the export over turns that did not exist when it started; the smallest cannot. It costs
  // nothing in the case the check exists for, where a short walk sees the true total on every
  // row it reaches.
  it('takes the smallest declared total, so a turn arriving mid-export does not fail it', async () => {
    const doc = makeWindowedDoc({
      turns: alternating(12),
      setSize: (round) => (round < 2 ? 12 : 14),
    });
    const messages = await collectVirtualizedTurns(doc, fast);
    expect(messages).toHaveLength(12);
  });

  it('fails loud when the container never reaches an end (stuck scroll)', async () => {
    await expect(
      collectVirtualizedTurns(makeWindowedDoc({ turns: alternating(20), stuckScroll: true }), fast),
    ).rejects.toBeInstanceOf(ExtractionError);
  });

  it('falls back to a one-shot read when there is no scroll container', async () => {
    // The fallback is a LIVE path, not a fixture convenience, so it meets the same row shapes
    // the walk does — including the two the turn query alone cannot see: an attachment-only
    // turn, which renders no `user-message` node at all, and a mixed turn, whose file sits
    // outside the turn node. Asserting only a message COUNT here left both unexercised on the
    // one path this fake models.
    const turns = alternating(4);
    turns[2] = { role: 'user', content: '', attachments: ['report.pdf'] };
    turns[3] = {
      role: 'user',
      content: 'have a look at this',
      tiles: [{ shape: 'card', name: 'notes.txt' }],
    };
    const doc = makeWindowedDoc({ turns, clientHeight: 400 });
    const noContainer = {
      querySelector: () => null,
      querySelectorAll: (sel: string) => doc.querySelectorAll(sel),
    } as unknown as Document;
    const messages = await collectVirtualizedTurns(noContainer, fast);
    expect(messages).toHaveLength(4);
    expect(messages[2]).toEqual({ role: 'user', content: '[File: report.pdf]' });
    expect(messages[3]).toEqual({
      role: 'user',
      content: '[File: notes.txt]\n\nhave a look at this',
    });
  });

  // The fallback scrolls nothing, so whatever the virtualizer happened to render is all it sees.
  // The total every live row declares (112/112 on 2026-07-25) is the only evidence of the rest.
  describe('one-shot fallback against the declared total', () => {
    const page = (indices: number[], totals: number | null | number[], extra = ''): Document => {
      const window = new Window();
      const rows = indices.map((index, i) => {
        const total = Array.isArray(totals) ? totals[i] : totals;
        const body =
          index % 2 === 0
            ? `<div data-testid="user-message"><p>content ${index}</p></div>`
            : `<div data-is-streaming="false"><div class="standard-markdown"><p>content ${index}</p></div></div>`;
        const article = total === null ? '<div>' : `<div role="article" aria-setsize="${total}">`;
        return `<div data-index="${index}">${article}${body}</div></div>`;
      });
      window.document.write(`<body>${rows.join('')}${extra}</body>`);
      return window.document as unknown as Document;
    };

    it.each([
      ['a middle window', [50, 51], 56],
      ['a missing first row', [1, 2, 3], 4],
      ['a missing interior row', [0, 1, 3], 4],
      ['a missing last row', [0, 1, 2], 4],
      ['a missing position though as many rows as declared were read', [0, 1, 7], 3],
    ])('fails loud on %s', async (_, indices, total) => {
      await expect(collectVirtualizedTurns(page(indices, total), fast)).rejects.toThrow(
        ERR_TURNS_UNREADABLE,
      );
    });

    it('fails loud on a partial read behind a zero-height container (background tab)', async () => {
      // happy-dom does no layout, so the container's `clientHeight` is 0 as in a hidden tab.
      const doc = page([50, 51], 56, '<div data-autoscroll-container></div>');
      expect(doc.querySelector(selectors.scrollContainer)?.clientHeight).toBe(0);
      await expect(collectVirtualizedTurns(doc, fast)).rejects.toThrow(ERR_TURNS_UNREADABLE);
    });

    it('does not let an indexed element outside the message list fill a missing position', async () => {
      const doc = page([0, 1, 2], 4, '<nav><div data-index="3">Another chat</div></nav>');
      await expect(collectVirtualizedTurns(doc, fast)).rejects.toThrow(ERR_TURNS_UNREADABLE);
    });

    it('exports every message when all declared rows are rendered', async () => {
      expect(await collectVirtualizedTurns(page([0, 1, 2, 3], 4), fast)).toHaveLength(4);
    });

    it('takes the smallest declared total, so a turn arriving mid-export does not fail it', async () => {
      expect(await collectVirtualizedTurns(page([0, 1, 2], [3, 3, 4]), fast)).toHaveLength(3);
    });

    it('exports the rendered rows when none declares a total', async () => {
      expect(await collectVirtualizedTurns(page([0, 1, 2], null), fast)).toHaveLength(3);
    });
  });

  // The walk stores turns by row position and keeps the longer text, so a chat opened and left
  // again mid-walk would overwrite this chat's messages (#196).
  describe('another conversation opened and left again during the read', () => {
    const rows = (question: string, answer: string, streaming = false): string =>
      `<div data-index="0"><div data-testid="user-message"><p>${question}</p></div></div>
       <div data-index="1"><div data-is-streaming="${streaming}">
         <div class="standard-markdown"><p>${answer}</p></div></div></div>`;

    afterEach(() => {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    });

    it.each([
      ['the scrolling walk', 100, false],
      ['the one-shot fallback', 0, true],
    ])('fails loud on %s', async (_path, clientHeight, streaming) => {
      vi.useFakeTimers();
      const doc = new Window({ url: 'https://claude.ai/chat/a' }).document as unknown as Document;
      doc.body.innerHTML = `<div data-autoscroll-container>${rows('a?', 'a!', streaming)}</div>`;
      vi.stubGlobal('document', doc);
      const container = doc.querySelector(selectors.scrollContainer)!;
      Object.defineProperties(container, {
        clientHeight: { value: clientHeight },
        scrollHeight: { value: 100 },
      });
      const show = (path: string, html: string): void => {
        doc.defaultView!.history.pushState({}, '', path);
        container.innerHTML = html;
      };
      setTimeout(() => show('/chat/b', rows('a longer question from B', 'a longer answer from B', streaming)), 100);
      setTimeout(() => show('/chat/a', rows('a?', 'a!')), 200);
      const outcome = expect(extract()).rejects.toThrow(ERR_CLAUDE_CONVERSATION_CHANGED);
      await vi.runAllTimersAsync();
      await outcome;
    });
  });

  // The fallback reads once, so nothing after it can replace a fragment: an answer still being
  // written has to finish before the read, or fail the export.
  describe('one-shot fallback against a response still being written', () => {
    const page = (marker: string): Document => {
      const window = new Window({ url: 'https://claude.ai/chat/a' });
      window.document.write(
        '<body><div data-autoscroll-container>' +
          '<div data-index="0"><div role="article" aria-setsize="2">' +
          '<div data-testid="user-message"><p>a question</p></div></div></div>' +
          '<div data-index="1"><div role="article" aria-setsize="2">' +
          `<div ${marker}><div class="standard-markdown"><p>partial</p></div></div></div></div>` +
          '</div></body>',
      );
      return window.document as unknown as Document;
    };

    afterEach(() => {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    });

    // `extract` reads whatever the document holds when the wait ends, title and URL included.
    it.each([
      ['fails loud when another conversation opened during the wait', '/chat/b', false],
      ['exports when only the query changed during the wait', '/chat/a?panel=1', true],
    ])('%s', async (_name, nextUrl, exports) => {
      vi.useFakeTimers();
      const doc = page('data-is-streaming="true"');
      vi.stubGlobal('document', doc);
      setTimeout(() => {
        doc.defaultView!.history.pushState({}, '', nextUrl);
        doc.querySelector(selectors.streamMarker)!.setAttribute(selectors.streamStateAttr, 'false');
      }, 5000);
      const reading = extract();
      const outcome = exports
        ? expect(reading).resolves.toMatchObject({ messages: [{ role: 'user' }, { role: 'assistant' }] })
        : expect(reading).rejects.toThrow(ERR_CLAUDE_CONVERSATION_CHANGED);
      await vi.runAllTimersAsync();
      await outcome;
    });

    // Nothing to wait for, so no round runs its own check before the read.
    it('fails loud when another conversation opens as a finished page is read', async () => {
      const doc = page('data-is-streaming="false"');
      vi.stubGlobal('document', doc);
      const reading = extract();
      doc.defaultView!.history.pushState({}, '', '/chat/b');
      await expect(reading).rejects.toThrow(ERR_CLAUDE_CONVERSATION_CHANGED);
    });

    it('fails loud when the response never finishes', async () => {
      await expect(
        collectVirtualizedTurns(page('data-is-streaming="true"'), { stepDelayMs: 0, maxSteps: 20 }),
      ).rejects.toThrow(ERR_CLAUDE_STREAMING_SETTLE_TIMED_OUT);
    });

    it('waits for the response to finish and exports the finished text', async () => {
      vi.useFakeTimers();
      const doc = page('data-is-streaming="true"');
      setTimeout(() => {
        doc.querySelector('.standard-markdown p')!.textContent = 'partial, now complete';
        doc.querySelector(selectors.streamMarker)!.setAttribute(selectors.streamStateAttr, 'false');
      }, 5000);
      const reading = collectVirtualizedTurns(doc);
      await vi.runAllTimersAsync();
      expect((await reading).map((m) => m.content)).toEqual(['a question', 'partial, now complete']);
    });

    it('waits while the marker is on but the answer has no text yet', async () => {
      vi.useFakeTimers();
      const doc = page('data-is-streaming="true"');
      const marker = doc.querySelector(selectors.streamMarker)!;
      marker.innerHTML = '';
      setTimeout(() => {
        marker.innerHTML = '<div class="standard-markdown"><p>the answer</p></div>';
        marker.setAttribute(selectors.streamStateAttr, 'false');
      }, 5000);
      const reading = collectVirtualizedTurns(doc);
      // Attached before the timers run, so an early rejection fails here and is not unhandled.
      const read = expect(reading.then((ms) => ms.map((m) => m.content))).resolves.toEqual([
        'a question',
        'the answer',
      ]);
      await vi.runAllTimersAsync();
      await read;
    });

    // The answer's row exists before anything inside it does (#197).
    const bareAnswer = (): { doc: Document; article: Element } => {
      const doc = page('data-is-streaming="false"');
      const article = doc.querySelectorAll(selectors.messageArticle)[1];
      article.innerHTML = '';
      return { doc, article };
    };

    it('waits for a newest row that lacks even the article wrapper', async () => {
      vi.useFakeTimers();
      const { doc, article } = bareAnswer();
      const row = article.parentElement!;
      article.remove();
      setTimeout(() => {
        article.innerHTML =
          '<div data-is-streaming="false"><div class="standard-markdown"><p>the answer</p></div></div>';
        row.append(article);
      }, 1200);
      const read = expect(collectVirtualizedTurns(doc)).resolves.toHaveLength(2);
      await vi.runAllTimersAsync();
      await read;
    });

    it('gives the stream its full bound after the mount wait', async () => {
      vi.useFakeTimers();
      const { doc, article } = bareAnswer();
      setTimeout(() => {
        article.innerHTML = '<div data-is-streaming="true"><div class="standard-markdown"><p>part</p></div></div>';
      }, 2700);
      setTimeout(() => {
        article.innerHTML =
          '<div data-is-streaming="false"><div class="standard-markdown"><p>the answer</p></div></div>';
      }, 61_000);
      const read = expect(collectVirtualizedTurns(doc)).resolves.toHaveLength(2);
      await vi.runAllTimersAsync();
      await read;
    });

    it('waits while the newest row has neither a marker nor text', async () => {
      vi.useFakeTimers();
      const { doc, article } = bareAnswer();
      setTimeout(() => {
        article.innerHTML =
          '<div data-is-streaming="false"><div class="standard-markdown"><p>the answer</p></div></div>';
      }, 1200);
      const reading = collectVirtualizedTurns(doc);
      const read = expect(reading.then((ms) => ms.map((m) => m.content))).resolves.toEqual([
        'a question',
        'the answer',
      ]);
      await vi.runAllTimersAsync();
      await read;
    });

    it.each([
      ['outside the message list', true, 'body'],
      ['outside the message list, without a scroll container', false, 'body'],
      ['inside a message', true, selectors.userMessage],
    ])('does not wait on an indexed element %s', async (_case, hasContainer, parent) => {
      vi.useFakeTimers();
      const doc = page('data-is-streaming="false"');
      if (!hasContainer) doc.querySelector(selectors.scrollContainer)!.removeAttribute('data-autoscroll-container');
      doc.querySelector(parent)!.insertAdjacentHTML('beforeend', '<nav><div data-index="30">Another chat</div></nav>');
      const started = Date.now();
      const reading = collectVirtualizedTurns(doc);
      await vi.runAllTimersAsync();
      expect(await reading).toHaveLength(2);
      expect(Date.now()).toBe(started);
    });

    it.each([
      ['at the normal pace', undefined, 3000],
      ['after one round when the tab throttles timers', 30_000, 30_000],
    ])('names a newest row that stays unreadable %s', async (_pace, stepDelayMs, limit) => {
      vi.useFakeTimers();
      const started = Date.now();
      const reading = collectVirtualizedTurns(bareAnswer().doc, { stepDelayMs });
      const failure = expect(reading).rejects.toThrow(ERR_TURNS_UNREADABLE);
      await vi.runAllTimersAsync();
      await failure;
      expect(Date.now() - started).toBeLessThanOrEqual(limit);
    });

    it('exports finished turns at once when the page has no indexed rows', async () => {
      const doc = page('data-is-streaming="false"');
      for (const row of Array.from(doc.querySelectorAll(selectors.turnRow))) {
        row.removeAttribute(selectors.turnIndexAttr);
      }
      expect(await collectVirtualizedTurns(doc, { stepDelayMs: 0, maxSteps: 0 })).toHaveLength(2);
    });

    it('fails loud when no row carries the completion marker', async () => {
      await expect(collectVirtualizedTurns(page(''), fast)).rejects.toThrow(
        ERR_CLAUDE_COMPLETION_MARKER_MISSING,
      );
    });

    // A hidden tab is the main way onto this path, and browsers stretch its timers: a bound that
    // only counted rounds would hold the export for hours at one round a minute.
    it('gives up on elapsed time when the tab throttles timers', async () => {
      vi.useFakeTimers();
      const started = Date.now();
      const reading = collectVirtualizedTurns(page('data-is-streaming="true"'), { stepDelayMs: 30_000 });
      const failure = expect(reading).rejects.toThrow(ERR_CLAUDE_STREAMING_SETTLE_TIMED_OUT);
      await vi.runAllTimersAsync();
      await failure;
      expect(Date.now() - started).toBe(60_000);
    });
  });

  it('falls back to a one-shot read when the container has zero height (background tab)', async () => {
    const doc = makeWindowedDoc({ turns: alternating(4), clientHeight: 0 });
    const messages = await collectVirtualizedTurns(doc, fast);
    // clientHeight 0 means nothing intersects, so the snapshot is empty rather than a
    // multi-minute 1px-at-a-time crawl to the step cap.
    expect(messages).toHaveLength(0);
  });
});
