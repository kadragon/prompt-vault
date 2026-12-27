// @vitest-environment happy-dom
import { beforeEach, describe, it, expect, vi } from 'vitest';
import type { Conversation } from '../../src/core/conversation';
import { ExtractionError } from '../../src/core/errors';
import { BUNDLE_EXTRACTION_FAILED, ERR_GEMINI_STILL_GENERATING } from '../../src/strings';
import { downloadTextFile, type ExportFormat } from '../../src/content/save-conversation';
import { bulkExport, type BulkTarget } from '../../src/content/bulk-export';
import { conversation } from '../fixtures/conversation';

vi.mock('../../src/content/save-conversation', () => ({ saveConversation: vi.fn(), downloadTextFile: vi.fn() }));

const chat = (title: string): Conversation => conversation({ title, url: `https://chatgpt.com/c/${title}` });

/** A target that produces the given conversation successfully (the common case). */
function target(title: string): BulkTarget {
  return { title, produce: () => Promise.resolve(chat(title)) };
}

const NOW = new Date(2026, 6, 17);

// A save spy plus a no-wait sleep spy, so the loop runs with no real downloads/timers.
// `save` may resolve to nothing — the undrawable-character list saveConversation now
// returns is only interesting to the tests that exercise it, so the rest read as before.
function deps(save: (c: Conversation, f: ExportFormat, now: Date) => Promise<void | string[]>) {
  const sleep = vi.fn<(ms: number) => Promise<void>>().mockResolvedValue(undefined);
  return {
    save: vi.fn(async (c: Conversation, f: ExportFormat, now: Date) => (await save(c, f, now)) ?? []),
    sleep,
  };
}

