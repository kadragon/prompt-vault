import type { Conversation, Message, Role } from '../../core/conversation';
import {
  advanceScrollPort,
  delay,
  findScrollableAncestor,
  hasScrollMetrics,
  isPortClamped,
  type SidebarConversation,
} from '../../core/sidebar';
import { ownerDocument, sameConversationPath } from '../../core/dom';
import { ExtractionError } from '../../core/errors';
import {
  ERR_CLAUDE_ARTIFACT_AND_ATTACHMENT,
  ERR_CLAUDE_ARTIFACT_METADATA_UNREADABLE,
  ERR_CLAUDE_ARTIFACT_ORPHAN,
  ERR_CLAUDE_ARTIFACT_ROOT_UNRECOGNIZED,
  ERR_CLAUDE_COMPLETION_MARKER_MISSING,
  ERR_CONVERSATION_CHANGED,
  ERR_CLAUDE_NOT_RECENTS_PAGE,
  ERR_CLAUDE_NO_MESSAGES,
  ERR_CLAUDE_OPEN_LINK_MISSING,
  ERR_CLAUDE_OPEN_TIMED_OUT,
  ERR_CLAUDE_OPEN_URL_MALFORMED,
  ERR_CLAUDE_PROJECT_HOME_HISTORY_UNAVAILABLE,
  ERR_CLAUDE_PROJECT_HOME_MISMATCH,
  ERR_CLAUDE_PROJECT_HOME_TIMED_OUT,
  ERR_CLAUDE_PROJECT_HOME_URL_MISSING,
  ERR_CLAUDE_PROJECT_LIST_MISSING,
  ERR_CLAUDE_PROJECT_OPEN_LINK_MISSING,
  ERR_CLAUDE_PROJECT_OPEN_TIMED_OUT,
  ERR_CLAUDE_PROJECT_OPEN_URL_MALFORMED,
  ERR_CLAUDE_PROJECT_ROW_MALFORMED,
  ERR_CLAUDE_RECENTS_HISTORY_UNAVAILABLE,
  ERR_CLAUDE_RECENTS_LINKS_INCOMPLETE,
  ERR_CLAUDE_RECENTS_LINK_MISSING,
  ERR_CLAUDE_RECENTS_LIST_MISSING,
  ERR_CLAUDE_RECENTS_RETURN_TIMED_OUT,
  ERR_CLAUDE_RECENTS_ROW_MALFORMED,
  ERR_CLAUDE_SIDEBAR_MISSING,
  ERR_CLAUDE_STREAMING_SETTLE_TIMED_OUT,
  ERR_CLAUDE_TURN_INDEX_MISSING,
  ERR_SCROLL_TO_START_TIMED_OUT,
  ERR_TURNS_UNREADABLE,
  errClaudeFirstTurnsNeverLoadedMessage,
  errClaudeLastTurnsNeverLoadedMessage,
  errClaudeLinksUnreadableMessage,
  errClaudeTurnGapMessage,
  errClaudeUnreadableRowsMessage,
} from '../../strings';
import { blockToMarkdown, htmlToMarkdown } from '../../core/html-to-markdown';
import { escapeMarkdownBlock, escapeMarkdownText } from '../../core/markdown-escape';
import type { ConversationAdapter, LoadMoreOptions, OpenConversationOptions } from '../types';
import { matches, matchesProject, matchesRecents } from './matches';
import { selectors, TITLE_SUFFIX } from './selectors';

const PROVIDER = 'claude';

// Walk tuning for the virtualized message list. Claude keeps only a window of turn
// nodes in the DOM and RECYCLES them — scrolling to the top dropped the rendered count
// from 16 to 8 while surfacing different turns (verified live 2026-07-25) — so the walk
// steps through the viewport and accumulates, per docs/conventions.md. Turns are already
// client-side (the walk surfaced a contiguous index range without any server round-trip),
// so the per-step delay only has to cover a render frame, not a fetch. It is far shorter
// than the ChatGPT *sidebar* numbers, which pay for `#history` pagination.
const SCROLL_STEP_DELAY_MS = 150;
// Advance half a viewport per step so every region falls inside two consecutive windows
// and each turn is seen at least twice — once to record it, again to upgrade its content
// if the first sighting caught it mid-render.
const WALK_STEP_FRACTION = 0.5;
// Consecutive rounds pinned at an end before it counts as reached, so a single stalled
// frame is not mistaken for the end of the list.
const END_SETTLE_ROUNDS = 2;
// Hard anti-runaway ceiling, far above any real conversation's step count (the primary
// bound is derived from the live scroll height each iteration).
const WALK_ABSOLUTE_MAX_STEPS = 2000;
// How far back the walk looks to tell whether it is getting nearer to the bottom: 6 s, short
// against the 60 s stream bound. Growth in bursts seconds apart can look like a gain for a round, and
// the walk then runs to its scroll cap: ending late is safer than ending an export that would finish.
const WALK_TREND_ROUNDS = 40;
// A live response can remain at the bottom while it streams for tens of seconds. The
// measured stream marker is the completion signal, so the bottom dwell has a bound of its own,
// apart from the scroll-step count, while still refusing an unending stream.
const STREAM_SETTLE_MAX_STEPS = 400;
// The same bound as elapsed time, for the one-shot fallback. Its usual cause is a hidden tab,
// where browsers stretch timers to as long as a minute, so a count of rounds alone could hold
// the export for hours.
const STREAM_SETTLE_TIMEOUT_MS = STREAM_SETTLE_MAX_STEPS * SCROLL_STEP_DELAY_MS;
// Consecutive bottom-parked rounds with NO `streamMarker` anywhere in the message list before
// the walk gives up on the marker. `STREAM_SETTLE_MAX_STEPS` bounds a marker that is present but
// never settles; this bounds a marker that Claude renamed away entirely, which the settle bound
// would only surface after ~60s of scrolling. Sized against the measured window in which a row
// exists BEFORE its stream node mounts — ~1.2s (rows 6→8 at t=21455, stream nodes 3→4 at t=22631;
// docs/live-dom-verification.md → Claude → 2026-07-29). At the walk's own `SCROLL_STEP_DELAY_MS`
// that is ~3s of bottom-parked rounds, so a wrapper still mounting is never mistaken for a
// renamed attribute.
const STREAM_MARKER_ABSENT_MAX_ROUNDS = 20;
// How long a newest row holding nothing readable may still be an answer that is mounting. The same
// measured window sizes it: the row can exist ~1.2s before its marker does. Past it the row is
// taken for one this adapter cannot read, so the export names that cause within seconds, not after
// the 60s stream bound. Rounds and elapsed time both end it, because a hidden tab stretches rounds.
const ROW_MOUNT_MAX_ROUNDS = STREAM_MARKER_ABSENT_MAX_ROUNDS;
const ROW_MOUNT_TIMEOUT_MS = ROW_MOUNT_MAX_ROUNDS * SCROLL_STEP_DELAY_MS;

// Navigation-list tuning. Claude's measured sidebar/project surfaces are client-rendered;
// there is no verified server-paging contract to wait for. The loader therefore walks the
// nearest measured scroll ancestor in viewport-sized steps and stops only after the position
// clamps and the accumulated id set stays unchanged for a few rounds.
const NAV_SCROLL_STEP_FRACTION = 0.9;
const NAV_STABLE_ROUNDS = 3;
const NAV_ABSOLUTE_MAX_STEPS = 400;
const OPEN_POLL_MS = 150;
const OPEN_SETTLE_ROUNDS = 2;
const OPEN_TIMEOUT_MS = 15000;
// How long a return-to-list poll waits for one `history.back()` to land before rewinding
// another entry. A single `back()` assumes the member's open left exactly one history entry;
// a post-load URL rewrite or a redirect leaves two, and the poll would then burn the whole
// `OPEN_TIMEOUT_MS` on a target it can never reach. Sized well above the measured restore
// (`history.back()` re-rendered `/recents` with all 26 rows in 151 ms, 2026-08-11), so a merely
// slow SPA restore is never mistaken for a short rewind.
const RETURN_BACK_RETRY_MS = 3000;
// Total `back()` calls one return may make, retry included. Bounded because every extra step is
// a guess: past the entry the open actually pushed, rewinding further walks the user's own
// history. Three keeps the worst case one step beyond the two-entry shape this exists for.
const MAX_RETURN_BACK_STEPS = 3;
// The middle dot Claude renders between an artifact card's localized name and its format token
// (`문서·MD`, `ドキュメント·MD`, `文档·MD`). U+00B7 in every surveyed locale — ko-KR, ja-JP, zh-Hans
// and zh-Hant, measured 2026-10-15 — and no U+30FB or U+2022 anywhere. U+30FB is deliberately not
// accepted: it is the katakana dot Japanese uses inside compound words, so a ja name containing it
// would split into three parts and lose its normalization — see `artifactFormatToken`.
const ARTIFACT_KIND_SEPARATORS = /·/;

// Set when the project bulk panel first enumerates its measured home table. A project run
// opens several members sequentially; after the first click the table may be replaced by the
// chat route, so the next opener returns through the browser's existing SPA history entry
// before clicking the next verified table anchor.
let activeProjectHomeUrl: string | null = null;

// Claude's own icon-button classes, taken verbatim from its native header Share button
// (verified live 2026-07-25). Only two tokens are dropped, and only because they are wrong
// for THIS button rather than merely unused:
//   - `px-md` — horizontal padding for a *labeled* control; the export buttons are
//     icon-only squares.
//   - `aria-pressed:text-accent` — a toggle-button style; these buttons are not toggles and
//     never carry `aria-pressed`.
// The `disabled:` variants are deliberately KEPT: `runExport` (src/content/mount.ts) sets
// `disabled` on every button for the duration of an export, and on Claude that export is a
// two-pass scroll walk lasting seconds to minutes — these tokens are the only in-flight
// feedback the user gets. The cursor token is kept for the same reason: under Claude's
// `cds-reset` it is what restores an interactive cursor.
//
// Owned by the adapter (not the content layer) to keep provider CSS knowledge here; if
// Claude renames these tokens the buttons degrade to unstyled-but-functional.
const TOOLBAR_BUTTON_CLASS =
  'cds-reset group/btn relative isolate inline-flex shrink-0 items-center justify-center ' +
  'gap-1.5 whitespace-nowrap select-none cursor-[var(--cds-cursor-interactive)] ' +
  'aria-disabled:cursor-default data-[disabled]:cursor-default border-0 outline-none ' +
  'focus-visible:outline-hidden rounded h-control font-sans text-body font-medium ' +
  '[&:disabled:not([aria-busy])]:opacity-50 disabled:pointer-events-none ' +
  'transition-shadow duration-fast focus-visible:shadow-focus text-primary';

// The same captured Share-button tokens for the project / `/recents` "Download all" triggers,
// plus `px-md` — which the capture DOES carry and which the icon-only toolbar buttons drop only
// because it is a *labeled* control's horizontal padding (docs/live-dom-verification.md →
// 2026-07-25 → Native button classes). These triggers ARE labeled ("Download all"), so the
// padding applies to them. `aria-pressed:text-accent` stays excluded for both: neither button is
// a toggle. No token here is absent from the capture (AGENTS.md #5).
const LIST_TOOLBAR_BUTTON_CLASS = `${TOOLBAR_BUTTON_CLASS} px-md`;

/**
 * Claude adapter. Optional navigation members are limited to the measured sidebar,
 * Project-home and `/recents` DOM surfaces. The content layer gates each shared control on
 * the paired members being present, so an unmeasured track stays absent rather than
 * advertising a button it cannot service.
 */
export const claudeAdapter: ConversationAdapter = {
  provider: PROVIDER,
  matches,
  extract,
  toolbarMount,
  toolbarButtonClass: TOOLBAR_BUTTON_CLASS,
  toolbarAnchor,
  listConversations,
  openConversation,
  loadMoreConversations,
  matchesProject,
  listProjectConversations,
  openProjectConversation,
  openProjectHome,
  projectToolbarMount,
  projectToolbarButtonClass: LIST_TOOLBAR_BUTTON_CLASS,
  matchesRecents,
  listRecentsConversations,
  openRecentsConversation,
  loadMoreRecentsConversations,
  openRecentsHome,
  recentsToolbarMount,
  recentsToolbarButtonClass: LIST_TOOLBAR_BUTTON_CLASS,
};

/**
 * The header action bar holding Claude's native Share control — the injection point for
 * the export buttons. All Claude DOM knowledge lives in this adapter
 * (docs/conventions.md), so the content layer asks for the mount point instead of
 * hardcoding a selector. Null when the header has not rendered yet or the markup
 * changed; the caller then falls back to a non-overlapping overlay.
 */
