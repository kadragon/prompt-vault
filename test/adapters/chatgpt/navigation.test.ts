import { afterEach, describe, it, expect, vi } from 'vitest';
import { Window } from 'happy-dom';
import { chatgptAdapter } from '../../../src/adapters/chatgpt';
import { ExtractionError } from '../../../src/core/errors';
import { ERR_CHATGPT_OPEN_TIMED_OUT, ERR_CHATGPT_PROJECT_OPEN_TIMED_OUT } from '../../../src/strings';

afterEach(() => vi.unstubAllGlobals());

interface LivePage {
  doc: Document;
  go: (pathname: string, body: string) => void;
}

/** A happy-dom page installed as the global `document`/`location` the openers read. */
function installLivePage(pathname: string, body: string): LivePage {
  const window = new Window();
  window.document.write(`<body>${body}</body>`);
  const loc = { origin: 'https://chatgpt.com', pathname, href: `https://chatgpt.com${pathname}` };
  vi.stubGlobal('document', window.document);
  vi.stubGlobal('location', loc);
  const doc = window.document as unknown as Document;
  return {
    doc,
    go: (next, nextBody) => {
      loc.pathname = next;
      loc.href = `https://chatgpt.com${next}`;
      doc.body.innerHTML = nextBody;
    },
  };
}

const unit = (id: string): string => `<div data-chatgpt-search-message-ids="${id}"></div>`;
const PROJECT = '/g/g-p-6a7b0c';
const HOME_PATH = `${PROJECT}/project`;
const HOME_BODY =
  '<main><section><ol>' +
  `<li class="group/project-chat"><a href="${PROJECT}/c/conv-a"><div class="text-sm font-medium">A</div></a></li>` +
  `<li class="group/project-chat"><a href="${PROJECT}/c/conv-b"><div class="text-sm font-medium">B</div></a></li>` +
  '</ol></section></main>';
// An app-shell project conversation page: the header carries the back-to-project link, and
// nothing on the page links to the project's other conversations (measured 2026-09-29).
const conversationBody = (id: string): string =>
  `<header><a href="${PROJECT}-demo/project">Project</a></header><main>${unit(id)}</main>`;

/** Wire every project-list anchor and the header back link to navigate the fake page. */
function wireNavigation(page: LivePage): void {
  page.doc.addEventListener('click', (event) => {
    const href = (event.target as Element | null)?.closest?.('a')?.getAttribute('href');
    if (!href) return;
    if (href.endsWith('/project')) {
      page.go(HOME_PATH, HOME_BODY);
    } else {
      const id = href.split('/c/')[1];
      page.go(`${PROJECT}-demo/c/${id}`, conversationBody(id));
    }
  });
}

it('accepts an already rendered target without needing a link in either list', async () => {
  const page = installLivePage('/c/conv-a', `<main>${unit('conv-a')}</main>`);
  await chatgptAdapter.openConversation!('https://chatgpt.com/c/conv-a');
  page.go(`${PROJECT}-demo/c/conv-a`, conversationBody('conv-a'));
  await chatgptAdapter.openProjectConversation!(`https://chatgpt.com${PROJECT}/c/conv-a`);
});

