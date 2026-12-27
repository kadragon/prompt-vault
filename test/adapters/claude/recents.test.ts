import { describe, it, expect } from 'vitest';
import { Window } from 'happy-dom';
import { claudeAdapter } from '../../../src/adapters/claude';
import { ExtractionError } from '../../../src/core/errors';

function docFrom(html: string): Document {
  const window = new Window();
  window.document.write(html);
  return window.document as unknown as Document;
}

/**
 * Same, but served from a real URL so `matchesRecents` can see the route. The missing-table
 * case means different things on and off `/recents`, so the route is part of the fixture.
 */
function docAt(url: string, html: string): Document {
  const window = new Window({ url });
  window.document.write(html);
  return window.document as unknown as Document;
}

// The measured `/recents` shape (2026-08-11, docs/live-dom-verification.md): `main` carries
// `[data-testid="page-header"]` and the conversation table sits inside a plain `div` whose only
// child is the table — so the trigger's mount is that `div`, not `main`. One `data-cds="Table"`,
// one chat anchor per row; the third row repeats the first conversation's id to pin the dedupe.
const RECENTS = `
  <body>
    <main>
      <div data-testid="page-header">Recents</div>
      <div>
        <table data-cds="Table">
          <tbody>
            <tr class="group/cdsrow"><td><a href="/chat/aaa" aria-label="First recent chat">First recent chat</a></td></tr>
            <tr class="group/cdsrow"><td><a href="/chat/bbb">Second recent chat</a></td></tr>
            <tr class="group/cdsrow"><td><a href="/chat/aaa?from=duplicate" aria-label="First recent chat">First recent chat</a></td></tr>
          </tbody>
        </table>
      </div>
    </main>
  </body>`;

const RECENTS_URL = 'https://claude.ai/recents';