function toolbarMount(root: ParentNode = document): Element | null {
  return root.querySelector(selectors.headerActions);
}

/**
 * The native Share button — the export buttons are placed immediately to its left,
 * beside it rather than replacing it. Null when Share has not rendered; the content
 * layer then mounts at the front of the header bar.
 */
function toolbarAnchor(root: ParentNode = document): Element | null {
  return root.querySelector(selectors.shareButton);
}

/**
 * Enumerate the measured recent-chat links in Claude's persistent sidebar. The map is keyed
 * by the stable `/chat/<id>` path so duplicate anchors (for example an active row rendered
 * twice during a transition) never create duplicate checklist entries.
 *
 * No `aside` at ALL is a markup change, not an empty account, and the two must not look alike:
 * the bulk panel renders the same empty state for an empty list either way, so a dead selector
 * would read to the user as "you have no conversations" (AGENTS.md #4 is satisfied for the
 * download, not for the list). An `aside` that exists and simply carries no chat link IS the
 * empty account and still returns `[]`.
 */
function listConversations(root: ParentNode = document): SidebarConversation[] {
  const sidebar = requireSidebar(root);
  return collectNavigationConversations(
    sidebar.querySelectorAll(selectors.sidebarConversationLink),
    documentOrigin(root),
    'sidebar',
  );
}

/**
 * Read a row's out-of-turn markers, letting only a CONVERSATION row fail the export.
 *
 * Both marker readers throw on malformed markup, and both scan surfaces where `root` is the
 * whole live document — `data-index` is a generic virtualizer attribute, not a message-list
 * marker. Ungated, an artifact-shaped node outside the message list (Claude's artifact side
 * panel, any other indexed widget) would abort an otherwise working export, which is exactly
 * what the `messageArticle` gate below the marker scan was written to prevent. Gating the
 * FAILURE rather than the scan keeps that protection without narrowing what is read:
 * `messageArticle` was measured on every indexed message row (112/112 across four
 * conversations, including the attachment-only row).
 */
function readRowMarkers(el: Element): { artifact: string; files: string } | null {
  let markers: { artifact: string; files: string };
  try {
    markers = { artifact: artifactMarkers(el), files: attachmentMarkers(el) };
  } catch (error) {
    if (el.querySelector(selectors.messageArticle)) throw error;
    return null;
  }
  // `readRows` picks `artifact ? 'assistant' : 'user'`, which is only sound because the
  // two markers are mutually exclusive in the measured DOM: `attachmentMarkers` claims a row
  // only through the user-exclusive `action-bar-edit`, while `artifactMarkers` requires the row
  // to carry the assistant's `.standard-markdown`. Nothing enforced that, so a row carrying both
  // exported the user's `[File: …]` markers as ASSISTANT content — silently wrong attribution,
  // which AGENTS.md #4 rules out. The combination cannot occur in the measured markup, so
  // reaching here is proof it changed.
  //
  // Deliberately OUTSIDE the `messageArticle` gate above, unlike the reader failures. That gate
  // exists because a lone artifact-shaped node can appear outside the message list (the artifact
  // side panel), and one stray node must not abort a working export. This condition cannot be
  // produced that way: it needs an assistant prose container AND the user-exclusive edit control
  // AND a well-formed card AND a named tile, all in one subtree. Gating it would instead make
  // the check depend on `role="article"` surviving the very markup change that triggered it.
  if (markers.artifact && markers.files) {
    throw new ExtractionError(ERR_CLAUDE_ARTIFACT_AND_ATTACHMENT);
  }
  return markers;
}

/**
 * The aside that actually holds the recent-chat links. Claude localizes the aside's
 * `aria-label`, so the label is never matched; the anchors it contains are the
 * locale-independent half of the same 2026-08-09 measurement. An aside without any chat
 * link is a legitimately empty list, so the last aside is returned as the surface to walk
 * only when no aside carries links — the caller then simply enumerates nothing.
 */
function resolveSidebar(root: ParentNode = document): Element | null {
  const asides = Array.from(root.querySelectorAll(selectors.sidebar));
  return asides.find((aside) => aside.querySelector(selectors.sidebarConversationLink)) ?? asides.at(-1) ?? null;
}

/**
 * `resolveSidebar`, but a missing sidebar fails loud instead of resolving to an empty list.
 * Used by the two enumerating members; `findSidebarAnchor` deliberately keeps the nullable
 * form because `openConversation` owns its own per-conversation wording for that case.
 */
function requireSidebar(root: ParentNode = document): Element {
  const sidebar = resolveSidebar(root);
  if (!sidebar) {
    throw new ExtractionError(ERR_CLAUDE_SIDEBAR_MISSING);
  }
  return sidebar;
}

/**
 * The `<main>` table that holds project conversations. A `/chat/<id>` page can render an
 * assistant markdown table inside `<main>`, and a project home may render knowledge/file
 * tables of its own, so the chat anchors — not document order — decide which table is the
 * conversation list. The first table is still returned when none carries an anchor, so a
 * project list whose rows lost their links stays a visible failure instead of an empty list.
 *
 * The empty project is NOT distinguished here — `listProjectConversations` does it, and it checks
 * for stranded conversation links before it trusts this resolver's fallback. That split matters:
 * the project measured empty on 2026-08-11 held no knowledge documents and so rendered no table at
 * all, but a project that has documents and no conversations plausibly renders a document table
 * this function would hand back as the list. Deciding it here would mean guessing which kind of
 * table it is; deciding it there needs only the absence of any conversation link.
 */
function resolveProjectTable(root: ParentNode = document): Element | null {
  return resolveListTable(root, selectors.projectTable, selectors.projectConversationLink);
}

function resolveListTable(root: ParentNode, tableSelector: string, linkSelector: string): Element | null {
  // history.back() can restore the list URL before the previous answer disappears.
  const tables = Array.from(root.querySelectorAll(tableSelector)).filter((table) => !table.closest(selectors.turn));
  return tables.find((table) => table.querySelector(linkSelector)) ?? tables[0] ?? null;
}

/**
 * Enumerate the measured Project-home table. Every observed row had one chat anchor in its
 * only cell; a row without one is a visible structural failure rather than a silently
 * shortened project list. No load-more member is supplied for this track because paging was
 * not observed live.
 */
function listProjectConversations(root: ParentNode = document): SidebarConversation[] {
  const pageUrl = ownerDocument(root)?.defaultView?.location?.href ?? '';
  const onProjectRoute = Boolean(pageUrl) && matchesProject(pageUrl);
  if (onProjectRoute) activeProjectHomeUrl = pageUrl;
  // Chat links outside both measured regions are list drift, never an empty project.
  if (onProjectRoute) {
    const mainLinks = new Set(root.querySelectorAll(selectors.projectMainConversationLink));
    const stranded = Array.from(root.querySelectorAll(selectors.projectConversationLink))
      .some((link) => !mainLinks.has(link) && !link.closest(selectors.sidebar));
    if (stranded) throw new ExtractionError(ERR_CLAUDE_PROJECT_LIST_MISSING);
  }
  // The EMPTY project, decided before any table is trusted. A project home that has rendered and
  // holds no conversation link at all in `main` has no conversations — whether or not it renders a
  // table. That "whether or not" is the point: the project measured empty on 2026-08-11 held no
  // documents and rendered no `main table`, but a project WITH knowledge documents and no
  // conversations plausibly renders a document table, which `resolveProjectTable`'s first-table
  // fallback would hand back as the list and the row contract below would then reject — the exact
  // "a table row did not contain exactly one conversation link" error this fix exists to remove,
  // surviving in the one shape the measurement could not see. Keying on the absence of links
  // rather than the absence of a table covers both shapes without guessing what a table holds.
  //
  // Scoped to `main` via `projectMainConversationLink`: document-wide this would match the app
  // shell's `aside`, which carries up to 20 recent-chat links on every measured route, and every
  // empty project would fail for every account that has any history at all.
  //
  // `projectShell` is what keeps this from swallowing an unrendered page. Measured 2026-08-11: it
  // is present on both an empty and a populated project home, and absent on `/chat/<id>`. Reporting
  // an unrendered page as `[]` would be the silent failure AGENTS.md #4 forbids — downstream it is
  // the bulk panel's "no conversations" state, which a user cannot tell apart from a full project
  // reported as empty.
  //
  // Residual, measured rather than assumed: on a populated project the shell appears at ~104 ms and
  // the table plus its links at ~520 ms (2026-08-11, 4-member project, SPA navigation), so there is
  // a ~350 ms window that looks exactly like an empty project. It is not reachable through the UI —
  // the native trigger mounts on the table itself, and the overlay fallback waits out a 3 s grace
  // (`src/content/index.ts`), an order of magnitude beyond the measured window. A hydration slower
  // than that grace would report a populated project as empty; no DOM signal distinguishes the two,
  // which is recorded in docs/live-dom-verification.md rather than papered over.
  const homeRendered = Boolean(root.querySelector(selectors.projectShell));
  const anyConversationLink = Boolean(root.querySelector(selectors.projectMainConversationLink));
  if (onProjectRoute && homeRendered && !anyConversationLink) return [];

  const table = resolveProjectTable(root);
  if (!table) {
    // Not the empty project (that returned above), so on a project route this is a page that has
    // not rendered the project home, or one whose list drifted away entirely while its links are
    // gone too. Both are markup this adapter no longer recognizes, and both fail loud. Off a
    // project route (a caller probing an arbitrary document) an empty list stays honest.
    if (onProjectRoute) {
      throw new ExtractionError(ERR_CLAUDE_PROJECT_LIST_MISSING);
    }
    return [];
  }

  const rows = Array.from(table.querySelectorAll(selectors.projectRow));
  const links: Element[] = [];
  for (const row of rows) {
    const rowLinks = Array.from(row.querySelectorAll(selectors.projectConversationLink));
    if (rowLinks.length !== 1) {
      throw new ExtractionError(ERR_CLAUDE_PROJECT_ROW_MALFORMED);
    }
    links.push(rowLinks[0]);
  }
  return collectNavigationConversations(links, documentOrigin(root), 'project');
}

/**
 * Mount the project trigger beside the measured table. Returning its parent keeps the
 * generic content layer from inserting a non-table `<div>` into `<tbody>`.
 *
 * Null on an EMPTY project, which renders no table to sit beside (measured 2026-08-11). The
 * content layer's overlay fallback places the trigger there instead, so the empty project still
 * gets a button — and the panel it opens now shows the empty state rather than an error.
 */
function projectToolbarMount(root: ParentNode = document): Element | null {
  return resolveProjectTable(root)?.parentElement ?? null;
}

/** The human label carried by a measured navigation anchor. */
function navigationTitle(anchor: Element): string {
  return (anchor.getAttribute('aria-label') ?? anchor.textContent ?? '').trim();
}

/**
 * Fold measured navigation anchors into an ordered id map.
 *
 * An individual anchor that cannot be read — a nested path like `/chat/<id>/share`, or an
 * icon-only link with no accessible name — is SKIPPED rather than rejecting the whole list.
 * The all-or-nothing contract this replaces let one such anchor block exporting every other
 * conversation, which is a far likelier outcome of ordinary Claude UI churn than a wholesale
 * markup change. What is preserved is the half that matters: a surface that rendered anchors
 * and resolved NONE of them still fails loud, so the bulk panel can never show a silently
 * empty list where conversations exist (AGENTS.md #4). Zero anchors is not that case — it is
 * the empty account, and its caller has already proved the sidebar itself is there.
 */
function collectNavigationConversations(
  links: Iterable<Element>,
  origin: string,
  surface: 'sidebar' | 'project' | 'recents',
): SidebarConversation[] {
  const acc = new Map<string, SidebarConversation>();
  let seen = 0;
  for (const anchor of links) {
    seen++;
    const href = anchor.getAttribute('href');
    const resolved = href ? resolveConversationHref(href, origin) : null;
    const title = navigationTitle(anchor);
    if (!resolved || !title) continue;
    if (!acc.has(resolved.id)) acc.set(resolved.id, { id: resolved.id, title, url: resolved.url });
  }
  if (seen > 0 && acc.size === 0) {
    throw new ExtractionError(errClaudeLinksUnreadableMessage(surface));
  }
  return [...acc.values()];
}

/** Split a measured Claude conversation href into its stable id and canonical absolute URL. */
function resolveConversationHref(href: string, origin: string): { id: string; url: string } | null {
  try {
    const parsed = new URL(href, origin);
    const match = parsed.pathname.match(/^\/chat\/([^/]+)\/?$/);
    if (!match) return null;
    const id = match[1];
    return { id, url: `${origin}/chat/${id}` };
  } catch {
    return null;
  }
}

