import { afterEach, describe, it, expect, vi } from 'vitest';
import { Window } from 'happy-dom';
import { claudeAdapter } from '../../../src/adapters/claude';
import type { OpenConversationOptions } from '../../../src/adapters/types';
import { ExtractionError } from '../../../src/core/errors';
import {
  ERR_CLAUDE_OPEN_LINK_MISSING,
  ERR_CLAUDE_OPEN_TIMED_OUT,
  ERR_CLAUDE_OPEN_URL_MALFORMED,
  ERR_CLAUDE_PROJECT_HOME_HISTORY_UNAVAILABLE,
  ERR_CLAUDE_PROJECT_HOME_TIMED_OUT,
  ERR_CLAUDE_PROJECT_OPEN_LINK_MISSING,
  ERR_CLAUDE_PROJECT_OPEN_TIMED_OUT,
  ERR_CLAUDE_PROJECT_OPEN_URL_MALFORMED,
  ERR_CLAUDE_RECENTS_LINK_MISSING,
} from '../../../src/strings';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function installLivePage(html: string, pathname: string): { doc: Document; state: { pathname: string } } {
  const window = new Window();
  window.document.write(html);
  const state = { pathname };
  vi.stubGlobal('document', window.document);
  vi.stubGlobal('location', { origin: 'https://claude.ai', pathname: state.pathname });
  return { doc: window.document as unknown as Document, state };
}

const PROJECT_HOME_PATH = '/project/project-1';

/**
 * A live page whose project home is already cached, with `history.back()` observable. The
 * adapter reads history off the document's own view, so the happy-dom window is the one that
 * has to be intercepted — a global stub would never be reached.
 */
function installProjectPage(html: string): {
  doc: Document;
  state: { pathname: string };
  backs: { count: number; onBack?: () => void };
} {
  const home = new Window({ url: `https://claude.ai${PROJECT_HOME_PATH}` });
  home.document.write(
    '<body><main><table data-cds="Table"><tbody><tr><td><a href="/chat/next" aria-label="Next">Next</a></td></tr></tbody></table></main></body>',
  );
  // Caches the measured project-home URL the openers return to.
  claudeAdapter.listProjectConversations?.(home.document as unknown as Document);

  const window = new Window({ url: `https://claude.ai${PROJECT_HOME_PATH}` });
  window.document.write(html);
  const state = { pathname: PROJECT_HOME_PATH };
  const backs: { count: number; onBack?: () => void } = { count: 0 };
  Object.defineProperty(window, 'history', {
    configurable: true,
    value: {
      back: () => {
        backs.count += 1;
        backs.onBack?.();
      },
    },
  });
  vi.stubGlobal('document', window.document);
  vi.stubGlobal('location', { origin: 'https://claude.ai', pathname: state.pathname });
  return { doc: window.document as unknown as Document, state, backs };
}

function setPathname(state: { pathname: string }, pathname: string): void {
  state.pathname = pathname;
  (globalThis.location as unknown as { pathname: string }).pathname = pathname;
}

