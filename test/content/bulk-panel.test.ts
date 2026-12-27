import { describe, it, expect, vi } from 'vitest';
import { Window } from 'happy-dom';
import type { SidebarConversation } from '../../src/core/sidebar';
import type { BulkExportSummary, BulkFormat } from '../../src/content/bulk-export';
import { openBulkPanel, BULK_PANEL_ID, type BulkPanelDeps } from '../../src/content/bulk-panel';
import { bulkLoadMoreIncompleteMessage, bulkLoadMoreRateLimitedMessage, bulkLoadMoreProgressMessage } from '../../src/strings';

function freshDoc(): Document {
  const window = new Window();
  window.document.write('<body></body>');
  return window.document as unknown as Document;
}

const CONVS: SidebarConversation[] = [
  { id: 'a', title: 'Alpha', url: 'https://chatgpt.com/c/a' },
  { id: 'b', title: 'Beta', url: 'https://chatgpt.com/c/b' },
  { id: 'c', title: 'Gamma', url: 'https://chatgpt.com/c/c' },
];

function panelOf(doc: Document): HTMLElement {
  const panel = doc.getElementById(BULK_PANEL_ID);
  if (!panel) throw new Error('panel not mounted');
  return panel;
}

function buttonByText(root: ParentNode, text: string): HTMLButtonElement {
  const button = Array.from(root.querySelectorAll('button')).find((b) => b.textContent === text);
  if (!button) throw new Error(`no button "${text}"`);
  return button;
}

function checkboxes(root: ParentNode): HTMLInputElement[] {
  return Array.from(root.querySelectorAll<HTMLInputElement>('input[type="checkbox"]'));
}

function check(box: HTMLInputElement): void {
  box.checked = true;
  box.dispatchEvent(new (box.ownerDocument.defaultView as unknown as { Event: typeof Event }).Event('change'));
}

/** Deps whose `run` records its call and resolves with a caller-supplied summary. */
function deps(summary: BulkExportSummary, list: SidebarConversation[] = CONVS): BulkPanelDeps & {
  run: ReturnType<typeof vi.fn>;
} {
  const run = vi.fn(
    (
      selected: SidebarConversation[],
      _format: BulkFormat,
      onProgress: (c: number, t: number, title: string) => void,
    ) => {
      onProgress(0, selected.length, selected[0].title);
      return Promise.resolve(summary);
    },
  );
  return { listConversations: () => list, run };
}

/** Deps whose `run` stays pending until the returned `resolve` is called. */
function pendingDeps(list: SidebarConversation[] = CONVS): BulkPanelDeps & {
  run: ReturnType<typeof vi.fn>;
  resolve: (summary: BulkExportSummary) => void;
} {
  let resolveRun!: (summary: BulkExportSummary) => void;
  const run = vi.fn(() => new Promise<BulkExportSummary>((res) => (resolveRun = res)));
  return { listConversations: () => list, run, resolve: (summary) => resolveRun(summary) };
}

function pressEscape(doc: Document): void {
  const view = doc.defaultView as unknown as { KeyboardEvent: typeof KeyboardEvent };
  doc.dispatchEvent(new view.KeyboardEvent('keydown', { key: 'Escape' }));
}

function clickBackdrop(backdrop: HTMLElement): void {
  const view = backdrop.ownerDocument.defaultView as unknown as { Event: typeof Event };
  backdrop.dispatchEvent(new view.Event('click'));
}

const flush = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

