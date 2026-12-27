import { afterEach, describe, it, expect, vi } from 'vitest';
import { Window } from 'happy-dom';
import { geminiAdapter } from '../../../src/adapters/gemini';
import { ExtractionError } from '../../../src/core/errors';

afterEach(() => vi.unstubAllGlobals());

const TARGET = '0123456789abcdef';
const OTHER = 'fedcba9876543210';
const DEEP = 'abcdef0123456789';

function row(id: string, label: string): string {
  return `<gem-nav-list-item data-test-id="conversation"><a href="/app/${id}" aria-label="${label}">${label}</a></gem-nav-list-item>`;
}

function exchange(text: string, id = 'c_1'): string {
  return `<div class="conversation-container" id="${id}"><user-query>${text}</user-query></div>`;
}

function installLivePage(html: string, pathname: string): { doc: Document; state: { pathname: string } } {
  const window = new Window();
  window.document.write(html);
  const state = { pathname };
  vi.stubGlobal('document', window.document);
  vi.stubGlobal('location', { origin: 'https://gemini.google.com', pathname: state.pathname });
  return { doc: window.document as unknown as Document, state };
}

function setPathname(state: { pathname: string }, pathname: string): void {
  state.pathname = pathname;
  (globalThis.location as unknown as { pathname: string }).pathname = pathname;
}

