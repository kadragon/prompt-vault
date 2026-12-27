import { afterEach, describe, it, expect, vi } from 'vitest';
import { Window } from 'happy-dom';
import type { Conversation } from '../../src/core/conversation';
import { ExtractionError } from '../../src/core/errors';
import { conversation as makeConversation } from '../fixtures/conversation';
import {
  CONTAINER_ID,
  createButtons,
  createProjectTrigger,
  createRecentsTrigger,
  removeButtons,
  setToolbarSettings,
  syncButtons,
} from '../../src/content/mount';
import { BULK_PANEL_ID } from '../../src/content/bulk-panel';
import { SHARE_PANEL_ID } from '../../src/content/share-panel';
import { DEFAULT_SETTINGS } from '../../src/settings/store';
import {
  BULK_UNSUPPORTED_MESSAGE,
  DOWNLOAD_PDF_ARIA_LABEL,
  DOWNLOAD_SHARE_ARIA_LABEL,
  EXPORT_EMPTY_MESSAGE,
  EXPORT_NO_ADAPTER_MESSAGE,
  pdfMissingGlyphsMessage,
} from '../../src/strings';
import { chatgptAdapter } from '../../src/adapters/chatgpt';
import { claudeAdapter } from '../../src/adapters/claude';
import { downloadTextFile, saveConversation } from '../../src/content/save-conversation';

// The headless saver is the one seam between the toolbar and a real download. Mocked for the
// whole file so the single-export tests below can drive `runExport` to a SUCCESSFUL finish
// without pdfmake or an object URL; every other test in this file stops before reaching it.
// `downloadTextFile` is the same seam for the copy for sharing, which skips the saver.
vi.mock('../../src/content/save-conversation', () => ({ saveConversation: vi.fn(), downloadTextFile: vi.fn() }));

// setToolbarSettings mutates module state; reset to the all-on default after every test so
// the filtering cases below never leak into the syncButtons tests that assume a full toolbar.
afterEach(() => {
  setToolbarSettings(DEFAULT_SETTINGS);
  vi.unstubAllGlobals();
  vi.restoreAllMocks(); // spies only — the module-mock `vi.fn()` below keeps its calls and queued results
  vi.mocked(saveConversation).mockReset();
  vi.mocked(downloadTextFile).mockReset();
});

// `alert` is stubbed on `globalThis` because that is what the bare call resolves against, not the
// per-test happy-dom window.
function stubAlert(): ReturnType<typeof vi.fn> {
  const alerts = vi.fn();
  vi.stubGlobal('alert', alerts);
  return alerts;
}

const CONV_URL = 'https://chatgpt.com/c/abc-123';
const NON_CONV_URL = 'https://chatgpt.com/';
const PROJECT_URL = 'https://chatgpt.com/g/g-p-abc123/project';
// A test-only handle on ChatGPT's header action bar. The live bar has no id; the adapter
// matches it structurally (`src/adapters/chatgpt/selectors.ts`), so the id only lets the
// assertions below find it.
const HEADER_ID = 'test-header-actions';

// ChatGPT's app-shell header around a given action-bar body, as measured live (2026-09-29).
function chatgptHeader(bar: string): string {
  return (
    '<header><div data-testid="app-shell-header-context-menu-surface">' +
    `<div id="${HEADER_ID}" class="flex items-center gap-toolbar-action">${bar}</div>` +
    '</div></header>'
  );
}

// The native Share button (no testid; localized label) and the options-menu button.
const CHATGPT_SHARE = '<button id="share" aria-label="공유"></button>';
const CHATGPT_OPTIONS = '<button aria-haspopup="menu" aria-label="더보기"></button>';

// A Project home page whose conversation-list <section> is the trigger's native mount.
function docWithProjectSection(): Document {
  const window = new Window();
  window.document.write(
    '<body><main><section><ol><li>' +
      '<a href="/g/g-p-abc123-demo/c/conv-1" data-discover="true">' +
      '<div class="text-sm font-medium">A project chat</div></a>' +
      '</li></ol></section></main></body>',
  );
  return window.document as unknown as Document;
}

function docWithHeader(): Document {
  const window = new Window();
  window.document.write(
    `<body>${chatgptHeader(CHATGPT_SHARE + CHATGPT_OPTIONS)}</body>`,
  );
  return window.document as unknown as Document;
}

function bareDoc(): Document {
  const window = new Window();
  window.document.write('<body></body>');
  return window.document as unknown as Document;
}

// The expanded deep-research report frame, as observed live (2026-08-26).
const EXPANDED_REPORT_SRC =
  'https://connector-openai-deep-research.web-sandbox.oaiusercontent.com/?app=chatgpt';

const CLAUDE_CONV_URL = 'https://claude.ai/chat/abc-123';
const CLAUDE_PROJECT_URL = 'https://claude.ai/project/abc-123';
const CLAUDE_RECENTS_URL = 'https://claude.ai/recents';
const CLAUDE_ACTIONS_ID = 'wiggle-controls-actions';

// Claude's header action bar, whose only child is its native Share button.
function docWithClaudeHeader(): Document {
  const window = new Window();
  window.document.write(
    `<body><header><div data-testid="${CLAUDE_ACTIONS_ID}">` +
      `<button data-testid="${CLAUDE_ACTIONS_ID}-share"></button>` +
      '</div></header></body>',
  );
  return window.document as unknown as Document;
}

function docWithClaudeProjectTable(): Document {
  const window = new Window();
  window.document.write(
    '<body><main><table data-cds="Table"><tbody><tr class="group/cdsrow"><td>' +
      '<a href="/chat/project-chat" aria-label="Project chat">Project chat</a>' +
      '</td></tr></tbody></table></main></body>',
  );
  return window.document as unknown as Document;
}

// Claude's `/recents` history page as measured (docs/live-dom-verification.md → Claude →
// 2026-08-11): `main` carries `[data-testid="page-header"]`, and the table of chat links sits in
// a plain `div` whose only child it is — that `div` is the trigger's native mount.
const CLAUDE_RECENTS_BODY =
  '<body><main><div data-testid="page-header">Recents</div>' +
  '<div><table data-cds="Table"><tbody>' +
  '<tr class="group/cdsrow"><td><a href="/chat/recent-1" aria-label="First recent">First recent</a></td></tr>' +
  '<tr class="group/cdsrow"><td><a href="/chat/recent-2" aria-label="Second recent">Second recent</a></td></tr>' +
  '</tbody></table></div></main></body>';

function docWithClaudeRecentsTable(): Document {
  const window = new Window({ url: CLAUDE_RECENTS_URL });
  window.document.write(CLAUDE_RECENTS_BODY);
  return window.document as unknown as Document;
}

// One app shell that satisfies all three Claude tracks at once — the header action bar plus the
// measured list table — so a route change can be driven over a single document, as the SPA does.
function docWithClaudeAppShell(): Document {
  const window = new Window({ url: CLAUDE_RECENTS_URL });
  window.document.write(
    `<body><header><div data-testid="${CLAUDE_ACTIONS_ID}">` +
      `<button data-testid="${CLAUDE_ACTIONS_ID}-share"></button></div></header>` +
      '<main><div data-testid="page-header">Recents</div>' +
      '<div><table data-cds="Table"><tbody><tr class="group/cdsrow"><td>' +
      '<a href="/chat/recent-1" aria-label="First recent">First recent</a>' +
      '</td></tr></tbody></table></div></main></body>',
  );
  return window.document as unknown as Document;
}

// Stamped on the container by every track, so a sync can tell its own mount from one left behind
// by the page the SPA just navigated away from.
const TRACK_ATTR = 'data-prompt-vault-track';