function documentOrigin(root: ParentNode): string {
  const origin = ownerDocument(root)?.defaultView?.location?.origin;
  return origin && origin !== 'null' ? origin : 'https://claude.ai';
}

/** One list a conversation can be opened from, and what a failure is called there. */
interface ConversationList {
  /**
   * Get the list on screen if it is not, and return the link to the conversation, or null.
   * Throws its own error when the way back to the list fails.
   */
  findLink: (id: string, pollMs: number, timeoutMs: number) => Promise<HTMLAnchorElement | null>;
  urlMalformed: string;
  linkMissing: string;
  timedOut: string;
}

/**
 * Open a listed conversation in place and wait for both the target route and a
 * replacement of the outgoing turns. Clicking the verified anchor keeps the shared bulk panel
 * alive across Claude's SPA navigation; assigning `location` would reload it away.
 */
async function openFromList(
  list: ConversationList,
  url: string,
  { pollMs = OPEN_POLL_MS, timeoutMs = OPEN_TIMEOUT_MS }: OpenConversationOptions,
): Promise<void> {
  const target = resolveConversationHref(url, location.origin);
  if (!target) {
    throw new ExtractionError(list.urlMalformed);
  }

  if (sameConversationPath(location.pathname, `/chat/${target.id}`) && hasRenderedMessages()) return;

  const anchor = await list.findLink(target.id, pollMs, timeoutMs);
  if (!anchor) {
    throw new ExtractionError(list.linkMissing);
  }

  // Taken only now: finding the link can take seconds, and a chat that changed meanwhile would
  // look like the target having replaced it.
  const outgoing = renderedTurns();
  const settledBeforeClick = streamState(document) === 'settled';
  anchor.click();
  if (await waitForOpenedConversation(target.id, outgoing, settledBeforeClick, pollMs, timeoutMs)) return;
  throw new ExtractionError(list.timedOut);
}

/** The link to conversation `id` among the `linkSelector` matches in `surface`, or null. */
function findConversationLink(surface: Element | null, linkSelector: string, id: string): HTMLAnchorElement | null {
  if (!surface) return null;
  for (const anchor of surface.querySelectorAll<HTMLAnchorElement>(linkSelector)) {
    const href = anchor.getAttribute('href');
    const resolved = href ? resolveConversationHref(href, location.origin) : null;
    if (resolved?.id === id) return anchor;
  }
  return null;
}

/** Open a conversation from the persistent sidebar. */
async function openConversation(url: string, opts: OpenConversationOptions = {}): Promise<void> {
  await openFromList(
    {
      // Reveal before giving up. `findSidebarAnchor` only ever sees anchors already rendered, and
      // the 2026-08-09 measurement (20 links, no recycling) attests that today's sidebar renders
      // them all — but says nothing about a much longer one. Stepping the measured scroll port once
      // is the same walk the panel's own "Load more" performs, so a target below the fold is
      // materialized rather than reported as missing. One retry, not a loop: the loader already
      // walks to the end of the port itself, so a second pass could only repeat the first.
      findLink: async (id, pollMs, timeoutMs) =>
        findSidebarAnchor(id) ?? (await revealSidebarAnchor(id, pollMs, timeoutMs)),
      urlMalformed: ERR_CLAUDE_OPEN_URL_MALFORMED,
      linkMissing: ERR_CLAUDE_OPEN_LINK_MISSING,
      timedOut: ERR_CLAUDE_OPEN_TIMED_OUT,
    },
    url,
    opts,
  );
}

function renderedTurns() {
  return Array.from(document.querySelectorAll(selectors.turn), (node) => ({ node, text: node.textContent }));
}

/**
 * The route can move before the outgoing chat disappears. Never settle on the
 * unchanged view. A remount can repeat the same text, and a reused node can
 * change text without changing its length. Allow a shared prompt only after
 * the answers have been replaced and the changed view has settled. A reused
 * answer still showing all of its old text can be an outgoing stream.
 */
async function waitForOpenedConversation(
  id: string,
  outgoing: ReturnType<typeof renderedTurns>,
  settledBeforeClick: boolean,
  pollMs: number,
  timeoutMs: number,
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  const before = new Map(outgoing.map(({ node, text }) => [node, text]));
  let previous = outgoing;
  let stable = 0;
  while (Date.now() < deadline) {
    await delay(pollMs);
    const turns = sameConversationPath(location.pathname, `/chat/${id}`) ? renderedTurns() : [];
    const changed = turns.filter(({ node, text }) => before.get(node) !== text);
    const answersReplaced = turns.every(({ node, text }) => {
      const old = before.get(node);
      return roleOf(node) === 'user' || old === undefined || (text !== old && !(old && text?.startsWith(old)));
    });
    const allChanged = changed.length > 0 && changed.length === turns.length;
    if (allChanged && answersReplaced) return true;
    // A different prompt can get a longer answer with the same opening.
    // Require a settled answer on both sides of the click and a stable view.
    const settledReplacement = allChanged && settledBeforeClick &&
      turns.some(({ node }) => roleOf(node) === 'user') && streamState(document) === 'settled';
    const same = turns.length === previous.length && turns.every(
      ({ node, text }, i) => node === previous[i].node && text === previous[i].text,
    );
    stable = changed.length && (answersReplaced || settledReplacement) && same ? stable + 1 : 0;
    if (stable >= OPEN_SETTLE_ROUNDS) return true;
    previous = turns;
  }
  return false;
}

/**
 * Walk the sidebar's scroll port once so a target below the fold is rendered, then look again.
 * Returns null when the walk surfaced nothing new — the caller turns that into its own skip
 * error. A failure inside the walk is swallowed on purpose: this runs only when the anchor was
 * already missing, so the caller's "link was not found" is the accurate report either way, and
 * letting a scroll problem replace it would blame the wrong thing.
 */
async function revealSidebarAnchor(
  id: string,
  stepDelayMs: number,
  timeoutMs: number,
): Promise<HTMLAnchorElement | null> {
  try {
    // `pollMs` is the caller's own render-frame budget and matches this loader's default, so the
    // reveal walk paces itself exactly as it does today while staying drivable from a test.
    //
    // The step budget is derived from the caller's own `timeoutMs` rather than left at the
    // loader's default. That default (`NAV_ABSOLUTE_MAX_STEPS`) is sized for a user-initiated
    // "Load more" click, where 400 steps is a deliberate ceiling; here it runs BEFORE
    // `waitForOpenedConversation` starts its clock, so an unsettled sidebar could spend ~60s
    // outside the timeout the caller asked for — once per conversation across a bulk export.
    await loadMoreConversations(document, {
      stepDelayMs,
      maxSteps: Math.max(1, Math.floor(timeoutMs / Math.max(1, stepDelayMs))),
    });
  } catch {
    return null;
  }
  return findSidebarAnchor(id);
}

function findSidebarAnchor(id: string): HTMLAnchorElement | null {
  return findConversationLink(resolveSidebar(document), selectors.sidebarConversationLink, id);
}

/** Open a Project member through the same measured `/chat/<id>` route and wait for its render. */
async function openProjectConversation(url: string, opts: OpenConversationOptions = {}): Promise<void> {
  await openFromList(
    {
      findLink: async (id, pollMs, timeoutMs) => {
        // The ROUTE decides whether the project home still has to be restored. A rendered table is
        // not proof of it: an assistant markdown table also matches `main table` from a `/chat/<id>`
        // page, which would skip the return and fail every remaining member of the batch.
        if (!matchesProject(currentPageUrl())) {
          await returnToProjectHome(activeProjectHomeUrl, pollMs, timeoutMs);
        }
        return findConversationLink(resolveProjectTable(document), selectors.projectConversationLink, id);
      },
      urlMalformed: ERR_CLAUDE_PROJECT_OPEN_URL_MALFORMED,
      linkMissing: ERR_CLAUDE_PROJECT_OPEN_LINK_MISSING,
      timedOut: ERR_CLAUDE_PROJECT_OPEN_TIMED_OUT,
    },
    url,
    opts,
  );
}

/**
 * A redirect can leave the list more than one history entry back. Retry only while off
 * its route: once there, a slow list needs time to render and another back() would leave it.
 * Each track decides which route and content count, and reports its own localized errors.
 */
async function rewindToList(
  onListRoute: () => boolean,
  listReady: () => boolean,
  pollMs: number,
  timeoutMs: number,
): Promise<'ready' | 'history-unavailable' | 'timed-out'> {
  // An already-open list must never start rewinding, even if the route changes during the wait.
  let rewind: (() => void) | null = null;
  let backSteps = 0;
  let lastBackAt = 0;
  if (!onListRoute()) {
    const historyObject = ownerDocument(document)?.defaultView?.history ?? globalThis.history;
    if (!historyObject?.back) return 'history-unavailable';
    rewind = historyObject.back.bind(historyObject);
    rewind();
    backSteps = 1;
    lastBackAt = Date.now();
  }

  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    await delay(pollMs);
    if (onListRoute()) {
      if (listReady()) return 'ready';
      continue;
    }
    if (rewind && backSteps < MAX_RETURN_BACK_STEPS && Date.now() - lastBackAt >= RETURN_BACK_RETRY_MS) {
      rewind();
      backSteps++;
      lastBackAt = Date.now();
    }
  }
  return 'timed-out';
}

/** Return to the cached measured project home before opening another project member. */
async function returnToProjectHome(homeUrl: string | null, pollMs: number, timeoutMs: number): Promise<void> {
  if (!homeUrl) {
    throw new ExtractionError(ERR_CLAUDE_PROJECT_HOME_URL_MISSING);
  }
  const homePath = new URL(homeUrl, location.origin).pathname;
  const result = await rewindToList(
    () => sameConversationPath(currentPageUrlPath(), homePath),
    () => resolveProjectTable(document) !== null,
    pollMs,
    timeoutMs,
  );
  if (result === 'history-unavailable') throw new ExtractionError(ERR_CLAUDE_PROJECT_HOME_HISTORY_UNAVAILABLE);
  if (result === 'timed-out') throw new ExtractionError(ERR_CLAUDE_PROJECT_HOME_TIMED_OUT);
}

/** Optional project-track return hook used by the generic bulk driver after the batch. */
async function openProjectHome(homeUrl: string, opts: OpenConversationOptions = {}): Promise<void> {
  const { pollMs = OPEN_POLL_MS, timeoutMs = OPEN_TIMEOUT_MS } = opts;
  const targetPath = new URL(homeUrl, location.origin).pathname;
  if (sameConversationPath(location.pathname, targetPath) && resolveProjectTable(document)) return;
  await returnToProjectHome(homeUrl, pollMs, timeoutMs);
  if (!sameConversationPath(location.pathname, targetPath)) {
    throw new ExtractionError(ERR_CLAUDE_PROJECT_HOME_MISMATCH);
  }
}

// --- `/recents` bulk track ---------------------------------------------------------
// Claude's sidebar renders only its newest 20 conversations, so the history track offered on
// a `/chat/<id>` page can never reach the rest. `/recents` is the complete list (26 rows against
// the sidebar's 20 on the same page, measured 2026-08-11), and it is structurally the project
// home again: a `main table` of `/chat/<id>` anchors, opened by clicking a row and returned to
// with `history.back()`. This track therefore reuses the project track's machinery rather than
// re-deriving it, and only its user-visible label differs (see `DOWNLOAD_RECENTS_BULK_ARIA_LABEL`
// in src/strings.ts) — "project" is the wrong word for the whole history.
//
// The extension never NAVIGATES to `/recents`: nothing in the DOM links to it (no
// `a[href="/recents"]` exists, and the two "View all" entry points are `<button>`s with only
// localized text to match on), and assigning `location` would reload the page and destroy an
// open bulk panel. The trigger is offered ON `/recents` instead.

/**
 * The `<main>` table holding the `/recents` list. Mirrors `resolveProjectTable`: the chat
 * anchors, not document order, decide which table is the conversation list, and the first table
 * is still returned when none carries an anchor so a list whose rows lost their links stays a
 * visible failure instead of an empty one.
 */
function resolveRecentsTable(root: ParentNode = document): Element | null {
  return resolveListTable(root, selectors.recentsTable, selectors.recentsConversationLink);
}