describe('claudeAdapter.listRecentsConversations', () => {
  it('enumerates measured table rows in order and dedupes stable chat ids', () => {
    const list = claudeAdapter.listRecentsConversations?.(docAt(RECENTS_URL, RECENTS)) ?? [];
    expect(list).toEqual([
      { id: 'aaa', title: 'First recent chat', url: 'https://claude.ai/chat/aaa' },
      { id: 'bbb', title: 'Second recent chat', url: 'https://claude.ai/chat/bbb' },
    ]);
  });

  it('fails loud rather than silently shortening the list when a row anchor is unreadable', () => {
    // `/recents` IS the completeness claim this whole track exists to make, so the shared
    // navigation helper's skip-what-you-cannot-read degradation — right for the sidebar, which
    // never claimed to be the full history — would turn 3 rows into 2 with no signal (AGENTS.md
    // #4). Here the second row's anchor carries no accessible name at all.
    const doc = docAt(
      RECENTS_URL,
      '<body><main><table data-cds="Table"><tbody>' +
        '<tr class="group/cdsrow"><td><a href="/chat/aaa" aria-label="First recent chat">First recent chat</a></td></tr>' +
        '<tr class="group/cdsrow"><td><a href="/chat/bbb"></a></td></tr>' +
        '</tbody></table></main></body>',
    );
    expect(() => claudeAdapter.listRecentsConversations?.(doc)).toThrow(ExtractionError);
  });

  it('still dedupes two rows pointing at one conversation instead of calling it unreadable', () => {
    // The completeness check above must count UNREADABLE anchors, not compare list lengths: the
    // helper also dedupes, and a repeated conversation is a legitimately shorter list.
    const list = claudeAdapter.listRecentsConversations?.(docAt(RECENTS_URL, RECENTS)) ?? [];
    expect(list).toHaveLength(2);
  });

  it('uses the measured table parent as the trigger mount', () => {
    // Measured 2026-08-11: the table's parent is a plain `div` whose only child is the table —
    // the same mount shape the project trigger already uses. `main` holds a page header beside
    // it, so resolving to `main` would put the trigger somewhere the measurement never showed.
    const doc = docAt(RECENTS_URL, RECENTS);
    const mount = claudeAdapter.recentsToolbarMount?.(doc);
    expect(mount?.tagName).toBe('DIV');
    expect(mount?.firstElementChild?.tagName).toBe('TABLE');
  });

  it('fails loud when a measured row has no chat anchor', () => {
    const doc = docAt(
      RECENTS_URL,
      '<body><main><table data-cds="Table"><tbody><tr class="group/cdsrow"><td>broken</td></tr></tbody></table></main></body>',
    );
    expect(() => claudeAdapter.listRecentsConversations?.(doc)).toThrow(ExtractionError);
  });

  it('fails loud when a measured row carries two chat anchors', () => {
    // 26/26 rows held exactly one anchor. Two means the row's identity is ambiguous, and
    // silently picking one would export the wrong conversation for that position.
    const doc = docAt(
      RECENTS_URL,
      '<body><main><table data-cds="Table"><tbody><tr class="group/cdsrow"><td>' +
        '<a href="/chat/aaa" aria-label="First">First</a><a href="/chat/bbb" aria-label="Second">Second</a>' +
        '</td></tr></tbody></table></main></body>',
    );
    expect(() => claudeAdapter.listRecentsConversations?.(doc)).toThrow(ExtractionError);
  });

  it('does not scroll a port whose content exactly fits its viewport', async () => {
    // Equal heights means nothing is hidden, so there is nothing to page; moving the user's
    // list for it would be a pointless side effect.
    const window = new Window({ url: RECENTS_URL });
    window.document.write(RECENTS);
    const table = window.document.querySelector('table')!;
    let scrollWrites = 0;
    Object.defineProperties(table, {
      clientHeight: { configurable: true, value: 400 },
      scrollHeight: { configurable: true, value: 400 },
      scrollTop: {
        configurable: true,
        get: () => 0,
        set: () => {
          scrollWrites++;
        },
      },
    });

    const list = await claudeAdapter.loadMoreRecentsConversations?.(window.document as unknown as Document, {
      stepDelayMs: 0,
    });
    expect(list?.map((conversation) => conversation.id)).toEqual(['aaa', 'bbb']);
    expect(scrollWrites).toBe(0);
  });

  it('scrolls the ancestor that actually scrolls, not a table that overflows but is clipped', async () => {
    // Geometry alone is not enough: an element whose content overflows with `overflow-y: hidden`
    // cannot be scrolled by the user, so the port is the scrolling ancestor above it.
    const window = new Window({ url: RECENTS_URL });
    window.document.write(RECENTS);
    const table = window.document.querySelector('table') as unknown as HTMLElement;
    const port = table.parentElement as HTMLElement;
    table.setAttribute('style', 'overflow-y: hidden');
    port.setAttribute('style', 'overflow-y: auto');
    const writes = { table: 0, port: 0 };
    const rig = (el: Element, key: 'table' | 'port'): void => {
      let top = 0;
      Object.defineProperties(el, {
        clientHeight: { configurable: true, value: 100 },
        scrollHeight: { configurable: true, value: 400 },
        scrollTop: {
          configurable: true,
          get: () => top,
          set: (value: number) => {
            writes[key]++;
            top = Math.min(value, 300);
          },
        },
      });
    };
    rig(table, 'table');
    rig(port, 'port');

    const list = await claudeAdapter.loadMoreRecentsConversations?.(window.document as unknown as Document, {
      stepDelayMs: 0,
      stableRounds: 2,
      maxSteps: 30,
    });
    expect(list?.map((conversation) => conversation.id)).toEqual(['aaa', 'bbb']);
    expect(writes.port).toBeGreaterThan(0);
    expect(writes.table).toBe(0);
  });

  it.each(['/recents', '/chats'])('fails loud when %s renders no table at all', (path) => {
    // Downstream, `[]` is the bulk panel's "no conversations" state — indistinguishable from a
    // whole history reported as empty (AGENTS.md #4). On the `/recents` ROUTE a missing table is
    // markup drift, so it must be loud.
    const doc = docAt(`https://claude.ai${path}`, '<body><main>still hydrating</main></body>');
    expect(() => claudeAdapter.listRecentsConversations?.(doc)).toThrow(ExtractionError);
  });

  it('still returns an empty list when the same markup is not on the recents route', () => {
    // The route is what distinguishes drift from absence — off `/recents` no claim is being made
    // about the history, so an empty list stays the honest answer.
    const doc = docAt('https://claude.ai/chat/aaa', '<body><main>not ready</main></body>');
    expect(claudeAdapter.listRecentsConversations?.(doc)).toEqual([]);
  });

  it('returns an empty list for a rootless fixture with no table and no route', () => {
    expect(claudeAdapter.listRecentsConversations?.(docFrom('<body><main>not ready</main></body>'))).toEqual([]);
  });
});

const ROW_HEIGHT = 20;

/**
 * A `/recents` page whose list keeps growing as it is scrolled — the shape the measured account
 * (26 conversations, fully rendered) never showed, and precisely the case `onIncomplete` exists
 * for, since "does not page" is only established at that size.
 */