describe('syncButtons', () => {
  it('turns pointer events back on for the toolbar inside a header that switches them off', () => {
    // ChatGPT's app-shell header is `pointer-events: none` (measured live 2026-10-27); the
    // property inherits, so without an override every injected button lets clicks fall through.
    const doc = docWithHeader();
    doc.querySelector('header')!.style.pointerEvents = 'none';
    syncButtons(doc, CONV_URL);

    // happy-dom does not compute `pointer-events`, so resolve its inheritance by hand: the
    // nearest element (self first) with an inline value decides.
    const effectivePointerEvents = (el: Element | null): string => {
      for (; el; el = el.parentElement) {
        const value = (el as HTMLElement).style.pointerEvents;
        if (value) return value;
      }
      return 'auto';
    };
    const buttons = Array.from(doc.getElementById(CONTAINER_ID)?.querySelectorAll('button') ?? []);
    expect(buttons.length).toBeGreaterThan(0);
    for (const button of buttons) expect(effectivePointerEvents(button)).toBe('auto');
  });

  it('injects the buttons inside the header bar on a conversation page', () => {
    const doc = docWithHeader();
    syncButtons(doc, CONV_URL);

    const container = doc.getElementById(CONTAINER_ID);
    expect(container).not.toBeNull();
    expect(container?.parentElement?.id).toBe(HEADER_ID);
    expect(container?.querySelectorAll('button').length).toBe(6);
    // Native buttons wear the ChatGPT adapter's icon-button class so they blend with
    // the header's native square icon controls.
    expect(container?.querySelector('button')?.className).toContain('rounded-lg');
  });

  it('renders the bulk icon once the provider implements its measured bulk track', () => {
    const doc = docWithClaudeHeader();
    syncButtons(doc, CLAUDE_CONV_URL);

    const container = doc.getElementById(CONTAINER_ID);
    expect(container).not.toBeNull();
    expect(container?.parentElement?.getAttribute('data-testid')).toBe(CLAUDE_ACTIONS_ID);
    // Four format downloads, the share copy, and the Claude sidebar bulk action.
    expect(container?.querySelectorAll('button').length).toBe(6);
    const labels = Array.from(container?.querySelectorAll('button') ?? []).map((b) =>
      b.getAttribute('aria-label'),
    );
    expect(labels).toContain('Export multiple conversations');
  });

  it('still renders the bulk icon on a provider whose adapter implements the bulk track', () => {
    const doc = docWithHeader();
    syncButtons(doc, CONV_URL);

    const labels = Array.from(doc.getElementById(CONTAINER_ID)?.querySelectorAll('button') ?? []).map(
      (b) => b.getAttribute('aria-label'),
    );
    expect(labels).toContain('Export multiple conversations');
  });

  it('places the buttons immediately to the left of the native Share button, leaving it in place', () => {
    const doc = docWithHeader();
    syncButtons(doc, CONV_URL);

    const share = doc.getElementById('share');
    const container = doc.getElementById(CONTAINER_ID);
    // Share is untouched (not replaced or hidden), and our container sits right before it.
    expect(share).not.toBeNull();
    expect(container?.nextElementSibling).toBe(share);
  });

  it('mounts at the front of the bar when the Share anchor is absent', () => {
    const window = new Window();
    window.document.write(`<body>${chatgptHeader(CHATGPT_OPTIONS)}</body>`);
    const doc = window.document as unknown as Document;
    syncButtons(doc, CONV_URL);

    const container = doc.getElementById(CONTAINER_ID);
    expect(container?.parentElement?.id).toBe(HEADER_ID);
    expect(container?.previousElementSibling).toBeNull(); // first child of the bar
  });

  it('repositions to the left of Share when the anchor renders after the first mount', () => {
    // Staged SPA render: the header bar exists but Share has not rendered yet.
    const window = new Window();
    window.document.write(`<body>${chatgptHeader('')}</body>`);
    const doc = window.document as unknown as Document;
    syncButtons(doc, CONV_URL); // mounts at the front (no anchor yet)

    // Share renders late, inserted before our already-mounted container.
    const header = doc.getElementById(HEADER_ID)!;
    const share = doc.createElement('button');
    share.setAttribute('aria-label', '공유');
    header.prepend(share);
    expect(doc.getElementById(CONTAINER_ID)?.previousElementSibling).toBe(share); // now wrongly right of Share

    syncButtons(doc, CONV_URL); // re-assert: must move left of Share
    expect(doc.getElementById(CONTAINER_ID)?.nextElementSibling).toBe(share);
    expect(doc.querySelectorAll(`#${CONTAINER_ID}`).length).toBe(1); // moved, not duplicated
  });

  it('is idempotent — repeated calls do not duplicate the buttons', () => {
    const doc = docWithHeader();
    syncButtons(doc, CONV_URL);
    syncButtons(doc, CONV_URL);
    syncButtons(doc, CONV_URL);

    const header = doc.getElementById(HEADER_ID);
    // 4 per-format buttons + the share and bulk buttons + the fixture's Share and options buttons.
    expect(header?.querySelectorAll('button').length).toBe(8);
    expect(doc.querySelectorAll(`#${CONTAINER_ID}`).length).toBe(1);
  });

  it('re-injects after an SPA header re-render drops the node', () => {
    const doc = docWithHeader();
    syncButtons(doc, CONV_URL);

    // Simulate React re-rendering the header and wiping our injected node.
    const header = doc.getElementById(HEADER_ID);
    if (header) header.innerHTML = '';
    expect(doc.getElementById(CONTAINER_ID)).toBeNull();

    syncButtons(doc, CONV_URL);
    expect(doc.getElementById(CONTAINER_ID)?.parentElement?.id).toBe(HEADER_ID);
  });

  it('removes the buttons when navigating to a non-conversation page', () => {
    const doc = docWithHeader();
    syncButtons(doc, CONV_URL);
    expect(doc.getElementById(CONTAINER_ID)).not.toBeNull();

    syncButtons(doc, NON_CONV_URL);
    expect(doc.getElementById(CONTAINER_ID)).toBeNull();
  });

  it('does not inject an overlay while the header may still be rendering (fallback disallowed)', () => {
    const doc = bareDoc();
    syncButtons(doc, CONV_URL, { allowOverlayFallback: false });
    expect(doc.getElementById(CONTAINER_ID)).toBeNull();
  });

  it('falls back to a non-overlapping bottom-right overlay when the header is truly absent', () => {
    const doc = bareDoc();
    syncButtons(doc, CONV_URL, { allowOverlayFallback: true });

    const container = doc.getElementById(CONTAINER_ID);
    expect(container?.parentElement?.tagName).toBe('BODY');
    expect(container?.style.position).toBe('fixed');
    // Anchored to the bottom, never the top, so it cannot cover the Share button.
    expect(container?.style.bottom).toBe('12px');
    expect(container?.style.top).toBe('');
  });

  it('stands down instead of overlaying ChatGPT\'s expanded deep-research report', () => {
    // The expanded report is a cross-origin sandbox iframe covering the page; it carries its
    // own export control and takes the conversation header with it.
    const doc = bareDoc();
    const frame = doc.createElement('iframe');
    frame.setAttribute('src', EXPANDED_REPORT_SRC);
    doc.body.appendChild(frame);

    syncButtons(doc, CONV_URL, { allowOverlayFallback: true });
    expect(doc.getElementById(CONTAINER_ID)).toBeNull();
  });

  it('removes an already-mounted overlay when the expanded report opens over it', () => {
    const doc = bareDoc();
    syncButtons(doc, CONV_URL, { allowOverlayFallback: true });
    expect(doc.getElementById(CONTAINER_ID)).not.toBeNull();

    const frame = doc.createElement('iframe');
    frame.setAttribute('src', EXPANDED_REPORT_SRC);
    doc.body.appendChild(frame);
    syncButtons(doc, CONV_URL, { allowOverlayFallback: true });

    expect(doc.getElementById(CONTAINER_ID)).toBeNull();
  });

  it('still mounts natively when the header is present alongside a sandbox frame', () => {
    // Guard against over-suppression: an inline (non-expanded) sandbox embed leaves the
    // header in place, and the toolbar must keep mounting there.
    const doc = docWithHeader();
    const frame = doc.createElement('iframe');
    frame.setAttribute('src', EXPANDED_REPORT_SRC);
    doc.body.appendChild(frame);

    syncButtons(doc, CONV_URL, { allowOverlayFallback: true });
    expect(doc.getElementById(CONTAINER_ID)?.parentElement?.id).toBe(HEADER_ID);
  });

  it('keeps the overlay when the sandbox frame is an inline embed inside a message turn', () => {
    // Same connector, rendered inline in a turn rather than as the page-covering report. The
    // header may still be missing for unrelated reasons, and the fallback is then the only
    // toolbar the user has — suppressing it here would remove the UI outright.
    const doc = bareDoc();
    const turn = doc.createElement('div');
    turn.setAttribute('data-turn-key', 't1');
    const frame = doc.createElement('iframe');
    frame.setAttribute('src', EXPANDED_REPORT_SRC);
    turn.appendChild(frame);
    doc.body.appendChild(turn);

    syncButtons(doc, CONV_URL, { allowOverlayFallback: true });
    expect(doc.getElementById(CONTAINER_ID)).not.toBeNull();
  });

  it('keeps the overlay for a non-report sandbox embed on the same host', () => {
    // `web-sandbox.oaiusercontent.com` serves connector/app embeds generally; only the
    // deep-research connector is the expanded report.
    const doc = bareDoc();
    const frame = doc.createElement('iframe');
    frame.setAttribute('src', 'https://connector-openai-other-app.web-sandbox.oaiusercontent.com/?app=chatgpt');
    doc.body.appendChild(frame);

    syncButtons(doc, CONV_URL, { allowOverlayFallback: true });
    expect(doc.getElementById(CONTAINER_ID)).not.toBeNull();
  });

  it('upgrades an already-mounted overlay to the native header once it renders', () => {
    // Header absent → overlay fallback mounts in the body.
    const doc = bareDoc();
    syncButtons(doc, CONV_URL, { allowOverlayFallback: true });
    expect(doc.getElementById(CONTAINER_ID)?.parentElement?.tagName).toBe('BODY');

    // Header renders late; next sync should swap the overlay for the native placement.
    const header = doc.createElement('div');
    header.innerHTML = chatgptHeader('');
    doc.body.appendChild(header);
    syncButtons(doc, CONV_URL, { allowOverlayFallback: true });

    const container = doc.getElementById(CONTAINER_ID);
    expect(container?.parentElement?.id).toBe(HEADER_ID);
    expect(container?.style.position).toBe(''); // native container is not a fixed overlay
    expect(doc.querySelectorAll(`#${CONTAINER_ID}`).length).toBe(1); // overlay removed, not duplicated
  });
});