describe('chatgptAdapter.openProjectConversation', () => {
  it('times out if new turns render for a different conversation id', async () => {
    const page = installLivePage(HOME_PATH, HOME_BODY);
    page.doc.addEventListener('click', () => page.go(`${PROJECT}-demo/c/conv-a`, conversationBody('conv-a')));
    await expect(
      chatgptAdapter.openProjectConversation?.(`https://chatgpt.com${PROJECT}/c/conv-b`, { pollMs: 0, timeoutMs: 30 }),
    ).rejects.toMatchObject({ name: 'ExtractionError', message: ERR_CHATGPT_PROJECT_OPEN_TIMED_OUT });
  });

  it('opens a conversation listed on the project home page', async () => {
    const page = installLivePage(HOME_PATH, HOME_BODY);
    wireNavigation(page);
    await chatgptAdapter.openProjectConversation?.(`https://chatgpt.com${PROJECT}/c/conv-a`, {
      pollMs: 0,
      timeoutMs: 100,
    });
    expect(page.doc.querySelector('[data-chatgpt-search-message-ids]')?.getAttribute('data-chatgpt-search-message-ids')).toBe('conv-a');
  });

  it('returns to the project home first when the open conversation page lists no project chats', async () => {
    // The app-shell conversation page has no project-conversation anchors at all (the
    // pre-app-shell sidebar expando is gone), so the second open of a bulk run used to fail.
    const page = installLivePage(`${PROJECT}-demo/c/conv-a`, conversationBody('conv-a'));
    wireNavigation(page);
    await chatgptAdapter.openProjectConversation?.(`https://chatgpt.com${PROJECT}/c/conv-b`, {
      pollMs: 0,
      timeoutMs: 100,
    });
    expect(page.doc.querySelector('[data-chatgpt-search-message-ids]')?.getAttribute('data-chatgpt-search-message-ids')).toBe('conv-b');
  });

  it('uses the project list even when the current answer links to the next chat', async () => {
    const page = installLivePage(`${PROJECT}/c/conv-a`, conversationBody('conv-a'));
    page.doc.querySelector('[data-chatgpt-search-message-ids]')!.innerHTML =
      `<a href="${PROJECT}/c/conv-b" target="_blank">Related conversation</a>`;
    const clicks: string[] = [];
    page.doc.addEventListener('click', (event) => {
      event.preventDefault();
      clicks.push((event.target as Element).getAttribute('href')!);
    });
    wireNavigation(page);

    await chatgptAdapter.openProjectConversation!(`https://chatgpt.com${PROJECT}/c/conv-b`, {
      pollMs: 0,
      timeoutMs: 100,
    });
    expect(clicks).toEqual([`${PROJECT}-demo/project`, `${PROJECT}/c/conv-b`]);
    expect(location.pathname).toBe(`${PROJECT}-demo/c/conv-b`);
  });

  it('waits for the target row when the home list renders its first rows before it', async () => {
    const page = installLivePage(`${PROJECT}-demo/c/conv-a`, conversationBody('conv-a'));
    wireNavigation(page);
    // Home arrives with only conv-a; conv-b's row lands a beat later.
    page.doc.addEventListener('click', (event) => {
      const href = (event.target as Element | null)?.closest?.('a')?.getAttribute('href') ?? '';
      if (!href.endsWith('/project')) return;
      const list = page.doc.querySelector('ol');
      const late = list?.lastElementChild;
      late?.remove();
      setTimeout(() => {
        if (late) list?.appendChild(late);
      }, 20);
    });
    await chatgptAdapter.openProjectConversation?.(`https://chatgpt.com${PROJECT}/c/conv-b`, {
      pollMs: 5,
      timeoutMs: 500,
    });
    expect(page.doc.querySelector('[data-chatgpt-search-message-ids]')?.getAttribute('data-chatgpt-search-message-ids')).toBe('conv-b');
  });

  it('fails loud when neither the page nor the project home lists the target', async () => {
    const page = installLivePage(`${PROJECT}-demo/c/conv-a`, conversationBody('conv-a'));
    wireNavigation(page);
    await expect(
      chatgptAdapter.openProjectConversation?.(`https://chatgpt.com${PROJECT}/c/conv-missing`, {
        pollMs: 0,
        timeoutMs: 50,
      }),
    ).rejects.toBeInstanceOf(ExtractionError);
  });

  it('never returns to a different project home than the target belongs to', async () => {
    // A conversation of ANOTHER project: its header links back to that project, not the target's.
    const page = installLivePage(
      '/g/g-p-0ff1ce-demo/c/conv-x',
      `<header><a href="/g/g-p-0ff1ce-demo/project">Other</a></header><main>${unit('conv-x')}</main>`,
    );
    let backClicks = 0;
    page.doc.addEventListener('click', () => backClicks++);
    await expect(
      chatgptAdapter.openProjectConversation?.(`https://chatgpt.com${PROJECT}/c/conv-b`, {
        pollMs: 0,
        timeoutMs: 50,
      }),
    ).rejects.toBeInstanceOf(ExtractionError);
    expect(backClicks).toBe(0);
  });
});