function makeRecentsPage({ total, runaway = false }: { total: number; runaway?: boolean }): ParentNode {
  let top = 0;
  let count = total;

  const anchorFor = (id: number): Element =>
    ({
      getAttribute: (name: string): string | null => {
        if (name === 'href') return `/chat/${id}`;
        if (name === 'aria-label') return `Chat ${id}`;
        return null;
      },
      textContent: `Chat ${id}`,
    }) as unknown as Element;

  const rowFor = (id: number): Element =>
    ({
      querySelectorAll: (selector: string): Element[] =>
        selector === 'a[href^="/chat/"]' ? [anchorFor(id)] : [],
    }) as unknown as Element;

  const visibleIds = (): number[] => {
    const first = Math.min(Math.floor(top / ROW_HEIGHT), Math.max(0, count - 3));
    return Array.from({ length: Math.min(3, count - first) }, (_, offset) => first + offset);
  };

  const table = {
    clientHeight: ROW_HEIGHT * 3,
    get scrollHeight(): number {
      return count * ROW_HEIGHT;
    },
    get scrollTop(): number {
      return top;
    },
    set scrollTop(value: number) {
      top = Math.min(value, count * ROW_HEIGHT);
      if (runaway) count++;
    },
    parentElement: null,
    ownerDocument: { defaultView: null },
    closest: () => null,
    querySelector: (selector: string): Element | null => table.querySelectorAll(selector)[0] ?? null,
    querySelectorAll: (selector: string): Element[] => {
      if (selector === 'tbody > tr') return visibleIds().map(rowFor);
      if (selector === 'a[href^="/chat/"]') return visibleIds().map(anchorFor);
      return [];
    },
  };

  return {
    querySelectorAll: (selector: string): unknown[] => (selector === 'main table' ? [table] : []),
  } as unknown as ParentNode;
}

describe('claudeAdapter.loadMoreRecentsConversations', () => {
  it('steps through the list port and returns every deduped chat id', async () => {
    const progress: number[] = [];
    const list = await claudeAdapter.loadMoreRecentsConversations?.(makeRecentsPage({ total: 9 }), {
      stepDelayMs: 0,
      stableRounds: 2,
      maxSteps: 30,
      onProgress: (count) => progress.push(count),
    });
    expect(list?.map((conversation) => conversation.id)).toEqual(Array.from({ length: 9 }, (_, i) => String(i)));
    expect(progress).toEqual([3, 5, 8, 9]);
  });

  it('returns the rendered list without inventing paging when the port does not scroll', async () => {
    // The measured shape: everything is already in the DOM, so there is nothing to walk.
    const list = await claudeAdapter.loadMoreRecentsConversations?.(docAt(RECENTS_URL, RECENTS), {
      stepDelayMs: 0,
    });
    expect(list?.map((conversation) => conversation.id)).toEqual(['aaa', 'bbb']);
  });

  it('reports the step cap as incomplete while still returning what it loaded', async () => {
    const incomplete: boolean[] = [];
    const list = await claudeAdapter.loadMoreRecentsConversations?.(makeRecentsPage({ total: 4, runaway: true }), {
      stepDelayMs: 0,
      stableRounds: 2,
      maxSteps: 4,
      onIncomplete: () => incomplete.push(true),
    });
    // `onIncomplete` is the shared partial-list signal (src/adapters/types.ts): the panel must be
    // able to say the history may be short rather than present it as complete (AGENTS.md #4).
    // Throwing here would discard every id the walk did find.
    expect(incomplete).toEqual([true]);
    expect(list?.length).toBeGreaterThan(0);
  });

  it('treats a zero-height list port as clamped instead of creeping to the step cap', async () => {
    // Same zero-height port as the sidebar loader's pin: `clientHeight === 0` with a real
    // `scrollHeight` survives the overflow check, the 1px advance never satisfies a delta-only
    // clamp test, and the walk spins to `maxSteps` before calling a complete list partial.
    const window = new Window({ url: RECENTS_URL });
    window.document.write(RECENTS);
    const table = window.document.querySelector('table')!;
    let top = 0;
    let scrollWrites = 0;
    Object.defineProperties(table, {
      clientHeight: { configurable: true, value: 0 },
      scrollHeight: { configurable: true, value: 400 },
      scrollTop: {
        configurable: true,
        get: () => top,
        set: (value: number) => {
          scrollWrites++;
          top = value;
        },
      },
    });

    const incomplete: boolean[] = [];
    const list = await claudeAdapter.loadMoreRecentsConversations?.(window.document as unknown as Document, {
      stepDelayMs: 0,
      stableRounds: 3,
      maxSteps: 400,
      onIncomplete: () => incomplete.push(true),
    });
    expect(list?.map((conversation) => conversation.id)).toEqual(['aaa', 'bbb']);
    expect(scrollWrites).toBeLessThanOrEqual(5);
    expect(incomplete).toEqual([]);
  });

  it.each(['/recents', '/chats'])('fails loud when %s renders no table at all', async (path) => {
    const doc = docAt(`https://claude.ai${path}`, '<body><main>still hydrating</main></body>');
    await expect(claudeAdapter.loadMoreRecentsConversations?.(doc, { stepDelayMs: 0 })).rejects.toThrow(
      ExtractionError,
    );
  });
});