describe('syncButtons on a Project home page', () => {
  it('mounts the "Download all" trigger into the project conversation-list section', () => {
    const doc = docWithProjectSection();
    syncButtons(doc, PROJECT_URL);

    const container = doc.getElementById(CONTAINER_ID);
    expect(container).not.toBeNull();
    expect(container?.parentElement?.tagName).toBe('SECTION');
    // Prepended above the list.
    expect(container?.previousElementSibling).toBeNull();
    const button = container?.querySelector('button');
    expect(button?.getAttribute('aria-label')).toBe('Download all conversations in this project');
    expect(button?.textContent).toContain('Download all');
    // Wears ChatGPT's own secondary-button classes so it blends with native controls.
    expect(button?.className).toContain('btn-secondary');
  });

  // Gemini calls its project analogue a notebook, so "this project" would misname it.
  it('names a Gemini notebook as a notebook, natively and in the overlay fallback', () => {
    const NOTEBOOK_URL = 'https://gemini.google.com/notebook/0123abcd-0123-4567-89ab-0123456789ab';
    const label = (doc: Document) =>
      doc.getElementById(CONTAINER_ID)?.querySelector('button')?.getAttribute('aria-label');

    const overlayDoc = bareDoc();
    syncButtons(overlayDoc, NOTEBOOK_URL, { allowOverlayFallback: true });
    expect(label(overlayDoc)).toBe('Download all chats in this notebook');

    const window = new Window();
    window.document.write('<body><project-chat-history></project-chat-history></body>');
    const nativeDoc = window.document as unknown as Document;
    syncButtons(nativeDoc, NOTEBOOK_URL);
    expect(nativeDoc.getElementById(CONTAINER_ID)?.parentElement?.tagName).toBe('PROJECT-CHAT-HISTORY');
    expect(label(nativeDoc)).toBe('Download all chats in this notebook');
  });

  it('does not mount the per-conversation format toolbar on a project page', () => {
    const doc = docWithProjectSection();
    syncButtons(doc, PROJECT_URL);
    // A single trigger button, not the 4 format buttons + bulk icon.
    expect(doc.querySelectorAll(`#${CONTAINER_ID} button`).length).toBe(1);
  });

  it('moves the same trigger back to the front when the project list re-renders around it', () => {
    const doc = docWithProjectSection();
    syncButtons(doc, PROJECT_URL);
    const section = doc.querySelector('section')!;
    const trigger = doc.getElementById(CONTAINER_ID);
    section.prepend(doc.createElement('h2'));

    syncButtons(doc, PROJECT_URL);
    syncButtons(doc, PROJECT_URL);
    expect(section.firstElementChild).toBe(trigger);
    expect(doc.querySelectorAll(`#${CONTAINER_ID}`).length).toBe(1);
  });

  it('does not mount the trigger when the bulk-export setting is disabled', () => {
    setToolbarSettings({ formats: { md: true, pdf: true, json: true, html: true }, bulk: false, share: true });
    const doc = docWithProjectSection();
    syncButtons(doc, PROJECT_URL);
    expect(doc.getElementById(CONTAINER_ID)).toBeNull();
  });

  it('removes an existing trigger when the bulk setting is turned off', () => {
    const doc = docWithProjectSection();
    syncButtons(doc, PROJECT_URL);
    expect(doc.getElementById(CONTAINER_ID)).not.toBeNull();

    setToolbarSettings({ formats: { md: true, pdf: true, json: true, html: true }, bulk: false, share: true });
    syncButtons(doc, PROJECT_URL);
    expect(doc.getElementById(CONTAINER_ID)).toBeNull();
  });

  it('removes the trigger when navigating away to a non-project page', () => {
    const doc = docWithProjectSection();
    syncButtons(doc, PROJECT_URL);
    expect(doc.getElementById(CONTAINER_ID)).not.toBeNull();

    syncButtons(doc, NON_CONV_URL);
    expect(doc.getElementById(CONTAINER_ID)).toBeNull();
  });

  it('does not inject an overlay while the section may still be rendering (fallback disallowed)', () => {
    const doc = bareDoc();
    syncButtons(doc, PROJECT_URL, { allowOverlayFallback: false });
    expect(doc.getElementById(CONTAINER_ID)).toBeNull();
  });

  it('falls back to a bottom-right overlay when the project section is truly absent', () => {
    const doc = bareDoc();
    syncButtons(doc, PROJECT_URL, { allowOverlayFallback: true });

    const container = doc.getElementById(CONTAINER_ID);
    expect(container?.parentElement?.tagName).toBe('BODY');
    expect(container?.style.position).toBe('fixed');
    expect(container?.style.bottom).toBe('12px');
  });

  it('upgrades an already-mounted overlay to the native section once it renders', () => {
    const doc = bareDoc();
    syncButtons(doc, PROJECT_URL, { allowOverlayFallback: true });
    expect(doc.getElementById(CONTAINER_ID)?.parentElement?.tagName).toBe('BODY');

    // The project list section renders late; next sync swaps the overlay for the native mount.
    const section = doc.createElement('section');
    const anchor = doc.createElement('a');
    anchor.setAttribute('href', '/g/g-p-abc123-demo/c/conv-1');
    section.appendChild(anchor);
    doc.querySelector('body')?.appendChild(section);
    syncButtons(doc, PROJECT_URL, { allowOverlayFallback: true });

    const container = doc.getElementById(CONTAINER_ID);
    expect(container?.parentElement?.tagName).toBe('SECTION');
    expect(container?.style.position).toBe('');
    expect(doc.querySelectorAll(`#${CONTAINER_ID}`).length).toBe(1);
  });
});

describe('syncButtons on a Claude Project home page', () => {
  it('mounts the existing project bulk trigger on the measured table parent', () => {
    const doc = docWithClaudeProjectTable();
    syncButtons(doc, CLAUDE_PROJECT_URL);

    const container = doc.getElementById(CONTAINER_ID);
    expect(container?.parentElement?.tagName).toBe('MAIN');
    expect(container?.querySelectorAll('button').length).toBe(1);
    expect(container?.querySelector('button')?.getAttribute('aria-label')).toBe(
      'Download all conversations in this project',
    );
  });

  it('recognizes the alternate measured cowork project route', () => {
    const doc = docWithClaudeProjectTable();
    syncButtons(doc, 'https://claude.ai/cowork/project/abc-123');
    expect(doc.getElementById(CONTAINER_ID)).not.toBeNull();
  });
});

