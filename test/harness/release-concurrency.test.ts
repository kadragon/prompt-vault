import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

// A concurrency group keeps one pending run by default, and a newer run cancels it. A version
// bump waiting behind a running release would then be dropped, and the run that replaced it
// sees the version already bumped and exits green without publishing.

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const workflow = readFileSync(join(repoRoot, '.github', 'workflows', 'release.yml'), 'utf8');
const concurrency = /^concurrency:\n((?: +.*\n)+)/m.exec(workflow)?.[1] ?? '';

describe('release workflow concurrency', () => {
  it('keeps every waiting run instead of only the newest', () => {
    expect(concurrency).toMatch(/^ {2}queue: max$/m);
  });

  it('never cancels a release that is already running', () => {
    expect(concurrency).toMatch(/^ {2}cancel-in-progress: false$/m);
  });
});