/**
 * Enumerate the measured history table. Conversation rows carry exactly one chat anchor;
 * the 2026-10-05 /chats and /recents observations also showed a blank 1px spacer and
 * three-cell Skeleton loading rows. Only those narrow exceptions are skipped; all other
 * anchorless or ambiguous rows remain visible structural failures.
 *
 * No table at all ON the `/recents` route fails loud, for the same reason as
 * `listProjectConversations`: downstream, `[]` is the bulk panel's "no conversations" state,
 * which a user cannot tell apart from their whole history being reported as empty (AGENTS.md #4).
 * `/recents` has no empty-state marker measured to separate a rendered-but-empty page from an
 * unrendered one — an account with zero conversations is `[unknown — read
 * docs/live-dom-verification.md to verify]` — so the loud direction is taken for both. Off-route
 * (a caller probing an arbitrary document) an empty list stays the honest answer.
 */
function listRecentsConversations(root: ParentNode = document): SidebarConversation[] {
  const snapshot = readRecentsConversations(root);
  if (snapshot.loading && snapshot.conversations.length === 0) {
    throw new ExtractionError(ERR_CLAUDE_RECENTS_LIST_MISSING);
  }
  return snapshot.conversations;
}

function readRecentsConversations(root: ParentNode): ListSnapshot {
  const pageUrl = ownerDocument(root)?.defaultView?.location?.href ?? '';
  const table = resolveRecentsTable(root);
  if (!table) {
    if (pageUrl && matchesRecents(pageUrl)) {
      throw new ExtractionError(ERR_CLAUDE_RECENTS_LIST_MISSING);
    }
    return { conversations: [], loading: false };
  }

  const links: Element[] = [];
  let loading = false;
  let spacer = false;
  for (const row of Array.from(table.querySelectorAll(selectors.recentsRow))) {
    const rowLinks = Array.from(row.querySelectorAll(selectors.recentsConversationLink));
    if (rowLinks.length === 0) {
      const cells = Array.from(row.children);
      const noControls = !row.querySelector(selectors.recentsRowControl);
      // Exact measured blank row: one empty TD, inline 1px height, no children or controls.
      if ((row as HTMLElement).style.height === '1px' && cells.length === 1 &&
          cells[0].tagName === 'TD' && cells[0].children.length === 0 &&
          !row.textContent?.trim() && noControls) {
        spacer = true;
        continue;
      }
      const skeletons = Array.from(row.querySelectorAll(selectors.recentsSkeleton));
      // Status labels are localized. Remove only the measured loading nodes before checking
      // remaining content, so arbitrary anchorless rows cannot disappear as loading.
      if (cells.length === 3 && cells.every((cell) => cell.tagName === 'TD') &&
          skeletons.length === 2 && noControls) {
        const remaining = row.cloneNode(true) as Element;
        for (const skeleton of remaining.querySelectorAll(selectors.recentsSkeleton)) skeleton.remove();
        if (!remaining.textContent?.trim()) {
          loading = true;
          continue;
        }
      }
    }
    if (rowLinks.length !== 1) {
      throw new ExtractionError(ERR_CLAUDE_RECENTS_ROW_MALFORMED);
    }
    links.push(rowLinks[0]);
  }
  const origin = documentOrigin(root);

  // `collectNavigationConversations` SKIPS an anchor it cannot read — a nested path, or a link with
  // no accessible name — and only throws when it resolved NONE. That degradation is right for the
  // sidebar, which never claimed to be the whole history anyway. It is wrong here: this list IS the
  // completeness claim the entire `/recents` track exists to make, so 26 rows silently exporting as
  // 24 is the AGENTS.md #4 failure, and it would contradict the exactly-one-anchor row contract
  // enforced immediately above. Counted per anchor rather than by comparing list lengths, because
  // the helper also DEDUPES: two rows pointing at one conversation is a legitimate short list, an
  // unreadable anchor is not.
  const unreadable = links.filter((anchor) => {
    const href = anchor.getAttribute('href');
    return !(href && resolveConversationHref(href, origin)) || !navigationTitle(anchor);
  }).length;
  if (unreadable > 0) {
    throw new ExtractionError(ERR_CLAUDE_RECENTS_LINKS_INCOMPLETE);
  }
  return {
    conversations: collectNavigationConversations(links, origin, 'recents'),
    loading: loading || spacer,
  };
}

/**
 * Mount the `/recents` trigger beside the measured table — its parent, which was measured as a
 * plain `div` whose only child is the table, the same mount shape `projectToolbarMount` uses.
 * Returning the parent keeps the generic content layer from inserting a non-table `<div>` into
 * `<tbody>`. Null before the table renders; the content layer's overlay fallback covers that.
 */
function recentsToolbarMount(root: ParentNode = document): Element | null {
  return resolveRecentsTable(root)?.parentElement ?? null;
}

/** A table containing only loading rows has not restored the selectable history yet. */
function hasReadableRecentsConversations(): boolean {
  return Boolean(resolveRecentsTable(document)) && readRecentsConversations(document).conversations.length > 0;
}

/** Open a `/recents` member through the measured `/chat/<id>` route and wait for its render. */
async function openRecentsConversation(url: string, opts: OpenConversationOptions = {}): Promise<void> {
  await openFromList(
    {
      findLink: async (id, pollMs, timeoutMs) => {
        // As for a project, the ROUTE decides whether `/recents` still has to be restored, never a
        // rendered table.
        if (!matchesRecents(currentPageUrl()) || !hasReadableRecentsConversations()) {
          await returnToRecents(pollMs, timeoutMs);
        }
        return findConversationLink(resolveRecentsTable(document), selectors.recentsConversationLink, id);
      },
      urlMalformed: ERR_CLAUDE_OPEN_URL_MALFORMED,
      linkMissing: ERR_CLAUDE_RECENTS_LINK_MISSING,
      timedOut: ERR_CLAUDE_OPEN_TIMED_OUT,
    },
    url,
    opts,
  );
}

/** Member opens accept either history alias; the final return honors its supplied home URL. */
function isRecentsHomeRoute(expectedPath?: string): boolean {
  return matchesRecents(currentPageUrl()) &&
    (expectedPath === undefined || location.pathname.replace(/\/$/, '') === expectedPath);
}

/** Wait for readable rows on either history alias, or the originating path on final return. */
async function returnToRecents(pollMs: number, timeoutMs: number, expectedPath?: string): Promise<void> {
  const result = await rewindToList(
    () => isRecentsHomeRoute(expectedPath),
    hasReadableRecentsConversations,
    pollMs,
    timeoutMs,
  );
  if (result === 'history-unavailable') throw new ExtractionError(ERR_CLAUDE_RECENTS_HISTORY_UNAVAILABLE);
  if (result === 'timed-out') throw new ExtractionError(ERR_CLAUDE_RECENTS_RETURN_TIMED_OUT);
}

/** Optional return hook used by the generic bulk driver after the batch (back to `/recents`). */
async function openRecentsHome(homeUrl: string, opts: OpenConversationOptions = {}): Promise<void> {
  const { pollMs = OPEN_POLL_MS, timeoutMs = OPEN_TIMEOUT_MS } = opts;
  if (!matchesRecents(homeUrl)) {
    throw new ExtractionError(ERR_CLAUDE_NOT_RECENTS_PAGE);
  }
  const expectedPath = new URL(homeUrl).pathname.replace(/\/$/, '');
  if (isRecentsHomeRoute(expectedPath) && hasReadableRecentsConversations()) return;
  await returnToRecents(pollMs, timeoutMs, expectedPath);
}

/**
 * Walk the `/recents` list so nothing below the fold is missed, accumulating across rounds.
 *
 * The measured page did not page or recycle — 26/26 rows held across a 12-round walk — so this
 * normally returns after the port clamps, exactly what the sidebar loader does. It exists anyway
 * because that measurement was taken at 26 conversations and says nothing about a much larger
 * account, and `onIncomplete` is kept for the same reason: a walk that hits the step cap while
 * rows are still appearing resolves with what it has AND signals that the list may be short,
 * rather than presenting a truncated history as complete (AGENTS.md #4). Throwing instead would
 * discard every conversation the walk did find (see `walkConversationList`).
 */
async function loadMoreRecentsConversations(
  root: ParentNode = document,
  options: LoadMoreOptions = {},
): Promise<SidebarConversation[]> {
  const table = resolveRecentsTable(root);
  // Same fail-loud/empty split as `listRecentsConversations`, delegated to it so the two agree.
  if (!table) return listRecentsConversations(root);

  // The measured port (`.dframe-pane-scroller`) is an ANCESTOR of the table, so the table is the
  // right place to start looking — unlike the sidebar, whose loader has to start from a link
  // because its outer aside is a non-scrolling layout shell.
  const container = findScrollableAncestor(table);
  const initial = readRecentsConversations(root);
  if (container.scrollHeight <= container.clientHeight && !initial.loading) return initial.conversations;

  // Re-enumerated from `root` each round rather than from the table captured above, so a list
  // that re-renders its table while paging is still read.
  return walkConversationList(container, () => readRecentsConversations(root), options);
}

function currentPageUrlPath(): string {
  return location.pathname;
}

/** The current route as an absolute URL, so the route gates share `matchesProject`'s parser. */
function currentPageUrl(): string {
  return `${location.origin}${currentPageUrlPath()}`;
}

function hasRenderedMessages(): boolean {
  return document.querySelector(selectors.turn) !== null;
}

/**
 * Load all currently-rendered sidebar rows by stepping the measured recent-chat scroll port.
 * Claude's 2026-08-09 measurement showed no server paging or load-more control, so this
 * loader never claims an unmeasured page-size contract and simply returns the accumulated
 * anchors once the port clamps.
 */
async function loadMoreConversations(
  root: ParentNode = document,
  options: LoadMoreOptions = {},
): Promise<SidebarConversation[]> {
  const sidebar = requireSidebar(root);

  // The measured aside is a 953px layout shell; its nested recent-chat port is the actual
  // 564px scroll container. Start from a verified conversation anchor so the nearest scrolling
  // ancestor is selected instead of treating the non-scrolling aside as the whole list.
  const firstLink = sidebar.querySelectorAll(selectors.sidebarConversationLink)[0] ?? null;
  const linkContainer = firstLink ? findScrollableAncestor(firstLink) : null;
  const container =
    linkContainer && hasScrollMetrics(linkContainer) && linkContainer.scrollHeight > linkContainer.clientHeight
      ? linkContainer
      : findScrollableAncestor(sidebar);
  if (container.scrollHeight <= container.clientHeight) return listConversations(root);

  return walkConversationList(
    container,
    () => ({
      conversations: collectNavigationConversations(
        sidebar.querySelectorAll(selectors.sidebarConversationLink),
        documentOrigin(root),
        'sidebar',
      ),
      loading: false,
    }),
    options,
  );
}

/** One read of a rendered list. `loading` means rows are still owed, so the walk must not settle. */
interface ListSnapshot {
  conversations: SidebarConversation[];
  loading: boolean;
}

/**
 * Step `container` to the end of its list, accumulating what `read` returns each round. The
 * sidebar and `/recents` loaders share it; each supplies its own port and read.
 *
 * Settles only after `stableRounds` rounds with nothing new, nothing loading and the port clamped.
 * At the step cap it fires `onIncomplete` and still resolves: the bulk panel reads that flag only
 * after the promise RESOLVES, and throwing would discard every conversation the walk did find.
 */
async function walkConversationList(
  container: HTMLElement,
  read: () => ListSnapshot,
  options: LoadMoreOptions,
): Promise<SidebarConversation[]> {
  const acc = new Map<string, SidebarConversation>();
  let previousTop = -1;
  let lastCount = -1;
  let stable = 0;
  const stepDelayMs = options.stepDelayMs ?? 150;
  const stableRounds = options.stableRounds ?? NAV_STABLE_ROUNDS;
  const maxSteps = options.maxSteps ?? NAV_ABSOLUTE_MAX_STEPS;

  for (let step = 0; step < maxSteps; step++) {
    const { conversations, loading } = read();
    for (const conversation of conversations) {
      if (!acc.has(conversation.id)) acc.set(conversation.id, conversation);
    }
    if (acc.size > lastCount) {
      options.onProgress?.(acc.size);
      stable = 0;
    } else if (!loading && isPortClamped(container, previousTop)) {
      stable++;
      if (stable >= stableRounds) return [...acc.values()];
    } else {
      stable = 0;
    }
    previousTop = container.scrollTop;
    lastCount = acc.size;
    advanceScrollPort(container, NAV_SCROLL_STEP_FRACTION);
    await delay(stepDelayMs);
  }

  options.onIncomplete?.();
  return [...acc.values()];
}

/** Overridable knobs so the walk can be unit-tested without real timers. */
export interface WalkOptions {
  /** Milliseconds to wait after each scroll step before re-reading the DOM. */
  stepDelayMs?: number;
  /** Bound on the scroll steps of a pass, and on its wait at the bottom; exceeding either fails loud. */
  maxSteps?: number;
}