describe('syncButtons on Claude’s /recents history page', () => {
  it('mounts the recents bulk trigger on the measured table parent', () => {
    const doc = docWithClaudeRecentsTable();
    syncButtons(doc, CLAUDE_RECENTS_URL);

    const container = doc.getElementById(CONTAINER_ID);
    // The measured mount is the table's own `div` wrapper, not `main` — which also holds the
    // page header, so mounting there would put the trigger above a heading instead of the list.
    expect(container?.parentElement?.tagName).toBe('DIV');
    expect(container?.nextElementSibling?.tagName).toBe('TABLE');
    expect(container?.querySelectorAll('button').length).toBe(1);
    // The whole point of the separate track: on `/recents` the trigger covers the entire
    // history, so announcing it as "this project" would be wrong.
    expect(container?.querySelector('button')?.getAttribute('aria-label')).toBe(
      'Download all recent conversations',
    );
  });

  it('accepts the trailing-slash form of the route', () => {
    const doc = docWithClaudeRecentsTable();
    syncButtons(doc, 'https://claude.ai/recents/');
    expect(doc.getElementById(CONTAINER_ID)).not.toBeNull();
  });

  it('falls back to a bottom-right overlay when the list has not rendered', () => {
    const window = new Window({ url: CLAUDE_RECENTS_URL });
    window.document.write('<body><main>still hydrating</main></body>');
    const doc = window.document as unknown as Document;

    syncButtons(doc, CLAUDE_RECENTS_URL, { allowOverlayFallback: true });
    const container = doc.getElementById(CONTAINER_ID);
    expect(container?.parentElement?.tagName).toBe('BODY');
    expect(container?.style.position).toBe('fixed');
    expect(container?.querySelector('button')?.getAttribute('aria-label')).toBe(
      'Download all recent conversations',
    );
  });

  it('honours the bulk toolbar setting, as the project trigger does', () => {
    const doc = docWithClaudeRecentsTable();
    setToolbarSettings({ ...DEFAULT_SETTINGS, bulk: false });
    syncButtons(doc, CLAUDE_RECENTS_URL);
    expect(doc.getElementById(CONTAINER_ID)).toBeNull();
  });

  it('opens the bulk panel over the /recents list, not the sidebar’s slice', () => {
    // Pins the click wiring end to end: the trigger must reach `recentsTrack`, which
    // enumerates through the adapter's recents members. `location` is what that lookup reads.
    const doc = docWithClaudeRecentsTable();
    vi.stubGlobal('location', { href: CLAUDE_RECENTS_URL, origin: 'https://claude.ai', pathname: '/recents' });
    syncButtons(doc, CLAUDE_RECENTS_URL);
    doc.getElementById(CONTAINER_ID)?.querySelector('button')?.click();

    const panel = doc.getElementById(BULK_PANEL_ID);
    expect(panel).not.toBeNull();
    expect(panel?.textContent).toContain('First recent');
    expect(panel?.textContent).toContain('Second recent');
  });

  it('mounts one container carrying the right track’s name across an SPA route change', () => {
    // The three tracks share `CONTAINER_ID`, so a route change is structural rather than
    // cosmetic. Driven exactly as the bootstrap does it (src/content/bootstrap.ts: on an href
    // change, drop the previous page's container, then sync), because that removal is what
    // keeps a stale track's trigger from being re-positioned into the new page's mount.
    const doc = docWithClaudeAppShell();

    const step = (href: string): Element | null => {
      removeButtons(doc);
      syncButtons(doc, href);
      expect(doc.querySelectorAll(`#${CONTAINER_ID}`).length).toBe(1);
      return doc.getElementById(CONTAINER_ID);
    };

    // A conversation page gets the per-format toolbar in the header, not a list trigger.
    const conversation = step(CLAUDE_CONV_URL);
    expect(conversation?.parentElement?.getAttribute('data-testid')).toBe(CLAUDE_ACTIONS_ID);
    expect(conversation?.querySelectorAll('button').length).toBe(6);

    const recents = step(CLAUDE_RECENTS_URL);
    expect(recents?.parentElement?.tagName).toBe('DIV');
    expect(recents?.querySelector('button')?.getAttribute('aria-label')).toBe('Download all recent conversations');

    const project = step(CLAUDE_PROJECT_URL);
    expect(project?.parentElement?.tagName).toBe('DIV');
    expect(project?.querySelector('button')?.getAttribute('aria-label')).toBe(
      'Download all conversations in this project',
    );
  });

  it('drops a stale track’s container itself, with syncButtons as the only call', () => {
    // The invariant the test above cannot state: the three tracks share `CONTAINER_ID`, and
    // `syncButtons` — not the bootstrap's `removeButtons` ordering — is what keeps the previous
    // page's trigger from being re-positioned into the new page's mount. So this drives the hops
    // through `syncButtons` ALONE, exactly as the navigation poll would with that line deleted.
    const doc = docWithClaudeAppShell();

    const step = (href: string): Element | null => {
      syncButtons(doc, href);
      expect(doc.querySelectorAll(`#${CONTAINER_ID}`).length).toBe(1);
      return doc.getElementById(CONTAINER_ID);
    };

    const conversation = step(CLAUDE_CONV_URL);
    expect(conversation?.getAttribute(TRACK_ATTR)).toBe('conversation');
    expect(conversation?.parentElement?.getAttribute('data-testid')).toBe(CLAUDE_ACTIONS_ID);
    expect(conversation?.querySelectorAll('button').length).toBe(6);

    const recents = step(CLAUDE_RECENTS_URL);
    expect(recents?.getAttribute(TRACK_ATTR)).toBe('recents');
    // Mounted into the table's wrapper `div`, and as a fresh single-button trigger — not the
    // conversation toolbar carried over from the previous route.
    expect(recents?.parentElement?.tagName).toBe('DIV');
    expect(recents?.nextElementSibling?.tagName).toBe('TABLE');
    expect(recents?.querySelectorAll('button').length).toBe(1);
    expect(recents?.querySelector('button')?.getAttribute('aria-label')).toBe('Download all recent conversations');

    const project = step(CLAUDE_PROJECT_URL);
    expect(project?.getAttribute(TRACK_ATTR)).toBe('project');
    expect(project?.parentElement?.tagName).toBe('DIV');
    expect(project?.querySelectorAll('button').length).toBe(1);
    expect(project?.querySelector('button')?.getAttribute('aria-label')).toBe(
      'Download all conversations in this project',
    );
  });

  it('re-mounts a legacy container without a track stamp for the current track', () => {
    const doc = docWithClaudeRecentsTable();
    syncButtons(doc, CLAUDE_RECENTS_URL);

    const legacy = doc.getElementById(CONTAINER_ID)!;
    legacy.removeAttribute(TRACK_ATTR);
    expect(legacy.getAttribute(TRACK_ATTR)).toBeNull();

    syncButtons(doc, CLAUDE_RECENTS_URL);

    const current = doc.getElementById(CONTAINER_ID);
    expect(current).not.toBe(legacy);
    expect(current?.getAttribute(TRACK_ATTR)).toBe('recents');
    expect(current?.querySelector('button')?.getAttribute('aria-label')).toBe(
      'Download all recent conversations',
    );
  });
});

