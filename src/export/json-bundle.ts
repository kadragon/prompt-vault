import type { Conversation } from '../core/conversation';

export const MAX_BUNDLE_ITEMS = 100;
const MAX_BYTES = 20 * 1024 * 1024;
const encoder = new TextEncoder();
const byteLength = (text: string) => encoder.encode(text).length;

/** Reserve a failure record for every selection before admitting any bodies. */
export function createJsonBundle(targets: readonly { id?: string; title: string }[]) {
  // Bound page-controlled metadata even when no conversation fits. At most
  // 100 × 2 × 1024 code units, each costing at most six JSON bytes.
  const labels = targets.map(({ id, title }) => ({
    id: id?.slice(0, 1024),
    // Drop the dangling high surrogate if the limit splits a pair.
    title: title.slice(0, 1024).replace(/[\uD800-\uDBFF]$/u, ''),
  }));
  const items = labels.map((label) => JSON.stringify({ ...label, included: false, reason: 'extraction_failed' }));
  let included = 0;

  function serialize(): string {
    const status = included === items.length ? 'complete' : 'partial';
    return `{"version":1,"status":"${status}","items":[${items.join(',')}]}`;
  }

  // "complete" is one byte longer than "partial". Only serialize the whole
  // document here (metadata only) and at download time.
  let remaining = MAX_BYTES - byteLength(serialize());
  function include(index: number, conversation: Conversation): boolean {
    const item = JSON.stringify({ ...labels[index], included: true, conversation });
    const available = remaining + byteLength(items[index]);
    const cost = byteLength(item) + Number(included + 1 === items.length);
    if (cost > available) {
      items[index] = JSON.stringify({ ...labels[index], included: false, reason: 'size_limit' });
      remaining = available - byteLength(items[index]);
      return false;
    }
    items[index] = item;
    remaining = available - cost;
    included++;
    return true;
  }

  return { include, serialize };
}