describe('geminiAdapter.openConversation', () => {
  it('clicks the verified sidebar anchor instead of assigning location, and waits for the target', async () => {
    // Gemini is an SPA: a `location =` assignment reloads the page, tearing down the content
    // script and whatever bulk run is in flight.
    const { doc, state } = installLivePage(
      `<body><infinite-scroller>${row(TARGET, 'Target')}</infinite-scroller>${exchange('old', 'c_old')}</body>`,
      '/app/' + OTHER,
    );
    let assigned = 0;
    Object.defineProperty(globalThis.location, 'href', {
      configurable: true,
      get: () => `https://gemini.google.com${state.pathname}`,
      set: () => {
        assigned++;
      },
    });
    doc.querySelector('a')?.addEventListener('click', () => {
      setPathname(state, `/app/${TARGET}`);
      doc.body.innerHTML = exchange('new target', 'c_new');
    });

    await geminiAdapter.openConversation?.(`https://gemini.google.com/app/${TARGET}`, { pollMs: 0, timeoutMs: 100 });
    expect(assigned).toBe(0);
    expect(state.pathname).toBe(`/app/${TARGET}`);
    expect(doc.querySelector('user-query')?.textContent).toBe('new target');
  });

  it.each([`/app/${TARGET}`, `/app/${TARGET}/`])('detects swapped exchange ids for identical text on %s', async (path) => {
    // The fingerprint covers each exchange's id as well as its text, so a target that renders
    // the same words as the outgoing chat is still recognized as a different conversation.
    const { doc, state } = installLivePage(
      `<body><infinite-scroller>${row(TARGET, 'Target')}</infinite-scroller>${exchange('same words', 'c_old')}</body>`,
      '/app/' + OTHER,
    );
    doc.querySelector('a')?.addEventListener('click', () => {
      setPathname(state, path);
      doc.body.innerHTML = exchange('same words', 'c_new');
    });

    await geminiAdapter.openConversation?.(`https://gemini.google.com/app/${TARGET}`, { pollMs: 0, timeoutMs: 200 });
    expect(doc.querySelector('.conversation-container')?.getAttribute('id')).toBe('c_new');
  });

  it.each([`/app/${TARGET}`, `/app/${TARGET}/`])('returns immediately when %s is already rendered', async (path) => {
    const { doc } = installLivePage(
      `<body><infinite-scroller>${row(TARGET, 'Target')}</infinite-scroller>${exchange('already here')}</body>`,
      path,
    );
    let clicks = 0;
    doc.querySelector('a')?.addEventListener('click', () => {
      clicks++;
    });

    await geminiAdapter.openConversation?.(`https://gemini.google.com/app/${TARGET}`, { pollMs: 0, timeoutMs: 100 });
    expect(clicks).toBe(0);
  });

  it('scrolls the sidebar to reveal a target that has not paged in yet, then opens it', async () => {
    // The sidebar pages at 20 (2026-08-10), so on any account past the first page a selected
    // conversation is simply not in the DOM when the bulk driver asks for it. Production budget:
    // `mount.ts:444` passes no options, and the reveal walk's step cap is derived from it.
    vi.useFakeTimers();
    try {
      const { doc, state } = installLivePage(
        '<body><infinite-scroller><div id="port" style="overflow-y:auto">' +
          row(OTHER, 'Visible') +
          `</div></infinite-scroller>${exchange('old', 'c_old')}</body>`,
        `/app/${OTHER}`,
      );
      const port = doc.getElementById('port')!;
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
            if (top >= 20 && !revealed) {
              revealed = true;
              port.insertAdjacentHTML('beforeend', row(DEEP, 'Deep'));
              port.querySelector(`a[href="/app/${DEEP}"]`)?.addEventListener('click', () => {
                setPathname(state, `/app/${DEEP}`);
                doc.body.innerHTML = exchange('deep target', 'c_deep');
              });
            }
          },
        },
      });

      const settled = geminiAdapter.openConversation?.(`https://gemini.google.com/app/${DEEP}`);
      await vi.advanceTimersByTimeAsync(20000);
      await settled;
      expect(revealed).toBe(true);
      expect(state.pathname).toBe(`/app/${DEEP}`);
      expect(doc.querySelector('user-query')?.textContent).toBe('deep target');
    } finally {
      vi.useRealTimers();
    }
  });

  it('gives the reveal walk the measured settle window, not the caller’s render-poll interval', async () => {
    // The reveal walk is `loadMoreConversations`, whose `NAV_STABLE_ROUNDS` (6) was sized against
    // `NAV_STEP_DELAY_MS` (500) to clear the ~1500 ms a sidebar page takes to land. Passing the
    // caller's `pollMs` (150 in production) as the step delay collapses that window to 900 ms, so
    // the walk settles BEFORE the page arrives and the conversation is skipped with "its sidebar
    // link was not found". This page lands at 1200 ms: outside the collapsed window, inside the
    // measured one.
    vi.useFakeTimers();
    try {
      const { doc, state } = installLivePage(
        '<body><infinite-scroller><div id="port" style="overflow-y:auto">' +
          row(OTHER, 'Visible') +
          `</div></infinite-scroller>${exchange('old', 'c_old')}</body>`,
        `/app/${OTHER}`,
      );
      const port = doc.getElementById('port')!;
      let top = 0;
      let requested = false;
      Object.defineProperties(port, {
        clientHeight: { configurable: true, value: 20 },
        scrollHeight: { configurable: true, value: 40 },
        scrollTop: {
          configurable: true,
          get: () => top,
          set: (value: number) => {
            top = Math.min(value, 20);
            if (top < 20 || requested) return;
            requested = true;
            // The server page: reaching the bottom asks for it, and it lands 1200 ms later.
            setTimeout(() => {
              port.insertAdjacentHTML('beforeend', row(DEEP, 'Deep'));
              port.querySelector(`a[href="/app/${DEEP}"]`)?.addEventListener('click', () => {
                setPathname(state, `/app/${DEEP}`);
                doc.body.innerHTML = exchange('deep target', 'c_deep');
              });
            }, 1200);
          },
        },
      });

      const settled = geminiAdapter.openConversation?.(`https://gemini.google.com/app/${DEEP}`);
      await vi.advanceTimersByTimeAsync(20000);
      await settled;
      expect(state.pathname).toBe(`/app/${DEEP}`);
      expect(doc.querySelector('user-query')?.textContent).toBe('deep target');
    } finally {
      vi.useRealTimers();
    }
  });

  it('bounds the reveal walk by the caller’s timeout instead of the loader’s own step ceiling', async () => {
    // The reveal runs BEFORE the wait-for-render clock starts, so leaving it on the loader's
    // user-initiated "Load more" ceiling (400 steps) would let one missing anchor spend far
    // longer than the caller asked for — once per conversation across a bulk export. The budget
    // is spent through `maxSteps` alone now, so at the production timeout the walk gets exactly
    // `timeoutMs / NAV_STEP_DELAY_MS` = 15000 / 500 = 30 steps.
    vi.useFakeTimers();
    try {
      const { doc } = installLivePage(
        '<body><infinite-scroller><div id="port" style="overflow-y:auto">' +
          row(OTHER, 'Visible') +
          `</div></infinite-scroller>${exchange('current')}</body>`,
        `/app/${OTHER}`,
      );
      const port = doc.getElementById('port')!;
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

      const settled = geminiAdapter.openConversation?.(`https://gemini.google.com/app/${DEEP}`);
      const rejection = expect(settled).rejects.toBeInstanceOf(ExtractionError);
      await vi.advanceTimersByTimeAsync(60000);
      await rejection;
      // Exactly the derived budget, and far below the loader's 400-step default.
      expect(scrollWrites).toBe(30);
    } finally {
      vi.useRealTimers();
    }
  });

  it('reports an unreachable target instead of extracting the conversation still on screen', async () => {
    // The silent-wrong-file case: without this the bulk driver would export the OUTGOING
    // conversation under the missing one's name (AGENTS.md #4).
    installLivePage(
      `<body><infinite-scroller>${row(OTHER, 'Other')}</infinite-scroller>${exchange('current')}</body>`,
      `/app/${OTHER}`,
    );
    await expect(
      geminiAdapter.openConversation?.(`https://gemini.google.com/app/${TARGET}`, { pollMs: 0, timeoutMs: 10 }),
    ).rejects.toBeInstanceOf(ExtractionError);
  });

  it('does not resolve on a stale render when the route flips before the exchange DOM swaps', async () => {
    // Gemini's router updates the URL first, so for a moment the route matches, exchanges are
    // rendered, and the fingerprint still describes the OUTGOING conversation. Accepting that
    // let `driveBulkPanel` extract the previous chat and save it under this conversation's name —
    // silent wrong output (AGENTS.md #4).
    //
    // Run at the PRODUCTION caller budget: `src/content/mount.ts:444` calls `openConversation(url)`
    // with no options, so the defaults (`pollMs` 150, `timeoutMs` 15000) are what ships. A test
    // that instead passed a short `timeoutMs` would pass against any guard whose acceptance point
    // merely sat past that budget — it would pin the harness, not the guard. Nothing is passed
    // here for the same reason.
    vi.useFakeTimers();
    try {
      const { doc, state } = installLivePage(
        `<body><infinite-scroller>${row(TARGET, 'Target')}</infinite-scroller>${exchange('outgoing', 'c_old')}</body>`,
        `/app/${OTHER}`,
      );
      const outgoing = doc.querySelector('.conversation-container');
      // The route flips; the exchange nodes are never replaced.
      doc.querySelector('a')?.addEventListener('click', () => setPathname(state, `/app/${TARGET}`));

      const settled = geminiAdapter.openConversation?.(`https://gemini.google.com/app/${TARGET}`);
      const rejection = expect(settled).rejects.toBeInstanceOf(ExtractionError);
      await vi.advanceTimersByTimeAsync(16000);
      await rejection;
      // The very same node object is still mounted — which is exactly what the guard read to
      // refuse, and what the caller must not have been handed.
      expect(doc.querySelector('.conversation-container')).toBe(outgoing);
      expect(doc.querySelector('user-query')?.textContent).toBe('outgoing');
    } finally {
      vi.useRealTimers();
    }
  });

  it('resolves on the real swap however late it lands, at the production caller budget', async () => {
    // The same router ordering, made whole. 2.5 s is deliberately past the 1.5 s dwell an earlier
    // revision used: a swap slower than the dwell was resolved with the OUTGOING conversation,
    // which is the second half of why time was the wrong signal.
    vi.useFakeTimers();
    try {
      const { doc, state } = installLivePage(
        `<body><infinite-scroller>${row(TARGET, 'Target')}</infinite-scroller>${exchange('outgoing', 'c_old')}</body>`,
        `/app/${OTHER}`,
      );
      doc.querySelector('a')?.addEventListener('click', () => {
        setPathname(state, `/app/${TARGET}`);
        setTimeout(() => {
          doc.body.innerHTML = exchange('the target conversation', 'c_new');
        }, 2500);
      });

      const settled = geminiAdapter.openConversation?.(`https://gemini.google.com/app/${TARGET}`);
      await vi.advanceTimersByTimeAsync(4000);
      await settled;
      expect(doc.querySelector('user-query')?.textContent).toBe('the target conversation');
    } finally {
      vi.useRealTimers();
    }
  });

  it.each(['shrinking', 'remounted subset', 'mixed', 'remounted mixed'])('waits out a %s view containing outgoing exchanges', async (view) => {
    vi.useFakeTimers();
    try {
      const { doc, state } = installLivePage(
        `<body><infinite-scroller>${row(TARGET, 'Target')}</infinite-scroller>` +
          exchange('first', 'c_first') + exchange('outgoing', 'c_old') + '</body>',
        `/app/${OTHER}`,
      );
      doc.querySelector('a')!.addEventListener('click', () => {
        setPathname(state, `/app/${TARGET}`);
        doc.getElementById('c_first')!.remove();
        if (view.startsWith('remounted')) doc.body.innerHTML = exchange('outgoing', 'c_old');
        if (view.endsWith('mixed')) doc.body.insertAdjacentHTML('beforeend', exchange('target', 'c_new'));
        setTimeout(() => { doc.body.innerHTML = exchange('target', 'c_new'); }, 4200);
      });

      const opened = geminiAdapter.openConversation!(`https://gemini.google.com/app/${TARGET}`)
        .then(() => Array.from(doc.querySelectorAll('user-query'), (node) => node.textContent));
      await vi.runAllTimersAsync();
      expect(await opened).toEqual(['target']);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([false, true])('accepts a different settled answer to the same prompt (earlier unanswered turn: %s)', async (prior) => {
    const history = prior ? exchange('unanswered', 'c_0') : '';
    const view = (answer: string) =>
      history + '<div class="conversation-container" id="c_1"><user-query>Repeat</user-query>' +
      `<model-response><div class="markdown" aria-busy="false"><p>${answer}</p></div></model-response></div>`;
    const { doc, state } = installLivePage(
      `<body><infinite-scroller>${row(TARGET, 'Target')}</infinite-scroller>${view('A')}</body>`,
      `/app/${OTHER}`,
    );
    doc.querySelector('a')!.addEventListener('click', () => {
      setPathname(state, `/app/${TARGET}`);
      doc.body.innerHTML = view('B');
    });
    await geminiAdapter.openConversation!(`https://gemini.google.com/app/${TARGET}`, { pollMs: 1, timeoutMs: 200 });
    expect(doc.querySelector('model-response')!.textContent).toBe('B');
  });

  it.each([
    { response: 'streaming', mixed: true, earlier: 'none' },
    { response: 'streaming', mixed: false, earlier: 'none' },
    { response: 'missing', mixed: false, earlier: 'none' },
    { response: 'empty', mixed: false, earlier: 'none' },
    { response: 'streaming', mixed: false, earlier: 'sources removed' },
    { response: 'streaming', mixed: false, earlier: 'answer removed' },
  ] as const)('waits for a remounted outgoing answer (target already present: $mixed, $response, history: $earlier)', async (view) => {
    const { response, mixed, earlier } = view;
    vi.useFakeTimers();
    try {
      const outgoing = (answer: string, beforeClick: boolean) => {
        const sources = beforeClick ? '<sources-list>sources</sources-list>' : '';
        const reply = beforeClick || earlier !== 'answer removed'
          ? `<model-response><div class="markdown"><p>settled</p></div>${sources}</model-response>`
          : '';
        const history = earlier === 'none' ? '' :
          `<div class="conversation-container" id="c_first"><user-query>first</user-query>${reply}</div>`;
        return history +
          '<div class="conversation-container" id="c_old"><user-query>outgoing</user-query>' + answer + '</div>';
      };
      const initial = {
        streaming: '<model-response><div class="markdown" aria-busy="true"><p>old</p></div></model-response>',
        missing: '',
        empty: '<model-response></model-response>',
      };
      const before = outgoing(initial[response], true);
      const { doc, state } = installLivePage(
        `<body><infinite-scroller>${row(TARGET, 'Target')}</infinite-scroller>${before}</body>`,
        `/app/${OTHER}`,
      );
      doc.querySelector('a')!.addEventListener('click', () => {
        setPathname(state, `/app/${TARGET}`);
        const completed = '<model-response><div class="markdown" aria-busy="false"><p>old answer completed</p></div></model-response>';
        doc.body.innerHTML = outgoing(completed, false) + (mixed ? exchange('target', 'c_new') : '');
        setTimeout(() => { doc.body.innerHTML = exchange('target', 'c_new'); }, 4200);
      });

      const opened = geminiAdapter.openConversation!(`https://gemini.google.com/app/${TARGET}`)
        .then(() => Array.from(doc.querySelectorAll('user-query'), (node) => node.textContent));
      await vi.runAllTimersAsync();
      expect(await opened).toEqual(['target']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not resolve on a target that is still rendering its turns', async () => {
    // A changed signature is not by itself proof the target finished arriving: a page one appended
    // container — or one streamed turn — into its render is already "changed", and resolving there
    // hands the bulk driver a truncated conversation to export. QA reproduced both at production
    // defaults (153 ms with the outgoing exchange still mounted beside one new container; 459 ms
    // on turn 1 of 3). The changed value has to hold still first.
    vi.useFakeTimers();
    try {
      const { doc, state } = installLivePage(
        `<body><infinite-scroller>${row(TARGET, 'Target')}</infinite-scroller>${exchange('outgoing', 'c_old')}</body>`,
        `/app/${OTHER}`,
      );
      doc.querySelector('a')?.addEventListener('click', () => {
        setPathname(state, `/app/${TARGET}`);
        doc.body.innerHTML = exchange('turn one', 'c_1');
        // Two more turns, each further apart than one poll interval.
        setTimeout(() => {
          doc.body.innerHTML = exchange('turn one', 'c_1') + exchange('turn two', 'c_2');
        }, 400);
        setTimeout(() => {
          doc.body.innerHTML =
            exchange('turn one', 'c_1') + exchange('turn two', 'c_2') + exchange('turn three', 'c_3');
        }, 800);
      });

      // Sampled AT RESOLUTION, not afterwards: by the end of the advance every turn has landed
      // whenever the promise settled, so a final-state assertion would pass against a fast path
      // that resolved on turn 1 — it would pin the fake's timeline, not the guard.
      let turnsAtResolve = -1;
      const settled = geminiAdapter
        .openConversation?.(`https://gemini.google.com/app/${TARGET}`)
        .then(() => {
          turnsAtResolve = doc.querySelectorAll('.conversation-container').length;
        });
      await vi.advanceTimersByTimeAsync(4000);
      await settled;
      // The whole conversation, not the first turn it happened to catch.
      expect(turnsAtResolve).toBe(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it('accepts settled changed text with the same IDs and text lengths', async () => {
    // Equal-length aaa-to-bbb content must change the fingerprint even with identical IDs.
    vi.useFakeTimers();
    try {
      const { doc, state } = installLivePage(
        `<body><infinite-scroller>${row(TARGET, 'Twin')}</infinite-scroller>${exchange('aaa', 'c_1')}</body>`,
        `/app/${OTHER}`,
      );
      doc.querySelector('a')?.addEventListener('click', () => {
        setPathname(state, `/app/${TARGET}`);
        // New nodes carrying the same IDs and text lengths, but different content.
        doc.body.innerHTML = exchange('bbb', 'c_1');
      });

      const settled = geminiAdapter.openConversation?.(`https://gemini.google.com/app/${TARGET}`);
      await vi.advanceTimersByTimeAsync(4000);
      await settled;
      expect(state.pathname).toBe(`/app/${TARGET}`);
      expect(doc.querySelector('user-query')?.textContent).toBe('bbb');
    } finally {
      vi.useRealTimers();
    }
  });

  it('rejects a recreated outgoing view with byte-identical IDs and text at the production budget', async () => {
    // PROBE4: node replacement proves a render, but cannot identify the clicked conversation.
    vi.useFakeTimers();
    try {
      const { doc, state } = installLivePage(
        `<body><infinite-scroller>${row(TARGET, 'Target')}</infinite-scroller>${exchange('outgoing', 'c_old')}</body>`,
        `/app/${OTHER}`,
      );
      const outgoing = doc.querySelector('.conversation-container');
      doc.querySelector('a')?.addEventListener('click', () => {
        setPathname(state, `/app/${TARGET}`);
        doc.body.innerHTML = exchange('outgoing', 'c_old');
      });
      const result = geminiAdapter.openConversation?.(`https://gemini.google.com/app/${TARGET}`).then(
        () => null,
        (error: unknown) => error,
      );
      await vi.advanceTimersByTimeAsync(16000);
      expect(await result).toBeInstanceOf(ExtractionError);
      expect(doc.querySelector('.conversation-container')).not.toBe(outgoing);
      expect(doc.querySelector('user-query')?.textContent).toBe('outgoing');
    } finally {
      vi.useRealTimers();
    }
  });

  it('observes equal-length changes in middle turns and waits for their text to settle', async () => {
    vi.useFakeTimers();
    try {
      const turns = (middle: string) => exchange('first', 'c_1') + exchange(middle, 'c_2') + exchange('last', 'c_3');
      const { doc, state } = installLivePage(
        `<body><infinite-scroller>${row(TARGET, 'Target')}</infinite-scroller>${turns('aaa')}</body>`,
        `/app/${OTHER}`,
      );
      doc.querySelector('a')?.addEventListener('click', () => {
        setPathname(state, `/app/${TARGET}`);
        doc.body.innerHTML = turns('bbb');
        setTimeout(() => {
          doc.querySelectorAll('user-query')[1].textContent = 'ccc';
        }, 400);
        setTimeout(() => {
          doc.querySelectorAll('user-query')[1].textContent = 'ddd';
        }, 800);
      });
      let middleAtResolve = '';
      const settled = geminiAdapter.openConversation?.(`https://gemini.google.com/app/${TARGET}`).then(() => {
        middleAtResolve = doc.querySelectorAll('user-query')[1].textContent ?? '';
      });
      await vi.advanceTimersByTimeAsync(4000);
      await settled;
      expect(middleAtResolve).toBe('ddd');
    } finally {
      vi.useRealTimers();
    }
  });

  it('times out visibly when the clicked target never renders', async () => {
    const { doc, state } = installLivePage(
      `<body><infinite-scroller>${row(TARGET, 'Target')}</infinite-scroller>${exchange('old', 'c_old')}</body>`,
      `/app/${OTHER}`,
    );
    // The route changes but the exchanges never do — a conversation stuck loading.
    doc.querySelector('a')?.addEventListener('click', () => {
      setPathname(state, `/app/${TARGET}`);
      doc.body.innerHTML = '<div>loading…</div>';
    });

    await expect(
      geminiAdapter.openConversation?.(`https://gemini.google.com/app/${TARGET}`, { pollMs: 1, timeoutMs: 30 }),
    ).rejects.toBeInstanceOf(ExtractionError);
  });

  it('rejects a malformed or non-conversation URL visibly', async () => {
    installLivePage('<body></body>', '/app');
    await expect(geminiAdapter.openConversation?.('not a URL')).rejects.toBeInstanceOf(ExtractionError);
    await expect(geminiAdapter.openConversation?.('https://gemini.google.com/gems/view')).rejects.toBeInstanceOf(
      ExtractionError,
    );
  });
});