describe('bulkExport', () => {
  beforeEach(() => {
    vi.mocked(downloadTextFile).mockReset();
  });

  it('shows only trusted extraction guidance in the panel and only reason codes in the bundle', async () => {
    const errors = [new ExtractionError(ERR_GEMINI_STILL_GENERATING), new Error('private details')];
    const targets = errors.map((error, i) => ({
      title: String(i), id: String(i), produce: () => Promise.reject(error),
    }));
    const summary = await bulkExport(targets, 'json-bundle', NOW, { sleep: vi.fn() });

    expect(summary.failed).toEqual([
      { title: '0', error: ERR_GEMINI_STILL_GENERATING },
      { title: '1', error: BUNDLE_EXTRACTION_FAILED },
    ]);
    expect(JSON.parse(vi.mocked(downloadTextFile).mock.calls[0][2])).toEqual({
      version: 1,
      status: 'partial',
      items: [
        { id: '0', title: '0', included: false, reason: 'extraction_failed' },
        { id: '1', title: '1', included: false, reason: 'extraction_failed' },
      ],
    });
  });

  it('requests one partial bundle with the failed middle selection in place', async () => {
    const targets = [
      { ...target('z'), id: '3' },
      { title: 'a', id: '2', produce: () => Promise.reject(new Error('private error')) },
      { ...target('a'), id: '1' },
    ];
    const { save, sleep } = deps(() => Promise.resolve());
    const summary = await bulkExport(targets, 'json-bundle', NOW, { save, sleep });

    expect(downloadTextFile).toHaveBeenCalledTimes(1);
    expect(save).not.toHaveBeenCalled();
    const [, filename, text, mime] = vi.mocked(downloadTextFile).mock.calls[0];
    expect(filename).toBe('prompt-vault-bundle-20260717.json');
    expect(mime).toBe('application/json');
    expect(JSON.parse(text)).toEqual({
      version: 1,
      status: 'partial',
      items: [
        { id: '3', title: 'z', included: true, conversation: chat('z') },
        { id: '2', title: 'a', included: false, reason: 'extraction_failed' },
        { id: '1', title: 'a', included: true, conversation: chat('a') },
      ],
    });
    expect(summary.succeeded).toBe(2);
    expect(summary.failed).toHaveLength(1);
  });

  it('admits 100 selections and refuses 101 before extraction', async () => {
    const produce = vi.fn(() => Promise.resolve(chat('a')));
    const selected = Array.from({ length: 100 }, () => ({ title: 'a', produce }));
    const sleep = vi.fn().mockResolvedValue(undefined);
    await expect(bulkExport([...selected, target('x')], 'json-bundle', NOW, { sleep })).rejects.toThrow();
    expect(produce).not.toHaveBeenCalled();
    expect(downloadTextFile).not.toHaveBeenCalled();

    await bulkExport(selected, 'json-bundle', NOW, { sleep });
    const bundle = JSON.parse(vi.mocked(downloadTextFile).mock.calls[0][2]) as { status: string; items: unknown[] };
    expect(bundle.status).toBe('complete');
    expect(bundle.items).toHaveLength(100);
  });

  it('omits a body that exceeds the remaining bytes and continues to the next selection', async () => {
    const large = conversation({ messages: [{ role: 'user', content: 'a'.repeat(10 * 1024 * 1024) }] });
    const produce = () => Promise.resolve(large);
    const targets = [{ title: 'first', produce }, { title: 'second', produce }, target('last')];
    const summary = await bulkExport(targets, 'json-bundle', NOW, { sleep: vi.fn() });
    expect(summary.failed).toMatchObject([{ title: 'second' }]);
    const text = vi.mocked(downloadTextFile).mock.calls[0][2];
    expect(JSON.parse(text)).toMatchObject({
      status: 'partial',
      items: [{ included: true }, { included: false, reason: 'size_limit' }, { included: true }],
    });
  });

  it('requests a failure manifest even when no selection could be extracted', async () => {
    const broken = { title: 'a', produce: () => Promise.reject(new Error('failed')) };
    const summary = await bulkExport([broken], 'json-bundle', NOW);
    expect(summary.succeeded).toBe(0);
    expect(JSON.parse(vi.mocked(downloadTextFile).mock.calls[0][2])).toMatchObject({
      status: 'partial', items: [{ included: false, reason: 'extraction_failed' }],
    });
  });

  it('propagates a rejected download request instead of reporting successes', async () => {
    vi.mocked(downloadTextFile).mockImplementationOnce(() => { throw new Error('blocked'); });
    await expect(bulkExport([target('a')], 'json-bundle', NOW)).rejects.toThrow('blocked');
  });

  it('produces and saves every target in order and reports an all-success summary', async () => {
    const saved: string[] = [];
    const { save, sleep } = deps((c) => {
      saved.push(c.title);
      return Promise.resolve();
    });
    const targets = [target('a'), target('b'), target('c')];

    const summary = await bulkExport(targets, 'md', NOW, { save, sleep });

    expect(saved).toEqual(['a', 'b', 'c']);
    expect(summary).toEqual({ total: 3, succeeded: 3, failed: [], warnings: [] });
    expect(save).toHaveBeenCalledWith(chat('a'), 'md', NOW);
  });

  it('records a save that could not draw every character as a warning, not a failure', () => {
    // The file IS there — reporting it as a failure would be wrong, and reporting
    // nothing would let a whole Japanese batch look clean while every page was tofu
    // boxes (AGENTS.md #4).
    const missing: Record<string, string[]> = { b: ['✅', '😀'], c: ['😀'] };
    const { save, sleep } = deps((c) => Promise.resolve(missing[c.title] ?? []));

    return bulkExport([target('a'), target('b'), target('c')], 'pdf', NOW, { save, sleep }).then((summary) => {
      expect(summary).toEqual({
        total: 3,
        succeeded: 3,
        failed: [],
        warnings: [{ title: 'b', unsupported: ['✅', '😀'] }, { title: 'c', unsupported: ['😀'] }],
      });
    });
  });

  it('captures a mid-list SAVE failure and still exports the remaining targets', async () => {
    const saved: string[] = [];
    const { save, sleep } = deps((c) => {
      if (c.title === 'b') return Promise.reject(new Error('save failed'));
      saved.push(c.title);
      return Promise.resolve();
    });
    const targets = [target('a'), target('b'), target('c')];

    const summary = await bulkExport(targets, 'md', NOW, { save, sleep });

    expect(saved).toEqual(['a', 'c']); // b failed, c still ran
    expect(summary.total).toBe(3);
    expect(summary.succeeded).toBe(2);
    expect(summary.failed).toEqual([{ title: 'b', error: 'save failed' }]);
  });

  it('captures a PRODUCE failure (e.g. navigation/extraction) and does not save that target', async () => {
    const saved: string[] = [];
    const { save, sleep } = deps((c) => {
      saved.push(c.title);
      return Promise.resolve();
    });
    const targets: BulkTarget[] = [
      target('a'),
      { title: 'b', produce: () => Promise.reject(new Error('extract failed')) },
      target('c'),
    ];

    const summary = await bulkExport(targets, 'md', NOW, { save, sleep });

    expect(saved).toEqual(['a', 'c']); // b never produced a conversation to save
    expect(summary.succeeded).toBe(2);
    expect(summary.failed).toEqual([{ title: 'b', error: 'extract failed' }]);
    // The failed target's produce is not paired with a save call.
    expect(save).toHaveBeenCalledTimes(2);
  });

  it('stringifies a non-Error thrown value into the failure message', async () => {
    const { save, sleep } = deps(() => Promise.resolve());
    // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors
    const targets: BulkTarget[] = [{ title: 'a', produce: () => Promise.reject('boom') }];
    const summary = await bulkExport(targets, 'md', NOW, { save, sleep });
    expect(summary.failed).toEqual([{ title: 'a', error: 'boom' }]);
  });

  it('reports progress at the start of each target (zero-based index, title, total)', async () => {
    const { save, sleep } = deps(() => Promise.resolve());
    const onProgress = vi.fn<(i: number, total: number, title: string) => void>();
    await bulkExport([target('a'), target('b')], 'md', NOW, { save, sleep, onProgress });
    expect(onProgress.mock.calls).toEqual([
      [0, 2, 'a'],
      [1, 2, 'b'],
    ]);
  });

  it('sleeps between targets only — n-1 times for n targets', async () => {
    const { save, sleep } = deps(() => Promise.resolve());
    await bulkExport([target('a'), target('b'), target('c')], 'md', NOW, { save, sleep });
    expect(sleep).toHaveBeenCalledTimes(2);
  });

  it('does not sleep after a single target', async () => {
    const { save, sleep } = deps(() => Promise.resolve());
    await bulkExport([target('a')], 'md', NOW, { save, sleep });
    expect(sleep).not.toHaveBeenCalled();
  });

  it('passes the configured delay to sleep', async () => {
    const { save, sleep } = deps(() => Promise.resolve());
    await bulkExport([target('a'), target('b')], 'md', NOW, { save, sleep, delayMs: 750 });
    expect(sleep).toHaveBeenCalledWith(750);
  });

  it('returns an empty summary and never saves or sleeps for no targets', async () => {
    const { save, sleep } = deps(() => Promise.resolve());
    const summary = await bulkExport([], 'pdf', NOW, { save, sleep });
    expect(summary).toEqual({ total: 0, succeeded: 0, failed: [], warnings: [] });
    expect(save).not.toHaveBeenCalled();
    expect(sleep).not.toHaveBeenCalled();
  });
});
