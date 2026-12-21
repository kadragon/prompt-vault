// The bulk-export selection panel: a self-contained modal listing the sidebar
// conversations with checkboxes, a format picker, and an Export action that drives a
// batch and reports a summary. Provider-agnostic — it knows nothing about ChatGPT's
// DOM; the caller (src/content/mount.ts) injects how to list conversations and how to
// run the batch, so this module is pure UI + orchestration and unit-testable under a
// parsed document. Fully self-styled (like the overlay fallback) so it stays legible
// regardless of the host page's CSS, and survives the host SPA re-rendering during
// the cross-conversation navigation a batch performs (it is mounted on <body>).

import type { IncompleteCause, SidebarConversation } from '../core/sidebar';
import { MAX_BUNDLE_ITEMS } from '../export/json-bundle';
import type { BulkExportSummary, BulkFormat } from './bulk-export';
import { createModal } from './modal';
import {
  BUNDLE_NOTICE,
  BUNDLE_OPTION,
  BUNDLE_TOO_MANY,
  bundleSummaryMessage,
  BULK_EMPTY_MESSAGE,
  bulkListErrorMessage,
  BULK_PANEL_CANCEL,
  BULK_PANEL_CLOSE,
  BULK_PANEL_FORMAT_LABEL,
  BULK_PANEL_LOAD_MORE,
  BULK_PANEL_LOAD_MORE_BUSY,
  BULK_PANEL_LOAD_MORE_DONE,
  BULK_PANEL_SELECT_ALL,
  BULK_PANEL_TITLE,
  bulkExportButtonLabel,
  bulkLoadMoreIncompleteMessage,
  bulkLoadMoreRateLimitedMessage,
  bulkLoadMoreProgressMessage,
  bulkProgressMessage,
  bulkSummaryMessage,
  pdfMissingGlyphsMessage,
} from '../strings';

// Stable id so the panel mounts at most once and tests can locate it.
export const BULK_PANEL_ID = 'prompt-vault-bulk-panel';
// The scope notice's id, so the dialog can name it as its accessible description.
const NOTICE_ID = 'prompt-vault-bulk-panel-notice';

const FORMAT_OPTIONS: ReadonlyArray<{ value: BulkFormat; label: string }> = [
  { value: 'md', label: 'Markdown (.md)' },
  { value: 'pdf', label: 'PDF (.pdf)' },
  { value: 'json', label: 'JSON (.json)' },
  { value: 'json-bundle', label: BUNDLE_OPTION },
  { value: 'html', label: 'HTML (.html)' },
];

export interface BulkPanelDeps {
  /** Enumerate the conversations to offer for selection. */
  listConversations: () => SidebarConversation[];
  /**
   * Run the batch for the chosen conversations and format, reporting per-item
   * progress via `onProgress(current1Based, total, title)`. Resolves with the summary;
   * isolates its own failures (never rejects for a single bad conversation).
   */
  run: (
    selected: SidebarConversation[],
    format: BulkFormat,
    onProgress: (current: number, total: number, title: string) => void,
  ) => Promise<BulkExportSummary>;
  /**
   * Optional: load any conversations not yet rendered in a virtualized source (e.g. a
   * lazy-loading history sidebar) and resolve with the full, updated list. When
   * present, the panel shows a "Load more" button that invokes this and appends the
   * newly-revealed conversations to the checklist, preserving existing selections.
   * Omit when the source is not virtualized — the button is then not shown. Accepts an
   * optional `onProgress(loaded)` reporting the running count surfaced so far, so the
   * panel can stream a status line during the (potentially multi-minute) scroll, and an
   * optional `onIncomplete(cause?)` fired when the walk gave up with items still owed — the
   * panel then warns instead of reporting the list as fully loaded, naming the cause if known.
   */
  loadMore?: (
    onProgress?: (loaded: number) => void,
    onIncomplete?: (cause?: IncompleteCause) => void,
  ) => Promise<SidebarConversation[]>;
  /**
   * Optional: a line shown under the title naming conversations the source never lists (e.g.
   * Gemini's sidebar omits notebook chats), above the list and in the empty state — an empty or
   * short list must not read as the whole account. Not shown beside a list error, where there is
   * no list for it to qualify and it would read as the error's cause.
   */
  notice?: string;
}

/**
 * Open the bulk-export panel on `doc`. Idempotent: if a panel is already mounted it is
 * left in place. When the sidebar lists nothing, the panel still opens but shows the
 * empty-state message (fail-loud — never a silent no-op).
 */