export async function extract(root: ParentNode = document, options: WalkOptions = {}): Promise<Conversation> {
  // On the live page Claude windows the message list: only a handful of turn nodes exist
  // at once and off-screen turns are removed, so a single `querySelectorAll` sees a
  // fraction of the conversation. Collect by walking the viewport. Fixture roots are
  // fully materialized, so they use the one-shot read.
  const startPath = pagePath(root);
  const messages =
    root === (globalThis as { document?: Document }).document
      ? await collectVirtualizedTurns(root as Document, options)
      : readSnapshot(root);

  // The live read checks this on every round. This last check covers the title and URL below, and a
  // one-shot read that had nothing to wait for.
  if (pagePath(root) !== startPath) {
    throw new ExtractionError(ERR_CONVERSATION_CHANGED);
  }

  if (messages.length === 0) {
    throw new ExtractionError(ERR_CLAUDE_NO_MESSAGES);
  }

  return {
    title: deriveTitle(root),
    provider: PROVIDER,
    url: deriveUrl(root),
    messages,
  };
}

/** What one conversation row says, as rendered at the moment it was read. */
interface RowRead<K> {
  /** The row's identity under the caller's `keyOf`, or null for a turn node that has none. */
  key: K | null;
  role: Role;
  /** Out-of-turn markers, then the text of every turn node. Empty when nothing was readable. */
  content: string;
  /** False when only markers claimed the row, so no turn node backs `role`. */
  hasTurn: boolean;
  /** Every turn node was an extended-thinking block: the answer had not rendered yet. */
  thinkingOnly: boolean;
}

/**
 * Read every conversation row currently rendered in `root`, in document order. The walk and the
 * one-shot snapshot both read through here, so the rules for reading a row live in one place.
 * What the callers keep is what differs between them: how a row is identified (`keyOf`) and how
 * completeness is judged.
 *
 * Rows, not turn nodes, are the unit, because a row may hold SEVERAL turn nodes (live
 * 2026-07-25: one row of 56 held four `.standard-markdown` blocks, all one assistant turn) or
 * NONE (an attachment-only user turn renders no `user-message` node at all). A row claimed by
 * neither a turn node nor a marker is not returned; deciding whether that is a failure is the
 * caller's job. A turn node whose nearest row has no key, or that has no row, is returned on its
 * own with a null key.
 *
 * Attachments and artifact cards live OUTSIDE the turn node, so they are read off the row, and
 * off rows a turn node also claims: a MIXED turn (text plus a file) renders both, and skipping it
 * would export the text and say nothing about the file (AGENTS.md #4). Scanning claimed rows
 * cannot mislabel an image pasted into the turn body as a file: live 2026-07-29, across four
 * mixed turns and one attachment-only turn (files attached AND an image pasted, txt/pdf/png),
 * `imgsInsideUserMessage` was **0 every time**. That probe had no plain user row, but a full walk
 * on 2026-08-01 measured 27 of them and neither tile query matched any
 * (docs/live-dom-verification.md → Claude → 2026-08-01). Recognition is deliberately narrow, see
 * `attachmentMarkers` and `artifactMarkers`: an unmeasured row shape stays unclaimed.
 *
 * Markers go FIRST because the tile precedes the text body in document order (measured on row 0:
 * neither contains the other, tile first). They are taken at most ONCE per key, so two row
 * elements sharing a `data-index` cannot yield a duplicated `[File: x]`. Whether Claude's
 * recycling virtualizer ever renders that state is unmeasured; their turn nodes are joined,
 * because no measurement says what such a pair would contain (AGENTS.md #5).
 */
function readRows<K>(root: ParentNode, keyOf: (row: Element) => K | null): RowRead<K>[] {
  // Rows and turns in ONE query, so the DOM's own document order interleaves them and no
  // position comparison is needed to place an attachment-only row among the turns.
  const all = Array.from(root.querySelectorAll(`${selectors.turnRow}, ${selectors.turn}`));
  const rows = new Set(root.querySelectorAll(selectors.turnRow));
  // Filtered BEFORE anything is accumulated: a dropped thinking block is not a turn that could
  // not be read, and counting it as one would fail every export of a conversation with a block
  // expanded.
  // An element can match both queries only if Claude moves `data-index` onto the turn node, which
  // no measurement shows. It is then read as both, because reading it as a row alone would drop
  // its text without an error (AGENTS.md #4).
  const kept = new Set(dropThinkingBlocks(all.filter((el) => !rows.has(el) || el.matches(selectors.turn))));

  interface Draft {
    key: K | null;
    markers: string[];
    /** The role the markers imply. A turn node's own role always outranks it. */
    markerRole: Role;
    turns: Element[];
  }
  const drafts: Draft[] = [];
  const byKey = new Map<K, Draft>();
  const draftFor = (key: K | null): Draft => {
    const existing = key === null ? undefined : byKey.get(key);
    if (existing) return existing;
    const draft: Draft = { key, markers: [], markerRole: 'user', turns: [] };
    drafts.push(draft);
    if (key !== null) byKey.set(key, draft);
    return draft;
  };

  for (const el of all) {
    // Membership decides what each element is: a turn node the thinking filter dropped is not in
    // `kept`, so it is ignored, not read as an answer.
    const rowKey = rows.has(el) ? keyOf(el) : null;
    if (rowKey !== null) {
      // Read before the once-per-key guard: a malformed card on a second row sharing the key is
      // still a visible selector failure, never one to skip because an earlier row was fine.
      const read = readRowMarkers(el);
      const markers = [read?.artifact, read?.files].filter((marker): marker is string => Boolean(marker));
      if (markers.length > 0) {
        const draft = draftFor(rowKey);
        if (draft.markers.length === 0) {
          draft.markers = markers;
          draft.markerRole = read?.artifact ? 'assistant' : 'user';
        }
      }
    }
    if (kept.has(el)) {
      const row = el.closest(selectors.turnRow);
      draftFor(row && keyOf(row)).turns.push(el);
    }
  }

  return drafts.map(({ key, markers, markerRole, turns }) => ({
    key,
    role: turns.length > 0 ? roleOf(turns[0]) : markerRole,
    content: [...markers, ...turns.map(readTurn)]
      .map((part) => part.trim())
      .filter(Boolean)
      .join('\n\n'),
    hasTurn: turns.length > 0,
    thinkingOnly: turns.length > 0 && turns.every(isThinkingBlock),
  }));
}

/**
 * One-shot read of every turn currently in `root` (fixtures, or a live page with no scroll
 * container). Fails loud if a turn yielded no content, because a silently dropped turn is worse
 * than a visible error (AGENTS.md #4).
 *
 * A conversation row claimed by nothing counts as unreadable here: an attachment-only turn whose
 * tile has no name contributes no turn node, so a check counting nodes cannot see it is missing. Unlike
 * `buildMessages`, this path has no walk to blame and keeps the one generic message.
 *
 * Rows that never rendered are invisible to that check, so the positions read are also compared
 * with the total the rows declare. With no declared total, only a row that did render can show that
 * a message is missing.
 *
 * This path is not fixtures-only: `collectVirtualizedTurns` falls back to it live whenever
 * there is no scroll container or it has zero height (a background tab). It reads whatever is
 * rendered right now, so that caller first waits for a streaming answer to finish.
 */
function readSnapshot(root: ParentNode): Message[] {
  const reads = readRows(root, (row) => row);
  const claimed = new Set(reads.map((read) => read.key));

  // Only a row that looks like a conversation row may FAIL the export. `data-index` is a generic
  // virtualizer attribute, not a message-list marker, and on the live fallback `root` is the
  // whole document, so without this gate one stray indexed element anywhere on the page (a
  // sidebar, a menu, any other virtualized widget) would abort an otherwise working export. The
  // walk is not exposed the same way: a stray index only reaches `seenRowIndices`, which selects
  // error wording, and its other checks read `messageArticle` or `unreadPositions` and so ignore it.
  //
  // Gating the FAILURE and not the marker scan is deliberate: an over-narrow gate here can only
  // lose a loud error, never invent content, and `messageArticle` was measured on every indexed
  // row (112/112 across four conversations), explicitly including the attachment-only row that
  // has no `user-message` node, which is the shape this check exists to catch
  // (docs/live-dom-verification.md → Claude → 2026-07-25).
  let dropped = Array.from(root.querySelectorAll(selectors.turnRow)).filter(
    (row) => !claimed.has(row) && row.querySelector(selectors.messageArticle),
  ).length;

  const messages: Message[] = [];
  const positions = new Set<number>();
  // The smallest declaration, for the same reason as in `collectVirtualizedTurns`.
  let declaredTotal: number | null = null;
  for (const { key: row, role, content, hasTurn } of reads) {
    if (content) messages.push({ role, content });
    else dropped++;
    // An artifact card must have a corresponding assistant turn node.
    if (role === 'assistant' && !hasTurn) dropped++;
    // Only rows that were read count, so an indexed element holding no turn (a sidebar entry, a
    // menu item) can neither declare a total nor fill a missing position.
    if (row) {
      positions.add(rowIndex(row));
      const total = declaredRowTotal(row);
      if (total !== null && (declaredTotal === null || total < declaredTotal)) declaredTotal = total;
    }
  }

  // `messageArticle` needs a declared total. Without one, a row beside a known message counts.
  const incomplete =
    declaredTotal === null
      ? unreadPositions(root, messageLists(root), new Set(), (index) => positions.has(index)).length > 0
      : missesDeclaredRow(positions, declaredTotal);
  if (messages.length > 0 && (dropped > 0 || incomplete)) {
    throw new ExtractionError(ERR_TURNS_UNREADABLE);
  }
  return messages;
}

/** Whether any position `0…total-1` is absent. */
function missesDeclaredRow(positions: Set<number>, total: number): boolean {
  for (let i = 0; i < total; i++) if (!positions.has(i)) return true;
  return false;
}

/** A turn accumulated during the walk, keyed by its row's `data-index`. */
interface CollectedTurn {
  role: Role;
  content: string;
  /**
   * Every node this content came from was an extended-thinking block — the row was caught
   * mid-generation, with the reasoning rendered and the answer not yet. Such content is
   * PROVISIONAL: it must lose to the first sighting that carries a real answer, whatever the
   * two lengths are. See the dedupe in `collectVirtualizedTurns`.
   */
  thinkingOnly: boolean;
}

/**
 * Read the whole conversation off the live, recycling message list. The walk goes up to
 * the first turn and back down to the last, recording on every step, and keys each turn by
 * its virtualizer row's `data-index` — the only stable per-turn identity Claude exposes.
 *
 * That index also buys a **completeness oracle** the ChatGPT adapter has never had: the
 * indices of a fully-walked conversation are contiguous, so a hole proves turns were
 * missed and extraction fails loud instead of returning a plausible-looking partial
 * (AGENTS.md #4). Verified live (2026-07-25): a full up-then-down walk produced a
 * contiguous range starting at 0, with zero index→role conflicts and no turn lacking an
 * indexed ancestor.
 *
 * One turn node per row is NOT safe to assume, though — a second live walk the same day
 * over a 56-row conversation measured 54 rows with one turn node, one row with FOUR, and
 * one row with NONE (an attachment-only user turn). Both off-nominal shapes are handled:
 * several nodes in a row are joined, and a row that yields no turn surfaces as a gap that
 * `buildMessages` reports against the rendered-row set. See docs/live-dom-verification.md.
 *
 * Falls back to a one-shot snapshot when there is no scroll container, or when it has zero
 * height (a hidden/background tab never scrolls, so the walk would crawl to the step cap).
 * The snapshot waits for the newest answer to finish first, under the walk's own stream rules.
 */