describe('Claude navigation openers', () => {
  it('clicks a verified sidebar anchor and waits for the target conversation to render', async () => {
    const { doc, state } = installLivePage(
      '<body><aside aria-label="사이드바"><a href="/chat/target" aria-label="Target">Target</a></aside>' +
        '<div data-index="0"><div class="standard-markdown">old</div></div></body>',
      '/chat/old',
    );
    doc.querySelector('a')?.addEventListener('click', () => {
      setPathname(state, '/chat/target');
      doc.body.innerHTML = '<div data-index="0"><div class="standard-markdown">new target</div></div>';
    });

    await claudeAdapter.openConversation?.('https://claude.ai/chat/target', { pollMs: 0, timeoutMs: 100 });
    expect(state.pathname).toBe('/chat/target');
    expect(doc.querySelector('.standard-markdown')?.textContent).toBe('new target');
  });

  it('scrolls the sidebar to reveal a target that is not rendered yet, then opens it', async () => {
    // `findSidebarAnchor` only ever sees rendered anchors. The 2026-08-09 measurement (20 links,
    // no recycling) makes that safe for today's sidebar but proves nothing about a longer one,
    // so a target below the fold must be materialized rather than reported as missing.
    const { doc, state } = installLivePage(
      '<body><aside aria-label="사이드바"><div id="recent" style="overflow-y:auto">' +
        '<a href="/chat/visible" aria-label="Visible">Visible</a></div></aside>' +
        '<div data-index="0"><div class="standard-markdown">old</div></div></body>',
      '/chat/old',
    );
    const port = doc.getElementById('recent')!;
    let top = 0;
    let revealed = false;
    Object.defineProperties(port, {
      clientHeight: { configurable: true, value: 20 },
      scrollHeight: { configurable: true, value: 40 },
      scrollTop: {
        configurable: true,
        get: () => top,
        set: (value: number) => {
          top = Math.min(value, 20);
          // The virtualized port renders the deeper row only once it is scrolled into view.
          if (top >= 20 && !revealed) {
            revealed = true;
            port.insertAdjacentHTML('beforeend', '<a href="/chat/deep" aria-label="Deep">Deep</a>');
            port.querySelector('a[href="/chat/deep"]')?.addEventListener('click', () => {
              setPathname(state, '/chat/deep');
              doc.body.innerHTML = '<div data-index="0"><div class="standard-markdown">deep target</div></div>';
            });
          }
        },
      },
    });

    await claudeAdapter.openConversation?.('https://claude.ai/chat/deep', { pollMs: 0, timeoutMs: 200 });
    expect(revealed).toBe(true);
    expect(state.pathname).toBe('/chat/deep');
    expect(doc.querySelector('.standard-markdown')?.textContent).toBe('deep target');
  });

  it('does not take the outgoing chat for the target when it grew while the sidebar was searched', async () => {
    vi.useFakeTimers();
    const { doc, state } = installLivePage(
      '<body><aside><div id="recent" style="overflow-y:auto"><a href="/chat/visible">Visible</a></div></aside>' +
        '<div id="chat"><div data-index="0"><div class="standard-markdown">old</div></div></div></body>',
      '/chat/old',
    );
    const port = doc.getElementById('recent')!;
    const chat = doc.getElementById('chat')!;
    let top = 0;
    Object.defineProperties(port, {
      clientHeight: { configurable: true, value: 20 },
      scrollHeight: { configurable: true, value: 40 },
      scrollTop: {
        configurable: true,
        get: () => top,
        set: (value: number) => {
          top = Math.min(value, 20);
          if (top < 20 || port.querySelector('a[href="/chat/deep"]')) return;
          // The answer being written in the outgoing chat gets longer during the search.
          chat.querySelector('.standard-markdown')!.textContent = 'old answer, longer now';
          port.insertAdjacentHTML('beforeend', '<a href="/chat/deep">Deep</a>');
          port.querySelector('a[href="/chat/deep"]')!.addEventListener('click', () => {
            setPathname(state, '/chat/deep');
            // The route moves at once; the outgoing turns stay for one more poll.
            setTimeout(() => {
              chat.innerHTML = '<div data-index="0"><div class="standard-markdown">deep target</div></div>';
            }, 15);
          });
        },
      },
    });

    let shown: string | null | undefined;
    const opened = claudeAdapter.openConversation!('https://claude.ai/chat/deep', { pollMs: 10, timeoutMs: 200 }).then(
      () => (shown = chat.querySelector('.standard-markdown')?.textContent),
    );
    await vi.runAllTimersAsync();
    await opened;
    expect(shown).toBe('deep target');
  });

  it('bounds the reveal walk by the caller’s timeout instead of the loader’s own step ceiling', async () => {
    // The reveal runs BEFORE `waitForOpenedConversation` starts its clock, so leaving it on the
    // loader's user-initiated "Load more" ceiling (400 steps) would let one missing anchor spend
    // far longer than the caller asked for — once per conversation across a bulk export.
    const { doc } = installLivePage(
      '<body><aside aria-label="사이드바"><div id="recent" style="overflow-y:auto">' +
        '<a href="/chat/visible" aria-label="Visible">Visible</a></div></aside>' +
        '<div data-index="0"><div class="standard-markdown">current</div></div></body>',
      '/chat/current',
    );
    const port = doc.getElementById('recent')!;
    let top = 0;
    let scrollWrites = 0;
    // A port that keeps growing never clamps, so only the step budget can end the walk.
    Object.defineProperties(port, {
      clientHeight: { configurable: true, value: 20 },
      scrollHeight: { configurable: true, get: () => 40 + scrollWrites * 20 },
      scrollTop: {
        configurable: true,
        get: () => top,
        set: (value: number) => {
          scrollWrites++;
          top = value;
        },
      },
    });

    await expect(
      claudeAdapter.openConversation?.('https://claude.ai/chat/missing', { pollMs: 1, timeoutMs: 10 }),
    ).rejects.toBeInstanceOf(ExtractionError);
    // timeoutMs / pollMs = 10 steps. Far below the loader's 400-step default, which is the
    // ceiling this test exists to keep the reveal walk off.
    expect(scrollWrites).toBeLessThanOrEqual(10);
  });

  it('reports an unreachable sidebar target instead of extracting the current chat', async () => {
    installLivePage(
      '<body><aside aria-label="사이드바"><a href="/chat/other" aria-label="Other">Other</a></aside>' +
        '<div data-index="0"><div class="standard-markdown">current</div></div></body>',
      '/chat/current',
    );
    await expect(
      claudeAdapter.openConversation?.('https://claude.ai/chat/missing', { pollMs: 0, timeoutMs: 10 }),
    ).rejects.toBeInstanceOf(ExtractionError);
  });

  it('waits for a project target to render after clicking its measured table anchor', async () => {
    const { doc, state } = installLivePage(
      '<body><main><table data-cds="Table"><tbody><tr><td><a href="/chat/project-target">Project target</a></td></tr></tbody></table></main>' +
        '<div data-index="0"><div class="standard-markdown">old</div></div></body>',
      '/project/project-1',
    );
    doc.querySelector('a')?.addEventListener('click', () => {
      setPathname(state, '/chat/project-target');
      doc.body.innerHTML = '<div data-index="0"><div class="standard-markdown">project target</div></div>';
    });

    await claudeAdapter.openProjectConversation?.('https://claude.ai/chat/project-target', {
      pollMs: 0,
      timeoutMs: 100,
    });
    expect(state.pathname).toBe('/chat/project-target');
    expect(doc.querySelector('.standard-markdown')?.textContent).toBe('project target');
  });

  it.each(['/chat/listed', '/chat/listed/'])('waits for a delayed equal-length text swap on a reused node at %s', async (path) => {
    vi.useFakeTimers();
    const { doc, state } = installLivePage(`<body><aside>${LISTED_LINK}</aside>${OPEN_TURN}</body>`, '/chat/current');
    const turn = doc.querySelector('.standard-markdown')!;
    doc.querySelector('a')!.addEventListener('click', () => {
      setPathname(state, path);
      setTimeout(() => { turn.textContent = 'updated'; }, 900);
    });

    const opened = claudeAdapter.openConversation!('https://claude.ai/chat/listed').then(() => turn.textContent);
    await vi.runAllTimersAsync();
    expect(await opened).toBe('updated');
  });

  it('accepts a new answer beside the same reused prompt', async () => {
    vi.useFakeTimers();
    const { doc, state } = installLivePage(
      `<body><aside>${LISTED_LINK}</aside><div data-testid="user-message">Continue</div>${OPEN_TURN}</body>`,
      '/chat/current',
    );
    doc.querySelector('a')!.addEventListener('click', () => {
      setPathname(state, '/chat/listed');
      doc.querySelector('.standard-markdown')!.textContent = 'a different answer';
    });
    const opened = expect(claudeAdapter.openConversation!('https://claude.ai/chat/listed')).resolves.toBeUndefined();
    await vi.runAllTimersAsync();
    await opened;
  });

  it('waits for a growing outgoing answer after an attachment-only prompt', async () => {
    vi.useFakeTimers();
    // The attachment row has no user-message, so the answer is the only observed turn.
    const { doc, state } = installLivePage(
      `<body><aside>${LISTED_LINK}</aside>` +
        '<div data-index="0"><div data-testid="action-bar-edit"></div><button><img alt="old.pdf"></button></div>' +
        '<div data-index="1"><div data-is-streaming="true"><div class="standard-markdown">old</div></div></div></body>',
      '/chat/current',
    );
    doc.querySelector('a')!.addEventListener('click', () => {
      setPathname(state, '/chat/listed');
      doc.querySelector('.standard-markdown')!.textContent = 'old answer completed';
      doc.querySelector('[data-is-streaming]')!.setAttribute('data-is-streaming', 'false');
      setTimeout(() => { doc.body.innerHTML = '<div class="standard-markdown">target</div>'; }, 1200);
    });

    const opened = claudeAdapter.openConversation!('https://claude.ai/chat/listed')
      .then(() => doc.querySelector('.standard-markdown')!.textContent);
    await vi.runAllTimersAsync();
    expect(await opened).toBe('target');
  });

  it('accepts a new prompt and a settled answer sharing the previous answer prefix', async () => {
    vi.useFakeTimers();
    const { doc, state } = installLivePage(
      `<body><aside>${LISTED_LINK}</aside><div data-testid="user-message">q1</div>` +
        '<div data-index="1"><div data-is-streaming="false"><div class="standard-markdown">Yes</div></div></div></body>',
      '/chat/current',
    );
    doc.querySelector('a')!.addEventListener('click', () => {
      setPathname(state, '/chat/listed');
      doc.querySelector('[data-testid="user-message"]')!.textContent = 'q2';
      doc.querySelector('.standard-markdown')!.textContent = 'Yes, because...';
    });

    const opened = claudeAdapter.openConversation!('https://claude.ai/chat/listed').catch((error: unknown) => error);
    await vi.runAllTimersAsync();
    expect(await opened).toBeUndefined();
  });

  it('waits for the outgoing answer when the prompt changes first', async () => {
    vi.useFakeTimers();
    const { doc, state } = installLivePage(
      `<body><aside>${LISTED_LINK}</aside><div data-testid="user-message">Old</div>${OPEN_TURN}</body>`,
      '/chat/current',
    );
    const answer = doc.querySelector('.standard-markdown')!;
    doc.querySelector('a')!.addEventListener('click', () => {
      setPathname(state, '/chat/listed');
      doc.querySelector('[data-testid="user-message"]')!.textContent = 'New';
      setTimeout(() => { answer.textContent = 'new answer'; }, 1200);
    });
    const opened = claudeAdapter.openConversation!('https://claude.ai/chat/listed').then(() => answer.textContent);
    await vi.runAllTimersAsync();
    expect(await opened).toBe('new answer');
  });

  it('times out when the target route keeps the outgoing turns', async () => {
    vi.useFakeTimers();
    const { doc, state } = installLivePage(`<body><aside>${LISTED_LINK}</aside>${OPEN_TURN}</body>`, '/chat/current');
    doc.querySelector('a')!.addEventListener('click', () => setPathname(state, '/chat/listed'));

    const opened = claudeAdapter.openConversation!('https://claude.ai/chat/listed').catch((error: Error) => error);
    await vi.runAllTimersAsync();
    expect(await opened).toEqual(new ExtractionError(ERR_CLAUDE_OPEN_TIMED_OUT));
  });

  it.each(['bbb', 'aaa'])('accepts a remounted turn with the same shape (%s)', async (text) => {
    const { doc, state } = installLivePage(
      '<body><aside aria-label="Sidebar"><a href="/chat/twin" aria-label="Twin">Twin</a></aside>' +
        '<div data-index="0"><div class="standard-markdown">aaa</div></div></body>',
      '/chat/old',
    );
    doc.querySelector('a')?.addEventListener('click', () => {
      setPathname(state, '/chat/twin');
      doc.body.innerHTML = `<div data-index="0"><div class="standard-markdown">${text}</div></div>`;
    });

    await claudeAdapter.openConversation?.('https://claude.ai/chat/twin', { pollMs: 0, timeoutMs: 100 });
    expect(state.pathname).toBe('/chat/twin');
    expect(doc.querySelector('.standard-markdown')?.textContent).toBe(text);
  });

  it('does not accept the target route until its turns have rendered', async () => {
    const { doc, state } = installLivePage(
      '<body><aside aria-label="Sidebar"><a href="/chat/slow" aria-label="Slow">Slow</a></aside>' +
        '<div data-index="0"><div class="standard-markdown">old</div></div></body>',
      '/chat/old',
    );
    // The route flips at once, but the new conversation's rows mount a beat later.
    doc.querySelector('a')?.addEventListener('click', () => {
      setPathname(state, '/chat/slow');
      doc.body.innerHTML = '';
      setTimeout(() => {
        doc.body.innerHTML = '<div data-index="0"><div class="standard-markdown">slow target</div></div>';
      }, 20);
    });

    await claudeAdapter.openConversation?.('https://claude.ai/chat/slow', { pollMs: 5, timeoutMs: 1000 });
    expect(doc.querySelector('.standard-markdown')?.textContent).toBe('slow target');
  });

  it('does not accept turns that are rendered before the route has moved to the target', async () => {
    const { doc, state } = installLivePage(
      '<body><aside aria-label="Sidebar"><a href="/chat/late" aria-label="Late">Late</a></aside>' +
        '<div data-index="0"><div class="standard-markdown">old</div></div></body>',
      '/chat/old',
    );
    // The outgoing conversation stays mounted, unchanged, until the router finally swaps.
    doc.querySelector('a')?.addEventListener('click', () => {
      setTimeout(() => {
        setPathname(state, '/chat/late');
        doc.body.innerHTML = '<div data-index="0"><div class="standard-markdown">late target</div></div>';
      }, 60);
    });

    await claudeAdapter.openConversation?.('https://claude.ai/chat/late', { pollMs: 5, timeoutMs: 1000 });
    expect(state.pathname).toBe('/chat/late');
    expect(doc.querySelector('.standard-markdown')?.textContent).toBe('late target');
  });

  it.each([
    [PROJECT_HOME_PATH, (url: string) => claudeAdapter.openProjectConversation!(url)],
    ['/chats', (url: string) => claudeAdapter.openRecentsConversation!(url)],
  ] as const)('ignores an outgoing answer table while returning to %s', async (path, open) => {
    vi.useFakeTimers();
    const { doc, state, backs } = installProjectPage(
      '<body><main><div class="standard-markdown"><table><tbody><tr><td>data</td></tr></tbody></table></div></main></body>',
    );
    setPathname(state, '/chat/previous');
    backs.onBack = () => {
      setPathname(state, path);
      setTimeout(() => {
        doc.body.innerHTML = LISTED_TABLE;
        doc.querySelector('a')!.addEventListener('click', () => {
          setPathname(state, '/chat/listed');
          doc.body.innerHTML = OPEN_TURN;
        });
      }, 400);
    };

    const opened = open('https://claude.ai/chat/listed').catch((error: unknown) => error);
    await vi.runAllTimersAsync();
    expect(await opened).toBeUndefined();
    expect(state.pathname).toBe('/chat/listed');
    expect(backs.count).toBe(1);
  });

  it('returns to the project home by route, not by the presence of a table', async () => {
    // An assistant markdown table also matches `main table`, so a chat page that renders one
    // must still count as "left the project home" and trigger the return.
    const { doc, state, backs } = installProjectPage(
      '<body><main><table><tbody><tr><td>a markdown table in the answer</td></tr></tbody></table></main>' +
        '<div data-index="0"><div class="standard-markdown">previous answer</div></div></body>',
    );
    setPathname(state, '/chat/previous');
    backs.onBack = () => {
      setPathname(state, '/project/project-1');
      doc.body.innerHTML =
        '<main><table data-cds="Table"><tbody><tr><td><a href="/chat/next" aria-label="Next">Next</a></td></tr></tbody></table></main>';
      doc.querySelector('a')?.addEventListener('click', () => {
        setPathname(state, '/chat/next');
        doc.body.innerHTML = '<div data-index="0"><div class="standard-markdown">next answer</div></div>';
      });
    };

    await claudeAdapter.openProjectConversation?.('https://claude.ai/chat/next', { pollMs: 1, timeoutMs: 200 });
    expect(backs.count).toBe(1);
    expect(state.pathname).toBe('/chat/next');
  });

  it('reports the project error when history is unavailable off the home route', async () => {
    const { doc } = installLivePage('<body></body>', '/chat/previous');
    Object.defineProperty(doc.defaultView, 'history', { configurable: true, value: {} });
    const result = claudeAdapter.openProjectHome?.(`https://claude.ai${PROJECT_HOME_PATH}`);
    await expect(result).rejects.toBeInstanceOf(ExtractionError);
    await expect(result).rejects.toHaveProperty('message', ERR_CLAUDE_PROJECT_HOME_HISTORY_UNAVAILABLE);
  });

  // The project twin of the `/recents` rewind cases (test/adapters/claude/recents-navigation.test.ts):
  // an open that pushed two history entries leaves the home one step further back than a single
  // `back()` reaches. Fake timers, because the retry interval is the real multi-second one.
  it('rewinds a second entry when one back() lands short of the project home', async () => {
    vi.useFakeTimers();
    try {
      const { doc, state, backs } = installProjectPage(
        '<body><div data-index="0"><div class="standard-markdown">previous answer</div></div></body>',
      );
      setPathname(state, '/chat/previous');
      backs.onBack = () => {
        if (backs.count < 2) {
          setPathname(state, '/chat/previous-rewritten');
          return;
        }
        setPathname(state, PROJECT_HOME_PATH);
        doc.body.innerHTML =
          '<main><table data-cds="Table"><tbody><tr><td><a href="/chat/next" aria-label="Next">Next</a></td></tr></tbody></table></main>';
      };

      const settled = claudeAdapter.openProjectHome?.(`https://claude.ai${PROJECT_HOME_PATH}`, {
        pollMs: 100,
        timeoutMs: 15000,
      });
      await vi.advanceTimersByTimeAsync(2999);
      expect(backs.count).toBe(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(backs.count).toBe(2);
      await vi.advanceTimersByTimeAsync(2000);

      await settled;
      expect(state.pathname).toBe(PROJECT_HOME_PATH);
      expect(backs.count).toBe(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('caps the rewind and still times out visibly when the project home is unreachable', async () => {
    vi.useFakeTimers();
    try {
      const { state, backs } = installProjectPage(
        '<body><div data-index="0"><div class="standard-markdown">previous answer</div></div></body>',
      );
      setPathname(state, '/chat/previous');

      const settled = claudeAdapter.openProjectHome?.(`https://claude.ai${PROJECT_HOME_PATH}`, {
        pollMs: 100,
        timeoutMs: 15000,
      });
      const rejection = expect(settled).rejects.toBeInstanceOf(ExtractionError);
      await vi.advanceTimersByTimeAsync(16000);
      await rejection;
      await expect(settled).rejects.toHaveProperty('message', ERR_CLAUDE_PROJECT_HOME_TIMED_OUT);

      expect(backs.count).toBe(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it('stops rewinding once back() has landed on the project home, however slowly its table hydrates', async () => {
    // Twin of the `/recents` case: the retry is for a `back()` that landed SHORT of the home.
    // Once the home route is reached, a slow table only needs waiting out — rewinding again
    // walks the user's own history and turns a slow success into a timeout.
    vi.useFakeTimers();
    try {
      const { doc, state, backs } = installProjectPage(
        '<body><div data-index="0"><div class="standard-markdown">previous answer</div></div></body>',
      );
      setPathname(state, '/chat/previous');
      backs.onBack = () => {
        if (backs.count > 1) {
          setPathname(state, '/chat/user-earlier');
          doc.body.innerHTML = '<main>someone else’s page</main>';
          return;
        }
        setPathname(state, PROJECT_HOME_PATH);
        doc.body.innerHTML = '<main>still hydrating</main>';
      };

      const settled = claudeAdapter.openProjectHome?.(`https://claude.ai${PROJECT_HOME_PATH}`, {
        pollMs: 100,
        timeoutMs: 15000,
      });
      setTimeout(() => {
        doc.body.innerHTML =
          '<main><table data-cds="Table"><tbody><tr><td><a href="/chat/next" aria-label="Next">Next</a></td></tr></tbody></table></main>';
      }, 8000);
      await vi.advanceTimersByTimeAsync(9000);

      await settled;
      expect(backs.count).toBe(1);
      expect(state.pathname).toBe(PROJECT_HOME_PATH);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([PROJECT_HOME_PATH, '/chat/previous'])('recognizes a normalized project return from %s', async (start) => {
    const { state, backs } = installProjectPage(`<body>${LISTED_TABLE}</body>`);
    setPathname(state, start);
    backs.onBack = () => setPathname(state, PROJECT_HOME_PATH);

    await claudeAdapter.openProjectHome!(`https://claude.ai${PROJECT_HOME_PATH}/`, { pollMs: 1, timeoutMs: 100 });
    expect(backs.count).toBe(start === PROJECT_HOME_PATH ? 0 : 1);
  });

  it('waits out a hydrating project home instead of navigating away from it', async () => {
    // Already on the home route: firing `back()` here pops to the previous `/chat/<id>` entry
    // and the wait below would then poll for a home the call itself just abandoned.
    const { doc, state, backs } = installProjectPage('<body><main>still hydrating</main></body>');
    setTimeout(() => {
      doc.body.innerHTML =
        '<main><table data-cds="Table"><tbody><tr><td><a href="/chat/aaa" aria-label="First">First</a></td></tr></tbody></table></main>';
    }, 5);

    await claudeAdapter.openProjectHome?.('https://claude.ai/project/project-1', { pollMs: 1, timeoutMs: 200 });
    expect(backs.count).toBe(0);
    expect(state.pathname).toBe('/project/project-1');
  });

  it('rejects malformed navigation URLs visibly', async () => {
    installLivePage('<body></body>', '/project/project-1');
    await expect(claudeAdapter.openConversation?.('not a URL')).rejects.toBeInstanceOf(ExtractionError);
    await expect(claudeAdapter.openProjectConversation?.('https://claude.ai/project/project-1')).rejects.toBeInstanceOf(
      ExtractionError,
    );
  });
});

const LISTED_LINK = '<a href="/chat/listed" aria-label="Listed">Listed</a>';
const LISTED_TABLE = `<main><table><tbody><tr><td>${LISTED_LINK}</td></tr></tbody></table></main>`;
const OPEN_TURN = '<div data-index="0"><div class="standard-markdown">current</div></div>';

// The three lists a bulk run can open a chat from. The steps are the same; the list, the way back
// to it and the messages are not.
describe.each([
  {
    list: 'sidebar',
    open: (url: string, opts: OpenConversationOptions) => claudeAdapter.openConversation!(url, opts),
    route: '/chat/current',
    html: `<aside>${LISTED_LINK}</aside>${OPEN_TURN}`,
    malformed: ERR_CLAUDE_OPEN_URL_MALFORMED,
    linkMissing: ERR_CLAUDE_OPEN_LINK_MISSING,
    timedOut: ERR_CLAUDE_OPEN_TIMED_OUT,
  },
  {
    list: 'project',
    open: (url: string, opts: OpenConversationOptions) => claudeAdapter.openProjectConversation!(url, opts),
    route: PROJECT_HOME_PATH,
    html: LISTED_TABLE,
    malformed: ERR_CLAUDE_PROJECT_OPEN_URL_MALFORMED,
    linkMissing: ERR_CLAUDE_PROJECT_OPEN_LINK_MISSING,
    timedOut: ERR_CLAUDE_PROJECT_OPEN_TIMED_OUT,
  },
  {
    list: 'recents',
    open: (url: string, opts: OpenConversationOptions) => claudeAdapter.openRecentsConversation!(url, opts),
    route: '/recents',
    html: LISTED_TABLE,
    malformed: ERR_CLAUDE_OPEN_URL_MALFORMED,
    linkMissing: ERR_CLAUDE_RECENTS_LINK_MISSING,
    timedOut: ERR_CLAUDE_OPEN_TIMED_OUT,
  },
])('Claude opener for the $list list', ({ open, route, html, malformed, linkMissing, timedOut }) => {
  const OPTIONS = { pollMs: 0, timeoutMs: 20 };

  it('reports each failure in its own words', async () => {
    installLivePage(`<body>${html}</body>`, route);
    await expect(open('https://claude.ai/not-a-chat', OPTIONS)).rejects.toThrow(malformed);
    await expect(open('https://claude.ai/chat/unlisted', OPTIONS)).rejects.toThrow(linkMissing);
    // The link is there, but clicking it leads nowhere.
    await expect(open('https://claude.ai/chat/listed', OPTIONS)).rejects.toThrow(timedOut);
  });

  it.each(['/chat/listed', '/chat/listed/'])('leaves an already open chat at %s alone', async (path) => {
    const { doc } = installLivePage(`<body>${html}${OPEN_TURN}</body>`, path);
    let clicks = 0;
    doc.querySelector('a')!.addEventListener('click', () => clicks++);
    await open('https://claude.ai/chat/listed', OPTIONS);
    expect(clicks).toBe(0);
  });
});