// Fresh /chats measurement, 2026-10-05: one blank 1px cell and a three-cell loading row.
const SPACER = '<tr style="height: 1px;"><td></td></tr>';
const SKELETON = '<tr><td><div data-cds="Skeleton" role="status" style="width:14rem;height:.75rem">Loading</div></td>' +
  '<td><div data-cds="Skeleton" role="status" style="width:5rem;height:.625rem">Loading</div></td><td></td></tr>';
const CHAT_ROW = '<tr><td><a href="/chat/ready">Ready</a></td></tr>';
function historyRows(rows: string, path = '/chats'): Document {
  return docAt(`https://claude.ai${path}`, `<body><main><table><tbody>${rows}</tbody></table></main></body>`);
}

describe.each(['/recents', '/chats'])('transient history rows on %s', (path) => {
  it('enumerates real chats around measured blank and loading rows', () => {
    expect(claudeAdapter.listRecentsConversations?.(historyRows(SPACER + CHAT_ROW + SKELETON, path))
      .map((chat) => chat.id)).toEqual(['ready']);
  });
  it.each([
    '<tr><td></td></tr>', '<tr style="height:1px"><td><div></div></td></tr>',
    '<tr style="height:1px"><td>broken</td></tr>', '<tr style="height:2px"><td></td></tr>',
    SKELETON.replace('role="status"', 'role="presentation"'),
    SKELETON.replace('<td></td>', '<td>broken</td>'),
    SKELETON.replace('<td></td>', '<td><button>Action</button></td>'),
  ])('keeps malformed anchorless rows loud (%s)', (row) => {
    expect(() => claudeAdapter.listRecentsConversations?.(historyRows(CHAT_ROW + row, path)))
      .toThrow(ExtractionError);
  });
  it.each([SKELETON, SPACER])('never declares a placeholder-only table complete', async (row) => {
    const incomplete: boolean[] = [];
    const result = await claudeAdapter.loadMoreRecentsConversations?.(historyRows(row, path), {
      stepDelayMs: 0, maxSteps: 5, stableRounds: 1, onIncomplete: () => incomplete.push(true),
    });
    expect(result).toEqual([]);
    expect(incomplete).toEqual([true]);
  });
  it('waits for delayed loading on a non-overflowing port and collects landed chats', async () => {
    const doc = historyRows(CHAT_ROW + SKELETON, path);
    let writes = 0;
    Object.defineProperty(doc.querySelector('table'), 'scrollTop', {
      configurable: true, get: () => 0, set: () => {
        writes++;
        if (writes === 4) doc.querySelector('tbody')!.innerHTML = CHAT_ROW +
          '<tr><td><a href="/chat/landed">Landed</a></td></tr>';
      },
    });
    const incomplete: boolean[] = [];
    const result = await claudeAdapter.loadMoreRecentsConversations?.(doc, {
      stepDelayMs: 0, maxSteps: 10, stableRounds: 1, onIncomplete: () => incomplete.push(true),
    });
    expect(result?.map((chat) => chat.id)).toEqual(['ready', 'landed']);
    expect(writes).toBe(5);
    expect(incomplete).toEqual([]);
  });
  it('reports pending loading as incomplete while preserving available chats', async () => {
    const incomplete: boolean[] = [];
    const result = await claudeAdapter.loadMoreRecentsConversations?.(historyRows(CHAT_ROW + SKELETON, path), {
      stepDelayMs: 0, maxSteps: 5, stableRounds: 1, onIncomplete: () => incomplete.push(true),
    });
    expect(result?.map((chat) => chat.id)).toEqual(['ready']);
    expect(incomplete).toEqual([true]);
  });
});