export async function collectVirtualizedTurns(doc: Document, options: WalkOptions = {}): Promise<Message[]> {
  const requireSameConversation = conversationGuard(doc);
  const container = doc.querySelector<HTMLElement>(selectors.scrollContainer);
  if (!container || container.clientHeight === 0) {
    await waitForStreamToSettle(doc, options, requireSameConversation);
    return readSnapshot(doc);
  }

  const { stepDelayMs = SCROLL_STEP_DELAY_MS } = options;
  const stepPx = Math.max(1, Math.floor(container.clientHeight * WALK_STEP_FRACTION));

  const turns = new Map<number, CollectedTurn>();
  // Every `data-index` seen on a ROW, whether or not the adapter recognized a turn inside it.
  // A gap in `turns` whose index appears here means the row rendered but held nothing this
  // adapter understands — a different failure from "the walk never reached that turn", and
  // the two deserve different errors (see `buildMessages`).
  const seenRowIndices = new Set<number>();
  let sawUnindexedTurn = false;
  // Smallest row total any row declared during the walk (null until one does). Claude puts
  // the conversation's whole row count on every row, which bounds the TRAILING end — the one
  // thing `data-index` contiguity cannot (see `buildMessages`).
  //
  // The SMALLEST rather than the latest or largest: the total tracks the live list, so a
  // message arriving mid-export raises it, and a walk that already passed the bottom would
  // then be failed for turns that did not exist when the export began. The minimum can only
  // ever under-claim, which costs a missed detection but can never invent one — the safe
  // direction for a check that aborts the whole export. It also costs nothing in the case the
  // check exists for: a walk that stops short sees the true total on every row it did reach,
  // so the minimum IS the true total. And there is no low value to latch onto early — live
  // measurement found rows go from absent straight to the full count, never through a
  // partial one (docs/live-dom-verification.md).
  let declaredTotal: number | null = null;
  // Every total declared by a row with a turn node, only to tell a message that arrived during the walk
  // from another list's element. They never decide how many messages the export must hold.
  const messageTotals = new Set<number>();
  // Kept across rounds: a small viewport can end with only the newest row rendered, and nothing
  // beside it to show that it is a message.
  const lists = new Set<Element | null>();

  const record = (): void => {
    requireSameConversation();
    for (const list of messageLists(doc)) lists.add(list);
    for (const row of Array.from(doc.querySelectorAll(selectors.turnRow))) {
      const index = rowIndex(row);
      if (Number.isInteger(index)) seenRowIndices.add(index);
      const total = declaredRowTotal(row);
      if (total !== null && (declaredTotal === null || total < declaredTotal)) declaredTotal = total;
      if (total !== null && row.querySelector(selectors.turn)) messageTotals.add(total);
    }

    // Each round reads whole rows FIRST, joining several turn nodes inside one row, and dedupes
    // across rounds after: same row seen again → keep whichever round rendered more of it.
    // Collapsing both steps into one map would make a second node in a row look like a
    // re-sighting of the first and drop it silently (AGENTS.md #4).
    for (const { key: index, role, content, thinkingOnly } of readRows(doc, numericRowIndex)) {
      if (index === null) {
        // No stable key to dedupe this turn across windows, so it can never be collected
        // reliably. Flag it and fail loud rather than silently omit it (AGENTS.md #4).
        sawUnindexedTurn = true;
        continue;
      }
      const seen = turns.get(index);
      if (!seen) {
        turns.set(index, { role, content, thinkingOnly });
      } else if (seen.thinkingOnly && !thinkingOnly && content.trim()) {
        // A sighting that finally caught the answer REPLACES a thinking-only one outright,
        // whatever the two lengths are. Length cannot arbitrate here: the thinking-only
        // sighting holds the whole reasoning, while this one holds the answer with the
        // reasoning filtered out, and an answer is routinely the shorter of the two ("yes").
        // Left to the length rule below, the export would keep Claude's internal reasoning and
        // silently discard the real answer (AGENTS.md #4).
        seen.content = content;
        seen.thinkingOnly = false;
      } else if (seen.thinkingOnly === thinkingOnly && content.length > seen.content.trim().length) {
        // Keep the fullest sighting of this turn, not merely the first non-empty one.
        // Upgrading only from empty would permanently pin a fragment captured while the
        // response was still streaming or hydrating: the walk would then go on to see the
        // finished turn and still export the truncated text — a silent content truncation
        // (AGENTS.md #4). Length is the ordering because a fuller render is a superset of
        // a partial one; a node caught mid-teardown renders shorter and is ignored.
        //
        // Gated on the two sightings being the same KIND, so this only ever compares like with
        // like. The reverse of the branch above — a settled answer meeting a later
        // thinking-only sighting, which happens when a recycled row re-renders mid-stream —
        // falls through both branches and leaves the answer standing.
        seen.content = content;
      }
    }
  };

  // The walk drags the viewport across the whole conversation. Put the user back where they
  // were reading — including on the fail-loud paths, so a failed export does not also cost
  // them their place.
  const restoreScrollTop = container.scrollTop;
  try {
    // Pass 1 — up to the very first turn. Recording on the way means turns above the
    // starting window are captured here rather than waiting for the downward pass.
    const reachedTop = await walk(container, stepDelayMs, options.maxSteps, record, {
      atEnd: (c) => c.scrollTop <= 0,
      step: (c) => {
        c.scrollTop = Math.max(0, c.scrollTop - stepPx);
      },
      stepPx,
    });
    if (!reachedTop) {
      throw new ExtractionError(ERR_SCROLL_TO_START_TIMED_OUT);
    }

    // Pass 2 — back down to the last turn.
    const watchStreamMarker = streamMarkerWatchdog(doc);
    const isNewestRowMounting = rowMountWatch(doc);
    const reachedBottom = await walk(container, stepDelayMs, options.maxSteps, record, {
      // Scroll position alone cannot distinguish a settled newest response from a response
      // that is still growing at the bottom. The measured marker is authoritative when the
      // newest assistant row is present; absent marker remains non-terminal while it mounts.
      // Asked before `atEnd`: a mounting row has no marker yet, which is not the marker being gone.
      holdAt: (c) => c.scrollTop + c.clientHeight >= c.scrollHeight - 1 && isNewestRowMounting(),
      atEnd: (c) => {
        const atBottom = c.scrollTop + c.clientHeight >= c.scrollHeight - 1;
        // Throws once the marker has been missing from the whole list for long enough to be a
        // rename rather than a mount. Checked only at the bottom, where "still generating" is
        // the only remaining reason to keep waiting.
        if (atBottom) watchStreamMarker();
        return atBottom && streamState(doc) === 'settled';
      },
      step: (c) => {
        c.scrollTop = Math.min(c.scrollTop + stepPx, c.scrollHeight);
      },
      stepPx,
      isAnswerRunning: () => streamState(doc) === 'streaming',
    });
    if (!reachedBottom) {
      throw new ExtractionError(ERR_CLAUDE_STREAMING_SETTLE_TIMED_OUT);
    }

    const messages = buildMessages(turns, seenRowIndices, sawUnindexedTurn, declaredTotal);
    // A last row that rendered but was never read leaves no gap to find when no row declares a
    // total, or when it arrived during the walk and so lies past the smallest one.
    // Judged on what is rendered now, so a row that came and went cannot fail the export.
    if (messages.length > 0) {
      const unread = unreadPositions(doc, lists, messageTotals, (index) => turns.has(index));
      if (unread.length > 0) throw unreadableRowsError(unread);
    }
    return messages;
  } finally {
    container.scrollTop = restoreScrollTop;
  }
}

/**
 * Step a scroll container toward one end, running `record` on every round (including
 * before the first step and after the last). Resolves true once the end has held for
 * `END_SETTLE_ROUNDS` consecutive rounds, false if a bound was hit first — the
 * caller decides whether that is fatal. The scroll cap is recomputed from the live scroll height
 * each round so a list that grows as it hydrates is not cut short, while a stuck loop
 * still terminates.
 *
 * With `isAnswerRunning`, rounds near the bottom are waiting, not scrolling, and have
 * their own bound: on a long list the scrolling alone would use up a shared one. "Near" is one
 * step, not exactly at the bottom, because an answer being written can grow on every round and
 * so keep the walk just short of the end. An answer that grows by more than a step per round leaves
 * the walk further behind, so once the bottom was reached, every round with a running answer waits.
 * Without one, a list that turns out taller is scrolled as before.
 *
 * An answer can also outrun the walk before it ever reached the bottom. The same bound then counts
 * consecutive rounds in which the bottom is no nearer than `WALK_TREND_ROUNDS` earlier. Only growth
 * that goes on keeps that up: after a list is corrected to a greater height, however much, the walk
 * is nearer again within that many rounds. The count never ends a walk that is gaining on the bottom
 * at that moment, because the growth may just have stopped.
 *
 * Deliberately NOT ended early on the declared row total, even though `collectVirtualizedTurns`
 * now reads one — "every position is filled" is not "every turn is finished". The bottom pass
 * may additionally require the measured `data-is-streaming="false"` marker; a missing marker
 * is pending, never completion. See docs/live-dom-verification.md → "a declared total is an
 * oracle, not a termination condition".
 */
async function walk(
  container: HTMLElement,
  stepDelayMs: number,
  maxSteps: number | undefined,
  record: () => void,
  motion: {
    atEnd: (c: HTMLElement) => boolean;
    step: (c: HTMLElement) => void;
    stepPx: number;
    /** Whether the newest answer is still being written. Given only for the pass that waits for it. */
    isAnswerRunning?: () => boolean;
    /**
     * Wait a round in place, without spending either bound. It must end by itself, as
     * `rowMountWatch` does.
     */
    holdAt?: (c: HTMLElement) => boolean;
  },
): Promise<boolean> {
  let atEndHits = 0;
  let scrollSteps = 0;
  let waitRounds = 0;
  let reachedBottom = false;
  let behindRounds = 0;
  const recentDistances: number[] = [];
  for (;;) {
    record();
    while (motion.holdAt?.(container)) {
      atEndHits = 0;
      await delay(stepDelayMs);
      record();
    }
    if (motion.atEnd(container)) {
      if (++atEndHits >= END_SETTLE_ROUNDS) return true;
    } else {
      atEndHits = 0;
    }
    const belowViewport = container.scrollHeight - container.clientHeight - container.scrollTop;
    if (belowViewport <= motion.stepPx) reachedBottom = true;
    if (motion.isAnswerRunning && (belowViewport <= motion.stepPx || (reachedBottom && motion.isAnswerRunning()))) {
      if (waitRounds++ >= (maxSteps ?? STREAM_SETTLE_MAX_STEPS)) return false;
    } else {
      const geometryCap = Math.ceil(container.scrollHeight / motion.stepPx) + END_SETTLE_ROUNDS + 5;
      // The floor leaves a short list room to scroll again when growth moves its end away.
      const cap = maxSteps ?? (motion.isAnswerRunning ? Math.max(geometryCap, STREAM_SETTLE_MAX_STEPS) : geometryCap);
      if (scrollSteps >= cap || scrollSteps >= WALK_ABSOLUTE_MAX_STEPS) return false;
      scrollSteps++;
      const earlier = recentDistances.length < WALK_TREND_ROUNDS ? recentDistances[0] : recentDistances.shift();
      recentDistances.push(belowViewport);
      const isBehind = belowViewport >= (earlier ?? belowViewport) && motion.isAnswerRunning?.();
      behindRounds = isBehind ? behindRounds + 1 : 0;
      const isCatchingUp = belowViewport < Math.max(...recentDistances);
      if (behindRounds > (maxSteps ?? STREAM_SETTLE_MAX_STEPS) && !isCatchingUp) return false;
    }
    motion.step(container);
    await delay(stepDelayMs);
  }
}

/**
 * A per-walk counter that fails the export once `selectors.streamMarker` has been absent from
 * EVERY rendered row for `STREAM_MARKER_ABSENT_MAX_ROUNDS` consecutive bottom-parked rounds (or
 * rounds of the one-shot fallback's wait, which has no scroll position).
 *
 * `streamState` treats a missing marker as `'pending'` — deliberately, since a row renders
 * before its wrapper mounts — so a renamed attribute never settles and the walk runs to
 * `STREAM_SETTLE_MAX_STEPS`, spending ~60s scrolling before reaching the (correct, loud) error.
 * The two conditions are distinguishable, which is what makes failing early safe rather than a
 * guess: a marker missing from the *newest* row while present on older ones is a mount in
 * progress, whereas a marker present on NO row at all is the attribute itself being gone. Only
 * the second is counted, and any sighting resets the count, so a genuinely streaming response
 * keeps the full existing bound.
 */
function streamMarkerWatchdog(doc: Document): () => void {
  let absentRounds = 0;
  return () => {
    if (doc.querySelector(selectors.streamMarker)) {
      absentRounds = 0;
      return;
    }
    if (++absentRounds < STREAM_MARKER_ABSENT_MAX_ROUNDS) return;
    throw new ExtractionError(ERR_CLAUDE_COMPLETION_MARKER_MISSING);
  };
}

/**
 * A per-read check for a newest row that renders neither message text nor the user's edit control:
 * right after a question is sent, the answer's row exists before anything in it does. `streamState`
 * judges only rows it can recognize, so the older finished answers would read as settled and the
 * new row as unreadable. True until the row fills in or the mount bound passes.
 */