// Every bulk trigger is fail-loud (AGENTS.md #4): a click that cannot be serviced must say so
// visibly and open nothing, rather than showing an empty panel. The shared opener
// is module-private, so each case is driven the way a user reaches them — mount the
// trigger through `syncButtons`, then click its button.
describe('bulk-export triggers when the click cannot be serviced', () => {
  const NO_ADAPTER_LOCATION = { href: 'https://example.com/', origin: 'https://example.com', pathname: '/' };

  /**
   * Temporarily remove one of an adapter's paired bulk members and return the restore. Deleting
   * the member (rather than loosening the content layer's gate) is what makes the *unsupported*
   * branch reachable at all: every track renders its trigger only when the pair is present, so
   * the pair can only go missing between mount and click.
   */
  function suppressMember(adapter: object, key: string): () => void {
    const bag = adapter as Record<string, unknown>;
    const original = bag[key];
    delete bag[key];
    return () => {
      bag[key] = original;
    };
  }

  it('reports no adapter when the conversation toolbar’s bulk icon is clicked off a known page', () => {
    const doc = docWithClaudeHeader();
    syncButtons(doc, CLAUDE_CONV_URL);
    const alerts = stubAlert();
    vi.stubGlobal('location', NO_ADAPTER_LOCATION);

    doc.getElementById(CONTAINER_ID)?.querySelectorAll('button')[5]?.click();

    expect(alerts).toHaveBeenCalledWith(EXPORT_NO_ADAPTER_MESSAGE);
    expect(doc.getElementById(BULK_PANEL_ID)).toBeNull();
  });

  it('reports an unsupported bulk track when the sidebar members go missing after mount', () => {
    const doc = docWithClaudeHeader();
    syncButtons(doc, CLAUDE_CONV_URL); // mounted with both members present, so the icon renders
    const alerts = stubAlert();
    vi.stubGlobal('location', { href: CLAUDE_CONV_URL, origin: 'https://claude.ai', pathname: '/chat/abc-123' });

    const restore = suppressMember(claudeAdapter, 'listConversations');
    try {
      doc.getElementById(CONTAINER_ID)?.querySelectorAll('button')[5]?.click();
    } finally {
      restore();
    }

    expect(alerts).toHaveBeenCalledWith(BULK_UNSUPPORTED_MESSAGE);
    expect(doc.getElementById(BULK_PANEL_ID)).toBeNull();
  });

  it('reports no adapter when the project trigger is clicked off a known project page', () => {
    const doc = docWithProjectSection();
    syncButtons(doc, PROJECT_URL);
    const alerts = stubAlert();
    vi.stubGlobal('location', NO_ADAPTER_LOCATION);

    doc.getElementById(CONTAINER_ID)?.querySelector('button')?.click();

    expect(alerts).toHaveBeenCalledWith(EXPORT_NO_ADAPTER_MESSAGE);
    expect(doc.getElementById(BULK_PANEL_ID)).toBeNull();
  });

  it('reports an unsupported bulk track when the project members go missing after mount', () => {
    const doc = docWithProjectSection();
    syncButtons(doc, PROJECT_URL);
    const alerts = stubAlert();
    vi.stubGlobal('location', { href: PROJECT_URL, origin: 'https://chatgpt.com', pathname: '/g/g-p-abc123/project' });

    const restore = suppressMember(chatgptAdapter, 'openProjectConversation');
    try {
      doc.getElementById(CONTAINER_ID)?.querySelector('button')?.click();
    } finally {
      restore();
    }

    expect(alerts).toHaveBeenCalledWith(BULK_UNSUPPORTED_MESSAGE);
    expect(doc.getElementById(BULK_PANEL_ID)).toBeNull();
  });

  it('reports no adapter when the recents trigger is clicked off a known history page', () => {
    const doc = docWithClaudeRecentsTable();
    syncButtons(doc, CLAUDE_RECENTS_URL);
    const alerts = stubAlert();
    vi.stubGlobal('location', NO_ADAPTER_LOCATION);

    doc.getElementById(CONTAINER_ID)?.querySelector('button')?.click();

    expect(alerts).toHaveBeenCalledWith(EXPORT_NO_ADAPTER_MESSAGE);
    expect(doc.getElementById(BULK_PANEL_ID)).toBeNull();
  });

  it('reports an unsupported bulk track when the recents members go missing after mount', () => {
    const doc = docWithClaudeRecentsTable();
    syncButtons(doc, CLAUDE_RECENTS_URL);
    const alerts = stubAlert();
    vi.stubGlobal('location', { href: CLAUDE_RECENTS_URL, origin: 'https://claude.ai', pathname: '/recents' });

    const restore = suppressMember(claudeAdapter, 'openRecentsConversation');
    try {
      doc.getElementById(CONTAINER_ID)?.querySelector('button')?.click();
    } finally {
      restore();
    }

    expect(alerts).toHaveBeenCalledWith(BULK_UNSUPPORTED_MESSAGE);
    expect(doc.getElementById(BULK_PANEL_ID)).toBeNull();
  });
});

// The three tracks share one opener, so what differs between them is pinned here per track: which
// adapter members the panel drives, where the batch returns to, and what "Load more" is told.
describe('what each bulk track asks of its adapter', () => {
  const CHAT = { id: 'x', title: 'Picked chat', url: 'https://example.test/picked' };
  const tracks = [
    {
      name: 'history',
      adapter: chatgptAdapter,
      page: docWithHeader,
      start: CONV_URL,
      list: 'listConversations',
      open: 'openConversation',
      home: 'openConversation',
      loadMore: 'loadMoreConversations',
      options: ['knownPageSize', 'onIncomplete', 'onPageSize', 'onProgress'],
    },
    {
      name: 'project',
      adapter: chatgptAdapter,
      page: docWithProjectSection,
      start: PROJECT_URL,
      list: 'listProjectConversations',
      open: 'openProjectConversation',
      home: 'openProjectHome',
      loadMore: 'loadMoreProjectConversations',
      options: ['onProgress'],
    },
    {
      name: 'recents',
      adapter: claudeAdapter,
      page: docWithClaudeRecentsTable,
      start: CLAUDE_RECENTS_URL,
      list: 'listRecentsConversations',
      open: 'openRecentsConversation',
      home: 'openRecentsHome',
      loadMore: 'loadMoreRecentsConversations',
      options: ['onIncomplete', 'onProgress'],
    },
  ] as const;

  const buttonNamed = (root: ParentNode, text: string): HTMLButtonElement =>
    Array.from(root.querySelectorAll('button')).find((b) => b.textContent?.startsWith(text))!;

  it.each(tracks)('drives the $name track', async (track) => {
    const members = track.adapter as unknown as Record<string, (...args: unknown[]) => unknown>;
    vi.spyOn(members, track.list).mockReturnValue([CHAT]);
    const loadMore = vi.spyOn(members, track.loadMore).mockResolvedValue([CHAT]);
    let opened!: () => void;
    const open = vi.spyOn(members, track.open).mockReturnValueOnce(new Promise<void>((resolve) => (opened = resolve)));
    const home = track.home === track.open ? open : vi.spyOn(members, track.home);
    let returned!: () => void;
    home.mockReturnValue(new Promise<void>((resolve) => (returned = resolve)));
    let visible = makeConversation({ title: 'Previous chat' });
    vi.spyOn(track.adapter, 'extract').mockImplementation(() => Promise.resolve(visible));
    vi.mocked(saveConversation).mockResolvedValue([]);

    const doc = track.page();
    syncButtons(doc, track.start);
    const { origin, pathname } = new URL(track.start);
    vi.stubGlobal('location', { href: track.start, origin, pathname });
    const trigger = Array.from(doc.getElementById(CONTAINER_ID)!.querySelectorAll('button')).at(-1)!;
    trigger.click();
    const panel = doc.getElementById(BULK_PANEL_ID)!;

    buttonNamed(panel, 'Load more').click();
    await vi.waitFor(() => expect(loadMore).toHaveBeenCalledTimes(1));
    expect(Object.keys(loadMore.mock.calls[0][1] as object).sort()).toEqual(track.options);

    await vi.waitFor(() => expect(panel.querySelectorAll('input[type="checkbox"]').length).toBe(2));
    panel.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')[1].click();
    buttonNamed(panel, 'Export').click();
    await vi.waitFor(() => expect(open).toHaveBeenCalledWith(CHAT.url));

    // Blocked while a batch runs, even with the panel gone (an open one would refuse a second).
    panel.remove();
    trigger.click();
    expect(doc.getElementById(BULK_PANEL_ID)).toBeNull();

    visible = makeConversation({ title: CHAT.title, url: CHAT.url });
    opened();
    try {
      await vi.waitFor(() => expect(home).toHaveBeenLastCalledWith(track.start));
      expect(saveConversation).toHaveBeenCalledTimes(1);
      expect(saveConversation).toHaveBeenCalledWith(visible, 'md', expect.any(Date));

      // A second export must stay blocked until the starting page is back.
      trigger.click();
      expect(doc.getElementById(BULK_PANEL_ID)).toBeNull();
    } finally {
      returned();
    }
    await vi.waitFor(() => {
      trigger.click();
      expect(doc.getElementById(BULK_PANEL_ID)).not.toBeNull();
    });
  });

  it('leaves the bulk icon out for an adapter that cannot open a listed chat', () => {
    const members = chatgptAdapter as unknown as Record<string, unknown>;
    const original = members.openConversation;
    delete members.openConversation;
    try {
      const doc = docWithHeader();
      syncButtons(doc, CONV_URL);
      expect(doc.getElementById(CONTAINER_ID)!.querySelectorAll('button').length).toBe(5);
    } finally {
      members.openConversation = original;
    }
  });
});