export function openBulkPanel(doc: Document, deps: BulkPanelDeps): void {
  if (doc.getElementById(BULK_PANEL_ID)) return;
  // The toolbar or list trigger that opened the panel; focus returns there on close.
  const opener = doc.activeElement;

  let conversations: SidebarConversation[] = [];
  let listError: unknown = null;
  try {
    conversations = deps.listConversations();
  } catch (error) {
    // The provider owns list validation and may fail loud on selector drift. Build the modal
    // first so that failure is visible in the same surface instead of escaping the toolbar
    // click as an uncaught synchronous exception.
    listError = error;
  }
  // A running batch navigates the host tab. Keep its progress visible until it settles.
  let running = false;
  const setRunning = (value: boolean): void => {
    running = value;
  };
  const { dialog, show, close } = createModal(doc, {
    id: BULK_PANEL_ID,
    title: BULK_PANEL_TITLE,
    opener,
    width: 'min(560px, 92vw)',
    maxHeight: '82vh',
    canClose: () => !running,
  });

  const notice = listError === null ? deps.notice : undefined;
  dialog.appendChild(makeHeader(doc, notice));
  if (notice) dialog.setAttribute('aria-describedby', NOTICE_ID);
  if (listError !== null) {
    renderListError(doc, dialog, close, messageOf(listError));
  } else if (conversations.length === 0) {
    renderEmptyState(doc, dialog, close);
  } else {
    renderSelection(doc, dialog, close, setRunning, conversations, deps);
  }

  show();
}

/** Section helpers keep the two render paths (empty / selection) readable. */
function makeHeader(doc: Document, notice?: string): HTMLElement {
  const header = doc.createElement('div');
  Object.assign(header.style, { padding: '16px 20px', borderBottom: '1px solid #e5e5e5' });
  const h = doc.createElement('h2');
  h.textContent = BULK_PANEL_TITLE;
  Object.assign(h.style, { margin: '0', fontSize: '16px', fontWeight: '600' });
  header.appendChild(h);
  if (notice) {
    const p = doc.createElement('p');
    p.id = NOTICE_ID;
    p.setAttribute('data-prompt-vault-notice', '');
    p.textContent = notice;
    Object.assign(p.style, { margin: '6px 0 0', fontSize: '13px', color: '#555555' });
    header.appendChild(p);
  }
  return header;
}

// A checkbox that renders on any host. ChatGPT's CSS gives bare checkboxes `appearance: none`
// and a 0×0 box (measured live 2026-10-27), which left every row of this panel with no visible
// control, so the native rendering and size are restored inline.
function checkbox(doc: Document): HTMLInputElement {
  const box = doc.createElement('input');
  box.type = 'checkbox';
  Object.assign(box.style, {
    appearance: 'auto',
    display: 'inline-block',
    flex: '0 0 auto',
    width: '16px',
    height: '16px',
    margin: '0',
    accentColor: '#10a37f',
    cursor: 'pointer',
  });
  return box;
}

function styledButton(doc: Document, label: string, variant: 'primary' | 'secondary'): HTMLButtonElement {
  const button = doc.createElement('button');
  button.type = 'button';
  button.textContent = label;
  Object.assign(button.style, {
    padding: '8px 16px',
    fontSize: '14px',
    fontFamily: 'inherit',
    borderRadius: '8px',
    cursor: 'pointer',
    border: variant === 'primary' ? 'none' : '1px solid #d0d0d0',
    color: variant === 'primary' ? '#ffffff' : '#111111',
    background: variant === 'primary' ? '#10a37f' : '#ffffff',
  });
  return button;
}

function renderEmptyState(doc: Document, dialog: HTMLElement, close: () => void): void {
  const body = doc.createElement('div');
  Object.assign(body.style, { padding: '20px' });
  const msg = doc.createElement('p');
  msg.textContent = BULK_EMPTY_MESSAGE;
  Object.assign(msg.style, { margin: '0', fontSize: '14px' });
  body.appendChild(msg);
  dialog.appendChild(body);

  const footer = makeFooter(doc);
  const closeBtn = styledButton(doc, BULK_PANEL_CLOSE, 'secondary');
  closeBtn.addEventListener('click', close);
  footer.appendChild(closeBtn);
  dialog.appendChild(footer);
}