function rowMountWatch(doc: Document): () => boolean {
  let rounds = 0;
  let since = 0;
  return () => {
    // `data-index` is a generic virtualizer attribute, so an indexed element elsewhere on the page
    // must not pass for the newest message. The `messageArticle` test `readSnapshot` uses cannot
    // decide it: a row that is still mounting can lack that wrapper. The scroll container holds the
    // message list, so it decides when there is one. Otherwise the row must stand beside a row that
    // is known to be a message. An indexed element inside a row is part of that message.
    const container = doc.querySelector(selectors.scrollContainer);
    const rows = Array.from(doc.querySelectorAll(selectors.turnRow)).filter(
      (row) => !row.parentElement?.closest(selectors.turnRow),
    );
    const isMessageRow = (row: Element): boolean =>
      row.querySelector(`${selectors.messageArticle}, ${selectors.turn}`) !== null;
    const lists = new Set(rows.filter(isMessageRow).map((row) => row.parentElement));
    const newest = rows
      .filter((row) => (container ? container.contains(row) : lists.has(row.parentElement)) && Number.isInteger(rowIndex(row)))
      .reduce<Element | null>((last, row) => (last && rowIndex(last) > rowIndex(row) ? last : row), null);
    if (!newest || newest.querySelector(`${selectors.turn}, ${selectors.userActionBar}`)) {
      rounds = 0;
      return false;
    }
    if (rounds++ === 0) since = Date.now();
    return rounds < ROW_MOUNT_MAX_ROUNDS && Date.now() - since < ROW_MOUNT_TIMEOUT_MS;
  };
}

/** The indexed rows of the message list's scroll container, or of `root` when it has none. */
function containedRows(root: ParentNode): Element[] {
  const container = root.querySelector(selectors.scrollContainer);
  const rows = Array.from(root.querySelectorAll(selectors.turnRow));
  return container ? rows.filter((row) => container.contains(row)) : rows;
}

/**
 * The parents of the rendered rows that hold a turn node with text that `readRows` keeps. Nothing weaker is evidence of the
 * message list: another list may use the article role, and an edit control may stand in an element of its own.
 * Only the innermost row around a turn counts, so an indexed element around the whole list does not.
 */
function messageLists(root: ParentNode): Set<Element | null> {
  const rows = containedRows(root).filter((row) =>
    dropThinkingBlocks(Array.from(row.querySelectorAll(selectors.turn))).some((turn) => turn.textContent?.trim()),
  );
  const outer = new Set(rows.map((row) => row.parentElement?.closest(selectors.turnRow)));
  return new Set(rows.filter((row) => !outer.has(row)).map((row) => row.parentElement));
}

/**
 * The positions of rendered rows that belong to the message list but were not read, for rows that the
 * smallest declared total does not cover. `data-index` alone does not make a message, so a row without
 * a turn node counts only when it stands in one of `lists` and not inside another indexed element, or
 * when it declares one of `totals`, the totals known messages declare. It must also lie within the total
 * it declares, or within the largest of `totals` when it declares none. Anything less certain is left
 * out, so that a page that exports today never starts to fail over it.
 *
 * Accepted: an unread last row is still missed when no row declares a total and each row has a wrapper
 * of its own, every readable row holds only a file, or the rows stand inside another indexed element.
 * Every live row measured declares a total (docs/live-dom-verification.md → Claude → 2026-07-25), so
 * no known page has these layouts.
 */
function unreadPositions(
  root: ParentNode,
  lists: Set<Element | null>,
  totals: Set<number>,
  isRead: (index: number) => boolean,
): number[] {
  const end = totals.size > 0 ? Math.max(...totals) : Number.POSITIVE_INFINITY;
  return containedRows(root)
    .filter((row) => {
      if (row.querySelector(selectors.turn)) return false;
      const inList = lists.has(row.parentElement) && !row.parentElement?.closest(selectors.turnRow);
      const total = declaredRowTotal(row);
      if (total === null) return inList && rowIndex(row) < end;
      return (inList || totals.has(total)) && rowIndex(row) < total;
    })
    .map(rowIndex)
    .filter((index) => index >= 0 && !isRead(index));
}

/**
 * A check that fails the export once the page shows another conversation than it did when the
 * guard was made. Reading a live page can take a minute, and Claude swaps conversations inside the
 * same document. It has to run on EVERY round, before that round reads: comparing only the start
 * with the end misses a user who opened another chat and came back, whose turns the walk would
 * have stored under this chat's row positions. A visit shorter than one round is still not seen.
 */
function conversationGuard(doc: Document): () => void {
  const startPath = pagePath(doc);
  return () => {
    if (pagePath(doc) !== startPath) throw new ExtractionError(ERR_CONVERSATION_CHANGED);
  };
}

/**
 * Hold the one-shot fallback until the newest answer has finished, or fail loud: a single read
 * would otherwise save the partial text with no error (AGENTS.md #4).
 */
async function waitForStreamToSettle(
  doc: Document,
  options: WalkOptions,
  requireSameConversation: () => void,
): Promise<void> {
  const { stepDelayMs = SCROLL_STEP_DELAY_MS, maxSteps = STREAM_SETTLE_MAX_STEPS } = options;
  let deadline: number | undefined;
  const watchStreamMarker = streamMarkerWatchdog(doc);
  const isNewestRowMounting = rowMountWatch(doc);
  for (let step = 0; ; ) {
    // The mount wait has its own bound, so it neither spends nor trips the stream bound.
    if (!isNewestRowMounting()) {
      if (!isAnswerUnfinished(doc)) return;
      watchStreamMarker();
      deadline ??= Date.now() + STREAM_SETTLE_TIMEOUT_MS;
      if (step++ >= maxSteps || Date.now() >= deadline) {
        throw new ExtractionError(ERR_CLAUDE_STREAMING_SETTLE_TIMED_OUT);
      }
    }
    await delay(stepDelayMs);
    requireSameConversation();
  }
}

/**
 * Whether a one-shot read now could catch an answer mid-write. Any `true` marker says so, even
 * before its row holds text. Otherwise the rows decide, by the walk's rule; a page without rows
 * has none to judge, and `streamState` would call it pending forever.
 */
function isAnswerUnfinished(doc: Document): boolean {
  const markers = Array.from(doc.querySelectorAll(selectors.streamMarker));
  if (markers.some((marker) => marker.getAttribute(selectors.streamStateAttr) === 'true')) return true;
  return doc.querySelectorAll(selectors.turnRow).length > 0 && streamState(doc) !== 'settled';
}

type StreamState = 'settled' | 'streaming' | 'pending' | 'invalid';

/**
 * Read the measured stream state from the newest rendered assistant row. The marker is a
 * wrapper around `.standard-markdown`, not an attribute on the row itself. A missing marker
 * means the assistant row is still mounting, so it remains pending; it never proves that the
 * response finished. Any rendered `true` marker keeps the walk open, even if an older row also
 * reports `false`, and even if its own row holds no answer text yet.
 */
function streamState(doc: Document): StreamState {
  const allRows = Array.from(doc.querySelectorAll(selectors.turnRow));
  const isMarkedStreaming = (row: Element): boolean =>
    row.querySelector(selectors.streamMarker)?.getAttribute(selectors.streamStateAttr) === 'true';
  if (allRows.some(isMarkedStreaming)) return 'streaming';

  const assistantRows = allRows
    .filter((row) => row.querySelector(selectors.assistantMarkdown) !== null)
    .sort((a, b) => rowIndex(a) - rowIndex(b));
  // The signal belongs only to assistant rows. A bottom window containing user rows alone is
  // a completed prompt boundary, not evidence of a still-generating assistant; an empty
  // message window remains pending so the walk cannot finish before the first row renders.
  if (assistantRows.length === 0) return allRows.length > 0 ? 'settled' : 'pending';

  let newest: StreamState = 'pending';
  for (const row of assistantRows) {
    const marker = row.querySelector(selectors.streamMarker);
    if (!marker) {
      if (row === assistantRows[assistantRows.length - 1]) newest = 'pending';
      continue;
    }
    if (!marker.querySelector(selectors.assistantMarkdown)) return 'invalid';
    const value = marker.getAttribute(selectors.streamStateAttr);
    if (value === 'false') {
      if (row === assistantRows[assistantRows.length - 1]) newest = 'settled';
      continue;
    }
    if (row === assistantRows[assistantRows.length - 1]) newest = 'invalid';
  }
  return newest;
}

/** The `data-index` of a virtualizer row as a number, or NaN when it has none. */
function rowIndex(row: Element | null): number {
  const raw = row?.getAttribute(selectors.turnIndexAttr);
  return raw === null || raw === undefined ? Number.NaN : Number.parseInt(raw, 10);
}

/** `rowIndex` as a `readRows` key: a row without a usable index has no position to key by. */
function numericRowIndex(row: Element): number | null {
  const index = rowIndex(row);
  return Number.isInteger(index) ? index : null;
}

/**
 * The total row count this row declares for the whole conversation, or null when it declares
 * none. Every live row carried one (verified 2026-07-25 across 112 rows in four
 * conversations), but null is not treated as an anomaly: a markup change must degrade to the
 * pre-existing behavior rather than fail every export.
 *
 * A non-positive or unparseable value is null too — it could only weaken the checks it feeds,
 * and a fabricated total is worse than no total (AGENTS.md #5).
 */
function declaredRowTotal(row: Element): number | null {
  const raw = row.querySelector(selectors.messageArticle)?.getAttribute(selectors.setSizeAttr);
  if (raw === null || raw === undefined) return null;
  const total = Number.parseInt(raw, 10);
  return Number.isInteger(total) && total > 0 ? total : null;
}

/**
 * Turn the accumulated index→turn map into an ordered message list, failing loud on any
 * evidence of incompleteness rather than returning a partial conversation (AGENTS.md #4):
 * a gap in the index range, a range that does not start at position 0, a turn that never
 * yielded content, or a turn with no usable index.
 *
 * `seenRowIndices` makes the gap message honest. A missing position whose row was never
 * rendered means the walk did not reach it — retrying can help. A missing position whose row
 * DID render means it holds something this adapter does not recognize (an artifact card, a
 * tool call, a divider), and retrying never helps; that is a selector gap to report, not a
 * scroll problem. Both still fail loud — we cannot export what we cannot read — but telling
 * the user to "scroll through the whole conversation" when that is not the problem sends
 * them in circles.
 *
 * `declaredTotal` closes the one hole the index checks cannot see. Contiguity and the
 * starts-at-0 rule together prove the collected range is exactly `0…n-1`, but nothing
 * establishes that `n-1` is the LAST row: a walk that stopped short of the bottom yields a
 * range that passes both tests and exports as a plausible partial — the silent truncation
 * AGENTS.md #4 exists to prevent. Claude declares the conversation's row count on every row,
 * so a shortfall against it is proof. Null when no row declared one, in which case this check
 * is skipped. The caller also looks for a rendered row that was never read.
 */
function buildMessages(
  turns: Map<number, CollectedTurn>,
  seenRowIndices: Set<number>,
  sawUnindexedTurn: boolean,
  declaredTotal: number | null,
): Message[] {
  const indices = [...turns.keys()].sort((a, b) => a - b);

  // Claude numbers virtualizer rows from zero (verified live 2026-07-25: `minIndex` 0 in four
  // separate walked conversations of 14, 16, 26 and 56 rows), so a
  // collected range that starts above zero is a hole exactly like
  // an interior one — it means the first turns were never collected, which contiguity alone
  // cannot see. Seeding the scan at -1 puts that leading range through the same check
  // instead of duplicating it. The reached-top guard in `collectVirtualizedTurns` covers only
  // the case where scrolling itself timed out; a walk that reaches the top and still misses
  // position 0 (a row holding something unreadable, say) gets past it.
  for (let k = 0; k < indices.length; k++) {
    const previous = k === 0 ? -1 : indices[k - 1];
    if (indices[k] === previous + 1) continue;
    const missing: number[] = [];
    for (let i = previous + 1; i < indices[k]; i++) missing.push(i);
    if (missing.every((i) => seenRowIndices.has(i))) throw unreadableRowsError(missing);
    // A leading hole is NOT a "scroll further" problem, even though its rows never rendered:
    // this runs only after the walk proved it reached `scrollTop <= 0`, so the user repeating
    // that scroll by hand does exactly what just failed. Ask for a report instead of sending
    // them in circles — the same reasoning that split the interior gap into two messages.
    throw new ExtractionError(
      k === 0 ? errClaudeFirstTurnsNeverLoadedMessage(missing.length) : errClaudeTurnGapMessage(previous, indices[k]),
    );
  }

  // Trailing end. The scan above proved the collected positions are exactly `0…length-1`, so
  // anything Claude declares beyond that is a turn the walk never got. Split the same two
  // ways as an interior gap: rows that rendered hold markup this adapter cannot read, rows
  // that never rendered were never reached.
  if (declaredTotal !== null && indices.length < declaredTotal) {
    const missing: number[] = [];
    for (let i = indices.length; i < declaredTotal; i++) missing.push(i);
    if (missing.every((i) => seenRowIndices.has(i))) throw unreadableRowsError(missing);
    throw new ExtractionError(errClaudeLastTurnsNeverLoadedMessage(missing.length, declaredTotal, indices.length));
  }

  const messages: Message[] = [];
  let dropped = 0;
  for (const index of indices) {
    const turn = turns.get(index)!;
    if (turn.content.trim()) {
      messages.push({ role: turn.role, content: turn.content });
    } else {
      dropped++;
    }
  }

  if (messages.length > 0 && dropped > 0) {
    throw new ExtractionError(ERR_TURNS_UNREADABLE);
  }
  if (messages.length > 0 && sawUnindexedTurn) {
    throw new ExtractionError(ERR_CLAUDE_TURN_INDEX_MISSING);
  }
  return messages;
}