describe('chatgptAdapter.openProjectHome', () => {
  it('never clicks a project link in an answer when the header back link is missing', async () => {
    const page = installLivePage(`${PROJECT}/c/conv-a`, `<main>${unit('conv-a')}</main>`);
    const message = page.doc.querySelector('[data-chatgpt-search-message-ids]')!;
    message.innerHTML = `<a href="${HOME_PATH}">Project</a>`;
    const click = vi.fn((event: Event) => event.preventDefault());
    message.addEventListener('click', click);

    await expect(
      chatgptAdapter.openProjectHome!(`https://chatgpt.com${HOME_PATH}`, { pollMs: 0, timeoutMs: 50 }),
    ).rejects.toBeInstanceOf(ExtractionError);
    expect(click).not.toHaveBeenCalled();
  });

  it('is not on the project home until its conversation list has rendered', async () => {
    // The path already matches but the list is empty, and the page offers no way back.
    const page = installLivePage(HOME_PATH, '<main><section><ol></ol></section></main>');
    wireNavigation(page);
    await expect(
      chatgptAdapter.openProjectHome?.(`https://chatgpt.com${HOME_PATH}`, { pollMs: 0, timeoutMs: 50 }),
    ).rejects.toBeInstanceOf(ExtractionError);
  });
});