describe('createRecentsTrigger', () => {
  it('builds a single labeled button wearing the provider class, with the recents bulk aria-label', () => {
    const container = createRecentsTrigger(bareDoc(), 'native', 'btn btn-secondary h-9 px-3');
    const buttons = container.querySelectorAll('button');
    expect(buttons.length).toBe(1);
    // The accessible name is the only thing that distinguishes this trigger from the project
    // one; the visible label is deliberately shared.
    expect(buttons[0].getAttribute('aria-label')).toBe('Download all recent conversations');
    expect(buttons[0].getAttribute('title')).toBe('Download all recent conversations');
    expect(buttons[0].textContent).toContain('Download all');
    expect(buttons[0].querySelector('svg')).not.toBeNull();
    expect(buttons[0].className).toBe('btn btn-secondary h-9 px-3');
    expect(buttons[0].style.background).toBe('');
  });

  it('is a non-submitting button, safe inside a host <form>', () => {
    expect(createRecentsTrigger(bareDoc(), 'native').querySelector('button')?.type).toBe('button');
    expect(createProjectTrigger(bareDoc(), 'native').querySelector('button')?.type).toBe('button');
  });

  it('positions the overlay variant bottom-right so it never covers page chrome', () => {
    const container = createRecentsTrigger(bareDoc(), 'overlay');
    expect(container.style.position).toBe('fixed');
    expect(container.style.bottom).toBe('12px');
    expect(container.style.top).toBe('');
    expect(container.querySelector('button')?.style.background).toBe('#10a37f');
  });
});

describe('createProjectTrigger', () => {
  it('builds a single labeled button wearing the provider class, with the project bulk aria-label', () => {
    const container = createProjectTrigger(bareDoc(), 'native', 'btn btn-secondary h-9 px-3');
    const buttons = container.querySelectorAll('button');
    expect(buttons.length).toBe(1);
    expect(buttons[0].getAttribute('aria-label')).toBe('Download all conversations in this project');
    expect(buttons[0].getAttribute('title')).toBe('Download all conversations in this project');
    expect(buttons[0].textContent).toContain('Download all');
    expect(buttons[0].querySelector('svg')).not.toBeNull();
    // Native trigger wears the provider-supplied ChatGPT button classes (not a self-styled pill).
    expect(buttons[0].className).toBe('btn btn-secondary h-9 px-3');
    expect(buttons[0].style.background).toBe('');
  });

  it('takes the accessible name a provider gives its own container', () => {
    const button = createProjectTrigger(bareDoc(), 'native', undefined, 'Download all chats in this notebook')
      .querySelector('button');
    expect(button?.getAttribute('aria-label')).toBe('Download all chats in this notebook');
    expect(button?.getAttribute('title')).toBe('Download all chats in this notebook');
  });

  it('positions the overlay variant bottom-right so it never covers page chrome', () => {
    const container = createProjectTrigger(bareDoc(), 'overlay');
    expect(container.style.position).toBe('fixed');
    expect(container.style.bottom).toBe('12px');
    expect(container.style.top).toBe('');
    // Overlay fallback stays self-styled (green pill) so it is legible without host CSS.
    expect(container.querySelector('button')?.style.background).toBe('#10a37f');
  });
});

describe('createButtons', () => {
  it('applies the provider-supplied button class and accessible names to native buttons', () => {
    const container = createButtons(bareDoc(), 'native', 'btn btn-ghost');
    const buttons = container.querySelectorAll('button');

    expect(buttons.length).toBe(6);
    expect(buttons[0].className).toBe('btn btn-ghost');
    expect(buttons[0].getAttribute('aria-label')).toBe('Download conversation as Markdown');
    expect(buttons[1].getAttribute('aria-label')).toBe('Download conversation as PDF');
    expect(buttons[2].getAttribute('aria-label')).toBe('Download conversation as JSON');
    expect(buttons[3].getAttribute('aria-label')).toBe('Download conversation as HTML');
    // The share copy follows the per-format downloads; the bulk action is last.
    expect(buttons[4].getAttribute('aria-label')).toBe('Make a Markdown copy for sharing');
    expect(buttons[5].getAttribute('aria-label')).toBe('Export multiple conversations');
  });

  it('renders icon-only native buttons with a tooltip title and no visible text label', () => {
    const container = createButtons(bareDoc(), 'native', 'icon-btn');
    const buttons = container.querySelectorAll('button');

    for (const button of buttons) {
      expect(button.querySelector('svg')).not.toBeNull();
      expect(button.textContent).toBe('');
    }
    // Title (hover tooltip) carries the meaning the visible label used to.
    expect(buttons[0].getAttribute('title')).toBe('Download conversation as Markdown');
    expect(buttons[1].getAttribute('title')).toBe('Download conversation as PDF');
    expect(buttons[2].getAttribute('title')).toBe('Download conversation as JSON');
    expect(buttons[3].getAttribute('title')).toBe('Download conversation as HTML');
    expect(buttons[4].getAttribute('title')).toBe('Make a Markdown copy for sharing');
    expect(buttons[5].getAttribute('title')).toBe('Export multiple conversations');
  });

  it('draws real icon geometry and makes every button a non-submitting button', () => {
    const buttons = createButtons(bareDoc(), 'native', 'icon-btn').querySelectorAll('button');
    for (const button of buttons) {
      // A host page may wrap the header in a <form>; a default-typed button would submit it.
      expect(button.type).toBe('button');
      // Each icon shape element must carry its geometry, or the button renders as a blank square.
      const shapes = button.querySelectorAll('svg > *');
      expect(shapes.length).toBeGreaterThan(0);
      for (const shape of shapes) expect(shape.attributes.length).toBeGreaterThan(0);
    }
  });

  it('renders only the enabled format buttons plus the bulk button', () => {
    setToolbarSettings({ formats: { md: true, pdf: false, json: false, html: false }, bulk: true, share: true });
    const buttons = createButtons(bareDoc(), 'native', 'icon-btn').querySelectorAll('button');

    // Just the Markdown download + the share copy + the bulk action.
    expect(buttons.length).toBe(3);
    expect(buttons[0].getAttribute('aria-label')).toBe('Download conversation as Markdown');
    expect(buttons[1].getAttribute('aria-label')).toBe('Make a Markdown copy for sharing');
    expect(buttons[2].getAttribute('aria-label')).toBe('Export multiple conversations');
  });

  it('omits the bulk button when the bulk icon is disabled', () => {
    setToolbarSettings({ formats: { md: true, pdf: true, json: true, html: true }, bulk: false, share: true });
    const buttons = createButtons(bareDoc(), 'native', 'icon-btn').querySelectorAll('button');

    // All four format downloads and the share copy, no bulk.
    expect(buttons.length).toBe(5);
    expect(Array.from(buttons).some((b) => b.getAttribute('aria-label') === 'Export multiple conversations')).toBe(
      false,
    );
  });

  // A provider that does not implement the bulk track (Claude today) must not advertise it:
  // the icon would render on every one of its conversation pages and answer a click with
  // "not supported", which is worse than the feature being absent.
  it('omits the bulk button when the page’s adapter does not support bulk', () => {
    setToolbarSettings({ formats: { md: true, pdf: true, json: true, html: true }, bulk: true, share: true });
    const buttons = createButtons(bareDoc(), 'native', 'icon-btn', false).querySelectorAll('button');

    expect(buttons.length).toBe(5);
    expect(Array.from(buttons).some((b) => b.getAttribute('aria-label') === 'Export multiple conversations')).toBe(
      false,
    );
  });

  it('keeps the bulk button for an adapter that does support bulk', () => {
    setToolbarSettings({ formats: { md: true, pdf: true, json: true, html: true }, bulk: true, share: true });
    const buttons = createButtons(bareDoc(), 'native', 'icon-btn', true).querySelectorAll('button');

    expect(buttons.length).toBe(6);
    expect(buttons[5].getAttribute('aria-label')).toBe('Export multiple conversations');
  });
});

