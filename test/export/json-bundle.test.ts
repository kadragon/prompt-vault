import { expect, it } from 'vitest';
import { createJsonBundle } from '../../src/export/json-bundle';
import { conversation } from '../fixtures/conversation';

it('counts UTF-8, envelope and metadata at the 20 MiB boundary', () => {
  const limit = 20 * 1024 * 1024;
  const targets = [{ title: '제목' }];
  const sample = createJsonBundle(targets);
  sample.include(0, conversation({ title: '' }));
  const available = limit - new TextEncoder().encode(sample.serialize()).length;
  const title = '가'.repeat(Math.floor(available / 3)) + 'x'.repeat(available % 3);
  const exact = createJsonBundle(targets);
  expect(exact.include(0, conversation({ title }))).toBe(true);
  expect(new TextEncoder().encode(exact.serialize())).toHaveLength(limit);

  const over = createJsonBundle(targets);
  expect(over.include(0, conversation({ title: title + 'x' }))).toBe(false);
  expect(JSON.parse(over.serialize())).toMatchObject({
    status: 'partial', items: [{ included: false, reason: 'size_limit' }],
  });
});