function renderListError(doc: Document, dialog: HTMLElement, close: () => void, error: string): void {
  const body = doc.createElement('div');
  Object.assign(body.style, { padding: '20px' });
  const msg = doc.createElement('p');
  msg.setAttribute('role', 'alert');
  msg.textContent = bulkListErrorMessage(error || 'The provider returned an unknown list error.');
  Object.assign(msg.style, { margin: '0', fontSize: '14px' });
  body.appendChild(msg);
  dialog.appendChild(body);

  const footer = makeFooter(doc);
  const closeBtn = styledButton(doc, BULK_PANEL_CLOSE, 'secondary');
  closeBtn.addEventListener('click', close);
  footer.appendChild(closeBtn);
  dialog.appendChild(footer);
}

function makeFooter(doc: Document): HTMLElement {
  const footer = doc.createElement('div');
  Object.assign(footer.style, {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'flex-end',
    gap: '8px',
    padding: '14px 20px',
    borderTop: '1px solid #e5e5e5',
  });
  return footer;
}

function renderSelection(
  doc: Document,
  dialog: HTMLElement,
  close: () => void,
  setRunning: (running: boolean) => void,
  conversations: SidebarConversation[],
  deps: BulkPanelDeps,
): void {
  // Controls row: format picker + select-all.
  const controls = doc.createElement('div');
  Object.assign(controls.style, {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: '12px',
    flexWrap: 'wrap',
    padding: '12px 20px',
    borderBottom: '1px solid #f0f0f0',
  });

  const formatWrap = doc.createElement('label');
  Object.assign(formatWrap.style, { display: 'flex', alignItems: 'center', gap: '8px', fontSize: '14px' });
  formatWrap.append(`${BULK_PANEL_FORMAT_LABEL}: `);
  const formatSelect = doc.createElement('select');
  // `appearance: auto` for the same reason as `checkbox()`: the host's reset strips the native
  // dropdown arrow, leaving a select that reads as plain text.
  Object.assign(formatSelect.style, { appearance: 'auto', fontFamily: 'inherit', fontSize: '14px', padding: '4px 6px' });
  for (const opt of FORMAT_OPTIONS) {
    const option = doc.createElement('option');
    option.value = opt.value;
    option.textContent = opt.label;
    formatSelect.appendChild(option);
  }
  formatWrap.appendChild(formatSelect);

  const selectAllWrap = doc.createElement('label');
  Object.assign(selectAllWrap.style, { display: 'flex', alignItems: 'center', gap: '6px', fontSize: '14px' });
  const selectAll = checkbox(doc);
  selectAllWrap.append(selectAll, BULK_PANEL_SELECT_ALL);

  const hint = doc.createElement('div');
  Object.assign(hint.style, { flexBasis: '100%', fontSize: '13px' });
  hint.setAttribute('role', 'status');
  controls.append(formatWrap, selectAllWrap, hint);
  dialog.appendChild(controls);

  // Scrollable conversation checklist. `shown` is the working list backing the rows,
  // grown by "Load more"; `seen` dedupes so a re-scan never double-lists a conversation.
  const list = doc.createElement('div');
  Object.assign(list.style, { overflowY: 'auto', padding: '8px 20px', flex: '1 1 auto' });
  const checkboxes: HTMLInputElement[] = [];
  const shown: SidebarConversation[] = [];
  const seen = new Set<string>();

  // Declared before `appendRow` so its per-row change listener can call them; invoked
  // only after every const below is initialized, so there is no TDZ hazard.
  // Map insertion order tracks individual picks, including uncheck and reselect.
  const picks = new Map<string, SidebarConversation>();
  const syncSelectAll = (): void => {
    selectAll.checked = checkboxes.length > 0 && checkboxes.every((c) => c.checked);
  };

  const appendRow = (conversation: SidebarConversation): void => {
    if (seen.has(conversation.id)) return;
    seen.add(conversation.id);
    shown.push(conversation);
    const row = doc.createElement('label');
    Object.assign(row.style, {
      display: 'flex',
      alignItems: 'center',
      gap: '10px',
      padding: '6px 0',
      fontSize: '14px',
      cursor: 'pointer',
    });
    const box = checkbox(doc);
    box.value = conversation.id;
    const title = doc.createElement('span');
    title.textContent = conversation.title;
    Object.assign(title.style, { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' });
    row.append(box, title);
    list.appendChild(row);
    checkboxes.push(box);
    box.addEventListener('change', () => {
      if (box.checked) picks.set(conversation.id, conversation);
      else picks.delete(conversation.id);
      syncSelectAll();
      refreshExport();
    });
  };

  for (const conversation of conversations) appendRow(conversation);
  dialog.appendChild(list);

  // "Load more" button (only when the source is virtualized — `deps.loadMore` is set):
  // pulls not-yet-rendered conversations into the checklist without a manual sidebar scroll.
  const loadMoreBtn = deps.loadMore ? styledButton(doc, BULK_PANEL_LOAD_MORE, 'secondary') : null;
  if (loadMoreBtn) {
    const loadMoreRow = doc.createElement('div');
    Object.assign(loadMoreRow.style, {
      display: 'flex',
      justifyContent: 'center',
      padding: '4px 20px 8px',
      borderTop: '1px solid #f0f0f0',
    });
    loadMoreRow.appendChild(loadMoreBtn);
    dialog.appendChild(loadMoreRow);
  }

  // Status line (progress / summary), hidden until a run starts.
  const status = doc.createElement('div');
  Object.assign(status.style, { padding: '0 20px', fontSize: '13px', color: '#444444', overflowY: 'auto', overflowWrap: 'anywhere' });
  dialog.appendChild(status);

  // Footer: Cancel + Export.
  const footer = makeFooter(doc);
  const cancel = styledButton(doc, BULK_PANEL_CANCEL, 'secondary');
  const exportBtn = styledButton(doc, bulkExportButtonLabel(0), 'primary');
  footer.append(cancel, exportBtn);
  dialog.appendChild(footer);

  const refreshExport = (): void => {
    const count = picks.size;
    const bundle = formatSelect.value === 'json-bundle';
    const overLimit = bundle && count > MAX_BUNDLE_ITEMS;
    hint.hidden = !bundle;
    hint.textContent = bundle ? (overLimit ? BUNDLE_TOO_MANY : BUNDLE_NOTICE) : '';
    exportBtn.textContent = bulkExportButtonLabel(count);
    exportBtn.disabled = count === 0 || overLimit;
    exportBtn.style.opacity = exportBtn.disabled ? '0.5' : '1';
    exportBtn.style.cursor = exportBtn.disabled ? 'default' : 'pointer';
  };
  refreshExport();

  formatSelect.addEventListener('change', refreshExport);
  selectAll.addEventListener('change', () => {
    if (selectAll.checked) {
      for (const chat of shown) picks.set(chat.id, chat);
    } else {
      picks.clear();
    }
    for (const b of checkboxes) b.checked = selectAll.checked;
    refreshExport();
  });

  const appendConversations = (updated: SidebarConversation[]) => {
    const before = shown.length;
    for (const conversation of updated) appendRow(conversation);
    const grew = shown.length > before;
    if (grew) {
      syncSelectAll();
      refreshExport();
    }
    return { grew, total: shown.length };
  };

  // Export owns the modal from the click through the final summary.
  let batchStarted = false;
  if (loadMoreBtn) {
    bindLoadMore(loadMoreBtn, status, deps, () => batchStarted, appendConversations);
  }

  cancel.addEventListener('click', close);
  exportBtn.addEventListener('click', () => {
    const selected = formatSelect.value === 'json-bundle'
      ? [...picks.values()]
      : shown.filter((c) => picks.has(c.id));
    if (selected.length === 0) return;
    batchStarted = true;
    void runBatch(doc, {
      selected,
      format: formatSelect.value as BulkFormat,
      deps,
      status,
      controls: [selectAll, formatSelect, exportBtn, cancel, ...(loadMoreBtn ? [loadMoreBtn] : []), ...checkboxes],
      cancelButton: cancel,
      close,
      setRunning,
    });
  });
}

/**
 * One binding per panel. A retry that finds no new rows cannot disprove an earlier
 * incomplete walk. Only a clean walk with new rows clears that warning. A rate limit,
 * however, is specific to the current walk and must be reported again to be shown.
 */
function bindLoadMore(
  button: HTMLButtonElement,
  status: HTMLElement,
  deps: BulkPanelDeps,
  isBatchStarted: () => boolean,
  append: (updated: SidebarConversation[]) => { grew: boolean; total: number },
): void {
  let incomplete = false;
  button.addEventListener('click', () => void loadMore());

  async function loadMore(): Promise<void> {
    if (button.disabled || !deps.loadMore) return;
    button.disabled = true;
    button.textContent = BULK_PANEL_LOAD_MORE_BUSY;
    let reported = false;
    let rateLimited = false;
    try {
      const updated = await deps.loadMore(
        (loaded) => {
          if (isBatchStarted() || loaded <= 0) return;
          status.textContent = bulkLoadMoreProgressMessage(loaded);
        },
        (cause) => {
          reported = true;
          if (cause === 'rate-limited') rateLimited = true;
        },
      );
      if (isBatchStarted()) return;
      const { grew, total } = append(updated);
      incomplete = reported || (incomplete && !grew);
      status.textContent = '';
      if (incomplete) {
        status.textContent = rateLimited
          ? bulkLoadMoreRateLimitedMessage(total)
          : bulkLoadMoreIncompleteMessage(total);
      } else if (!grew) {
        button.textContent = BULK_PANEL_LOAD_MORE_DONE;
        return;
      }
    } catch (error) {
      if (isBatchStarted()) return;
      status.textContent = messageOf(error);
    }
    button.textContent = BULK_PANEL_LOAD_MORE;
    button.disabled = false;
  }
}

interface RunBatchArgs {
  selected: SidebarConversation[];
  format: BulkFormat;
  deps: BulkPanelDeps;
  status: HTMLElement;
  /** Every interactive control, disabled for the duration of the run. */
  controls: Array<HTMLInputElement | HTMLButtonElement | HTMLSelectElement>;
  cancelButton: HTMLButtonElement;
  close: () => void;
  /** Toggle the shell's dismiss guard so the modal can't be closed mid-batch. */
  setRunning: (running: boolean) => void;
}

/**
 * Drive the batch: lock the controls, stream progress into `status`, then replace the
 * status with the summary and repurpose Cancel into Close. The batch itself never
 * rejects per item (failures are captured in the summary); an unexpected rejection of
 * the whole run is still surfaced (fail-loud) rather than swallowed.
 */
async function runBatch(doc: Document, args: RunBatchArgs): Promise<void> {
  const { selected, format, deps, status, controls, cancelButton, close, setRunning } = args;
  for (const c of controls) c.disabled = true;
  // Block the dismiss paths (backdrop click / Escape) for the whole batch.
  setRunning(true);

  const onProgress = (current: number, total: number, title: string): void => {
    // `current` arrives zero-based (item about to start); show it 1-based.
    status.textContent = bulkProgressMessage(current + 1, total, title);
  };

  try {
    const summary = await deps.run(selected, format, onProgress);
    renderSummary(doc, status, summary, format);
  } catch (error) {
    status.textContent = error instanceof Error ? error.message : String(error);
  } finally {
    // The batch is done (or errored): the only useful action left is closing.
    setRunning(false);
    cancelButton.disabled = false;
    cancelButton.textContent = BULK_PANEL_CLOSE;
    cancelButton.onclick = close;
  }
}

/**
 * Render the batch summary line, then the failed titles and — separately — the titles
 * that saved with characters the font could not draw. Two lists, two colours: a
 * failure means no file, a warning means a file with tofu boxes in it. Collapsing them
 * would either hide the warnings or overstate them as failures.
 */
function renderSummary(doc: Document, status: HTMLElement, summary: BulkExportSummary, format: BulkFormat): void {
  status.textContent = '';
  const hasDetail = summary.failed.length > 0 || summary.warnings.length > 0;
  const line = doc.createElement('div');
  line.textContent = format === 'json-bundle'
    ? bundleSummaryMessage(summary.succeeded, summary.total)
    : bulkSummaryMessage(summary.succeeded, summary.total, summary.failed.length);
  Object.assign(line.style, { fontWeight: '600', marginBottom: hasDetail ? '6px' : '0' });
  status.appendChild(line);

  appendDetailList(
    doc,
    status,
    '#b00020',
    summary.failed.map((failure) => `${failure.title}: ${failure.error}`),
  );
  appendDetailList(
    doc,
    status,
    '#8a6100',
    // `title: message`, the same shape the failure lines use, so one string serves both
    // the single-export alert and this list.
    summary.warnings.map((warning) => `${warning.title}: ${pdfMissingGlyphsMessage(warning.unsupported)}`),
  );
}

function appendDetailList(
  doc: Document,
  status: HTMLElement,
  color: string,
  lines: readonly string[],
): void {
  if (lines.length === 0) return;
  const list = doc.createElement('ul');
  Object.assign(list.style, { margin: '0', paddingLeft: '18px', color });
  for (const text of lines) {
    const item = doc.createElement('li');
    item.textContent = text;
    list.appendChild(item);
  }
  status.appendChild(list);
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