describe('setToolbarSettings', () => {
  it('reports whether the value actually changed so the caller can skip a needless re-mount', () => {
    // Baseline is the all-on default (restored by afterEach). Re-applying it is a no-op.
    expect(setToolbarSettings(DEFAULT_SETTINGS)).toBe(false);

    const custom = { formats: { md: true, pdf: false, json: true, html: true }, bulk: true, share: true };
    expect(setToolbarSettings(custom)).toBe(true); // differs from default → changed
    expect(setToolbarSettings({ formats: { ...custom.formats }, bulk: custom.bulk, share: custom.share })).toBe(false); // equal value → no change
    expect(setToolbarSettings({ ...custom, bulk: false })).toBe(true); // bulk flip → changed
    expect(setToolbarSettings({ ...custom, bulk: false, share: false })).toBe(true); // share flip → changed
  });

  it('omits the share button when the share icon is disabled', () => {
    setToolbarSettings({ ...DEFAULT_SETTINGS, share: false });
    const buttons = createButtons(bareDoc(), 'native', 'icon-btn').querySelectorAll('button');

    // All four format downloads and the bulk action, no share copy.
    expect(Array.from(buttons, (b) => b.getAttribute('aria-label'))).toEqual([
      'Download conversation as Markdown',
      'Download conversation as PDF',
      'Download conversation as JSON',
      'Download conversation as HTML',
      'Export multiple conversations',
    ]);
  });
});

// A single export, driven as a user reaches it (mount via `syncButtons`, click a format button).
// Extraction is stubbed on the adapter `pickAdapter(location.href)` resolves to; the saver is the
// file-level mock above — the one place the toolbar's SUCCESS path is observable in a unit test.
describe('single export through a toolbar button', () => {
  const CHATGPT_LOCATION = { href: CONV_URL, origin: 'https://chatgpt.com', pathname: '/c/abc-123' };

  const conversation: Conversation = makeConversation({
    title: 'Glyph check',
    url: CONV_URL,
    messages: [{ role: 'user', content: 'こんにちは' }],
  });

  function toolbarButtons(doc: Document): HTMLButtonElement[] {
    return Array.from(doc.getElementById(CONTAINER_ID)?.querySelectorAll('button') ?? []);
  }

  /** The PDF button, found by its accessible name so a reordered or filtered toolbar cannot silently retarget the click. */
  function pdfButton(doc: Document): HTMLButtonElement {
    const button = toolbarButtons(doc).find((b) => b.getAttribute('aria-label') === DOWNLOAD_PDF_ARIA_LABEL);
    expect(button).toBeDefined();
    return button!;
  }

  function mountAndArm(extracted: Conversation = conversation) {
    const doc = docWithHeader();
    syncButtons(doc, CONV_URL);
    const alerts = stubAlert();
    vi.stubGlobal('location', CHATGPT_LOCATION);
    const extract = vi.spyOn(chatgptAdapter, 'extract').mockResolvedValue(extracted);
    const buttons = toolbarButtons(doc);
    return { doc, alerts, extract, buttons, pdf: pdfButton(doc), save: vi.mocked(saveConversation) };
  }

  /** Every export, however it ends, must hand the toolbar back — the `finally` in `runExport`. */
  async function expectToolbarIdle(buttons: HTMLButtonElement[]): Promise<void> {
    await vi.waitFor(() => expect(buttons.every((b) => !b.disabled)).toBe(true));
  }

  it('hands the extracted conversation and the clicked format to the saver, and stays silent when every character drew', async () => {
    const { alerts, extract, buttons, pdf, save } = mountAndArm();
    save.mockResolvedValue([]);

    pdf.click();
    await vi.waitFor(() => expect(save).toHaveBeenCalledTimes(1));

    expect(extract).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledWith(conversation, 'pdf', expect.any(Date));
    await expectToolbarIdle(buttons);
    expect(alerts).not.toHaveBeenCalled();
  });

  it('alerts the undrawable characters the saver reports, after the file has been kept', async () => {
    const { alerts, buttons, pdf, save } = mountAndArm();
    save.mockResolvedValue(['あ', 'ア']);

    pdf.click();
    await vi.waitFor(() => expect(alerts).toHaveBeenCalledTimes(1));

    expect(alerts).toHaveBeenCalledWith(pdfMissingGlyphsMessage(['あ', 'ア']));
    // "Kept" is an ordering claim: the saver ran, and ran before the warning — a pre-flight check
    // that alerted and skipped the download would produce the same single alert.
    expect(save).toHaveBeenCalledTimes(1);
    expect(save.mock.invocationCallOrder[0]).toBeLessThan(alerts.mock.invocationCallOrder[0]);
    await expectToolbarIdle(buttons);
  });

  it('disables the toolbar while the export is in flight and re-enables it after, swallowing a click on a re-mounted toolbar', async () => {
    const { doc, extract, buttons, pdf, save } = mountAndArm();
    let finish!: (unsupported: string[]) => void;
    save.mockReturnValue(new Promise<string[]>((resolve) => (finish = resolve)));

    pdf.click();
    try {
      await vi.waitFor(() => expect(save).toHaveBeenCalledTimes(1));
      expect(buttons.every((b) => b.disabled)).toBe(true);

      // An SPA header re-render mid-run drops the disabled buttons and `syncButtons` mounts fresh,
      // ENABLED ones — so the disabled attribute cannot be what stops a second export here. Only
      // the module-level in-flight guard can. (A click on the disabled originals would be
      // swallowed by happy-dom itself and prove nothing.)
      doc.getElementById(CONTAINER_ID)?.remove();
      syncButtons(doc, CONV_URL);
      const remounted = pdfButton(doc);
      expect(remounted.disabled).toBe(false);
      remounted.click();
    } finally {
      finish([]); // always release the module-level in-flight guard, or every later export test is swallowed
    }
    await expectToolbarIdle(buttons);
    // Asserted after the first export has fully settled, so a second export that had slipped past
    // the guard would by now have reached both spies whatever `runExport` awaits before extracting.
    expect(extract).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledTimes(1);
  });

  it('tells the user when no adapter matches the page, instead of silently doing nothing', async () => {
    const { doc, alerts, extract, buttons, pdf, save } = mountAndArm();
    vi.stubGlobal('location', { href: 'https://example.com/', origin: 'https://example.com', pathname: '/' });
    expect(doc.getElementById(CONTAINER_ID)).not.toBeNull();

    pdf.click();
    await vi.waitFor(() => expect(alerts).toHaveBeenCalledWith(EXPORT_NO_ADAPTER_MESSAGE));

    expect(extract).not.toHaveBeenCalled();
    expect(save).not.toHaveBeenCalled();
    await expectToolbarIdle(buttons);
  });

  it('refuses an empty conversation at the export chokepoint, never reaching the saver', async () => {
    const { alerts, buttons, pdf, save } = mountAndArm({ ...conversation, messages: [] });

    pdf.click();
    await vi.waitFor(() => expect(alerts).toHaveBeenCalledWith(EXPORT_EMPTY_MESSAGE));

    expect(save).not.toHaveBeenCalled();
    await expectToolbarIdle(buttons);
  });
});