describe('chatgptAdapter.openConversation (app-shell sidebar)', () => {
  const sidebar =
    '<nav><div data-sidebar-project-container-id="chats"><div role="list">' +
    '<div role="listitem" data-sidebar-chatgpt-conversation-key="chatgpt:conversation:conv-b">' +
    '<a href="/c/conv-b" data-interactive-row-link="" aria-label="B">B</a></div></div></div></nav>';

  it('accepts a rendered conversation with a trailing slash without a sidebar link', async () => {
    installLivePage('/c/conv-a/', `<main>${unit('conv-a')}</main>`);
    await chatgptAdapter.openConversation!('https://chatgpt.com/c/conv-a');
  });

  it.each([
    ['/c/conv-b//', 'conv-b', 'the path has an extra segment'],
    ['/c/conv-b', 'conv-a', 'the outgoing turns remain on the new route'],
    [`${PROJECT}/c/conv-b`, 'conv-b', 'only the id matches the requested path'],
  ])('times out at %s with %s when %s', async (path, id) => {
    const page = installLivePage('/c/conv-a', `${sidebar}<main>${unit('conv-a')}</main>`);
    page.doc.querySelector('a')?.addEventListener('click', () => page.go(path, `<main>${unit(id)}</main>`));
    await expect(
      chatgptAdapter.openConversation?.('https://chatgpt.com/c/conv-b', { pollMs: 0, timeoutMs: 30 }),
    ).rejects.toMatchObject({ name: 'ExtractionError', message: ERR_CHATGPT_OPEN_TIMED_OUT });
  });

  it('times out when only a subset of the outgoing messages remains on the target route', async () => {
    const page = installLivePage('/c/conv-a', `${sidebar}<main>${unit('a1')}${unit('a2')}</main>`);
    page.doc.querySelector('a')?.addEventListener('click', () => page.go('/c/conv-b', `<main>${unit('a2')}</main>`));
    await expect(
      chatgptAdapter.openConversation!('https://chatgpt.com/c/conv-b', { pollMs: 0, timeoutMs: 30 }),
    ).rejects.toMatchObject({ name: 'ExtractionError', message: ERR_CHATGPT_OPEN_TIMED_OUT });
  });

  it('accepts earlier shared turns that enter the window before a shared prefix', async () => {
    const shared = unit('m9') + unit('m10');
    const page = installLivePage('/c/conv-a', `${sidebar}<main>${shared}${unit('a1')}${unit('a2')}</main>`);
    page.doc.querySelector('a')!.addEventListener('click', () => {
      page.go('/c/conv-b', `<main>${unit('m7')}${unit('m8')}${shared}${unit('b1')}${unit('b2')}</main>`);
    });
    await chatgptAdapter.openConversation!('https://chatgpt.com/c/conv-b', { pollMs: 0, timeoutMs: 100 });
    expect(location.pathname).toBe('/c/conv-b');
  });

  it('waits for the outgoing reply to leave after a new prompt appears', async () => {
    vi.useFakeTimers();
    try {
      const shared = unit('first') + unit('reply');
      const old = shared + unit('old') + unit('old-reply');
      const mixed = shared + unit('new') + unit('old-reply');
      const target = unit('start') + unit('answer') + unit('new') + unit('new-reply');
      const page = installLivePage('/c/conv-a', `${sidebar}<main>${old}</main>`);
      page.doc.querySelector('a')!.addEventListener('click', () => {
        page.go('/c/conv-b', `<main>${mixed}</main>`);
        setTimeout(() => page.go('/c/conv-b', `<main>${target}</main>`), 900);
      });
      const opened = chatgptAdapter.openConversation!('https://chatgpt.com/c/conv-b')
        .then(() => page.doc.querySelector('main')!.innerHTML);
      await vi.runAllTimersAsync();
      expect(await opened).toBe(target);
    } finally {
      vi.useRealTimers();
    }
  });

  it('waits when the outgoing reply gains a tool step on the target route', async () => {
    vi.useFakeTimers();
    try {
      const page = installLivePage('/c/conv-a', `${sidebar}<main>${unit('u1')}${unit('step1')}</main>`);
      page.doc.querySelector('a')!.addEventListener('click', () => {
        location.pathname = '/c/conv-b';
        page.doc.querySelector('main')!.lastElementChild!.setAttribute('data-chatgpt-search-message-ids', 'step1 final');
        setTimeout(() => page.go('/c/conv-b', `<main>${unit('u2')}${unit('b1')}</main>`), 900);
      });

      const opened = chatgptAdapter.openConversation!('https://chatgpt.com/c/conv-b')
        .then(() => page.doc.querySelector('main')!.innerHTML);
      await vi.runAllTimersAsync();
      expect(await opened).toBe(unit('u2') + unit('b1'));
    } finally {
      vi.useRealTimers();
    }
  });

  it('accepts a new reply after a shared prompt when the message count stays the same', async () => {
    const page = installLivePage('/c/conv-a', `${sidebar}<main>${unit('shared')}${unit('a1')}</main>`);
    page.doc.querySelector('a')!.addEventListener('click', () => {
      page.go('/c/conv-b', `<main>${unit('shared')}${unit('b1')}</main>`);
    });

    await chatgptAdapter.openConversation!('https://chatgpt.com/c/conv-b', { pollMs: 0, timeoutMs: 100 });
    expect(location.pathname).toBe('/c/conv-b');
  });

  it('accepts a changed window with a shared first message and a new reply', async () => {
    const page = installLivePage('/c/conv-a', `${sidebar}<main>${unit('shared')}</main>`);
    page.doc.querySelector('a')?.addEventListener('click', () => {
      page.go('/c/conv-b', `<main>${unit('shared')}${unit('b1')}</main>`);
    });
    await chatgptAdapter.openConversation!('https://chatgpt.com/c/conv-b', { pollMs: 0, timeoutMs: 100 });
  });

  it.each([
    ['/c/conv-b', '/c/conv-b'],
    ['/c/conv-b', '/c/conv-b/'],
    ['/c/conv-b/', '/c/conv-b'],
  ])('clicks the Recents row for %s and waits for its messages on %s', async (target, path) => {
    const page = installLivePage('/c/conv-a', `${sidebar}<main>${unit('conv-a')}</main>`);
    page.doc.querySelector('a')?.addEventListener('click', () => page.go(path, `${sidebar}<main>${unit('conv-b')}</main>`));
    await chatgptAdapter.openConversation!(`https://chatgpt.com${target}`, { pollMs: 0, timeoutMs: 100 });
    expect(page.doc.querySelector('[data-chatgpt-search-message-ids]')?.getAttribute('data-chatgpt-search-message-ids')).toBe('conv-b');
  });

  it('does not resolve on the route change alone, only once the new turns have rendered', async () => {
    const page = installLivePage('/c/conv-a', `${sidebar}<main>${unit('conv-a')}</main>`);
    // The route flips at once but the turns mount a beat later.
    page.doc.querySelector('a')?.addEventListener('click', () => {
      page.go('/c/conv-b', `${sidebar}<main></main>`);
      setTimeout(() => {
        page.doc.querySelector('main')!.innerHTML = unit('conv-b');
      }, 20);
    });
    await chatgptAdapter.openConversation?.('https://chatgpt.com/c/conv-b', { pollMs: 5, timeoutMs: 500 });
    expect(page.doc.querySelector('[data-chatgpt-search-message-ids]')?.getAttribute('data-chatgpt-search-message-ids')).toBe('conv-b');
  });
});