/**
 * The error for positions whose rows rendered but yielded no readable turn. Shared by the
 * interior-gap and trailing-end checks so the two cannot drift apart: both describe the same
 * condition — the walk saw the row, the adapter did not understand it — and both need the
 * user to report it rather than scroll again.
 */
function unreadableRowsError(missing: number[]): ExtractionError {
  return new ExtractionError(errClaudeUnreadableRowsMessage(missing));
}

/**
 * The role of a matched turn node. Claude labels only the user side, so a turn that is not
 * a user bubble is the assistant's prose container — the two sets are disjoint (verified
 * live 2026-07-25: zero `.standard-markdown` nested inside a user turn).
 */
function roleOf(el: Element): Role {
  return el.matches(selectors.userMessage) ? 'user' : 'assistant';
}

/** Read a turn node's content, dispatching on role. */
function readTurn(el: Element): string {
  if (roleOf(el) === 'assistant') return htmlToMarkdown(el);
  return readUserContent(el);
}

/**
 * User turns are literal text, not rendered Markdown: Claude puts each paragraph in a
 * `p.whitespace-pre-wrap`, so the newlines the user typed are significant and must NOT go
 * through the serializer's inline path (which collapses whitespace runs). Read each block
 * child as text and join with blank lines, so multiple paragraphs stay separated instead of
 * being glued together by a single `textContent` read. Lists are the exception — their
 * markers exist only as markup, so they are serialized.
 */
function readUserContent(el: Element): string {
  const blocks: string[] = [];
  let followsList = false;
  for (const child of Array.from(el.children)) {
    const tag = child.tagName.toLowerCase();
    // `blockToMarkdown`, not `htmlToMarkdown`: the list IS the block here, and treating it
    // as a container would serialize its `<li>`s as separate blocks and drop the markers.
    // A non-list block is read as literal text, so it is escaped at the source: the
    // `Message.content` contract is Markdown, and a paragraph the user typed as
    // `- item` must not become a real bullet in the export.
    if (tag === 'ul' || tag === 'ol') {
      const list = blockToMarkdown(child).trim();
      if (list) {
        blocks.push(list);
        followsList = true;
      }
      continue;
    }
    // Only the first paragraph starts the prompt. Later indentation is content.
    const text = (child.textContent ?? '').trimEnd();
    if (!text) continue;
    const escaped = escapeMarkdownBlock(blocks.length ? text : text.trimStart());
    // Two or three spaces can continue the last bullet across a blank line.
    // Four columns are already protected by escapeMarkdownBlock.
    blocks.push(followsList ? escaped.replace(/^ (?= )/, '\u00a0') : escaped);
    followsList = false;
  }
  if (blocks.length > 0) return blocks.join('\n\n');
  // No block children (or all empty): fall back to the container's own text so a markup
  // change degrades to readable content rather than an empty turn. Literal text again,
  // so escaped at the source.
  const text = escapeMarkdownBlock((el.textContent ?? '').trim());
  if (text) return text;
  // A turn holding only a pasted image has no readable text node. Describe it rather than
  // yielding empty — an empty turn fails the WHOLE export (AGENTS.md #4), so one
  // image-only message would block the conversation entirely. `img` is a standard tag, not
  // a guessed Claude selector.
  //
  // Measured 2026-07-29: this fallback never fires for an attachment. Across four mixed turns
  // and one attachment-only turn — files attached AND an image pasted, txt/pdf/png — the count
  // of `<img>` inside `user-message` was **0 every time**; every tile sits outside this node,
  // as a sibling subtree earlier in the row. So the mixed-turn layout is no longer unknown, and
  // the worry that a row-level scan would sweep up a pasted image inside the turn body is
  // disproved — which is what let the row scan in `readRows` start covering claimed rows, so a
  // mixed turn now reports its file too. See docs/live-dom-verification.md → Claude → 2026-07-29.
  //
  // Kept anyway: it costs nothing, and it is the safe direction if Claude ever does render an
  // image inside the turn body — an empty turn would otherwise fail the WHOLE export.
  if (el.querySelector('img')) return '[Image]';
  return '';
}

/**
 * `[Artifact: title (kind)]` for each measured assistant artifact card in a row. The card is
 * outside `.standard-markdown`, so leaving it to `htmlToMarkdown` silently drops it. Only the
 * exact measured card/cell/title/kind structure is accepted; a matched card with missing or
 * duplicate metadata fails loud instead of inventing a label (AGENTS.md #4/#5).
 */
function artifactMarkers(row: Element): string {
  const cards = Array.from(row.querySelectorAll(selectors.artifactCard));
  if (cards.length === 0) {
    // The inner markers are the only measured descendants that can survive a root-token rename.
    // Treating one as a card would invent the missing root relationship, so reject the row.
    if (row.querySelector(selectors.artifactInner)) {
      throw new ExtractionError(ERR_CLAUDE_ARTIFACT_ROOT_UNRECOGNIZED);
    }
    return '';
  }
  if (!row.querySelector(selectors.assistantMarkdown)) {
    throw new ExtractionError(ERR_CLAUDE_ARTIFACT_ORPHAN);
  }

  const markers: string[] = [];
  for (const card of cards) {
    const titles = Array.from(card.querySelectorAll(selectors.artifactTitle));
    const kinds = Array.from(card.querySelectorAll(selectors.artifactKind));
    const title = titles.length === 1 ? (titles[0].textContent ?? '').trim() : '';
    const kind = kinds.length === 1 ? (kinds[0].textContent ?? '').trim() : '';
    if (titles.length !== 1 || kinds.length !== 1 || !title || !kind) {
      throw new ExtractionError(ERR_CLAUDE_ARTIFACT_METADATA_UNREADABLE);
    }
    markers.push(`[Artifact: ${escapeMarkdownText(title)} (${escapeMarkdownText(artifactFormatToken(kind))})]`);
  }
  return markers.join('\n\n');
}

/**
 * Reduce a measured artifact kind to the locale-independent half of it.
 *
 * The card renders the kind as `<localized noun> · <FORMAT>` — `문서 · MD` and `코드 · JSX` were
 * measured on a ko-KR account (`./selectors.ts` → `artifactKind`). Only the leading noun is
 * translated; the trailing token is the artifact's format and is the same on every UI language.
 * Exporting the raw string made the SAME artifact export differently per language, which is a
 * property of the reader's UI rather than of the conversation.
 *
 * **Anything that is not exactly that measured two-part shape is passed through unchanged, and
 * nothing here throws.** Two review findings shaped this, and they pull in opposite directions:
 *
 * - Failing loud on a kind with no separator would abort the export of the WHOLE conversation
 *   (`artifactMarkers` → `readRowMarkers` → `extract`), leaving it permanently unexportable. That
 *   blast radius is out of all proportion to the defect — a cosmetic token inside one marker, not
 *   an empty or malformed conversation, which is what AGENTS.md #4 is about. The evidence is also
 *   thin for a hard rule: four cards, one account, one locale.
 * - Taking the LAST segment of an arbitrary split would silently re-introduce the very bug this
 *   function removes the moment Claude inlines a third part (`코드 · JSX · 수정됨`), because that
 *   trailing token is then localized again — silent, and therefore worse than the passthrough.
 *
 * Requiring exactly two parts satisfies both: the measured shape normalizes, everything else keeps
 * today's pre-fix behaviour rather than degrading past it. A passthrough is never worse than what
 * shipped before, so there is no silent regression to fail loud about.
 */
function artifactFormatToken(kind: string): string {
  const segments = kind.split(ARTIFACT_KIND_SEPARATORS);
  if (segments.length !== 2) return kind;
  const token = segments[1].trim();
  return token || kind;
}

/**
 * The two shapes an attachment tile renders in, queried together so a row holding both
 * reports them in document order instead of grouped by shape. Reading only one of them is
 * what let a `.txt` block an entire export (see `selectors.attachmentCard`).
 */
const ATTACHMENT_TILES = `${selectors.attachmentImage}, ${selectors.attachmentCard}`;

/**
 * `[File: name]` for each attachment tile in a row, or an empty string when the row is not
 * an identifiable user attachment turn. The name comes from the preview tile's `alt` or the
 * file card's `h3` text, so a tile that renders without one is skipped rather than reported
 * under a fabricated name (AGENTS.md #5) — and a row whose tiles are ALL nameless yields no
 * markers, leaving it to fail loud rather than exporting a contentless turn.
 *
 * The `userActionBar` guard stays: `action-bar-edit` is user-exclusive (verified 2026-07-25 by
 * partitioning every test id in a 56-row conversation by role), and it is what attributes a
 * row with no `user-message` node to the user without guessing. It also keeps this safe to run
 * on assistant rows, which carry no such control.
 */
function attachmentMarkers(row: Element): string {
  if (!row.querySelector(selectors.userActionBar)) return '';
  return Array.from(row.querySelectorAll(ATTACHMENT_TILES))
    .map((tile) =>
      tile.matches(selectors.attachmentImage)
        ? tile.getAttribute('alt')?.trim()
        : (tile.textContent ?? '').trim(),
    )
    .filter((name): name is string => Boolean(name))
    .map((name) => `[File: ${escapeMarkdownText(name)}]`)
    .join('\n\n');
}

/**
 * `nodes` minus the extended-thinking blocks — a turn node is dropped when it sits under a
 * `thinkingContainer` AND its row also holds a node that does not.
 *
 * The row condition is not defensive padding. Dropping every thinking block unconditionally
 * would leave a row whose only rendered node is one — a turn caught while it is still
 * generating, thinking shown and answer not yet — claimed by nothing, and an unclaimed row
 * fails the WHOLE export (`buildMessages`). Exporting the reasoning text is what happens today
 * and is the safe direction to degrade to; turning a working export into a hard failure is not.
 * A node with no row ancestor (the fixture path) is kept for the same reason: with no row there
 * is no evidence an answer was rendered beside it.
 */
function dropThinkingBlocks(nodes: Element[]): Element[] {
  const rowsWithAnswer = new Set<Element>();
  for (const el of nodes) {
    if (isThinkingBlock(el)) continue;
    const row = el.closest(selectors.turnRow);
    if (row) rowsWithAnswer.add(row);
  }
  return nodes.filter((el) => {
    if (!isThinkingBlock(el)) return true;
    const row = el.closest(selectors.turnRow);
    return row === null || !rowsWithAnswer.has(row);
  });
}

/**
 * Whether a turn node is an extended-thinking block rather than the answer. Shared by the
 * filter above and the walk's dedupe, which needs to know that a block only survived the
 * filter because no answer had rendered beside it yet.
 */
function isThinkingBlock(el: Element): boolean {
  return el.closest(selectors.thinkingContainer) !== null;
}

/**
 * The conversation title from `document.title`, which Claude formats as
 * `"<conversation title> - Claude"` (verified live 2026-07-25). A bare `Claude` means no
 * conversation title has been assigned yet.
 */
function deriveTitle(root: ParentNode): string {
  const raw = ownerDocument(root)?.title?.trim() ?? '';
  const title = raw.endsWith(TITLE_SUFFIX) ? raw.slice(0, -TITLE_SUFFIX.length).trim() : raw;
  return title && raw !== 'Claude' ? title : 'Claude conversation';
}

function deriveUrl(root: ParentNode): string {
  return ownerDocument(root)?.defaultView?.location?.href ?? '';
}

/** The page's path, which names the open conversation; undefined for a detached root. */
function pagePath(root: ParentNode): string | undefined {
  return ownerDocument(root)?.defaultView?.location?.pathname;
}