// The copy-for-sharing button, driven like the single export: mount via `syncButtons`, stub the
// adapter's extraction, click. The modal itself is covered in share-panel.test.ts; this pins the
// wiring — fail-loud extraction, the shared in-flight guard, and that the backup saver is untouched.
describe('copy for sharing through the toolbar button', () => {
  const CHATGPT_LOCATION = { href: CONV_URL, origin: 'https://chatgpt.com', pathname: '/c/abc-123' };

  const conversation: Conversation = makeConversation({
    title: 'Deal with jane@acme.test',
    url: CONV_URL,
    messages: [{ role: 'user', content: 'Mail jane@acme.test about it.' }],
  });

  function toolbarButton(doc: Document, ariaLabel: string): HTMLButtonElement {
    const button = Array.from(doc.getElementById(CONTAINER_ID)?.querySelectorAll('button') ?? []).find(
      (b) => b.getAttribute('aria-label') === ariaLabel,
    );
    expect(button).toBeDefined();
    return button!;
  }

  function mountAndArm(extract: () => Promise<Conversation>) {
    const doc = docWithHeader();
    syncButtons(doc, CONV_URL);
    const alerts = stubAlert();
    vi.stubGlobal('location', CHATGPT_LOCATION);
    const spy = vi.spyOn(chatgptAdapter, 'extract').mockImplementation(extract);
    return { doc, alerts, extract: spy, share: toolbarButton(doc, DOWNLOAD_SHARE_ARIA_LABEL) };
  }

  it('opens the review modal on the extracted conversation and saves the previewed copy, not a backup', async () => {
    const { doc, alerts, share } = mountAndArm(() => Promise.resolve(conversation));

    share.click();
    await vi.waitFor(() => expect(doc.getElementById(SHARE_PANEL_ID)).not.toBeNull());
    const panel = doc.getElementById(SHARE_PANEL_ID)!;
    const preview = panel.querySelector('pre')!.textContent ?? '';
    expect(preview).toContain('Mail [EMAIL] about it.');
    expect(preview).not.toContain('jane@acme.test');

    Array.from(panel.querySelectorAll('button')).find((b) => b.textContent === 'Save copy')!.click();

    expect(downloadTextFile).toHaveBeenCalledWith(
      doc,
      expect.stringMatching(/^chatgpt-shared-\d{8}\.md$/),
      preview,
      'text/markdown',
    );
    expect(saveConversation).not.toHaveBeenCalled();
    expect(alerts).not.toHaveBeenCalled();
    expect(doc.getElementById(SHARE_PANEL_ID)).toBeNull();
  });

  it('returns focus to the share button when the modal closes', async () => {
    const { doc, share } = mountAndArm(() => Promise.resolve(conversation));

    share.click();
    await vi.waitFor(() => expect(doc.getElementById(SHARE_PANEL_ID)).not.toBeNull());
    expect(doc.activeElement).not.toBe(share);
    Array.from(doc.getElementById(SHARE_PANEL_ID)!.querySelectorAll('button'))
      .find((b) => b.textContent === 'Cancel')!
      .click();

    expect(doc.activeElement).toBe(share);
  });

  it('alerts and opens no modal when the conversation is empty', async () => {
    const { doc, alerts, share } = mountAndArm(() => Promise.resolve({ ...conversation, messages: [] }));

    share.click();
    await vi.waitFor(() => expect(alerts).toHaveBeenCalledWith(EXPORT_EMPTY_MESSAGE));
    expect(doc.getElementById(SHARE_PANEL_ID)).toBeNull();
  });

  it('alerts the extraction error and opens no modal', async () => {
    const { doc, alerts, share } = mountAndArm(() => Promise.reject(new ExtractionError('markup drifted')));

    share.click();
    await vi.waitFor(() => expect(alerts).toHaveBeenCalledWith('markup drifted'));
    expect(doc.getElementById(SHARE_PANEL_ID)).toBeNull();
  });

  it('blocks a backup on a re-mounted toolbar while extracting the share copy', async () => {
    let finish!: (value: Conversation) => void;
    const pending = new Promise<Conversation>((resolve) => (finish = resolve));
    const { doc, extract, share } = mountAndArm(() => pending);

    share.click();
    try {
      expect(share.disabled).toBe(true);
      doc.getElementById(CONTAINER_ID)?.remove();
      syncButtons(doc, CONV_URL);
      const backup = toolbarButton(doc, DOWNLOAD_PDF_ARIA_LABEL);
      expect(backup.disabled).toBe(false);
      backup.click();
    } finally {
      finish(conversation);
    }
    await vi.waitFor(() => expect(doc.getElementById(SHARE_PANEL_ID)).not.toBeNull());
    expect(share.disabled).toBe(false);
    expect(extract).toHaveBeenCalledTimes(1);
    expect(saveConversation).not.toHaveBeenCalled();
  });

  it('is swallowed while a backup export is in flight, and re-enables the toolbar after', async () => {
    const { doc, extract, share } = mountAndArm(() => Promise.resolve(conversation));
    let finish!: (unsupported: string[]) => void;
    vi.mocked(saveConversation).mockReturnValue(new Promise<string[]>((resolve) => (finish = resolve)));

    toolbarButton(doc, DOWNLOAD_PDF_ARIA_LABEL).click();
    await vi.waitFor(() => expect(saveConversation).toHaveBeenCalledTimes(1));
    expect(share.disabled).toBe(true);
    // A disabled button ignores a real click; dispatching the handler directly proves the guard,
    // not just the disabled attribute, blocks it (the toolbar may be re-mounted mid-export).
    share.disabled = false;
    share.click();
    expect(extract).toHaveBeenCalledTimes(1);

    finish([]);
    await vi.waitFor(() => expect(share.disabled).toBe(false));
    expect(doc.getElementById(SHARE_PANEL_ID)).toBeNull();
  });
});

// The PDF exporter reports back the characters the embedded font could not draw; this
// is the text the user sees for them. Shared verbatim with the bulk-panel warning list,
// so it is asserted once here rather than at both call sites; the click-to-alert wiring
// is pinned by the single-export harness above.
describe('pdfMissingGlyphsMessage', () => {
  it('names the count and shows the characters themselves', () => {
    const text = pdfMissingGlyphsMessage(['あ', 'ア', '😀']);
    expect(text).toContain('3 distinct');
    expect(text).toContain('あ ア 😀');
  });

  it('caps the sample but still reports the true count', () => {
    // A whole Japanese conversation contributes hundreds of distinct characters; the
    // alert has to stay readable while still saying how bad it is.
    const many = Array.from({ length: 30 }, (_, i) => String.fromCodePoint(0x3042 + i));
    const text = pdfMissingGlyphsMessage(many);
    expect(text).toContain('30 distinct');
    expect(text).toContain(many.slice(0, 10).join(' '));
    expect(text).not.toContain(many[10]);
  });
});

// Gemini's history sidebar never lists a chat that lives in a notebook (measured 2026-10-15), so
// the sidebar track's panel must say so — a short list would otherwise read as the whole account.
describe('bulk panel scope notice', () => {
  const GEMINI_CONV_URL = 'https://gemini.google.com/app/0123456789abcdef';
  const NOTICE =
    'Chats saved in Gemini notebooks are not included in this list. To export them, open the notebook and use its “Download all” button.';

  function docWithGeminiHeaderAndSidebar(): Document {
    const window = new Window();
    window.document.write(
      '<body><top-bar-actions><div class="top-bar-actions"><div class="right-section"></div></div></top-bar-actions>' +
        '<infinite-scroller data-test-id="chat-history-container"></infinite-scroller>' +
        '<infinite-scroller><gem-nav-list-item data-test-id="conversation">' +
        '<a href="/app/0123456789abcdef" aria-label="Sidebar chat">Sidebar chat</a>' +
        '</gem-nav-list-item></infinite-scroller></body>',
    );
    return window.document as unknown as Document;
  }

  function bulkButton(doc: Document): HTMLButtonElement | undefined {
    return Array.from(doc.getElementById(CONTAINER_ID)?.querySelectorAll('button') ?? []).find(
      (b) => b.getAttribute('aria-label') === 'Export multiple conversations',
    );
  }

  it('tells the user that Gemini notebook chats are not in the sidebar list', () => {
    const doc = docWithGeminiHeaderAndSidebar();
    syncButtons(doc, GEMINI_CONV_URL);
    vi.stubGlobal('location', { href: GEMINI_CONV_URL, origin: 'https://gemini.google.com', pathname: '/app/0123456789abcdef' });
    bulkButton(doc)?.click();

    const panel = doc.getElementById(BULK_PANEL_ID);
    expect(panel?.textContent).toContain('Sidebar chat');
    expect(panel?.querySelector('[data-prompt-vault-notice]')?.textContent).toBe(NOTICE);
  });

  it('shows no notice for a provider whose sidebar covers the whole history track', () => {
    const doc = docWithClaudeHeader();
    syncButtons(doc, CLAUDE_CONV_URL);
    vi.stubGlobal('location', { href: CLAUDE_CONV_URL, origin: 'https://claude.ai', pathname: '/chat/abc-123' });
    bulkButton(doc)?.click();

    const panel = doc.getElementById(BULK_PANEL_ID);
    expect(panel).not.toBeNull();
    expect(panel?.querySelector('[data-prompt-vault-notice]')).toBeNull();
  });
});
