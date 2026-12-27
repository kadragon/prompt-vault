import { afterEach, describe, expect, it, vi } from 'vitest';
import { Window } from 'happy-dom';
import manifest from '../../manifest.config';
import { DEFAULT_SETTINGS } from '../../src/settings/store';

// src/options/main.ts runs on import. Drive it over a happy-dom page and an in-memory
// chrome.storage.sync, and assert what the user sees and what lands in storage.
function bootPage(html: string, stored: unknown): { doc: Document; written: Record<string, unknown>[] } {
  const window = new Window();
  window.document.write(html);
  const doc = window.document as unknown as Document;
  const written: Record<string, unknown>[] = [];
  vi.stubGlobal('document', doc);
  // Model exclusive Web Locks shared by the popup and the options page.
  let tail = Promise.resolve();
  vi.stubGlobal('navigator', {
    locks: {
      request: (_name: string, run: () => Promise<unknown>) => {
        const result = tail.then(run);
        tail = result.then(() => undefined, () => undefined);
        return result;
      },
    },
  });
  type Listener = Parameters<typeof chrome.runtime.onMessage.addListener>[0];
  let listener: Listener;
  const url = 'chrome-extension://test/src/options/index.html';
  const runtime = {
    getURL: () => url,
    onMessage: { addListener: (handler: Listener) => { listener = handler; } },
    sendMessage: vi.fn((message: unknown) =>
      new Promise((resolve) => listener(message, { url }, resolve)),
    ),
  };
  const g = globalThis as unknown as { chrome: Record<string, unknown> };
  vi.stubGlobal('chrome', {
    ...g.chrome,
    runtime,
    storage: {
      sync: {
        get: () => (stored instanceof Error ? Promise.reject(stored) : Promise.resolve({ toolbarSettings: stored })),
        set: (items: Record<string, unknown>) => {
          stored = items.toolbarSettings;
          written.push(items);
          return Promise.resolve();
        },
      },
    },
  });
  return { doc, written };
}

async function runEntry(): Promise<void> {
  vi.resetModules();
  await import('../../src/settings/worker');
  await import('../../src/options/main');
}

afterEach(() => vi.unstubAllGlobals());

describe('options entry point', () => {
  it('renders the stored settings into #app', async () => {
    const stored = { formats: { md: false, pdf: true, json: true, html: true }, bulk: false, share: true };
    const { doc } = bootPage('<body><main id="app"></main></body>', stored);
    await runEntry();

    await vi.waitFor(() => expect(doc.getElementById('format-md')).not.toBeNull());
    expect((doc.getElementById('format-md') as HTMLInputElement).checked).toBe(false);
    expect((doc.getElementById('bulk') as HTMLInputElement).checked).toBe(false);
  });

  it('falls back to the defaults, still rendering the form, when the storage read fails', async () => {
    const { doc } = bootPage('<body><main id="app"></main></body>', new Error('storage down'));
    await runEntry();

    await vi.waitFor(() => expect(doc.getElementById('format-md')).not.toBeNull());
    expect((doc.getElementById('format-md') as HTMLInputElement).checked).toBe(true);
  });

  it('persists a change made in the form to chrome.storage.sync', async () => {
    const { doc, written } = bootPage('<body><main id="app"></main></body>', undefined);
    await runEntry();
    await vi.waitFor(() => expect(doc.getElementById('bulk')).not.toBeNull());

    const bulk = doc.getElementById('bulk') as HTMLInputElement;
    bulk.checked = false;
    bulk.dispatchEvent(new (doc.defaultView as unknown as { Event: typeof Event }).Event('change'));

    await vi.waitFor(() => expect(written).toHaveLength(1));
    expect(written[0]).toEqual({ toolbarSettings: { ...DEFAULT_SETTINGS, bulk: false } });
  });

  it('hands the edit to the worker in the click handler before the popup can close', async () => {
    expect(manifest).toHaveProperty('background.service_worker', 'src/settings/worker.ts');
    const { doc, written } = bootPage('<main id="app"></main>', undefined);
    await runEntry();
    await vi.waitFor(() => expect(doc.getElementById('bulk')).not.toBeNull());

    doc.getElementById('bulk')!.click();
    expect(chrome.runtime.sendMessage).toHaveBeenCalledWith({ key: 'bulk', value: false });
    doc.defaultView!.close();
    await vi.waitFor(() => expect(written).toEqual([{ toolbarSettings: { ...DEFAULT_SETTINGS, bulk: false } }]));
  });

  it('preserves unrelated changes saved by another options page, including older settings without share', async () => {
    const { doc, written } = bootPage('<main id="app"></main>', undefined);
    await runEntry();
    await vi.waitFor(() => expect(doc.getElementById('format-pdf')).not.toBeNull());

    await chrome.storage.sync.set({ toolbarSettings: { formats: { md: false }, bulk: false } });
    doc.getElementById('format-pdf')!.click();
    await vi.waitFor(() => expect(written).toHaveLength(2));
    expect(written[1].toolbarSettings).toEqual({
      formats: { md: false, pdf: false, json: true, html: true }, bulk: false, share: true,
    });
    expect((doc.getElementById('bulk') as HTMLInputElement).checked).toBe(false);
  });

  it('does not overwrite unread settings with defaults when storage stays unavailable', async () => {
    const { doc, written } = bootPage('<main id="app"></main>', new Error('storage down'));
    await runEntry();
    await vi.waitFor(() => expect(doc.getElementById('bulk')).not.toBeNull());
    doc.getElementById('bulk')!.click();
    await vi.waitFor(() => expect(doc.getElementById('note')!.textContent).not.toBe(''));
    expect(written).toEqual([]);
    expect(doc.getElementById('note')!.textContent).toBe('Could not save. Please try again.');
  });

  it('keeps the last stored format when another page has disabled the rest', async () => {
    const { doc, written } = bootPage('<main id="app"></main>', undefined);
    await runEntry();
    await vi.waitFor(() => expect(doc.getElementById('format-md')).not.toBeNull());
    await chrome.storage.sync.set({ toolbarSettings: { formats: { pdf: false, json: false, html: false } } });
    doc.getElementById('format-md')!.click();
    await vi.waitFor(() => expect(doc.getElementById('note')!.textContent).not.toBe(''));
    expect(written).toHaveLength(1);
    expect((doc.getElementById('format-md') as HTMLInputElement).checked).toBe(true);
    expect(doc.getElementById('note')!.textContent).toBe('At least one export format must stay enabled.');
  });

  it('keeps both rapid edits when the second follows a pending write', async () => {
    const { doc, written } = bootPage('<main id="app"></main>', undefined);
    await runEntry();
    await vi.waitFor(() => expect(doc.getElementById('bulk')).not.toBeNull());
    doc.getElementById('bulk')!.click();
    doc.getElementById('share')!.click();
    await vi.waitFor(() => expect(written).toHaveLength(2));
    expect(written[1].toolbarSettings).toEqual({ ...DEFAULT_SETTINGS, bulk: false, share: false });
  });

  it('does nothing, and does not throw, on a page without #app', async () => {
    const { doc } = bootPage('<body><main></main></body>', undefined);
    await runEntry();
    await Promise.resolve();
    expect(doc.getElementById('format-md')).toBeNull();
  });
});