describe.each(['/recents', '/chats'])('pending history readiness on %s', (path) => {
  it.each([SPACER, SKELETON, SPACER + SKELETON])('rejects a placeholder-only public list', (row) => {
    expect(() => claudeAdapter.listRecentsConversations?.(historyRows(row, path))).toThrow(ExtractionError);
  });
  const thirtyRows = Array.from({ length: 30 }, (_, id) =>
    `<tr><td><a href="/chat/${id}">Chat ${id}</a></td></tr>`).join('');
  function installFixedPort(doc: Document, update: (writes: number) => void): void {
    let writes = 0;
    Object.defineProperties(doc.querySelector('table'), {
      clientHeight: { configurable: true, value: 60 },
      scrollHeight: { configurable: true, value: 600 },
      scrollTop: { configurable: true, get: () => 540, set: () => update(++writes) },
    });
  }
  it('waits past stability while spacer precedes delayed Skeleton and real rows', async () => {
    const doc = historyRows(thirtyRows + SPACER, path);
    installFixedPort(doc, (writes) => {
      if (writes === 4) doc.querySelector('tbody')!.innerHTML = thirtyRows + SPACER + SKELETON;
      if (writes === 7) doc.querySelector('tbody')!.innerHTML = thirtyRows + CHAT_ROW;
    });
    const incomplete: boolean[] = [];
    const result = await claudeAdapter.loadMoreRecentsConversations?.(doc, {
      stepDelayMs: 0, stableRounds: 2, maxSteps: 12, onIncomplete: () => incomplete.push(true),
    });
    expect(result?.map((chat) => chat.id)).toEqual([...Array.from({ length: 30 }, (_, id) => String(id)), 'ready']);
    expect(incomplete).toEqual([]);
  });
  it('keeps reading when the page replaces its table mid-walk', async () => {
    const doc = historyRows(CHAT_ROW, path);
    installFixedPort(doc, (writes) => {
      if (writes === 1) doc.querySelector('main')!.innerHTML =
        '<table><tbody><tr><td><a href="/chat/landed">Landed</a></td></tr></tbody></table>';
    });
    const progress: number[] = [];
    const incomplete: boolean[] = [];
    const result = await claudeAdapter.loadMoreRecentsConversations?.(doc, {
      stepDelayMs: 0, stableRounds: 2, maxSteps: 12,
      onProgress: (count) => progress.push(count), onIncomplete: () => incomplete.push(true),
    });
    expect(result?.map((chat) => chat.id)).toEqual(['ready', 'landed']);
    expect(progress).toEqual([1, 2]);
    expect(incomplete).toEqual([]);
  });
  it('waits every stable round at the end of the list before settling', async () => {
    const doc = historyRows(CHAT_ROW, path);
    installFixedPort(doc, (writes) => {
      // The first quiet round has passed; one more is still required.
      if (writes === 2) doc.querySelector('tbody')!.innerHTML = CHAT_ROW +
        '<tr><td><a href="/chat/landed">Landed</a></td></tr>';
    });
    const result = await claudeAdapter.loadMoreRecentsConversations?.(doc, {
      stepDelayMs: 0, stableRounds: 2, maxSteps: 12,
    });
    expect(result?.map((chat) => chat.id)).toEqual(['ready', 'landed']);
  });
  it('does not settle on quiet rounds while the port still scrolls', async () => {
    const doc = historyRows(CHAT_ROW, path);
    let top = 0;
    Object.defineProperties(doc.querySelector('table'), {
      clientHeight: { configurable: true, value: 60 },
      scrollHeight: { configurable: true, value: 600 },
      scrollTop: {
        configurable: true, get: () => top, set: (value: number) => {
          top = Math.min(value, 540);
          if (top === 540) doc.querySelector('tbody')!.innerHTML = CHAT_ROW +
            '<tr><td><a href="/chat/landed">Landed</a></td></tr>';
        },
      },
    });
    const result = await claudeAdapter.loadMoreRecentsConversations?.(doc, {
      stepDelayMs: 0, stableRounds: 2, maxSteps: 30,
    });
    expect(result?.map((chat) => chat.id)).toEqual(['ready', 'landed']);
  });
  it('preserves thirty available chats and signals incomplete while spacer remains', async () => {
    const doc = historyRows(thirtyRows + SPACER, path);
    installFixedPort(doc, () => {});
    const incomplete: boolean[] = [];
    const result = await claudeAdapter.loadMoreRecentsConversations?.(doc, {
      stepDelayMs: 0, stableRounds: 2, maxSteps: 6, onIncomplete: () => incomplete.push(true),
    });
    expect(result).toHaveLength(30);
    expect(incomplete).toEqual([true]);
  });
});