describe('openBulkPanel', () => {
  it('gives every checkbox and the format select their native rendering, so host CSS cannot hide them', () => {
    const doc = freshDoc();
    openBulkPanel(doc, deps({ total: 0, succeeded: 0, failed: [], warnings: [] }));
    const boxes = checkboxes(panelOf(doc));
    expect(boxes.length).toBe(CONVS.length + 1); // rows + select-all
    for (const box of boxes) {
      expect(box.style.appearance).toBe('auto');
      expect(box.style.width).toBe('16px');
      expect(box.style.height).toBe('16px');
    }
    expect(panelOf(doc).querySelector('select')!.style.appearance).toBe('auto');
  });

  it('keeps Tab inside the dialog and returns focus to the opener on close', () => {
    const doc = freshDoc();
    const opener = doc.createElement('button');
    doc.body.appendChild(opener);
    opener.focus();
    openBulkPanel(doc, deps({ total: 0, succeeded: 0, failed: [], warnings: [] }));
    const dialog = panelOf(doc).querySelector<HTMLElement>('[role="dialog"]')!;
    const controls = Array.from(dialog.querySelectorAll<HTMLElement>('button:not([disabled]), input, select'));
    const view = doc.defaultView as unknown as { KeyboardEvent: typeof KeyboardEvent };

    controls.at(-1)!.focus();
    doc.dispatchEvent(new view.KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
    expect(doc.activeElement).toBe(controls[0]);
    doc.dispatchEvent(new view.KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true }));
    expect(doc.activeElement).toBe(controls.at(-1));

    pressEscape(doc);
    expect(doc.getElementById(BULK_PANEL_ID)).toBeNull();
    expect(doc.activeElement).toBe(opener);
  });

  it.each([
    ['Cancel', (doc: Document) => buttonByText(panelOf(doc), 'Cancel').click()],
    ['a backdrop click', (doc: Document) => clickBackdrop(panelOf(doc))],
  ])('returns focus to the opener after %s', (_label, dismiss) => {
    const doc = freshDoc();
    const opener = doc.createElement('button');
    doc.body.appendChild(opener);
    opener.focus();
    openBulkPanel(doc, deps({ total: 0, succeeded: 0, failed: [], warnings: [] }));
    dismiss(doc);
    expect(doc.activeElement).toBe(opener);
  });

  it('pulls Tab back into the dialog when focus sits on a control the run disabled', () => {
    const doc = freshDoc();
    openBulkPanel(doc, deps({ total: 0, succeeded: 0, failed: [], warnings: [] }));
    const dialog = panelOf(doc).querySelector<HTMLElement>('[role="dialog"]')!;
    const cancel = buttonByText(panelOf(doc), 'Cancel');
    cancel.focus();
    cancel.disabled = true;
    const view = doc.defaultView as unknown as { KeyboardEvent: typeof KeyboardEvent };
    doc.dispatchEvent(new view.KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
    expect(dialog.contains(doc.activeElement)).toBe(true);
    expect(doc.activeElement).not.toBe(cancel);
  });

  it('lists every conversation as a checkbox row with its title', () => {
    const doc = freshDoc();
    openBulkPanel(doc, deps({ total: 0, succeeded: 0, failed: [], warnings: [] }));
    const panel = panelOf(doc);
    expect(checkboxes(panel)).toHaveLength(CONVS.length + 1); // +1 for select-all
    expect(panel.textContent).toContain('Alpha');
    expect(panel.textContent).toContain('Beta');
    expect(panel.textContent).toContain('Gamma');
  });

  it('is idempotent — a second open does not stack a second panel', () => {
    const doc = freshDoc();
    const d = deps({ total: 0, succeeded: 0, failed: [], warnings: [] });
    openBulkPanel(doc, d);
    openBulkPanel(doc, d);
    expect(doc.querySelectorAll(`#${BULK_PANEL_ID}`)).toHaveLength(1);
  });

  it('shows the empty state (no actionable list) when the sidebar lists nothing', () => {
    const doc = freshDoc();
    openBulkPanel(doc, deps({ total: 0, succeeded: 0, failed: [], warnings: [] }, []));
    const panel = panelOf(doc);
    expect(panel.textContent).toContain('No conversations were found to export');
    expect(checkboxes(panel)).toHaveLength(0);
  });

  it('states the track’s scope notice above the list, and in the empty state', () => {
    // A provider whose source omits part of the account (Gemini's sidebar never lists notebook
    // chats) must say so: an empty or short list would otherwise read as the whole history.
    const notice = 'Chats inside notebooks are not listed here.';
    const listed = freshDoc();
    openBulkPanel(listed, { ...deps({ total: 0, succeeded: 0, failed: [], warnings: [] }), notice });
    const shown = panelOf(listed).querySelector('[data-prompt-vault-notice]');
    expect(shown?.textContent).toBe(notice);
    // Above the list, not after a long scrolling one.
    const firstRow = checkboxes(panelOf(listed))[1];
    expect(shown!.compareDocumentPosition(firstRow) & 4 /* DOCUMENT_POSITION_FOLLOWING */).toBeTruthy();
    // Announced with the dialog, since focus lands on the dialog on open.
    const dialog = panelOf(listed).querySelector('[role="dialog"]');
    expect(dialog?.getAttribute('aria-describedby')).toBe(shown?.id);
    expect(shown?.id).toBeTruthy();

    const empty = freshDoc();
    openBulkPanel(empty, { ...deps({ total: 0, succeeded: 0, failed: [], warnings: [] }, []), notice });
    expect(panelOf(empty).querySelector('[data-prompt-vault-notice]')?.textContent).toBe(notice);
    expect(panelOf(empty).textContent).toContain('No conversations were found to export');
  });

  it('renders no notice element when the track has none', () => {
    const doc = freshDoc();
    openBulkPanel(doc, deps({ total: 0, succeeded: 0, failed: [], warnings: [] }));
    expect(panelOf(doc).querySelector('[data-prompt-vault-notice]')).toBeNull();
    expect(panelOf(doc).querySelector('[role="dialog"]')?.hasAttribute('aria-describedby')).toBe(false);
  });

  it('keeps the notice out of the list-error state, where it would read as the cause', () => {
    const doc = freshDoc();
    openBulkPanel(doc, {
      listConversations: () => {
        throw new Error('Gemini selector drift');
      },
      run: vi.fn(),
      notice: 'Chats inside notebooks are not listed here.',
    });
    expect(panelOf(doc).querySelector('[role="alert"]')).not.toBeNull();
    expect(panelOf(doc).querySelector('[data-prompt-vault-notice]')).toBeNull();
    expect(panelOf(doc).querySelector('[role="dialog"]')?.hasAttribute('aria-describedby')).toBe(false);
  });

  it('shows a visible error state when list enumeration fails before rendering rows', () => {
    const doc = freshDoc();
    openBulkPanel(doc, {
      listConversations: () => {
        throw new Error('Claude selector drift');
      },
      run: vi.fn(),
    });
    const panel = panelOf(doc);
    expect(panel.textContent).toContain('Could not read the conversation list: Claude selector drift');
    expect(panel.querySelector('[role="alert"]')).not.toBeNull();
    expect(checkboxes(panel)).toHaveLength(0);
    expect(buttonByText(panel, 'Close')).toBeTruthy();
  });

  it('disables Export until at least one conversation is selected', () => {
    const doc = freshDoc();
    openBulkPanel(doc, deps({ total: 0, succeeded: 0, failed: [], warnings: [] }));
    const panel = panelOf(doc);
    expect(buttonByText(panel, 'Export 0 selected').disabled).toBe(true);

    check(checkboxes(panel)[1]); // first conversation (index 0 is select-all)
    expect(buttonByText(panel, 'Export 1 selected').disabled).toBe(false);
  });

  it('select-all checks every conversation and updates the Export count', () => {
    const doc = freshDoc();
    openBulkPanel(doc, deps({ total: 0, succeeded: 0, failed: [], warnings: [] }));
    const panel = panelOf(doc);
    check(checkboxes(panel)[0]); // the select-all box
    expect(checkboxes(panel).every((b) => b.checked)).toBe(true);
    expect(buttonByText(panel, `Export ${CONVS.length} selected`)).toBeTruthy();
  });

  it('unchecks select-all once Load more appends new (unchecked) rows', async () => {
    const doc = freshDoc();
    const more: SidebarConversation[] = [...CONVS, { id: 'd', title: 'Delta', url: 'https://chatgpt.com/c/d' }];
    const d = { ...deps({ total: 0, succeeded: 0, failed: [], warnings: [] }), loadMore: () => Promise.resolve(more) };
    openBulkPanel(doc, d);
    const panel = panelOf(doc);

    check(checkboxes(panel)[0]); // select-all before loading more
    expect(checkboxes(panel)[0].checked).toBe(true);

    buttonByText(panel, 'Load more').click();
    await flush();

    // A freshly-appended unchecked row must clear the select-all box.
    expect(checkboxes(panel)[0].checked).toBe(false);
  });

  it('bundles in pick order and reports a partial download request', async () => {
    const doc = freshDoc();
    const d = deps({ total: 2, succeeded: 1, failed: [{ title: 'Alpha', error: 'Failed' }], warnings: [] });
    openBulkPanel(doc, d);
    const panel = panelOf(doc);
    const picker = panel.querySelector('select')!;
    picker.value = 'json-bundle';
    picker.dispatchEvent(new doc.defaultView!.Event('change'));
    expect(panel.textContent).toContain('Keep this file private');
    check(checkboxes(panel)[3]);
    check(checkboxes(panel)[1]);
    buttonByText(panel, 'Export 2 selected').click();
    await flush();
    expect(d.run).toHaveBeenCalledWith([CONVS[2], CONVS[0]], 'json-bundle', expect.any(Function));
    expect(panel.textContent).toContain('Partial backup · Included 1 of 2. Download requested.');
    expect(panel.textContent).toContain('Alpha: Failed');
  });

  it('shows a rejected bundle download and lets the user close the panel', async () => {
    const doc = freshDoc();
    openBulkPanel(doc, {
      listConversations: () => CONVS,
      run: () => Promise.reject(new Error('Bundle download failed')),
    });
    const panel = panelOf(doc);
    const picker = panel.querySelector('select')!;
    picker.value = 'json-bundle';
    picker.dispatchEvent(new doc.defaultView!.Event('change'));
    check(checkboxes(panel)[1]);
    buttonByText(panel, 'Export 1 selected').click();
    await flush();

    expect(panel.textContent).toContain('Bundle download failed');
    buttonByText(panel, 'Close').click();
    expect(doc.getElementById(BULK_PANEL_ID)).toBeNull();
  });

  it('lets users correct an excessive bundle selection before starting', () => {
    const doc = freshDoc();
    const list = Array.from({ length: 101 }, (_, i) => ({ ...CONVS[0], id: String(i) }));
    openBulkPanel(doc, deps({ total: 0, succeeded: 0, failed: [], warnings: [] }, list));
    const panel = panelOf(doc);
    check(checkboxes(panel)[0]);
    const picker = panel.querySelector('select')!;
    picker.value = 'json-bundle';
    picker.dispatchEvent(new doc.defaultView!.Event('change'));
    expect(buttonByText(panel, 'Export 101 selected').disabled).toBe(true);
    expect(panel.textContent).toContain('Select at most 100');
    checkboxes(panel)[1].click();
    expect(buttonByText(panel, 'Export 100 selected').disabled).toBe(false);
  });

  it('runs the batch for exactly the selected conversations in the chosen format', async () => {
    const doc = freshDoc();
    const d = deps({ total: 2, succeeded: 2, failed: [], warnings: [] });
    openBulkPanel(doc, d);
    const panel = panelOf(doc);

    (panel.querySelector('select') as HTMLSelectElement).value = 'pdf';
    check(checkboxes(panel)[1]); // Alpha
    check(checkboxes(panel)[3]); // Gamma
    buttonByText(panel, 'Export 2 selected').click();
    await flush();

    expect(d.run).toHaveBeenCalledTimes(1);
    const [selected, format] = d.run.mock.calls[0] as [SidebarConversation[], BulkFormat, unknown];
    expect(selected.map((c) => c.id)).toEqual(['a', 'c']);
    expect(format).toBe('pdf');
  });

  it('streams progress then shows the summary, and lists failed titles', async () => {
    const doc = freshDoc();
    const summary: BulkExportSummary = {
      total: 2,
      succeeded: 1,
      failed: [{ title: 'Beta', error: 'Timed out opening' }],
      warnings: [],
    };
    openBulkPanel(doc, deps(summary));
    const panel = panelOf(doc);

    check(checkboxes(panel)[1]);
    check(checkboxes(panel)[2]);
    buttonByText(panel, 'Export 2 selected').click();
    await flush();

    expect(panel.textContent).toContain('Saved 1 of 2.');
    expect(panel.textContent).toContain('1 failed.');
    expect(panel.textContent).toContain('Beta: Timed out opening');
    // After the run, the only action left is Close.
    expect(buttonByText(panel, 'Close')).toBeTruthy();
  });

  it('lists a warned title separately from the failed ones', async () => {
    // A failure means no file; a warning means a file with tofu boxes in it. The
    // panel has to say both, and say which is which.
    const doc = freshDoc();
    const summary: BulkExportSummary = {
      total: 2,
      succeeded: 2,
      failed: [],
      warnings: [{ title: 'Beta', unsupported: ['あ', 'ア', '😀'] }],
    };
    openBulkPanel(doc, deps(summary));
    const panel = panelOf(doc);

    check(checkboxes(panel)[1]);
    check(checkboxes(panel)[2]);
    buttonByText(panel, 'Export 2 selected').click();
    await flush();

    expect(panel.textContent).toContain('Saved 2 of 2.');
    expect(panel.textContent).toContain('Beta:');
    expect(panel.textContent).toContain('3 distinct');
    expect(panel.textContent).toContain('あ ア 😀');
  });

  it('exports as Markdown when the format picker is left untouched', async () => {
    const doc = freshDoc();
    const d = deps({ total: 1, succeeded: 1, failed: [], warnings: [] });
    openBulkPanel(doc, d);
    const panel = panelOf(doc);
    expect((panel.querySelector('select') as HTMLSelectElement).value).toBe('md');
    check(checkboxes(panel)[1]);
    buttonByText(panel, 'Export 1 selected').click();
    await flush();
    expect((d.run.mock.calls[0] as [unknown, BulkFormat])[1]).toBe('md');
  });

  it('dims the Export button while nothing is selected and restores it once something is', () => {
    const doc = freshDoc();
    openBulkPanel(doc, deps({ total: 0, succeeded: 0, failed: [], warnings: [] }));
    const panel = panelOf(doc);
    const exportBtn = (): HTMLButtonElement =>
      Array.from(panel.querySelectorAll('button')).find((b) => b.textContent?.startsWith('Export'))!;
    expect(exportBtn().style.opacity).toBe('0.5');
    expect(exportBtn().style.cursor).toBe('default');
    check(checkboxes(panel)[1]);
    expect(exportBtn().style.opacity).toBe('1');
    expect(exportBtn().style.cursor).toBe('pointer');
  });

  it('ignores a second Load more click while the first is still loading', async () => {
    const doc = freshDoc();
    let resolveLoad!: (list: SidebarConversation[]) => void;
    const loadMore = vi.fn(() => new Promise<SidebarConversation[]>((res) => (resolveLoad = res)));
    openBulkPanel(doc, { ...deps({ total: 0, succeeded: 0, failed: [], warnings: [] }), loadMore });
    const panel = panelOf(doc);
    const btn = buttonByText(panel, 'Load more');
    btn.click();
    expect(btn.disabled).toBe(true);
    // A click event can still be dispatched at a disabled control (synthetic / assistive input).
    btn.dispatchEvent(new (doc.defaultView as unknown as { Event: typeof Event }).Event('click'));
    expect(loadMore).toHaveBeenCalledTimes(1);
    resolveLoad(CONVS);
    await flush();
  });

  it('shows no Load more button when deps.loadMore is absent', () => {
    const doc = freshDoc();
    openBulkPanel(doc, deps({ total: 0, succeeded: 0, failed: [], warnings: [] }));
    expect(() => buttonByText(panelOf(doc), 'Load more')).toThrow();
  });

  it('Load more appends newly-revealed conversations, preserving prior selections', async () => {
    const doc = freshDoc();
    const more: SidebarConversation[] = [
      ...CONVS,
      { id: 'd', title: 'Delta', url: 'https://chatgpt.com/c/d' },
      { id: 'e', title: 'Epsilon', url: 'https://chatgpt.com/c/e' },
    ];
    const d = { ...deps({ total: 0, succeeded: 0, failed: [], warnings: [] }), loadMore: () => Promise.resolve(more) };
    openBulkPanel(doc, d);
    const panel = panelOf(doc);

    check(checkboxes(panel)[1]); // select Alpha before loading more
    buttonByText(panel, 'Load more').click();
    await flush();

    // The two new conversations were appended; the earlier list is untouched.
    expect(panel.textContent).toContain('Delta');
    expect(panel.textContent).toContain('Epsilon');
    expect(checkboxes(panel)).toHaveLength(more.length + 1); // +1 select-all
    // The prior Alpha selection survived the append; new rows default unchecked.
    const boxes = checkboxes(panel);
    expect(boxes[1].checked).toBe(true); // Alpha
    expect(boxes.slice(4).every((b) => !b.checked)).toBe(true); // Delta, Epsilon
    // Appended rows get the same host-proof rendering as the first batch.
    expect(boxes.slice(4).every((b) => b.style.appearance === 'auto')).toBe(true);
    // Export count still reflects the single prior selection.
    expect(buttonByText(panel, 'Export 1 selected')).toBeTruthy();
  });

  it('Load more that reveals nothing new settles into a disabled done state', async () => {
    const doc = freshDoc();
    const d = { ...deps({ total: 0, succeeded: 0, failed: [], warnings: [] }), loadMore: () => Promise.resolve(CONVS) };
    openBulkPanel(doc, d);
    const panel = panelOf(doc);

    buttonByText(panel, 'Load more').click();
    await flush();

    const done = buttonByText(panel, 'All conversations loaded');
    expect(done.disabled).toBe(true);
  });

  it('warns instead of latching done when Load more reports the list may be incomplete', async () => {
    const doc = freshDoc();
    const d: BulkPanelDeps = {
      ...deps({ total: 0, succeeded: 0, failed: [], warnings: [] }),
      loadMore: (_onProgress, onIncomplete) => {
        onIncomplete?.();
        return Promise.resolve(CONVS); // nothing new surfaced
      },
    };
    openBulkPanel(doc, d);
    const panel = panelOf(doc);

    buttonByText(panel, 'Load more').click();
    await flush();

    // Revealing nothing new is exactly what latches the disabled "All conversations loaded"
    // state (see the test above). An incompleteness report has to override that — latching it
    // here is the silent truncation measured live on 2026-07-25 (AGENTS.md #4).
    expect(panel.textContent).toContain(bulkLoadMoreIncompleteMessage(CONVS.length));
    expect(panel.textContent).not.toContain('All conversations loaded');
    expect(buttonByText(panel, 'Load more').disabled).toBe(false);
  });

  it('keeps warning when a retry after an incomplete load still surfaces nothing', async () => {
    // The warning tells the user to click Load more again, so the retry is the expected path —
    // and the adapter's oracle is stateless per call, so a retry that never sees a page has no
    // evidence either way and cannot report incompleteness a second time. Latching
    // "All conversations loaded" on that silence would restore the exact truncation this
    // whole change removes, at the one moment we invited the user into (AGENTS.md #4).
    const doc = freshDoc();
    let call = 0;
    const d: BulkPanelDeps = {
      ...deps({ total: 0, succeeded: 0, failed: [], warnings: [] }),
      loadMore: (_onProgress, onIncomplete) => {
        call += 1;
        if (call === 1) onIncomplete?.(); // first walk gave up with a page still owed
        return Promise.resolve(CONVS); // the stalled page never arrives on either walk
      },
    };
    openBulkPanel(doc, d);
    const panel = panelOf(doc);

    buttonByText(panel, 'Load more').click();
    await flush();
    buttonByText(panel, 'Load more').click();
    await flush();

    expect(call).toBe(2);
    expect(panel.textContent).toContain(bulkLoadMoreIncompleteMessage(CONVS.length));
    expect(panel.textContent).not.toContain('All conversations loaded');
    expect(buttonByText(panel, 'Load more').disabled).toBe(false);
  });

  it.each(['silent retry', 'healthy growth', 'ordinary incompleteness'] as const)(
    'selects the rate-limit warning and handles %s on the next walk', async (nextWalk) => {
      const doc = freshDoc();
      let call = 0;
      const d: BulkPanelDeps = {
        ...deps({ total: 0, succeeded: 0, failed: [], warnings: [] }),
        loadMore: (_onProgress, onIncomplete) => {
          call += 1;
          if (call === 1) onIncomplete?.('rate-limited');
          else if (nextWalk === 'ordinary incompleteness') onIncomplete?.();
          return Promise.resolve(nextWalk === 'healthy growth' && call > 1
            ? [...CONVS, { id: 'd', title: 'Delta', url: 'https://chatgpt.com/c/d' }]
            : CONVS);
        },
      };
      openBulkPanel(doc, d);
      const panel = panelOf(doc);
      buttonByText(panel, 'Load more').click();
      await flush();
      expect(panel.textContent).toContain(bulkLoadMoreRateLimitedMessage(CONVS.length));
      expect(panel.textContent).not.toContain(bulkLoadMoreIncompleteMessage(CONVS.length));
      expect(buttonByText(panel, 'Load more').disabled).toBe(false);

      buttonByText(panel, 'Load more').click();
      await flush();
      expect(call).toBe(2);
      if (nextWalk === 'silent retry') {
        // A silent adapter has no error row left at the end. The retry may have loaded only
        // excluded project/GPT rows, so collected-count stasis is not evidence of a rate limit.
        expect(panel.textContent).toContain(bulkLoadMoreIncompleteMessage(CONVS.length));
        expect(panel.textContent).not.toContain(bulkLoadMoreRateLimitedMessage(CONVS.length));
      } else if (nextWalk === 'ordinary incompleteness') {
        expect(panel.textContent).toContain(bulkLoadMoreIncompleteMessage(CONVS.length));
        expect(panel.textContent).not.toContain(bulkLoadMoreRateLimitedMessage(CONVS.length));
      } else {
        expect(checkboxes(panel).map((box) => box.value)).toContain('d');
        expect(panel.textContent).not.toContain(bulkLoadMoreRateLimitedMessage(CONVS.length));
        expect(panel.textContent).not.toContain(bulkLoadMoreIncompleteMessage(CONVS.length));
      }
      expect(buttonByText(panel, 'Load more').disabled).toBe(false);
      expect(panel.textContent).not.toContain('All conversations loaded');
    },
  );

  it('surfaces a rejected Load more in the status line and re-enables the button', async () => {
    const doc = freshDoc();
    const d = {
      ...deps({ total: 0, succeeded: 0, failed: [], warnings: [] }),
      loadMore: () => Promise.reject(new Error('Timed out loading the conversation list')),
    };
    openBulkPanel(doc, d);
    const panel = panelOf(doc);

    buttonByText(panel, 'Load more').click();
    await flush();

    expect(panel.textContent).toContain('Timed out loading the conversation list');
    // Back to the actionable label so the user can retry.
    expect(buttonByText(panel, 'Load more').disabled).toBe(false);
  });

  it('a Load more settling after Export started does not re-enable controls or clobber progress', async () => {
    const doc = freshDoc();
    let resolveLoad!: (list: SidebarConversation[]) => void;
    const run = vi.fn(
      (selected: SidebarConversation[], _f: BulkFormat, onProgress: (c: number, t: number, title: string) => void) => {
        onProgress(0, selected.length, selected[0].title);
        return new Promise<BulkExportSummary>(() => {}); // batch stays in flight
      },
    );
    const d: BulkPanelDeps = {
      listConversations: () => CONVS,
      loadMore: () => new Promise<SidebarConversation[]>((r) => (resolveLoad = r)),
      run,
    };
    openBulkPanel(doc, d);
    const panel = panelOf(doc);

    check(checkboxes(panel)[1]); // select Alpha
    const exportBtn = buttonByText(panel, 'Export 1 selected');
    buttonByText(panel, 'Load more').click(); // loadMore now pending
    await flush();
    exportBtn.click(); // start the batch while loadMore is still in flight
    await flush();
    expect(exportBtn.disabled).toBe(true); // batch locked the controls

    // The late loadMore resolves with an extra conversation — it must be inert now.
    resolveLoad([...CONVS, { id: 'd', title: 'Delta', url: 'https://chatgpt.com/c/d' }]);
    await flush();

    expect(exportBtn.disabled).toBe(true); // still locked — no second batch can start
    expect(panel.textContent).not.toContain('Delta'); // no interactive row appended mid-batch
  });

  it('keeps the batch summary and controls intact when Load more rejects after export finishes', async () => {
    const doc = freshDoc();
    let rejectLoad!: (error: Error) => void;
    openBulkPanel(doc, {
      ...deps({ total: 1, succeeded: 1, failed: [], warnings: [] }),
      loadMore: () => new Promise((_, reject) => (rejectLoad = reject)),
    });
    const panel = panelOf(doc);
    check(checkboxes(panel)[1]);
    const load = buttonByText(panel, 'Load more');
    load.click();
    buttonByText(panel, 'Export 1 selected').click();
    await flush();
    expect(panel.textContent).toContain('Saved 1 of 1.');

    rejectLoad(new Error('Late load failure'));
    await flush();
    expect(panel.textContent).toContain('Saved 1 of 1.');
    expect(load.disabled).toBe(true);
    expect(buttonByText(panel, 'Close').disabled).toBe(false);
  });

  it('streams onProgress into the status line while a load is in flight, then clears it', async () => {
    const doc = freshDoc();
    let resolveLoad!: (list: SidebarConversation[]) => void;
    let onProgress: ((loaded: number) => void) | undefined;
    const d: BulkPanelDeps = {
      listConversations: () => CONVS,
      loadMore: (cb) => {
        onProgress = cb;
        return new Promise<SidebarConversation[]>((r) => (resolveLoad = r));
      },
      run: deps({ total: 0, succeeded: 0, failed: [], warnings: [] }).run,
    };
    openBulkPanel(doc, d);
    const panel = panelOf(doc);

    buttonByText(panel, 'Load more').click();
    await flush();
    onProgress?.(340);
    expect(panel.textContent).toContain(bulkLoadMoreProgressMessage(340));

    resolveLoad(CONVS);
    await flush();
    expect(panel.textContent).not.toContain(bulkLoadMoreProgressMessage(340));
  });

  it('a progress callback firing after a batch has started does not touch the status line', async () => {
    const doc = freshDoc();
    let resolveLoad!: (list: SidebarConversation[]) => void;
    let onProgress: ((loaded: number) => void) | undefined;
    const run = vi.fn(
      (selected: SidebarConversation[], _f: BulkFormat, batchProgress: (c: number, t: number, title: string) => void) => {
        batchProgress(0, selected.length, selected[0].title);
        return new Promise<BulkExportSummary>(() => {}); // batch stays in flight
      },
    );
    const d: BulkPanelDeps = {
      listConversations: () => CONVS,
      loadMore: (cb) => {
        onProgress = cb;
        return new Promise<SidebarConversation[]>((r) => (resolveLoad = r));
      },
      run,
    };
    openBulkPanel(doc, d);
    const panel = panelOf(doc);

    check(checkboxes(panel)[1]); // select Alpha
    const exportBtn = buttonByText(panel, 'Export 1 selected');
    buttonByText(panel, 'Load more').click(); // loadMore now pending
    await flush();
    exportBtn.click(); // batch takes over the modal while loadMore is still in flight
    await flush();
    const batchStatus = panel.textContent;

    onProgress?.(340); // a late load-more tick must not clobber the batch's own progress line
    expect(panel.textContent).toBe(batchStatus);
    expect(panel.textContent).not.toContain(bulkLoadMoreProgressMessage(340));

    resolveLoad(CONVS); // and the eventual settle must also stay inert
    await flush();
    expect(panel.textContent).toBe(batchStatus);
  });

  it('closes on Cancel', () => {
    const doc = freshDoc();
    openBulkPanel(doc, deps({ total: 0, succeeded: 0, failed: [], warnings: [] }));
    buttonByText(panelOf(doc), 'Cancel').click();
    expect(doc.getElementById(BULK_PANEL_ID)).toBeNull();
  });

  it('closes on a backdrop click but not on a click inside the dialog', () => {
    const doc = freshDoc();
    openBulkPanel(doc, deps({ total: 0, succeeded: 0, failed: [], warnings: [] }));
    const panel = panelOf(doc);
    const view = doc.defaultView as unknown as { Event: typeof Event };
    // Click on a node inside the dialog bubbles to the backdrop but must not dismiss it.
    panel.querySelector('h2, h1, div')!.dispatchEvent(new view.Event('click', { bubbles: true }));
    checkboxes(panel)[0].dispatchEvent(new view.Event('click', { bubbles: true }));
    expect(doc.getElementById(BULK_PANEL_ID)).not.toBeNull();
    clickBackdrop(panel);
    expect(doc.getElementById(BULK_PANEL_ID)).toBeNull();
  });

  it('closes on Escape via a document-level listener (focus need not be inside the panel)', () => {
    const doc = freshDoc();
    openBulkPanel(doc, deps({ total: 0, succeeded: 0, failed: [], warnings: [] }));
    expect(doc.getElementById(BULK_PANEL_ID)).not.toBeNull();
    pressEscape(doc);
    expect(doc.getElementById(BULK_PANEL_ID)).toBeNull();
  });

  it('cannot be dismissed mid-batch — the running batch would keep navigating the tab unseen', async () => {
    const doc = freshDoc();
    const d = pendingDeps();
    openBulkPanel(doc, d);
    const panel = panelOf(doc);
    check(checkboxes(panel)[1]);
    buttonByText(panel, 'Export 1 selected').click();
    await flush();

    // Batch in flight (run has not resolved): backdrop click and Escape are inert.
    clickBackdrop(panel);
    expect(doc.getElementById(BULK_PANEL_ID)).not.toBeNull();
    pressEscape(doc);
    expect(doc.getElementById(BULK_PANEL_ID)).not.toBeNull();

    // Once the batch settles, the repurposed Close works again.
    d.resolve({ total: 1, succeeded: 1, failed: [], warnings: [] });
    await flush();
    buttonByText(panel, 'Close').click();
    expect(doc.getElementById(BULK_PANEL_ID)).toBeNull();
  });
});
