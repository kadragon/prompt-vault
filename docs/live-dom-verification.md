# Live-DOM Verification

Unit tests run against frozen fixtures, so they can never tell you that a provider's markup moved.
Only a session against the live, logged-in page can. Entries in each adapter's `selectors.ts`
should carry a `Verified against the live page (YYYY-MM-DD)` stamp — this doc is how that stamp
gets earned. Coverage is currently partial: some ChatGPT entries are stamped only `verified against
the captured fixtures` (weaker — a fixture cannot detect drift), and the oldest ones carry no
per-entry stamp at all, inheriting only the file header. Treat an unstamped or fixture-only entry as
unverified, not as verified-by-default.

Most of the procedure below was written for ChatGPT and reads that way; it applies unchanged to any
provider. Per-provider facts live in **Verified findings**, which is grouped by provider.

## When to run one

- An extraction regression is reported (empty/truncated export, buttons not mounting).
- A `[VERIFY]` item is open in `tasks.md`.
- A selector is added or changed in `selectors.ts` — the stamp must not be copied from a sibling.
- Before a Web Store release whose diff touches adapter code.

**Re-measure these numbers, not just the selectors.** A selector that stops matching fails loudly;
a *quantity* that drifts can silently weaken a guard built on it, so any session run for the reasons
above should re-check the ones adapter code depends on:

| Number | Where it is relied on | What drift does |
|--------|----------------------|-----------------|
| Gemini's initial page size (**10**, held at 11 / 15 / 16 / 17 / 31 exchanges, last 2026-10-27) | `INITIAL_PAGE_SIZE`, the unwalkable-path threshold in `src/adapters/gemini/index.ts` | One-directional. A LARGER page size only over-triggers the guard (a complete page fails loud — safe). A SMALLER one under-triggers it: a conversation above the real page size but below 10 would be exported partially, silently, with nothing left to detect it. Gemini declares no total, so no code can catch this — only re-measurement. |
| ChatGPT `#history` raw page size (**28 rows**, zero variance across 72 full pages / 2 cold runs, 2026-07-28 — **pre-app-shell**; on the app-shell Recents list the rendered increment is **10 rows** (51 of 52 batches, the final one 11) against 20-row fetches that run far ahead of rendering, 2026-10-03) | `pageParityGate` in `src/adapters/chatgpt/index.ts`, counted via `sidebarConversationRow`; now secondary to the loading row (`sidebarLoadingStatus`) | The gate derives the size from the largest settled batch it observes rather than hardcoding 28, so a changed page size self-corrects. What drift breaks is the *shape*: the gate assumes a batch finishes growing before the next round, and classifies it then. If pages ever interleave, or hydration stretches a batch across a quiet round, a full page would read as short and the walk would settle early — silently. Re-measure the per-batch increment and its arrival pattern, not just the total. |
| ChatGPT message-list load-older latency (**first growth ≤ 4533 ms, later gaps ≤ 1602 ms**, 3 runs, 2026-09-29) | `LOAD_OLDER_DEFAULTS` dwell (24 × 250 ms = 6 s) in `src/adapters/chatgpt/index.ts`, pinned by `test/adapters/chatgpt/auto-scroll.test.ts` | The list declares no turn total, so the dwell is the only end-of-list signal. A backend slower than the dwell ends the load early and the export silently lacks the OLDEST turns — nothing downstream can detect it. Re-measure the gap to the first growth after a pin, not just the gaps between later batches: per run the first gap was 4533 / 1181 / 1320 ms and the longest later one 1602 / 1185 / 1387 ms — the 4533 outlier is what sizes the dwell. |
| ChatGPT `#history` page latency (**1509–7516 ms** confirmed, re-measured 2026-07-28; a 1502 ms minimum was seen but is unconfirmed as an inter-batch gap — was 1418–2830 ms on 2026-07-24) | `SIDEBAR_SCROLL_DEFAULTS` dwell, and the sizing of Gemini's `END_SETTLE_ROUNDS` | A slower backend than the dwell truncates silently on both providers. **No longer hypothetical** — measured 2026-07-25 at 725 of 852 conversations, silently, on the first Load more run (recorded below). The 2026-07-28 re-measurement found gaps above the shipped 5 s dwell in **both** runs (5 of 74 batches), so exceeding the dwell is not exotic — that is a count, not a claim about the tail's shape. |

## Tooling reality (read before promising anything)

The Playwright MCP server is **not repo-owned** — this repo checks in no `.mcp.json`. It comes from
a user-scoped Claude plugin (`playwright@claude-plugins-official`), configured with no flags —
`{"command": "npx", "args": ["@playwright/mcp@latest"]}`. On another machine or a fresh checkout it
may be absent or configured differently; confirm it is available before promising a live session,
and re-read its config rather than assuming the flags below.

- **The login now survives — corrected 2026-07-29.** This previously read "every session starts
  logged out", on the strength of `--help` saying a temporary directory would be created. Measured:
  a session opened straight onto a **logged-in** claude.ai *and* gemini.google.com with no login
  step performed at any point. Three facts were established, and the inference is left as one: the
  MCP config was re-read and is unchanged (`npx @playwright/mcp@latest`, still no `--user-data-dir`,
  still no `--extension`); the server that ran was **v0.0.78**; and persistent profile directories
  exist on disk under `~/Library/Caches/ms-playwright-mcp/mcp-chrome-*` (with older ones under
  `~/Library/Caches/ms-playwright/mcp-chrome-*`). Since nothing in the config asks for persistence,
  the server is evidently providing it — but *that v0.0.78 is the version which introduced it* was
  not tested. So plan for a live session **without** budgeting a login round trip, and re-check
  rather than assume: this is the server's behaviour, not something the repo pins or controls.
  Never try to reuse, read, or transplant
  the user's credentials; the profile persisting means their logged-in session sits on disk between
  runs, which is worth knowing before pointing the browser at anything sensitive.
- Two ways to make persistence explicit rather than incidental, **neither currently configured**
  (each needs an MCP config change, so propose it, don't assume it):
  - `--user-data-dir <path>` pinned to a stable directory, so the profile does not depend on the
    server's default.
  - `--extension` — attach to the user's already-running Chrome. Requires the "Playwright
    Extension" to be installed (Edge/Chrome only).
- **The MCP browser CAN run the unpacked extension** — corrected 2026-07-25, having been recorded
  here as impossible, which deferred four items on a false premise — three `[VERIFY]`s and one
  `[CONSTRAINT]`. The MCP config
  passes no `--load-extension`, but the browser it launches is an ordinary Chromium whose
  extensions page is available, so loading `dist/` by hand in the *running* browser works and the
  content script injects normally. **Read that narrowly:** what was measured is that the load
  *works*, not that it survives. Whether a hand-loaded unpacked extension outlives a browser restart
  is `[unknown — not measured 2026-07-29]`. It used to be inferred from the profile being temporary,
  but that premise was retracted by the login bullet above, so budget the by-hand load as a human
  step that *may* repeat each run and check rather than assume — what is automatable is everything
  *after* it. Three consequences, each measured in the sessions recorded below:
  - `chrome://extensions/` **is scriptable**. The extension's id, version and enabled state read
    out of `extensions-manager`'s nested shadow roots, and `#dev-reload-button` can be clicked to
    pick up a fresh `npm run build`. Be precise about what that buys, because it is less than it
    looks: the **version read proves almost nothing** — in the session below it was 1.7.0 both
    before and after the rebuild, since a `[DOCS]` change does not bump it — so what establishes
    which code is running is the build-then-reload *sequence*, not the number. And `npm run build`
    builds the **working tree**, so the sequence proves working-tree parity; that is HEAD parity
    only when the tree is clean, which is worth a `git status` if the distinction matters. Reload
    the *content* tab too: an extension reload orphans the content script already living in it.
  - **Exports are verifiable as real files.** Click a toolbar button and await Playwright's
    `download` event, then `saveAs` and measure on disk. This is the only route that also covers
    PDF, whose bytes come from pdfmake's own internal blob URL.
  - **Do not try to hook the export from the page.** Content scripts run in an **isolated world**,
    so a `URL.createObjectURL` patch installed via `browser_evaluate` never sees the extension's
    calls. DOM inspection of the mounted buttons is unaffected — they are ordinary page nodes.

  Two practical notes. `page.emulateMedia({ colorScheme })` really does move both apps' themes
  (Claude flips `html[data-mode]`, Gemini swaps `body.light-theme`/`dark-theme`), so light/dark is
  measurable rather than a matter of asking the user to toggle a setting. And mind where the
  account's own conversation content lands: write exports and screenshots **outside the repo**
  (Playwright puts element screenshots in the CWD, *not* in `.playwright-mcp/`), and note that the
  MCP server writes page snapshots and console logs into `.playwright-mcp/` on its own — those
  snapshots are full accessibility trees of whatever was open. That directory is gitignored, so
  nothing reaches a tracked file, but it is worth clearing after a session rather than leaving a
  transcript of the user's conversations on disk.

## Standing test data in the measuring account

Synthesized fixtures kept in the logged-in ko-KR account for reuse — check they still exist
before relying on them, and create rather than defer when one is missing. Names only; ids are
deliberately not recorded here.

| Provider | Fixture | Shape (created) |
|---|---|---|
| Claude | `PV probe docs-only project` | one `.txt` knowledge document, zero conversations (2026-10-15); pinned on creation |
| Claude | conversation `Multiple artifacts in one reply` | 3 artifact cards: kinds `PY`, `문서·MD`, `코드·JSX` (pre-existing) |
| Claude | conversation `PV probe file creation` | 2 turns, 3 code-execution output cards: `표·CSV`, then `ZIP` + `문서·DOCX` (2026-10-15) |
| ChatGPT | project `PV probe long project` | 17 one-turn conversations, 7 rows below a 941 px viewport (2026-10-15) |
| Gemini | notebook `PV probe notebook` | 106 one-turn chats titled `PV Probe <n> …`, n = 1–108 without 32 and 58 (2 on 2026-10-15, 104 on 2026-10-17); #78 is titled `Probe 78 …`; no two titles equal |
| Gemini | notebook `PV probe empty notebook` | zero chats (2026-10-17) |

## The loop

**Step 0 — enumerate the whole measurable set BEFORE asking anyone to log in, and state it.** A
logged-in session is a resource the user supplied by hand; it is not repeatable on demand. So the
session is scoped once, up front, not discovered one measurement at a time. List, in the first
message of the session:

- every open `[VERIFY]` item in `tasks.md` and every GitHub queue issue waiting for measurement,
  named individually;
- every number in the *Re-measure these numbers* table above that this session's provider relies on;
- every selector changed in that provider's `selectors.ts` since its last recorded stamp.

Then work that list to exhaustion in the one session, and close by reporting each entry as
**measured / unmeasurable (with the reason) / out of scope**. Do not stop after the item that
prompted the session and wait to be asked for the next one — the standing failure mode here is a
session that ends with the user having to ask whether anything is left to measure, which costs
another login. An entry needing a conversation that does not exist in the account is not a blocker
either: create that conversation and measure it, rather than deferring the entry.

1. User logs in; navigate to the target page (conversation, `#history` sidebar, or a project home
   page `/g/g-p-…/project`).
2. `browser_evaluate` a **self-contained** snippet that re-runs the shipped logic: copy the selector
   strings and the algorithm out of `selectors.ts` / the adapter rather than importing them, so
   drift surfaces as a mismatch instead of being masked.
3. Return **counts, ids, and booleans — never conversation text.** Keeps the evidence small and
   keeps private content out of the transcript.
4. Compare against ground truth visible on the page (sidebar count, turn count, titles).
5. Return to the Step 0 list and take the next unmeasured entry. The session ends when every entry
   is measured or has a stated reason it cannot be — not when the first one is answered.

## When the user drives their own browser

Recurring pattern: the user is on the live page and pastes DevTools console output back. Give them
**one** self-contained snippet that logs a single compact object, and ask for the whole output. Do
not ask for conversation content, and do not ask them to run several snippets in sequence — each
round trip costs them a turn.

Keep the snippet's syntax conservative, because a round trip is exactly what a syntax error costs.
On 2026-07-25 a probe using optional chaining came back `Uncaught SyntaxError: Unexpected token '.'`
— the signature a parser without `?.` produces — while `node --check` parsed the same text fine; a
rewrite with no `?.`, no `Object.fromEntries`, and no non-ASCII characters (a `…` inside a string
literal was the other suspect) ran first try. The exact cause was never isolated, so treat this as a
cheap precaution rather than a diagnosis: prefer `async`/`await`, arrow functions, `Array.from`, and
plain loops, and verify with `node --check` before sending.

## Recording the result

A verification that isn't recorded gets redone next month.

- Stamp the selector(s) in `selectors.ts` with the date and what was confirmed.
- Resolve the `tasks.md` `[VERIFY]` item with the evidence — concrete numbers, not "looks fine".
  A verification that *disproves* the premise is a result: say so and close the item.
- If the finding is not about a selector — a latency, a list's paging shape, which element actually
  scrolls — `selectors.ts` has nowhere to hold it, so copy it into **Verified findings** below
  *before* closing the item. `tasks.md` entries are deleted when the work lands; a measurement that
  adapter code now depends on must not leave with them.
- Commit `[DOCS]`.

**Dump the raw per-round record before tearing the session down, and reconcile the aggregates against
it.** Both halves cost something on 2026-07-28. The probe was closed after reading only summary
statistics, so when review asked whether that session's 1502 ms minimum was a genuine inter-batch gap,
the run's ordering was already gone and the question had to be recorded as unanswerable rather than
checked. Separately, an aggregate computed as deltas *between* stored records silently omits the first
interval — published as `35 × 1008 px` where the totals in the same table required `36`, and three
independent reviewers each flagged that the arithmetic did not close. Neither is a measurement problem;
both are bookkeeping. Keep the full per-round array until the write-up is reviewed, and check that every
per-unit figure reconciles with the totals printed beside it.

**The record must also hold the evidence gathered *outside* the measurement loop.** On 2026-07-29 the
environment checks behind a correction to this very file — the MCP server's `--version`, the three
`.mcp.json` copies, the on-disk profile directories — were run in-session but never written down, so
the resulting doc claim was unbackable from the record and an independent reviewer read it as
fabricated. Tooling, version and path facts feel like context rather than measurement, which is
exactly why they get dropped. Write them into the record with the DOM numbers: the test is not "did I
check this?" but "could someone holding only the record confirm it?"

## Verified findings

Results worth keeping after the `tasks.md` `[VERIFY]` item that produced them is closed — a
measurement of live behavior that adapter code now depends on. Numbers, not impressions; each
entry names the account scale it was measured at, because these are not scale-invariant.

## Manifest / permissions

*Not provider-specific — kept here because it is a live measurement of the loaded extension, and
this is where those live.*

### 2026-07-25 — `host_permissions` is not needed; the grant was dropped

Settled the `[CONSTRAINT]` "is `host_permissions` needed at all?". Resolved by experiment rather
than by argument, as the ticket required: a build with `host_permissions` removed was loaded
unpacked and exercised on the live, logged-in hosts.

**What the browser actually loaded.** Read directly from
`chrome-extension://<id>/manifest.json` — stronger evidence than the build-then-reload sequence,
because it is Chrome's own parse rather than an inference about which bundle is live:
`host_permissions` absent, `permissions: ["storage"]`, `content_scripts[0].matches` intact with all
four hosts. The extension listed as enabled with no error card.

**What still worked, per host** (single account, ~852 conversations):

| Host | Toolbar | Export |
|------|---------|--------|
| `chatgpt.com` | mounts, `placement=native`, 5 buttons (incl. bulk) | Markdown 716 B, real content. Bulk panel opens and enumerates 20 rows |
| `claude.ai` | mounts, `placement=native`, 4 buttons | Markdown 13,607 B; PDF 79,853 B, valid `%PDF-1.3` header |
| `gemini.google.com` | mounts, `placement=native`, 4 buttons | Markdown 15,049 B, real content |
| `chat.openai.com` | **not measurable** | — |

**`chat.openai.com` is a redirect-only origin.** `GET https://chat.openai.com/c/<id>` returns
**HTTP 308** to `https://chatgpt.com/c/<id>`. No document ever loads on that origin, so there is no
page for a content script to run in — with or without the grant. Read that precisely: this host was
**not** confirmed working, and it is **not** evidence that the removal is safe there. It is evidence
that there is nothing there to break. The `HOSTS` entry is consequently inert; whether to keep it is
a separate question (recorded as a follow-up), not something this experiment settled.

**Why the grant was redundant.** Under MV3 a *statically declared* content script injects on
`matches` alone; `host_permissions` additionally grants cross-origin fetch/cookie access **from an
extension context**. This extension has no such context: no background service worker, no
`fetch`/`XHR`/`sendBeacon` anywhere in `src/` — verified by grep across the whole tree, and
mechanically enforced over every JS/TS file in it by `test/privacy/no-external-network.test.ts`
(`SCAN_DIRS: ['src']`; `src/options/index.html` sits outside *that* half's file-type filter and is
covered by the HTML halves instead) — no `chrome.tabs`/`scripting`/`cookies`, downloads via
`URL.createObjectURL` + `<a download>`, PDF font base64-embedded. (That last clause was true when
this was measured; the faces have since moved to `web_accessible_resources` and are read at export
time over a `chrome-extension://` URL — a same-package address, so the conclusion is unchanged.) `npm run build` is `vite build`
only, so crxjs HMR — the one plausible build-time consumer — never applies to a shipped artifact.

The one non-obvious dependency, checked because it is the part that *could* have broken: crxjs
emits the content script as a small loader that dynamically imports the real bundle over a
`chrome-extension://` URL, which needs `web_accessible_resources`. It derives that block's
`matches` from the same `HOSTS` list feeding `content_scripts`, **not** from `host_permissions` —
confirmed in the built `dist/manifest.json`, whose `web_accessible_resources[0].matches` still
lists all four hosts after the removal. That is the mechanical reason the dynamic import kept
working, rather than it merely appearing to.

**What this does NOT buy.** The install-time warning is unchanged: Chrome derives host warnings from
`content_scripts.matches` too. The win is that the *granted* API surface shrinks to what is used.
Do not describe this to users as a reduced permission prompt.

The decision is now held mechanically by `test/privacy/manifest-least-privilege.test.ts` — re-adding
`host_permissions` turns it red, forcing a fresh measurement rather than a silent revert.

### 2026-07-26 — the extension-pages CSP blocks remote subresources, and breaks nothing

Settled the `[CONSTRAINT]` "the privacy gate checks HTML for `<script>` only". The static gate was
widened to every URL-bearing attribute, but the gate is a *review-time* control; this session
measured the *runtime* one that was added alongside it.

**What Chrome accepted.** `npm run build` at 1.7.2, then `#dev-reload-button` on the already-loaded
unpacked extension. It re-listed as **1.7.2, enabled, no error card** — which is the load-time
evidence that matters, because Chrome refuses to load an extension whose
`content_security_policy.extension_pages` is malformed or relaxes `script-src`/`object-src`.
`dist/manifest.json` carries the policy verbatim; crxjs does not rewrite it.

**What the policy actually blocks**, probed from inside the loaded options page
(`chrome-extension://<id>/src/options/index.html`):

| Probe | Result |
|-------|--------|
| `<img src="https://example.com/…?d=leak">` | **blocked** — `Loading the image … violates … "img-src 'self'"` |
| `<iframe src="https://example.com/">` | **blocked** — `Framing … violates … "frame-src 'none'"` |
| `<style>@import "https://example.com/…css"</style>` | **blocked** — `Loading the stylesheet … violates … "style-src 'self' 'unsafe-inline'"` |
| `fetch('https://example.com/…')` | **blocked** — `Connecting to … violates … "connect-src 'self'"` |
| `new WebSocket('wss://example.com/…')` | **blocked** — same directive; the constructor still returns, only the connection is refused |
| `new EventSource('https://example.com/…')` | **blocked** — same directive; surfaces as an `error` event, `readyState` 2 |
| `<img src="/icons/icon16.png">` (in-package) | loads |
| `fetch('/manifest.json')` (in-package) | loads — `connect-src 'self'` does not cost same-package reads |

Note the iframe's DOM event is a **`load`, not an `error`** — Chrome swaps in `about:blank` when
`frame-src` refuses. Only the console violation distinguishes blocked from loaded; do not read a
frame's `onload` as evidence the policy is off.

**`connect-src` was the omission worth re-measuring.** It was first left unset on the grounds that
crxjs's dev-mode HMR needs localhost — a justification that does not survive contact with this repo,
which has no `dev` script at all (`build` is plain `vite build`). With no `default-src`, an unlisted
directive is unrestricted rather than defaulted, so the three probes above were live egress from an
extension page until `connect-src 'self'` was added on review.

**`style-src 'self' 'unsafe-inline'` is accepted by MV3.** The inline allowance is rejected for
`script-src`, which is what made this worth measuring rather than assuming. It is required here (the
options page ships a 55-line inline `<style>`), and the `'self'` half is what closes the remote
`@import` above — a vector that the `url()` half of the static gate does not see either, so leaving
`style-src` unset would have left one path open in *both* layers.

**Nothing broke.** Computed style on the live page is `padding: 20px`, `font-size: 14px`, `fieldset`
border `1px` — the page's own inline CSS applies, and a rule injected into a fresh `<style>` took
effect too. Five checkboxes render and the title reads `prompt-vault 설정`, i.e. the module script ran
and `chrome.i18n` resolved, so `script-src 'self'` is satisfied by the bundled entry. Console was
clean before each probe and carried exactly the violation above after.

**Do not read the extensions-page error card as a load failure.** After probing, the item showed an
errors button — it holds the *runtime* CSP violations the probes just caused, not a manifest parse
error. A rejected `content_security_policy` fails differently: the extension does not load at all.
The load-time evidence is the item re-listing as enabled at the expected version.

Held mechanically by `test/privacy/manifest-least-privilege.test.ts`, which asserts each directive
by name — dropping `img-src` turns it red (verified by neutralization).

### 2026-07-26 — `chat.openai.com` redirects origin-wide; the inert `HOSTS` entry was dropped

Settled the `[CONSTRAINT]` follow-up the 2026-07-25 experiment above deliberately left open: the
`chat.openai.com` entry reached nothing, but "a 308 measured once is not proof the origin is
permanently redirect-only", so the entry was not removed on that measurement alone.

**Re-measured 2026-07-26**, and widened past what the first session checked:

| Request | Status | `location` |
|---------|--------|------------|
| `GET https://chat.openai.com/c/0000-test` | `HTTP/2 308` | `https://chatgpt.com/c/0000-test` |
| `GET https://chat.openai.com/` | `HTTP/2 308` | `https://chatgpt.com/` |

**The new fact is the second row.** The first session measured only `/c/<id>`, which is consistent
with a path-scoped rule; the bare root redirecting too means the redirect is **whole-origin**. There
is no page anywhere on that host, not merely no conversation page — so there is nothing a content
script could be missing out on, under any future URL shape OpenAI might route there.

**Method, stated precisely because it is weaker than the sessions elsewhere in this file:** plain
`curl` with a Chrome UA, no browser, no logged-in session. That is sufficient *for this claim* and
only this claim — a 308 is decided by the server before any document exists, so there is no DOM to
inspect and a browser would follow the same redirect by HTTP semantics. It is **not** evidence about
anything that needs a rendered page. Two sessions a day apart now agree, which is what raises this
above the single measurement the finding refused to act on.

**What changed.** `https://chat.openai.com/*` was removed from `HOSTS` in `manifest.config.ts`,
which drops it from both `content_scripts[0].matches` and the crxjs-generated
`web_accessible_resources[0].matches` (same source array — see the 2026-07-25 entry above). Golden
principle #2: a host reaching nothing is not the minimum needed, and it was charging real cost —
a line in the install-time host warning and a row in the Web Store permission justification.
`docs/PRIVACY.md` and `docs/store-listing.md` were updated to match.

**What deliberately did NOT change.** `SUPPORTED_HOSTS` in `src/adapters/chatgpt/matches.ts` still
lists the hostname. A JS constant carries no permission cost, and keeping it means restoring the
origin is a one-line manifest change if OpenAI ever stops redirecting. The asymmetry is commented on
both sides so it does not read as drift.

Held by `test/privacy/manifest-least-privilege.test.ts`, which asserts no declared `matches` pattern
mentions the host. Re-adding it turns that gate red on purpose: the correct way back is to
re-measure and restore with a new date, not to delete the assertion.

### 2026-07-26 — an `<iframe srcdoc>` really does fetch its nested subresources, in both spellings

Settled the premise the `[CONSTRAINT]` follow-up from the PR #44 review refused to build on: that
markup nested inside a `srcdoc` attribute fetches was *inferred from spec*, and the finding said so
and said "measure before fixing". This is the one privacy-gate claim `happy-dom` cannot settle — it
parses the nested document but issues no requests — so the usual parser diff was not available and a
real browser was needed.

**Measured 2026-07-26.** A page served from `python3 -m http.server` on `127.0.0.1`, loaded once in
Chrome via Playwright; the verdict is the server's own access log, not anything read out of the DOM:

| Markup on the page | Server logged a request |
|--------------------|-------------------------|
| `<iframe srcdoc="<img src='/nested-img-fetched.png'>">` | **yes** |
| `<iframe srcdoc="&lt;img src='/entity-encoded-img-fetched.png'&gt;">` | **yes** |
| `<img src="/control-top-level-img.png">` (control) | yes |

**The second row is the one that shaped the fix.** The entity-encoded spelling is how nested markup
is written so the *outer* document still parses — the form to expect, not the exotic one — and it
fetches identically. A decoder that handles only numeric references (as `isLocalInTreeSrc` does,
rejecting a surviving `&` instead of decoding it) would find no nested tag at all there, which is a
silent hole rather than the over-report that rejection buys everywhere else.

**Method, stated precisely:** a local origin and a plain HTTP server, no logged-in session and no
chat site involved. Sufficient *for this claim* and only this claim — whether the browser issues the
subresource request at all is decided by the frame's own parse, and a remote host would only add
DNS. It is not evidence about anything CSP-dependent: this probe ran on an ordinary web page, while
the extension's own pages carry `frame-src 'none'`, which blocks such a frame outright.

**What changed.** `findSubresourceViolations` in `test/privacy/no-external-network.test.ts` now
decodes a `srcdoc` value and re-runs the whole subresource collector over it — see the `srcdoc`
bullet in `docs/conventions.md` for the three calls that follow (named-reference decoding, single
pass, depth cap that reports rather than returns clean). The runtime control did not change and did
not need to; this is the static half catching up.

**Second round, same session — the fix's own decoder was measured too, and two shapes fetched while
it returned clean.** Raised in QA review, then confirmed the same way (Playwright + local server,
one page, four frames, verdict read from the access log):

| Markup inside `srcdoc` | Server logged a request |
|------------------------|-------------------------|
| `&lt;img data-x=1&gt=1 src='/gt-equals-fetched.png'&gt;` | **yes** |
| `&lt;img data-x=&APOS; src='/upper-apos-fetched.png'&gt;` | **yes** |
| `&LT;img src='/upper-lt-fetched.png'&GT;` | **yes** |
| `&lt;img src='/no-semicolon-tail-fetched.png'&gt` | **yes** |

Rows 1–2 were the hole. The first cut decoded named references case-insensitively and with the `;`
optional, so `&gt=1` became `>1` and `&APOS;` became `'` — each injecting a character the real parser
never produces, which ended the nested tag's attribute list early and pushed the live `src` outside
it. The scan returned `[]` for markup Chrome fetched from. **The lesson is the asymmetry:** for a
gate like this, over-*reporting* is safe and over-*decoding* is not — a wrong decode does not add a
false hit, it deletes a true one. Rows 3–4 are the guard rails on the fix: both are genuinely
decodable (`&LT;`/`&GT;` are real table entries; a semicolon-less `&gt` not followed by `=` or an
alphanumeric does decode), so a correction that simply stopped decoding would have lost the closing
`>` and read no nested tag at all — the opposite hole. All four are pinned as tests.

## ChatGPT

### 2026-10-27 — the app-shell header is `pointer-events: none`; every injected toolbar button was unclickable

Playwright MCP session, ko-KR account, unpacked build reloaded from `dist/`, on a project
conversation (`PV probe long project`). Counts and computed styles only.

- **Measured.** The toolbar mounted natively (`data-prompt-vault-placement="native"`) inside
  `header` (`position: fixed; z-index: 30; pointer-events: none`) →
  `[data-testid="app-shell-header-context-menu-surface"]` (`none`) → a wrapper `div` (`none`).
  `pointer-events` inherits, so all **6** of our buttons computed `none`, and
  `elementFromPoint` at each button's centre hit the transcript scroller (`role="region"`,
  `aria-label="대화"`), not the button. Playwright's own click on one refused for the same
  reason ("subtree intercepts pointer events"). ChatGPT's native Share button in the same header
  hit itself: its wrappers set `pointer-events: auto` again.
- **Fix, measured before shipping.** Setting `pointer-events: auto` on our container made
  `elementFromPoint` land on **6 / 6** buttons. `createButtons` now sets it on the native
  container, pinned by a mount test that resolves the inherited value by hand (happy-dom does
  not compute `pointer-events`).
- **The project-home trigger is not affected.** On the same project's home it mounted first as the
  overlay (on `body`), then upgraded to native inside the list `section`; in both states every
  ancestor computed `pointer-events: auto` and `elementFromPoint` hit the button. Claude's and
  Gemini's list triggers were not measured in this session `[unknown — not measured]`.
- When the header started doing this is `[unknown — not measured]`: no earlier ChatGPT entry
  records a real pointer click on a toolbar button, only DOM placement and programmatic exports.

### 2026-10-27 — host CSS hides bare checkboxes; the bulk panel showed no checkbox at all

Playwright MCP session, ko-KR account, unpacked build loaded, opened from the project
conversation `PV probe replies` (`PV probe long project`). Computed styles and sizes only.

- **Measured.** Every `input[type=checkbox]` in the bulk panel — **20** (19 rows + select-all) —
  computed `appearance: none`, `border-width: 0`, transparent background and a **0 × 0** box: the
  panel listed titles with no visible control, and the format `<select>` lost its dropdown arrow.
  The page's own CSS reset is the source; our inline styles set neither property.
- **Fix, measured.** Inline `appearance: auto` plus an explicit 16 px box (and `appearance: auto`
  on the select) rendered all **20** checkboxes at **16 × 16**; checking one row moved the export
  button to "선택한 1개 내보내기". Pinned by a bulk-panel test on the inline styles.

### 2026-10-15 — a 17-conversation project home renders every row; the reveal path finds a below-fold target

Clears the long-project prerequisite of 2026-10-05 below. Playwright MCP session, ko-KR account,
user logged in by hand. A project (`PV probe long project`) was created and filled with one-turn
chats from its home composer; 24 sends were attempted and **17** produced a conversation (7 timed
out waiting for the `/c/` route). The home composer is a `[contenteditable="true"]` labelled
*… 의 새 채팅* — `#prompt-textarea` matched nothing there.

- **No paging, no virtualization at 17.** `main section ol > li` **17** (`group/project-chat`),
  17 project links, 17 distinct ids; viewport 941, **7** rows below the fold. The scroll port is a
  `div` (`scrollHeight 1392 > clientHeight 849`), as on 2026-07-24. Scrolling it to the bottom and
  waiting 4 s left the same 17 ids in the same order. Behaviour past 17 rows is
  `[unknown — not measured]`.
- **Reveal after returning home.** From the newest conversation, clicking
  `header a[href$="/project"]` returned home and the **oldest** row's anchor (top 1382 > viewport
  941) was in the DOM **332 ms** after the click; inside `[data-app-shell-active-page="true"]` the
  home held 17 links, 7 below the fold. `findProjectConversationAnchor` does not need the row on
  screen, so `revealFromProjectHome` resolves below-fold targets at this size.
- **Changed since 2026-09-29: the sidebar now lists the project's chats.** On a project
  conversation page there were **18** `a[href*="/g/g-p-"][href*="/c/"]`, all inside `nav`, under
  `[data-sidebar-project-container-id="project:g-p-<id>"]`. Inside the active page scope there were
  **0**, so the adapter's `activePage`-scoped lookup is unaffected and still takes the return-home
  path.

### 2026-10-05 — long-project prerequisite remains unavailable

Same native Chrome session as the Claude bare-project measurement. Counts exclude
conversation text and identifiers. No export or runtime change was performed.

**ChatGPT long-project prerequisite:** three inspected projects held 8, 0, and 0
conversations. With DevTools closed, the eight-link project had viewport height
963, no links below the viewport, and no scrollable ancestor in the measured
project-link region. Overflow induced by docked DevTools is not evidence for
a naturally long project. The prerequisite remains unavailable in these samples.

### 2026-10-03 — the Recents list's true end, its 429 budget, and the load-error row

Same account (ko-KR UI), Playwright MCP, 08:23–08:51 UTC. Fetches were read from
`PerformanceResourceTiming` (`responseStatus`, URL `offset`), never from response bodies; evidence
is counts, offsets, statuses, attribute names and ChatGPT's own UI strings. One run was cut short
when the MCP page reported `Target page, context or browser has been closed` mid-walk (cause not
established); its numbers up to that point are kept below.

**Paging.** The page fetches `GET /backend-api/conversations?offset=N&limit=20&order=updated…`,
20 per request, and once a pin starts it, chains requests back to back (each begins as the previous
one ends) far ahead of what it renders — fetched offset 1180 while 600 rows were on screen. Rows
render in increments of **10** (51 of 52 batches at the adapter's own pace, 0.9 viewport per
500 ms; the last increment at the true end was 11). Gap between rendered batches at that pace:
median **2007 ms**, max **3101 ms** (52 batches, 29 → 550 rows in 100 s) — inside the 11.5 s
`SIDEBAR_SCROLL_DEFAULTS` stall window, so its sizing stands. Single request durations grow with
offset: ~0.8 s near offset 20, 2.5–4.2 s past offset 900 (3 s pace); one outlier of **9306 ms**
(offset 440, 10 s pace).

**True end.** A 3 s-paced walk reached **1201 rows** (1201 distinct keys) after 62 requests, all
200, the last at offset 1180. At the end the loading row was removed, the last list child was a
conversation row, and 15 s more pinned to the bottom added nothing. Whether the load-error row
(below) is absent at a genuine end was not checked on that walk, and a second full walk was not
possible once the budget ran out — `[unknown — not measured]`. Treating that row as "incomplete"
fails in the safe direction regardless: at worst it warns on a complete list.

**Recents is not only top-level chats.** Of the 1201 rows, **961** link `/c/<id>`, **232**
`/g/g-<gizmo>/c/<id>` (GPT chats) and **8** `/g/g-p-<id>/c/<id>` (project chats); the first 20–90
are all `/c/`, which is what the 2026-09-29 entry saw. The loader collects only `/c/` — unchanged,
as on the pre-app-shell `#history` (852 of 1042, 2026-07-24) — while `pageParityGate` counts every row.

**429 is a session budget, not a pace.** Before the first 429 the session had made ~210 requests
in ~17 minutes, all 200: a 10 s-paced walk (61, until the page closed), the 3 s-paced walk to the
end (62), an adapter-paced walk (56 in ~110 s), then pins every 50 ms (32). The 33rd request of
that last run, offset 620, got **429** (08:40:18). Afterwards:

| Time after a 429 | What happened |
|---|---|
| 0–115 s | The page sent **no** retry; pinning every 5 s changed nothing. Rows already fetched kept rendering up to 629, then the loading row was **removed** — and an error status appeared (held 30 s+) |
| ~3 min 31 s | A click on that status's button: offsets 620, 640 → 200 and loading resumed; on the next pins 660 → 200, 680 → **429** again (08:44:08) |
| +8, +23, +38, +53 s (after the 680 429) | Four clicks: **no request sent at all** |
| +68 s | A click: offset 680 → 200; on the next pins 700 → 200, 720 → **429** |
| Reload inside the window | 20 → 109 rows rendered from cache with **no** `conversations` request in resource timing; the loading row disappeared at 109; the error status was up from the first read |
| Reload after 5 min idle | No error status; offsets 0, 20 → 200, 40 → **429** |

So the budget refills at roughly two or three requests per several minutes, and a large account
cannot be completed by waiting inside one walk — the loader does not back off. Mechanism (token
bucket or otherwise) not established.

**The load-error row.** The error state is `div[role="status"][aria-busy="false"]` rendered as the
`[role="list"]`'s **next sibling** — not a list item, which is why the 2026-09-29 check (scoped to
list items) saw nothing — holding the text "대화 기록을 불러올 수 없습니다" and one
`button` ("다시 시도"). It is the only on-screen difference between a list cut by a 429 and a
complete one, mid-list or at offset 0. `selectors.sidebarListRetry` matches its button: the walk
treats it as a page still owed (so it reports incomplete) and presses it once when it starts, so a
re-run after the window recovers the list. The rate-limit warning asks the user to wait a few
minutes as soon as this error row is present; generic incompleteness retains the ordinary rerun
warning. An error-row stall skips the 20 extra pending rounds (10 seconds), since no page will
arrive without a retry; the base 23-round dwell and healthy pending grace remain unchanged.
Fixture: `test/fixtures/chatgpt/sidebar-error.html`.

### 2026-09-29 — the "app-shell" conversation page: what moved, and three things that are not selectors

ChatGPT shipped a redesigned DOM ("app-shell"); every conversation-page selector matched 0 and
the toolbar fell back to the overlay. Measured on a logged-in account with Playwright MCP, over
20 existing conversations, a 31-turn walk (`/c/6aba2292…`), and three conversations created for
the purpose (the fixtures). Evidence was counts, attribute names and ids — no conversation text
left the page except from the synthetic fixture conversations. The new selectors are stamped in
`src/adapters/chatgpt/selectors.ts`; what follows is what they cannot hold.

- **Message units, not role nodes.** A turn (`[data-turn-key]`, window-local keys — not a global
  index) holds a user unit and/or an assistant unit, each `[data-chatgpt-search-message-ids]`.
  Seen: assistant-only turns (scheduled tasks), an unanswered prompt, image-only prompts with no
  `[data-user-message-bubble]`. The assistant unit's id list repeats its id (`X X`) or lists
  tool steps with the reply last.
- **The list scrolls `column-reverse`.** `scrollTop` runs `-(scrollHeight - clientHeight)` (top)
  to `0` (bottom); a positive write clamps to 0. The pre-app-shell walk (`scrollTop = 0` as the
  top, `+=` downward) sees only the newest window and cannot move.
- **Windowed, and older turns mount on reaching the top.** About six turn nodes exist at once;
  pinning to the top grew `scrollHeight` 5975 → 58031 px while the node count stayed 6. So
  progress is read from height, never node count. No element declares the total (checked:
  `aria-setsize`, the virtualizer wrapper — a `height:` style equal to the loaded height —, the
  user-message navigation). Latency: see the re-measure table.
- **Code blocks render three ways** under `[data-markdown-copy="code-block"]`: static
  `<pre><code>`, static `code.whitespace-pre!`, or a CodeMirror 6 editor. The mix varied per
  load with no hover involved; long blocks were CodeMirror from first paint. CodeMirror holds
  one `.cm-line` per line with no newline characters, and virtualizes: a 150-line block had 36
  lines in the DOM and a `.cm-gap` spacer. Its lines render only inside the window AND its pane
  — with the block below the fold, scrolling the pane still yielded 36; after
  `scrollIntoView({ block: 'nearest' })`, all 150 (20 px lines, 12 px top padding, wrapping off
  by default). No attribute holds the source. The adapter reads a gapped block by scrolling it
  into view and walking its pane; verified end to end through the loaded extension: MD and PDF
  both held `print(1)`..`print(150)` exactly.
- **Prompts render two ways.** A plain prompt is pre-wrap text with typed inline code as
  `<code>` (backticks dropped). A prompt holding a fenced block renders through the reply
  pipeline inside `[data-markdown-text-tone="user-message"]` — 25 of the 31-turn walk's 31
  prompts — with header-less code blocks.
- **Result through the extension (31-turn conversation):** toolbar mounted in the header bar,
  left of Share, 36×36 buttons, not an overlay. MD: 31 `## User` + 31 `## Assistant`, 213 code
  blocks against 213 counted on the page by an independent walk. PDF: 31 + 31 role labels.
- **Unmeasured:** the deep-research frame (`expandedReportFrame`) — no such conversation in the
  account; the file-citation chip (`chatgpt-library-file-citation`) is exported as its label
  text, a judgement not a measurement.

### 2026-09-29 — app-shell sidebar, project pages, and the "loading earlier messages" status

Slices 2–3 of `docs/design/chatgpt-app-shell-remap.md` plus the load-older dwell, same account and
day as the entry above, Playwright MCP. Evidence was counts, attribute names, ids and ChatGPT's own
UI strings — no conversation text.

**Sidebar.** There is no `#history`. The left panel scrolls in `[data-app-action-sidebar-scroll]`
and holds `section[data-app-action-sidebar-section]` blocks whose
`data-app-action-sidebar-section-heading` is an untranslated key (`Pinned`, `Projects`, `Recents`
on a ko-KR UI). Recents wraps `[data-sidebar-project-container-id="chats"] > … > [role="list"]`,
one `[role="listitem"][data-sidebar-chatgpt-conversation-key="chatgpt:conversation:<id>"]` per
conversation holding one `a[href^="/c/"][data-interactive-row-link][aria-label]`. Every row in it
was a top-level `/c/` chat (20 of 20, then 90 of 90); the Projects section rows carry no anchors at
all (buttons that expand in place). *(Corrected 2026-10-03: deeper in the list Recents DOES hold
GPT- and project-scoped rows — 240 of 1201 — see that entry.)*

- **Paging.** 20 rows at load; pinning the bottom grew it 29, 30, 40 … 90 in ~10-row steps, while
  the page itself fetched `backend-api/conversations?limit=20&offset=…` 20 at a time (offsets
  0–120 in ~6 s). The rendered increment is therefore not the server page size, and the 28-row
  `pageParityGate` premise no longer describes this list; the gate is kept only as secondary
  evidence and its page size on this DOM is `[unknown — not measured]`.
- **The loading row.** While more rows are owed, the list ends in an extra
  `[role="listitem"]` holding `[role="status"]` ("채팅 불러오는 중" plus shimmer bars). The loader
  treats it as "a page is still owed" (`sidebarLoadingStatus`).
- **429 is the failure mode, and it is silent on the page.** Pinning every 50 ms made the page's
  own fetch at offset 140 answer **429**; the list stopped at 90 with the loading row still up for
  30 s+ of further scrolling. That is the case the loading row catches (the loader reports
  incomplete). A later fresh load got 429 at offset **0**: the list rendered 29 cached rows, then
  the loading row **disappeared** with nothing else on the page saying the list was cut short. So
  the row's presence is evidence of more rows; its absence is not evidence of the end. That
  second case is not detectable from the DOM — record, not guard. *(Superseded 2026-10-03: it is
  detectable — the error status renders as the list's next sibling, outside the list items this
  session looked at. See that entry.)*
- **Unmeasured:** the list's true end (the rate limit held for the rest of the session, so no walk
  reached it) and inter-batch latency on this DOM. `SIDEBAR_SCROLL_DEFAULTS` keeps its 2026-07-28
  sizing.

**Project pages.** The home page (`/g/g-p-<id>/project`) is unchanged in the parts the adapter
reads: `main section > ol > li.group/project-chat` (was `group/project-item`) `> a[href="/g/g-p-<id>/c/<id>"]`
with the title in `.text-sm.font-medium` and a preview in a sibling; 8 of 8 rows rendered for the
8-conversation demo project. The loaded extension's trigger mounted natively in that section as a
`btn btn-secondary h-9 px-3` button. What changed is the **conversation page**: it links to no
other project conversation anywhere (0 `a[href*="/g/g-p-"][href*="/c/"]`; the sidebar project
entry is collapsed and anchorless), so the second open of a bulk run had nothing to click. The
header carries the back link (`header a[href$="/project"]`, slug form), and clicking it swapped to
the home list client-side in 122 ms, so `openProjectConversation` now returns home first when the
target is not on the page.

**Load-older status.** A conversation with older turns unmounted renders, above its first turn,
`[data-thread-find-target="conversation"] > div.flex.justify-center.py-4 > div[role="status"]`
("이전 메시지 불러오는 중…" with a spinner). On the 31-turn walk it was present from first paint
(before any scroll), stayed up across every batch gap, and vanished with the final batch; the
height moved once more (−58 px) 244 ms later and never again in 15 s. A 2-turn conversation never
rendered it and did not grow over 7 s. The thread's other `[role="status"]` is an `sr-only` span in
the scroll footer (`[data-thread-scroll-footer]`), which the `> * >` depth excludes. The adapter
now ends the load after a short settle once it has **seen** the status clear; if it never saw one
it keeps the 6 s dwell, because absence cannot tell a short conversation from drifted markup. A
status that stays up with nothing arriving for 15 s (over 3x the slowest measured gap) is treated
as a stuck fetch and fails loud, rather than holding the tab until the step cap.

**Hidden route pages — the finding that mattered most.** The app-shell keeps previously visited
routes mounted: after a few navigations the document held **5** `main`s, 5 headers and 5
`[data-app-action-timeline-scroll]`s, each inside a `[data-app-shell-active-page="false"]` wrapper
whose child is `display: none`, plus the one `[data-app-shell-active-page="true"]` on screen. The
left sidebar sits outside all of them. Every document-wide query the adapter made therefore hit a
hidden route first, and both halves of that were observed through the loaded extension (1.14.0,
built from this branch before the fix):

- the export toolbar was mounted into a **hidden** header (`getBoundingClientRect().width 0`) — the
  toolbar simply vanished after an in-app navigation;
- a project bulk run saved 4 of 8, and the saved files held **3 and 2 turns** from conversations
  that have 1 — messages of hidden routes merged into the export (the zero-height hidden scroll
  container sent the walk to the one-shot read, which read every route).

`selectors.activePage` now scopes every page-level read (toolbar mount, thread, load-older status,
project list, back link, open/readiness checks). After the fix, through the rebuilt extension:
project bulk **8 of 8** in 71 s, each file 1 User + 1 Assistant with 8 distinct bodies, ending back
on the project home; sidebar bulk **3 of 3** in 33 s; toolbar native and visible after an SPA hop;
the 31-turn walk exported twice with 31 User + 31 Assistant, byte-identical. A panel "Load more"
at the adapter's own pace reached 76 rows, hit **429** again, and ended with the incomplete warning
rather than a silent stop.

### 2026-07-24 — `#history` sidebar is append-only, not a recycling virtualizer

Measured on a 1042-conversation account. The rendered node count grew **monotonically from 28 to
1042** and always equalled the cumulative unique-id count (`windowed: false`) — rows are never
trimmed off the top at this scale. The accumulate-across-rounds logic in `loadMoreConversations`
guards a recycling path that this account never exercises; it stays correct and unit-covered, but
do not cite live evidence for it.

### 2026-07-24 — `#history` pages in from the server, at 1418–2830 ms per page

Same account. Four consecutive lazy batches were timed; every one cost a server round-trip in that
range. This is why the list loaders carry their own scroll tuning (`SIDEBAR_SCROLL_DEFAULTS` in the
adapter) instead of the message viewport's much shorter stall window. A patient replay (1500 ms per
step, 8 stable rounds) reached all 852 top-level `/c/` conversations (1042 counting project- and
GPT-scoped rows) and settled at the true bottom, confirming the list itself loads fine.

### 2026-07-25 — the bulk panel's rendered "Load more" done state, and a MEASURED silent truncation

First run of the **built extension**'s bulk panel (1.7.0, loaded unpacked into the MCP browser and
reloaded from a fresh `npm run build`; working tree clean, so `dist/` was at HEAD). Same
1042-conversation account as the 2026-07-24 entries. Opened from a conversation page's toolbar
(`data-prompt-vault-placement: native`, 5 buttons — 4 formats plus bulk). No export was run: this
session measured the load-more UI only. The profile's locale rendered every `chrome.i18n` string in
Korean; labels below are quoted by their English message values (`bulkPanelLoadMore`,
`bulkPanelLoadMoreDone`, …), as the other provider sections do.

The panel opened with **19 rows** (the `#history` rows rendered at load, plus its select-all
checkbox — a structural detail worth stating because a `div > label > input` selector counts 20).
Three rows were checked, then "Load more" was clicked repeatedly:

| Run | Rows before → after | Progress line reached | Settled button | Status line | Checked |
|---|---|---|---|---|---|
| 1 | 19 → **725** | 725 | `Load more`, **enabled** | cleared to `''` | 3 |
| 2 | 725 → **852** | 852 | `Load more`, **enabled** | cleared to `''` | 3 |
| 3 | 852 → 852 | 852 | **`All conversations loaded`, disabled** | cleared to `''` | 3 |

**Run 1 truncated at 725 of 852 — 127 conversations, 14.9%, missing with no error.** 852 is ground
truth: it matches the top-level `/c/` count measured 2026-07-24, and it is where runs 2 and 3
converged. Run 1 did not fail — it cleared its status line and re-enabled the button, exactly as a
complete run does. This is the **first measured instance** of the residual hazard the review backlog
records as theoretical (a `#history` page slower than the 5 s dwell — `SIDEBAR_STABLE_ROUNDS 10` ×
`SIDEBAR_STEP_DELAY_MS 500`). Be precise about what was and was not established: the *outcome* is
measured, the *mechanism* is not. Nothing here isolated which exit fired (dwell expiry vs
`endOfListGate`), and no per-round timing was captured. What is certain is that the exit was
**silent** (AGENTS.md #4).

Rate, for sizing future dwells: the progress line climbed at roughly 5–10 conversations/second
(19→213 in ~20 s; 388→725 over ~64 s), so the walk is not uniformly slow — a stall long enough to
end it is a local event at one page boundary, not a slow link.

**The done state itself is correct, and reaching it is stronger evidence than one run.** Run 3 grew
nothing, which is the only path to `All conversations loaded` + `disabled` — so a user who clicks
until the button disables has survived one more full walk than a user who clicks once. It is **not**
a completeness oracle: a confirming run that stalls at its first page boundary also grows nothing
and would latch the same done state falsely. It strengthens the guarantee; it does not prove it.

Everything the `[VERIFY]` item asked about held at the done state, on 852 rows:

| Measurement | Result |
|---|---|
| Load more label / `disabled` | `All conversations loaded` / **true** |
| Rows / distinct ids / duplicates | 852 / 852 / **0** — the `seen` dedupe held across three runs |
| Pre-load selection preserved | **yes** — exactly the 3 ids checked before run 1, 0 missing, 0 extra |
| Export button | `Export 3 selected`, enabled |
| Select-all | unchecked (correct: 3 of 852) |
| Status line | `''` |
| Cancel | still `Cancel`, enabled — never repurposed to `Close`, since no batch ran |
| Row DOM order vs checkbox order | identical |

Selections survived **two** list growths (19→725→852), not one, so preservation is not an artifact of
a single append. Scope limit: one account, one track (`#history`; the project-home track was not
exercised), and no export was run from the loaded list.

### 2026-07-28 — the raw `#history` page is exactly 28 rows; the `/c/` increment is not it

Settled the blocker on the review backlog's `[FIX]` (the silent-truncation residual), which asked for
"a live-DOM measurement of the raw `#history` page size and whether it is stable". It does **not**
close that item — the page-size-parity oracle is now unblocked, not implemented.

**Method.** Playwright MCP against the live logged-in page; a probe reproducing the adapter's
`findScrollableAncestor`, `stepDown` and `endOfListGate` from copied strings (not imported). Cadence
was deliberately **patient — 1500 ms per step, 8 stable rounds (12 s dwell)** — against the shipped
500 ms × 10 (5 s): measuring what causes a truncation with a walk that can itself truncate would beg
the question. **Two independent cold runs** (the second in a *new tab*, since a re-`goto` is not a
cold load), same account, ~1047 rows.

| | Run 1 | Run 2 |
|---|---|---|
| Rows at cold load | **28** (19 `/c/`, 9 scoped) | **28** (19 `/c/`, 9 scoped) |
| `scrollHeight` at cold load | 1508 | 1508 |
| Batches observed | 37 | 37 |
| Raw increment per batch (`dAll`) | **36 × 28**, then 1 × 11 | **36 × 28**, then 1 × 11 |
| `scrollHeight` increment per batch | **36 × 1008 px**, then 1 × 396 px | **36 × 1008 px**, then 1 × 396 px |
| Rows at rest | **1047** (857 `/c/`, 190 scoped) | **1047** (857 `/c/`, 190 scoped) |
| `scrollHeight` at rest | 38192 | 38192 |
| Rounds / wall clock | 106 / 159 s | 104 / 156 s |
| Exit | settled (`stable`) | settled (`stable`) |

**The page size is 28 rows: all 72 full pages measured exactly 28**, across 74 batches in two runs —
the only other value being each run's terminal short page of 11. Both runs landed on the identical
endpoint, and the geometry says the same thing independently: 1008 px per full page is 28 × 36 px, and
the short final page's 396 px is 11 × 36 px. The arithmetic closes exactly — 28 (initial) + 36 × 28 +
11 = 1047. Treat the 36 px row height as incidental; it is the *ratio holding* that is the evidence,
not the pixel value.

**A row is one `<li>`, one `<a href>`.** At rest `li` and `a[href]` were both 1047 with `other: 0`
(no non-conversation anchors inside `#history`). **Mid-fetch they diverge** — 1039 `li` against 1036
anchors, 871 against 868. Measured: 3 `li` carried no anchor at both mid-fetch samples, and none did at
rest. *Inferred*, and not directly observed: that those are placeholder rows for a pending page which
reconcile once it lands — headers, separators or partially-rendered rows fit the same samples, and the
delta being 3 against a 28-row pending page is unexplained under either reading. The directive stands on
the counts alone: an oracle counting `li` would read a phantom increment, so **count anchors** —
subject to the hydration caveat below, which cuts the other way.

**Why the loader cannot see this today, stated as measured numbers.** The per-batch increment in
*top-level `/c/` ids* — what `collectConversations` counts — ranged **11 to 27** and was never once
28:

| Increment | Raw rows (`a[href]`) | Top-level `/c/` only |
|---|---|---|
| Distinct values across the same 74 batches | **2** — 28 on all 72 full pages, 11 on the 2 terminal pages | **13** (11…27) |

This is the premise the backlog item recorded as the reason parity was unusable, now measured rather
than inferred: the 190 project/GPT-scoped rows are interleaved unpredictably, so the `/c/` delta is a
*sample* of a 28-row page, not its size.

**What this buys the oracle — and the two things it does NOT buy.** "Last increment == 28 ⇒ another
page exists" is sound but **asymmetric, and that asymmetry is the whole point**: a short page (the
terminal 11 here) proves exhaustion, while a *full* page proves nothing either way. Read the rest of
this paragraph before building on that, because the naive form of the rule — "keep pulling until a
page arrives short or empty" — has a hole at each end, both raised in review on this PR and both
consistent with the numbers above.

- **An empty page is not observable by counting rows.** A list whose total is an exact multiple of 28
  ends on a *full* page, so only the following empty one reveals the end. But zero new anchors is
  exactly what an in-flight page and a >5 s stall also look like — the very ambiguity this task exists
  to remove. So parity gives a **definitive** terminal signal only when the total is not a multiple of
  the page size; on a multiple it degrades to today's dwell heuristic. It narrows the hazard, it does
  not close it, and nothing measured here supplies the missing completion signal.
- **A full page can transiently present as short.** The mid-fetch divergence above is the mechanism:
  anchors lag their rows, so sampling during hydration can show a 28-row page as an increment of 25.
  At the shipped 500 ms cadence that is a live risk, and "short ⇒ exhausted" firing on it would
  **recreate the silent truncation the guard is for**. Any implementation must require the increment
  to settle (or read a loader-completion signal) before classifying a batch as short — counting
  anchors instead of `li` avoids a phantom *extra* row but introduces this phantom *missing* one.

**Latency, re-measured (the row in "Re-measure these numbers" above).** Inter-batch gaps: min
**1502 ms** (see the caveat — treat **1509 ms** as the confirmed floor), median **3011–4504 ms** (one
per run), max **7516 ms**. The caveat on the minimum: each run's *first* record is timed from page load
rather than from a preceding batch, so it is not strictly an inter-batch gap. Run 2's minimum was an
interior record (1509 ms at round 5) against a first record of 3002 ms, so that run's floor is clean;
run 1's per-batch ordering was not retained, and since the global 1502 ms sits *below* run 2's interior
minimum it can only have come from run 1 — **so 1502 ms is unconfirmed as an inter-batch gap**, while
the 7516 ms upper bound is directly measured. **Gaps exceeding the shipped 5 s dwell occurred in both
runs** — 3 of 37 and 2 of 37, i.e. **5 of 74 batches** — and every one of them landed while the
container was already clamped (`settled: true`), which is the exact state `scrollUntilStable` counts
stalls in. That establishes exceeding the dwell is **not exotic**; 5 samples say nothing about how the
tail is shaped, and no distribution claim should be read into them.

Be precise about what that is and is not. It measures that **the server stalls longer than the
shipped dwell, routinely, on a healthy list** — the hazard is not exotic. It is **not** a measurement
of the shipped loader: this probe ran at 1500 ms per round, and mapping a 7516 ms stall onto the
shipped 500 ms × 10 rounds is arithmetic, not observation. The 2026-07-25 truncation (725 of 852)
remains the only *measured* instance of the outcome, and which exit fired there is still not isolated.

Scope limits: one account, one track (`#history`; the project-home list was not exercised), one
window size (`clientHeight` 747). The page size is established at ~1047 rows, not at other scales.
Incidentally, the totals moved from the 2026-07-24 session's 1042 rows / 852 `/c/` to **1047 / 857** —
five conversations added in the interval, not a contradiction between sessions.

### 2026-08-26 — the expanded deep-research report is a cross-origin sandbox iframe, not page markup

Measured from the user's own logged-in Chrome (console dump in the frame, then in `top`), not the
MCP browser. Opening a deep-research report's expand control replaces the visible page with an
iframe on **another origin**:

`https://connector-openai-deep-research.web-sandbox.oaiusercontent.com/?app=chatgpt&darkModeType=…&locale=ko-KR&deviceType=desktop`

Three consequences, in descending confidence:

- **Nothing of ours can be injected into it.** Different origin, and the content script has no
  host permission there — adding one would mean asking for a generic user-content sandbox host
  (AGENTS.md #2). The frame carries its own `내보내기` (Export) control in its top-right, so it
  needs nothing from us.
- **`#conversation-header-actions` is gone from the top document while it is open**, so the
  toolbar fell through to the fixed bottom-right fallback overlay and floated over the report.
  What was directly observed is the overlay's own styling in a screenshot; the header's absence is
  inferred from the fallback firing at all (`src/content/mount.ts` mounts it only when
  `toolbarMount()` is null). `suppressOverlay` in the ChatGPT adapter now stands the toolbar down
  instead.
- **The host is the connector sandbox generally, not the report.** `deep-research` is the
  connector's own subdomain label, so `web-sandbox.oaiusercontent.com` alone matches unrelated
  app/connector embeds too — which is why the selector pins the `deep-research.` label and the
  adapter additionally requires the frame to sit outside a `[data-message-author-role]` turn.
  `[unknown — no fixture with an inline connector embed exists]`: the inline case is reasoned from
  the host's naming, not captured. Re-verify when one can be captured.

### 2026-07-24 — project home scroll port is taller than the list it contains

On `/g/g-p-…/project`, `projectListSection` resolved the `<main>` `<section>` correctly (the
left-nav expando was excluded: 5 links in the document, 5 in the section). `findScrollableAncestor`
skipped every `overflow-y: visible` ancestor and, once the page overflowed, resolved the **stage**
scroll port — `overflow-y: auto`, `scrollHeight 730 > clientHeight 400`, merely *containing* the
section — with `stepDown` moving it 0→330. A downward walk therefore cannot assume the container's
arithmetic bottom is the list's end; see `endOfListGate` in the adapter. `.text-sm.font-medium`
extracted 5/5 titles with no `'ChatGPT conversation'` fallbacks and no preview-snippet mis-picks.

## Claude

### 2026-10-27 — every toolbar and list trigger receives real clicks

Playwright MCP session, ko-KR account, unpacked build without the ChatGPT `pointer-events` fix
(PR #136), so this measures whether Claude needs it. `elementFromPoint` at each button's centre:

- `/recents`: trigger mounted **native**, button `pointer-events: auto`, hit itself (1 / 1).
- Project home (`PV probe docs-only project`, zero conversations): trigger mounted as the
  **overlay**, hit itself (1 / 1). A project with conversations was not measured
  `[unknown — not measured]`.
- Conversation (`PV probe file creation`): toolbar **native**, **6 / 6** buttons hit themselves.

No Claude ancestor switches pointer events off, so nothing beyond PR #136 is needed here.

### 2026-10-15 — code-execution output files render as artifact cards; no root-less `file-card-open`

Playwright MCP session, ko-KR account. Counts only. Closes the PR #119 review concern that a
non-artifact file card carrying `data-testid="file-card-open"` would make `artifactMarkers` throw
`ERR_CLAUDE_ARTIFACT_ROOT_UNRECOGNIZED` on a readable conversation.

A conversation (`PV probe file creation`) was synthesized in which Claude's file-creation tool
(the turn header read *파일 1개 생성함, 파일 1개 공유함*; the second turn ran a sandbox command
after a one-time approval) produced three downloadable outputs across two assistant rows:

| row `data-index` | kind | `file-card-open` | `text-heading` | `text-footnote` | `.standard-markdown` in row |
|---|---|---|---|---|---|
| 1 | `표·CSV` | 1 | 1 | 1 | 1 |
| 3 | `ZIP` | 1 | 1 | 1 | 1 (shared) |
| 3 | `문서·DOCX` | 1 | 1 | 1 | (shared) |

Document-wide: `div[class~="group/artifact-block"]` 3, `[data-testid="file-card-open"]` 3, of
which **0 outside an artifact root**; `artifact-block-cell` 0. The only `data-*` attributes inside
a card were `data-testid="file-card-open"`, `data-cds="Icon"`, `data-cds="Button"`,
`data-cds-part="paint"`. So a code-execution output is not a foreign card: it is the same
redesigned card, exported as `[Artifact: <title> (CSV)]` etc., and the root-less rejection rule
stays sound. No code change; the concern is re-opened only if a file card is ever measured
outside `group/artifact-block`.

### 2026-10-15 — a documents-only project renders no table; the artifact card was redesigned

Playwright MCP session (the user logged in by hand; the Claude in Chrome extension was not
connected). Counts only; no conversation text recorded beyond the artifact kind labels, which are
UI strings.

**Documents-only project.** A project (`PV probe docs-only project`) was created and measured
before and after uploading one `.txt` through `input[data-testid="project-doc-upload"]`, then
reloaded. Both states: `[data-testid="project-doc-upload"]` 1 (inside `main`), `main table` **0**,
`[data-cds="DataTable"]` 0, `main a[href^="/chat/"]` 0, `aside a[href^="/chat/"]` 21, `lang`
`ko-KR`. The upload succeeded (the side panel read *컨텍스트 · 파일 1개*). **Knowledge documents do
not render a table on the project home**, so the shell marker + no-chat-link rule is unaffected by
documents, and the row contract needs no document-row exclusion.

**Artifact card redesign — the shipped artifact selectors are dead.** On an existing 3-artifact
conversation, `div[class~="group/artifact-block"]` matched 3 cards, but per card:
`[class~="artifact-block-cell"]` 0, `artifactTitle` 0, `artifactKind` 0. The card now holds a
`button[data-testid="file-card-open"]`, a title `div` with `text-heading … line-clamp-2`, and a kind
`div` with `text-footnote text-muted … line-clamp-2`. `artifactMarkers` required the cell, so any
row holding an artifact threw `ERR_CLAUDE_ARTIFACT_METADATA_UNREADABLE`. **Reproduced through the
loaded extension:** a pre-fix build (`npm run build` with the fix stashed, `#dev-reload-button`)
raised that error's alert on *Markdown 다운로드* and saved nothing; the fixed build saved a file
holding `[Artifact: Pv probe python (PY)]`, `(MD)` and `(JSX)` markers. Per card: exactly one
`text-heading`, one `text-footnote`, one `[data-testid="file-card-open"]`; 0 `file-card-open` on a
6-attachment conversation. The row is captured as `test/fixtures/claude/artifact-cards-2026-10-15.html`.

**Kind separator across locales.** The account's UI language was switched through the user menu's
language dialog, measured, and switched back to 한국어(대한민국) (`lang` re-read as `ko-KR`):

| `lang` | kinds (3 cards) | non-alphanumeric code points |
|---|---|---|
| ko-KR | `PY`, `문서·MD`, `코드·JSX` | U+00B7 ×2 |
| ja-JP | `PY`, `ドキュメント·MD`, `コード·JSX` | U+00B7 ×2 |
| zh-Hans | `PY`, `文档·MD`, `代码·JSX` | U+00B7 ×2 |
| zh-Hant | `PY`, `文件·MD`, `程式碼·JSX` | U+00B7 ×2 |

The separator no longer has surrounding spaces (`문서·MD`, was `문서 · MD`), and a one-part kind
(`PY`) now exists; `artifactFormatToken` already trims and passes one-part kinds through.

### 2026-10-05 — history row classification and `/chats` contract

Fresh read-only probes in logged-in native Google Chrome via Computer Use and the
DevTools Console. Aside's daemon was unavailable; no DOM-enabled browser connector
was exposed. Same DevTools revision as the bare-project recording below, `ko-KR`,
one account with 34 history entries. No conversation text or identifiers were
returned. MutationObservers watched `main` while native scrolling triggered paging;
all observers were disconnected after reading their results. No latency claim follows
from operator/tool pauses.

Both `/chats` and `/recents` resolve one `main table`; rows use `tbody > tr` and
conversation anchors use `a[href^="/chat/"]`. On `/chats`, the table's ancestor
chain exposed a scrolling `div` with `clientHeight=464`, `scrollHeight=1687`, and
an inner non-overflowing `div` with both heights 1607. The existing ancestor-based
scroll-port resolution therefore applies. The table is mounted beneath a `div`;
no provider-specific route selector outside the Claude adapter is needed.

The `/chats` observer recorded `(rows, links)` as `(31, 30)`, `(32, 30)`, then
`(34, 34)`. A fresh `/recents` observer recorded `(32, 30)` then `(34, 34)`.
Every anchorless row in these fresh samples was classified individually:

| Row shape | `/chats` | `/recents` | Meaning supported by observation |
|---|---|---|---|
| One `td`, inline `height: 1px`, no child element, text, anchor or button | 1 before paging completes | 1 before paging completes | Empty non-conversation spacer; not a positive end-of-list marker |
| Three `td` cells, no anchor/button, two `div[data-cds="Skeleton"][role="status"]`, nonempty status text | 1 during paging | 1 during paging | Loading placeholder; must prevent a complete verdict while present |
| One conversation anchor per row | 30 initially, 34 finally | 30 during paging, 34 finally | Conversation rows |

The two Skeleton divs on `/chats` carried inline dimensions `14rem × 0.75rem` and
`5rem × 0.625rem`; dimensions and localized status text are incidental and are not
selector contracts. These observations classify the *fresh* intermediate samples.
The extra row in the earlier recording below remains unclassified because its own
per-row structure was not retained; matching counts do not retroactively prove its identity.
Unknown anchorless rows must still fail loud. A placeholder-only public list must
fail loud rather than report an empty history; both spacers and Skeleton rows keep
the loader pending. These rows must not advance the loader's stable termination
counter, and exhausting its step budget while they remain must signal an incomplete list.

Scope: populated history, one account, one locale and window. Document-only projects,
zero-history accounts and Japanese/Chinese artifact separators remain unmeasurable in
this account without creating fixtures or changing locale; those actions are out of
this sprint's scope. Built-extension checks are recorded separately after implementation.

**Loaded-candidate smoke check (1.14.3).** After the final source checks/build, the
user approved a temporary switch from the enabled store build 1.14.1 to the existing
unpacked `~/Dev/prompt-vault/dist` extension. Reloading that extension showed 1.14.3;
reloading `/chats` displayed the recent-history bulk trigger. Opening the panel
listed 30 conversations without the previous blank-row extraction error. Its
**Load more** action reached 34 conversation checkboxes (excluding Select all),
settled with the action enabled again, and showed no extraction error or incomplete
warning. `/recents` also displayed the trigger and opened its panel without an
extraction error. No export was requested and no conversation content downloaded.
The original activation state was restored and observed: unpacked extension off,
store build on. This covers the mounted UI and real paging, not a live bulk export
or its per-chat round trip; both history route families' open/return behavior is
covered by the deterministic navigation tests.

### 2026-10-05 — recents paging and native history-route drift

Same native Chrome session as the bare-project check below. Counts exclude
conversation text and identifiers. Elapsed times include operator/tool pauses;
they do not measure network latency. No runtime behavior changed.

**Claude recents:** `/recents` initially exposed 31 table rows, 30 conversation
links, and one anchorless blank row. That row had one cell, no buttons, no text,
and `style="height: 1px;"`. Opening the installed extension's recent-conversations
panel reproduced its visible extraction error for a row without exactly one
conversation link. Native scrolling changed `(rows, links, blank, distinct links)`
from `(31, 30, 1, 30)` to `(32, 30, 1, 30)`, then `(34, 34, 0, 34)`.
This satisfies the deferred paging prerequisite. Counts do not distinguish
hydration from removal of the blank row. The native View all action now reaches
`/chats`; `RECENTS_PATH` in `src/adapters/claude/matches.ts` still accepts only
`/recents`. Direct navigation to `/recents` remains available in this sample.

**Unavailable fixtures:** inspected Claude projects had no knowledge documents,
and the account had recent history. Document-only projects, empty history, and
Japanese/Chinese artifact separators remain unverified. No fixture creation or
locale change was authorized in this recording pass. Observers and timers were stopped.

### 2026-10-05 — bare `/project/<id>` homes retain the measured project-table shape

**Method and environment.** Logged-in Google Chrome, native Computer Use accessibility state
for navigation and visible row counts, then a read-only expression in its DevTools Console.
Aside CLI 1.26.916.1741 was installed but its daemon was not running; no DOM-enabled browser was
connected to Computer Use. Chrome's DevTools frontend reported revision
`f89f3a4363808e117c592adedcf9947882ac3b79`. Locale: `ko-KR`. No browser configuration or
account locale was changed. This is DOM verification, not build parity or an export smoke test.

The `/cowork/projects` list exposed three links to `/project/<id>`. All three settled on the bare
family without redirecting to `/cowork/project/<id>`: one empty home and two populated homes.
The populated homes showed 1 and 4 conversation rows in the accessibility tree, matching the
Console counts. No conversation text, titles, or account/project/chat identifiers are stored here.

**Raw count record.** The Console expression returned a JSON string. It queried `main`,
`[data-testid="project-doc-upload"]`, `[data-cds="DataTable"]`, all `table` elements, and
`a[href^="/chat/"]`. For each table it counted `tbody > tr`, chat links, and rows with exactly
one chat link; `closest('main')`, `closest('aside')`, and `closest('[data-cds="DataTable"]')`
classified placement. Route family was tested against the two regexes in `matches.ts`.

```json
[
  {"family":"bare-project","lang":"ko-KR","main":1,"shell":1,"dataTables":0,"mainChats":0,"asideChats":20,"outsideMainAside":0,"tables":[]},
  {"family":"bare-project","lang":"ko-KR","main":1,"shell":1,"dataTables":1,"mainChats":1,"asideChats":20,"outsideMainAside":0,"tables":[{"inMain":true,"dataCds":"Table","dataTableAncestor":true,"rows":1,"chats":1,"validRows":1}]},
  {"family":"bare-project","lang":"ko-KR","main":1,"shell":1,"dataTables":1,"mainChats":4,"asideChats":20,"outsideMainAside":0,"tables":[{"inMain":true,"dataCds":"Table","dataTableAncestor":true,"rows":4,"chats":4,"validRows":4}]}
]
```

**Consequence.** The bare route's settled DOM agrees with the existing project resolver and row
contract at these scales. `main table`, the table attributes, `tbody > tr`, one chat anchor per row,
and the shell marker were measured directly. No chat link was outside both `main` and `aside`;
the 20 sidebar links on each home confirm why an unscoped empty-project probe would be wrong.
Runtime selectors and behavior remain unchanged. This removes the route-measurement blocker on
the separate fail-loud follow-up; it does not implement a new guard for a future list outside `main`.

**Session coverage and limits.**

- Bare-route home/table and current `main` placement: **measured**, three homes, one locale.
- Documents with zero conversations: **unmeasurable in the inspected account state**; each of the
  three homes displayed the context-upload empty state. No document was uploaded.
- Empty `/recents`: **unmeasurable in this account**; its sidebar already held 20 recent chats.
- Japanese/Chinese artifact separator: **unmeasurable in the current locale** (`ko-KR`). No locale
  change or new artifact was requested.
- Hydration timing, long-list paging/virtualization, conversation extraction, and extension build
  parity: **out of scope**. Settled snapshots do not establish their behavior. No Claude numeric
  quantity appears in the provider-dependent re-measurement table at the top of this document.

**Navigation incident.** A keyboard navigation attempt entered a project URL into the chat input
and submitted one unintended new conversation in the first populated project. The 1-row record
above was captured before that incident; the 4-row record belongs to the other project. The
response finished before a stop action could be applied. The conversation was not deleted.
Subsequent navigation clicked and set the address-bar element explicitly.


### 2026-07-25 — the message list IS a recycling virtualizer (unlike ChatGPT's `#history`)

Measured on a ~50-turn conversation, via a console snippet the user ran on the live logged-in page.
Rendered turn nodes (`[data-testid="user-message"]` + `.standard-markdown`) numbered **16 at the
bottom (7 user + 9 assistant)** and **8 after scrolling to the top (3 + 5)** — the count *fell*, and
surfaced different turns, so nodes are trimmed off both ends rather than accumulated. Across the
walk, **50 distinct `data-index` values** were surfaced.

This is the opposite of the `#history` finding above, and it is the reason `extract` for Claude
cannot be a one-shot `querySelectorAll`: such a read would have captured 16 of 50 turns — a **68%
silent truncation** (AGENTS.md #4). Do not generalize either provider's virtualization model to the
other.

### 2026-07-25 (second walk) — `data-index` is 0-based and dense

Measured on a **56-row** conversation, via a console snippet that reproduced the adapter's
up-then-down walk and censused every row it saw. `minIndex 0`, `maxIndex 55`, `indexedRows 56`,
`contiguous true`, no gaps. The numbering therefore starts at zero and skips nothing, which is what
lets `buildMessages` treat a collected range starting above 0 as a hole rather than an offset —
contiguity alone cannot distinguish "turns 1…n" from "turns 0…n−1".

Scope limit: one conversation. It is evidence that the index IS 0-based, not that a first row can
never be something other than a turn — and the finding below shows non-turn rows exist.

### 2026-07-25 (second walk) — not every indexed row is a readable turn

Same conversation. Turn nodes per indexed row came out as **54 rows with 1, one row with 4, one row
with 0**. This disproves the first session's "exactly one turn node per indexed row", which rested on
a 50-turn conversation in which no row happened to hold more than one turn node — *why* it did not is
unknown, since that session never recorded what kinds of turn it contained. Both off-nominal shapes
are real at ordinary scale, so neither the walk nor `buildMessages` may assume 1:1.

- **The 0-turn row (index 50) is an attachment-only user turn.** It matched neither
  `[data-testid="user-message"]` nor `.standard-markdown` anywhere in its subtree — the user-message
  node is **absent**, not present-and-empty. A second, structure-only dump of that row (text nodes
  redacted to lengths) gave the markup:

  ```
  div[data-index="50"] > div[role="article"] > … > div.gap-2.mx-0.5.mb-3.flex.flex-wrap.justify-end
    > div.group/thumbnail.relative
      > div[data-testid="<file name>.pdf"].rounded-lg…cursor-pointer  (120×120 inline size)
        > button > img[alt="<file name>.pdf" src="/api/…/files/…/thumbnail"]
  ```

  Two places carry the file name: the tile's `data-testid` **value**, and the thumbnail's `alt`. The
  adapter reads `alt` — a test id whose value is user data is not a contract, while `alt` is the
  standard accessible name.
- **Mechanism note:** this is a *different* failure from the one `tasks.md` predicted. The prediction
  was an empty `user-message` yielding "some turns could not be read"; in reality position 50 is
  claimed by no turn at all, so it surfaces through the **gap** branch of `buildMessages`. Either way
  it was loud, not silent (AGENTS.md #4) — but it blocked export of the whole conversation until the
  attachment path landed.
- **The 4-turn row (index 55) is an assistant turn.** Four sibling `.standard-markdown` containers,
  each alone in its own wrapper (`prevSibTag: null`), text lengths 52 / 25 / 29 / 323. It carries
  `action-bar-copy`, `action-bar-read-aloud`, `action-bar-retry` and no `user-message`. The adapter's
  existing join-nodes-within-a-row path handles it, so all four blocks export.
- **Unverified:** what those four blocks *are* — extended thinking, tool calls, and artifacts were the
  hypothesis, but nothing in the row distinguishes them, so it is not established that any of those
  three features was present in the measured conversation at all. What IS established: a multi-block
  assistant turn exists and exports intact.
  **Partly settled 2026-07-29** (see the entry below): expanding a turn's extended-thinking block
  adds a second, un-nested `.standard-markdown` to the row, which is one way a multi-block row
  arises — and one the join path exports as message content. It does not establish that *this* row's
  four blocks were thinking; a four-block row was not reproduced.

### 2026-07-25 (second walk) — role is decidable from the action bar, and `aria-setsize` declares the total

Same conversation. Partitioning every `data-testid` in the 54 single-turn rows by the role of the
turn they contained:

| Scope | Test ids |
|-------|----------|
| User only | `user-message`, `action-bar-edit` |
| Assistant only | `action-bar-read-aloud`, `action-bar-retry` |
| Both | `action-bar-copy` |

`action-bar-edit` being user-exclusive is what lets an attachment-only row — which has no
`user-message` node — be attributed to the user without guessing. Scope limit: measured on one
conversation, and Claude could plausibly add an edit affordance to assistant turns; the adapter
therefore uses it only to *claim* an otherwise-unreadable row, never to override a turn node's own
role, so a change degrades to the pre-existing loud failure.

Separately, the row dumped in full wrapped its message in **`div[role="article"]` carrying
`aria-setsize="56"` and `aria-posinset="51"`** (1-based, against a 0-based `data-index` of 50). The
`aria-setsize` value matched the observed row count exactly, which made it a **candidate**
completeness oracle — stronger than the contiguity check, which even after the leading-range check
added 2026-07-25 still cannot detect turns missing off the *trailing* end.

Nothing more was claimed at the time: only one row had been dumped, so presence on every row was
unverified, and 56 is a count of *rows*, not messages. The session below settled all of it.

### 2026-07-25 (third session) — `aria-setsize` is a usable declared row total

Measured through Playwright MCP against the live logged-in page, driving a probe that reproduced the
adapter's up-then-down walk from copied selector strings. **Four conversations were walked end to
end**, and twelve more spot-checked. This session promotes the candidate above into something the
adapter depends on, so the numbers matter:

| Conversation | Rows | Rows carrying `aria-setsize` | Distinct values across the walk | `maxIndex + 1` | Turn nodes | Nodes per row | Rounds |
|---|---|---|---|---|---|---|---|
| A | 56 | 56 | `[56]` | 56 | 58 | 54×1, 1×4, 1×0 | 50 |
| B | 14 | 14 | `[14]` | 14 | 14 | 14×1 | 74 |
| C | 16 | 16 | `[16]` | 16 | 16 | 16×1 | 68 |
| D | 26 | 26 | `[26]` | 26 | 27 | 25×1, 1×2 | 60 |

- **Present on every indexed row** — 112/112. `rowsArticleNoSetsize` and `rowsNoArticle` were both
  **0**, so there is no row with a `role="article"` lacking the attribute, and no indexed row without
  an article at all. That includes conversation A's attachment-only row 50, which has no
  `[data-testid="user-message"]` node whatsoever. Twelve further conversations spanning 2…56 rows
  were spot-checked on load and every one carried it.
- **Constant for the duration of a walk** — exactly one distinct value per conversation, across 50 to
  74 record rounds each.
- **It counts ROWS, not messages.** A and D are the proof: 56 rows against 58 turn nodes, 26 against
  27, because a row may hold several assistant blocks. Where the two differ, the declared total
  tracked the rows. This is what makes it comparable with the `data-index` set the adapter collects.
- `aria-posinset − data-index === 1` on all 112 rows: 1-based against a 0-based index, no exceptions.
- **It tracks the live list.** In a conversation created for the test, the declared total went **2 →
  4** across one exchange. Across 60 samples at 300 ms spanning a streaming response, the declared
  total, the rendered row count and the `role="article"` count never disagreed.
- **No low value during hydration.** Sampling every 100 ms across an SPA navigation into
  conversation A: the previous conversation's rows (4, declaring 4) are gone by the 100 ms sample,
  every sample from 100 ms to 600 ms sees **zero** `role="article"` elements, and at the 700 ms
  sample rows are present already declaring 56. So the gap is ~600 ms of nothing, not ~600 ms of a
  smaller number: there is no partial state inside a conversation to latch onto, which is what makes
  reading the *smallest* declared total safe.

`buildMessages` now fails loud when fewer rows were collected than the declared total. The adapter
reads the **smallest** total observed during a walk: since the total tracks the live list, a message
arriving mid-export raises it, and reading the largest would fail an export over turns that did not
exist when it began. That costs nothing in the case the check exists for — a walk that stops short
sees the true total on every row it did reach.

#### A declared total is an oracle, not a termination condition

Worth recording because it is the non-obvious half, and it cost this branch a P0 before review caught
it. Ending the walk once every declared position is filled looks like the natural use of the number
and is wrong: a position being *filled* is not a turn being *finished*.

The bottom turn of a still-streaming response is captured as a fragment in the walk's first round.
The walk then moves up and the virtualizer **recycles that row out of the DOM** — after which no
later round can grow it, because the adapter can only re-read rows that are rendered. A "have we
collected everything?" test is therefore satisfied at the top of the conversation, where the
streaming turn does not exist in the DOM at all, and a walk that stopped there would never return to
the bottom. Adding a quiescence requirement does not save it: "no turn grew this round" is equally
true when the growing turn is off-screen. Measured on the test fake at 20 turns against a 250 px
viewport: the early-exit version ended at round 17 and exported a 4-character fragment, where the
unmodified walk ran 32 rounds and exported the whole answer — with the full suite green.

So the walk still runs both passes to their scroll ends, and the downward pass — which finishes at
the bottom, where streaming happens — is what gives the last turn its final sighting. Pinned by two
tests in `test/adapters/claude/collect-virtualized.test.ts`: one that exports a recycled streaming
turn in full, and one asserting the walk takes the *same* number of rounds with a declared total as
without. A real termination condition needs a stream-completion signal, which has never been
measured; tracked in `backlog.md`.

Incidental, and NOT the scope of this session: `minIndex` was **0** in all four walks, which
re-measures on n=4 the 0-based rule `buildMessages` had generalized from a single conversation.

### 2026-07-25 — Claude's structural facts, as used by `src/adapters/claude/selectors.ts`

Same session. Conversation URLs are `claude.ai/chat/<uuid>`. Facts the adapter depends on:

- **Only the user side is labeled.** `[data-testid="user-message"]` marks user turns; assistant
  turns carry no test id, so the adapter identifies them by their prose container
  `.standard-markdown` and takes document order as the interleaving. The two sets are disjoint —
  zero `.standard-markdown` elements are nested inside a user turn.
- **No per-message id.** There is no `data-message-id` analogue. The virtualizer row's `data-index`
  is the only stable per-turn identity, which is why it serves as the dedupe key, the sort key, and
  (via contiguity) a completeness oracle — something the ChatGPT adapter has never had.
- **Scroll port is attribute-addressable**: `[data-autoscroll-container]`, so no class-soup
  selector is needed. It was the only content scroll port (`scrollHeight 2922 > clientHeight 592`).
- **`.markdown` and `[class*="prose"]` resolve to zero elements** — no ChatGPT selector transfers.
- **Code fences declare their language on the `<code>`**: `class="language-sql"`, with no header
  label. ChatGPT is the reverse (header label, no class), so `codeLanguage()` in
  `src/core/html-to-markdown.ts` reads the class first and falls back to the label.
- **User turns preserve newlines**: the body is `p.whitespace-pre-wrap`, so user content must NOT
  be pushed through the serializer's whitespace-collapsing inline path.
- **`document.title` is `"<conversation title> - Claude"`** — the suffix is stripped to recover the
  title.
- **Header bar**: `[data-testid="wiggle-controls-actions"]` had `childCount 1` and
  `contains(shareButton) === true`, so the export buttons can be inserted ahead of Share rather
  than replacing it.
- **Native button classes** (the source of `TOOLBAR_BUTTON_CLASS`), captured in full from the
  Share button:

  ```
  cds-reset group/btn relative isolate inline-flex shrink-0 items-center justify-center gap-1.5
  whitespace-nowrap select-none cursor-[var(--cds-cursor-interactive)] aria-disabled:cursor-default
  data-[disabled]:cursor-default border-0 outline-none focus-visible:outline-hidden rounded
  h-control font-sans text-body font-medium [&:disabled:not([aria-busy])]:opacity-50
  disabled:pointer-events-none transition-shadow duration-fast focus-visible:shadow-focus
  text-primary aria-pressed:text-accent px-md
  ```

  The adapter uses two subsets of this one capture. `TOOLBAR_BUTTON_CLASS` (the conversation
  header's icon-only export buttons) drops exactly `px-md` — a *labeled* control's padding — and
  `aria-pressed:text-accent`, a toggle style; every other token, `disabled:` variants included, is
  kept. `LIST_TOOLBAR_BUTTON_CLASS` (the project / `/recents` "Download all" triggers) keeps
  `px-md`, since those buttons ARE labeled, and drops only `aria-pressed:text-accent`. A class
  string is the one kind of captured value nothing
  type-checks, and an embellished token would surface only as unstyled buttons on the live page —
  so `test/adapters/claude/toolbar-mount.test.ts` pins every token of `toolbarButtonClass` to the
  fixture's reproduction of this string. Keep the fixture's copy FULL; abbreviating it turns that
  guard into a tautology.

### 2026-07-25 (fourth session) — the shipped extension's own walk, on the real virtualizer

Everything above was measured with probes that *copy* the adapter's selectors and algorithm. This
is the first run of the **built extension** (1.7.0, loaded unpacked into the MCP browser, reloaded
from a fresh `npm run build` before measuring), on a 56-row conversation opened cold.

| Measurement | Result |
|---|---|
| Rows rendered at fresh load | **6** (8 turn nodes) against a declared `aria-setsize` of **56** |
| Exported JSON `messages` | **56** — equal to the declared row total |
| Roles | 28 user / 28 assistant, strictly alternating |
| Messages with empty content | 0 |
| Messages exported as `[File: …]` | **1** |
| Rows rendered after the export | 17, `data-index` 39…55 |
| `scrollTop` before / after | 8486 / 8486 |
| `scrollHeight` before / after | 9381 / 10545 |
| Wall clock per export | json 7.5 s · md 7.0 s · pdf 7.3 s · html 7.0 s |
| Downloads produced | 4 real files — json 16,448 B · md 13,607 B (60 headings) · pdf 79,853 B (`%PDF-` header present) · html 16,256 B (`<html>` present) |

- **`messages` equalled `aria-setsize` exactly**, so the walk reached every row. `buildMessages`
  fails loud on a shortfall against the declared total, which makes a *successful* export already a
  completeness proof; the equality is the stronger form of the same statement.
- A one-shot `querySelectorAll` on that cold load would have exported **6 of 56 rows** — 8 turn
  nodes. That 6 was read twice, by two probes seconds apart, so it is not one instantaneous
  sample; no settle delay was applied beyond waiting for the toolbar to mount.
- The 68% figure recorded further up is **not directly comparable**, and the reason is worth
  stating rather than glossing. It counted *turn nodes* (16 of ~50) where this counts rows, it came
  from a different conversation, and neither session recorded the conditions its number was sampled
  under. Here a cold load rendered 8 turn nodes across 6 rows, while a **post-walk bottom rendered
  17 rows at the very same `scrollTop`** — so the earlier 16 is consistent with either an
  already-scrolled page *or* a virtualizer window warmed by walking, and nothing measured
  distinguishes the two. Both numbers support the only claim that matters — a one-shot read loses
  most of a long conversation — so use them as two independent instances of it, not as a trend.
- **The attachment path works against the real page.** Exactly one message came out as
  `[File: …]` — the attachment-only row that carries no `user-message` node, the case that made
  this conversation unexportable before PR #35. Until now it had only ever been exercised against
  a fixture.
- Rows rendered *after* the export (17, indices 39…55) re-confirm the recycling model from the
  other side: the walk finishes at the bottom and the top of the conversation is no longer in the
  DOM, so nothing about the result came from a lucky one-shot read.
- `scrollTop` came back to its exact pre-export value (8486). **That is weaker evidence than it
  looks**, and is deliberately not recorded as "the reader's place was preserved": the list grew
  9381 → 10545 px during the walk and *where* those 1164 px landed was never measured. A plain
  restore is still the right design, because Claude's list recycles rather than prepending older
  rows the way Gemini's does — but that is an inference from the recycling finding above, not
  something this session measured. What was measured is "the raw value was restored", not the
  stronger conclusion the Gemini bullet below earns by arithmetic.

Rendered toolbar, same session and same conversation:

| Measurement | Result |
|---|---|
| Container | inside `[data-testid="wiggle-controls-actions"]`, preceding `wiggle-controls-actions-share` |
| `data-prompt-vault-placement` | `native` (not the overlay fallback) |
| Buttons / distinct `aria-label`s | 4 / 4 |
| `toolbarButtonClass` tokens ours, and how many are absent from Claude's Share button | 28, of which **0** are absent |
| Computed color, ours vs Share — light | `rgb(11,11,11)` vs `rgb(11,11,11)` |
| Computed color, ours vs Share — dark | `rgb(255,255,255)` vs `rgb(255,255,255)` |
| Container rect | 78×28, `visibility: visible` |

The colors are *equal* to Claude's own control in both themes, which is the property that matters:
the buttons are not styled to match a theme, they inherit from it. Dark was reached with
`page.emulateMedia({ colorScheme: 'dark' })`, which flipped `html[data-mode]` `light` → `dark` and
the body background `rgb(249,249,247)` → `rgb(32,32,31)`.

Scope limit: **one** conversation. This establishes that the shipped walk completes on a real
56-row recycling list, not that it does at every length.

### 2026-07-29 — attachments render in TWO shapes, and only one of them is matched

Measured on a purpose-built 10-row conversation (four mixed turns plus one attachment-only turn),
each attachment created in the session rather than found, so the shapes are attributable to a known
file rather than inferred. Both shapes sit **outside** `[data-testid="user-message"]`.

| Shape | Markup | Seen for | Matched by shipped `attachmentImage` |
|-------|--------|----------|--------------------------------------|
| A — preview tile | `div[data-testid="<filename>"] > button > img[alt="<filename>"]` | a PDF; a 600×400 PNG | **yes** |
| B — file card | `div[data-testid="file-thumbnail"] > button > div > h3` (h3 text = filename) | a `.txt`; a 4×4 PNG; a pasted image | **no** — the row holds no `<img>` at all |

Shape B also carries the name on the button's `aria-label`, but as `"pv-probe-note.txt, txt, 4줄"` —
localized and with extra metadata, so the `h3` is the only clean name source. A pasted image (a
synthetic `ClipboardEvent` that Claude's handler accepted — it called `preventDefault`) produced
shape B under a Claude-generated name, `1785297473105_pasted-probe.png`.

**`[unknown]` — what selects shape A over shape B was not established.** Read the "Seen for" column
as a record of what each *specific file* produced, not as a rule: a PNG appears in **both** rows
(600×400 → A, 4×4 → B), which rules out file type as the determinant. Whether it turns on
dimensions, on a thumbnail being generated successfully, on paste-vs-attach, or on something else
was not measured (AGENTS.md #5). A fix must therefore handle **either** shape appearing for the same
kind of file rather than dispatching on extension.

**Two consequences, both live today.**

- **An attachment-ONLY turn whose file takes shape B blocks the whole export.** The shipped
  row-claim logic, replayed verbatim on the probe conversation: `declaredSetsize` 10,
  `renderedRows` 10, **claimed 9**. Row 8 — the `.txt`-only turn — is claimed by neither the turn
  query (no `user-message` node) nor `attachmentMarkers` (`shippedTileMatches` 0), so it reaches
  `buildMessages` as a gap. `viaAttachmentMarkers` was `[]` for the entire conversation. This is
  the pre-PR #35 failure mode, still reachable for every shape-B attachment.
- **In a mixed turn the attachment is unreported either way**, because `attachmentMarkers` runs
  only on rows the turn query did *not* claim. Silent omission, not a failure.

**The `[VERIFY]` item's blocking worry is disproved.** It was held back because scanning a *claimed*
row might sweep up a pasted image inside `user-message` and mislabel it `[File: …]`. Measured:
`imgsInsideUserMessage` was **0 in every row** of the conversation — attached or pasted, txt/pdf/png.
Attachments never render inside the turn body, so a row-level scan cannot reach turn-body content.
`readUserContent`'s `if (el.querySelector('img')) return '[Image]'` fallback never fired.

Position of a shape-B tile relative to the text body (row 0): neither contains the other, common
ancestor 4 levels below the row (tile at depth 8, `user-message` at depth 9), tile **first** in
document order.

### 2026-08-01 — attachment selectors stay quiet on plain user rows

Measured on one settled conversation with a full scroll-up walk. The script collected 28 user rows;
27 had neither measured attachment shape (`div[data-testid] > button > img[alt]` whose `data-testid`
matched the image `alt`, nor `[data-testid="file-thumbnail"] h3`). On those 27 rows:

| Selector | Matches |
|---|---:|
| `button > img[alt]` | **0** |
| `[data-testid="file-thumbnail"] h3` | **0** |

`rowsWithMatches` was empty, `reachedTop` was `true`, and the original `scrollTop` was restored to
`0`. The broad image selector therefore produced no fabricated attachment marker on the measured
plain rows, so no selector narrowing was justified.

Scope limit: one account and one settled conversation; 27 no-attachment user rows measured.

### 2026-07-29 — `data-is-streaming` is a real stream-completion signal

On a **settled** conversation — one reloaded, or one whose last turn has finished — there is exactly
**one** `[data-is-streaming]` node per assistant row (4 nodes / 4 assistant rows); user rows carry
none. It is a `div` wrapping `.standard-markdown`, and the value survives a full page reload as
`"false"` on every completed turn.

**That invariant does not hold during generation, and absence must never be read as "finished".**
The table below measures an assistant row existing for ~1.2 s *before* its stream node is mounted
(rows go 6→8 at t=21455 while the node count stays at 3 until t=22631). So on a live conversation
absence means "not an assistant row **or not yet mounted**" — a walk that treats a missing node as a
completed turn would terminate on a turn that has not started rendering, which is the truncation
PR #36 exists to prevent. `backlog.md`'s termination-condition item states the same rule.

Transition measured with an in-page 200 ms recorder — **420 samples over 84.0 s**, the full array
kept until write-up:

| t (ms) | what changed |
|--------|--------------|
| 203 | baseline: 6 rows, 3 stream nodes, none `true` |
| 21455 | rows 6→8, `aria-setsize` 6→8, new row text 26 chars — **the row exists before its stream node does** |
| 22631 | stream nodes 3→4, `true` count 0→1 — generating |
| 39439 | `true` count 1→0, retry buttons 3→4, text settles at 3727 chars |

Generating window ≈ 16.6 s (`firstStreamTrue` 22631, `lastStreamTrue` 39201). **Unlike Gemini's
`aria-busy`**, which stayed `true` ~2.4 s *after* its text stopped growing, Claude's flag flips
`false` in the same 200 ms sample as the final text chunk (`lastTextGrowth` 39439) — a definitive
end marker with no trailing margin, so it must not be read as a quiet-period guarantee. No stop
button was observable by `aria-label` in any of the 420 samples.

This is the signal the backlog item wanted for a real termination condition; what remains unmeasured
is how it reads on a row the virtualizer has recycled away, which is the case that item cares about.

### 2026-07-29 — artifacts, tool calls and extended thinking

Probe conversation: an artifact request, a web search, and two prose answers. Re-measured after a
full page reload — 8 rows, `aria-setsize` 8, **`unclaimedRows` empty**. None of the three features
yields a row the adapter cannot claim, which settles the structural half the second 2026-07-25 walk
left open.

What sits **outside** `.standard-markdown` on an assistant row, and is therefore not exported
(`outsideMdChars` 262 / 179 / 303 / 250):

- an `h2` screen-reader heading, `"Claude 응답: <first chars of the answer>"` — a duplicate of the
  prose, correctly excluded;
- the collapsed thinking / tool-summary chip;
- **the artifact card** — `"Pv probe artifact"` / `"코드"` / `"·"` / `"HTML"` / `"다운로드"`. An
  artifact is silently omitted from the export; the row still exports its prose;
- the action-bar labels.

Web-search **citation links are inside** `.standard-markdown` (`npmjs.com`, `github.com`), so
sources survive the export.

**Expanded extended thinking leaks into the message.** Clicking the thinking chip on the web-search
row took `.standard-markdown` from 1 to 2 (not nested) and the turn query from 1 match to 2:
`md[0]` is the thinking text (55 chars), `md[1]` the answer (1213). `buildMessages` joins every turn
node in a row, so with a thinking block expanded the thinking text is prepended to the assistant
message. This establishes one mechanism that produces a **multi-block** row; it does not explain the
2026-07-25 "one row with four turn nodes" observation, which was not reproduced here (measured
1 → 2 blocks, not four). See the note added to that entry above.

Discriminator, measured rather than guessed: the thinking block has an ancestor carrying
**`data-timeline-text`** (class `group/timeline-text`) three levels above the `.standard-markdown`.
The answer block has no such ancestor.

Scope limit: two purpose-built conversations on one account. Every attachment and feature was
created in-session, so these are the shapes *this* account produces today — not proof that no other
shape exists.

### 2026-08-09 — artifact card markup measured

Re-measured the purpose-built artifact conversation on the live logged-in page with Playwright,
returning structure only. The page contained **8 indexed rows** and exactly **1 artifact card**;
the card was outside `.standard-markdown` in row `data-index="1"`, which also contained one
`.standard-markdown` node.

- The card root is a `div` carrying the class token `group/artifact-block`; its content wrapper is
  `artifact-block-cell`.
- The content wrapper contains one title node with `leading-tight text-sm line-clamp-1` and one
  kind node with `text-xs line-clamp-1`; both are separate descendants of the same content column.
- The card had no `h3` and no `data-testid`/`data-test-id` descendant. It used a full-card view
  button plus a separate action button, so neither button label is the title/kind source.

This establishes the missing selector evidence for the artifact marker. Scope limit: one account,
one settled conversation, and one rendered artifact shape; the class tokens and child relationship
must be rechecked if implementation starts after another Claude UI change.

### 2026-08-09 — Claude navigation surfaces and long-response streaming

Measured the logged-in Claude navigation surfaces with structural-only Playwright probes. No
conversation, project, artifact, or memory text was returned by the probes.

- The sidebar is `aside[aria-label="사이드바"]`. Baseline measurement found **19** `/chat/:id`
  links; after adding 3 synthetic standalone chats, the recent-chat scroll port contained **20**
  links with `overflow-y=auto`, `clientHeight=564`, and `scrollHeight=760`. Scrolling it to the
  bottom (`scrollTop=196`) and waiting 2.5 s left the count unchanged. Its `View all` control opens
  `/chats`.
- `/chats` initially rendered 19 rows. After the 3 standalone probes and 3 synthetic project
  chats, it rendered a table with **25** rows, **25** chat links, and **25** time nodes. Its main
  scroll port has `overflow-y=auto`, `clientHeight=905`, and `scrollHeight=1320`; after scrolling
  to the bottom (`scrollTop=415`) and waiting 2.5 s, row/link/time counts stayed unchanged. No
  load-more control or additional page was observed at 25 rows. This still does not prove that a
  larger account cannot page from the server.
- The Projects index exposed **2** `/cowork/project/:id` project routes. Before synthetic growth,
  both measured `/cowork/project/:id` homes and corresponding `/project/:id` surfaces had one
  `main table > tbody > tr`. After adding 3 synthetic chats to one project, that project's two
  route surfaces had **4** table rows, **4** chat links, and **4** per-row menu buttons; every row
  still has one cell and one chat link. The chat anchor is an absolute overlay inside the row's
  single `td`; the row carries the `group/cdsrow` class token. Workspace-home heading counts remain
  `h1=1`, `h2=1`, `h3=4`.
- The expanded project still exposed no `ul`/`ol`/`role=list` markup or main-content scroll port.
  Its document scroll root remained `scrollHeight=953`, `clientHeight=953`, `scrollTop=0`; scrolling
  to the bottom and waiting 2.5 s left all 4 rows and links unchanged. No pagination attribute or
  load-more control was observed. This strengthens the current project-member list contract while
  retaining the larger-project/account scope limit.
- `/artifacts` is a separate management surface: the measured page exposed **2** artifact list
  items and tab controls. It was not treated as another assistant-row artifact-card shape.

For the stream/recycling check, a synthetic prompt requested 160 numbered plain-text sections in
the purpose-built artifact conversation. A 35.1 s in-page recorder sampled every ~180 ms (**190
samples**) while alternating the actual `[data-autoscroll-container]` between top and bottom. The
conversation declared **14** rows; the scroll port measured `clientHeight=905`, `scrollTop` ranged
from `0` to `33004.5`, and `scrollHeight` reached `33922`.

- `[data-is-streaming="true"]` was observed in **106/190** samples, always as a nested node under
  row `data-index="13"`; the row itself did not carry the attribute.
- Older indexed rows were recycled while scrolling: the rendered index set varied and omitted
  indices `6`, `7`, `8`, and `10` in the observed windows. The active streaming row `13` stayed
  rendered at both scroll extremes; **0** samples showed a true streaming node whose indexed row
  was absent.
- The response reached the settled state during the recording (`data-is-streaming="false"` on the
  final sample). This confirms the live signal and ordinary row recycling, but the specific
  “active streaming row already recycled” case remains unmeasured; do not infer that it cannot
  occur outside this account/state/scroll pattern.

A follow-up used the same purpose-built conversation after adding **8** synthetic short exchanges,
bringing `aria-setsize` to **30** before the long response and **32** after its new user/assistant
pair. The new prompt requested 220 numbered sections. A 45 s recorder sampled every ~120 ms
(**368 samples**) while alternating the real scroll port between top and bottom:

- `[data-is-streaming="true"]` was present in **368/368** samples, always under row
  `data-index="31"`; top and bottom each contributed **184** samples.
- The rendered index union was `[0,1,2,3,4,5,13,24,25,26,27,28,29,30,31]`, demonstrating further
  recycling while the response grew. The active row `31` was present in every true sample; the
  count of true-marker samples whose indexed row was absent was **0**.
- A later structural poll observed the marker flip to `false` after approximately **37.0 s**.
  After settling, row `31` still appeared at both scroll extremes. This is a stronger negative
  measurement, not a direct observation of the already-recycled-active-row state, so the
  termination-condition blocker remains until that state is observed or the implementation
  contract is deliberately changed.

A final flow probe tested an older generated turn rather than appending a new one. With the
synthetic conversation at **34** rows, the measured assistant row `data-index="1"` had a real
`button[aria-label="재시도"]`. Clicking it regenerated that turn but immediately reduced
`aria-setsize` to **2** and removed the tail; only rows `0` and `1` remained, with
`data-is-streaming="true"` on row `1`. The response later settled with the same two rows and
`data-is-streaming="false"` on row `1`.

Together, the two live flows establish the current UI invariant: appending a response creates the
newest row and keeps it rendered while streaming, while retrying an older row removes all later
rows before streaming. No measured live flow leaves an active streaming row in the middle of a
still-present virtualized tail. This does not prove a future Claude branch cannot change the
behavior; remeasure after such a UI change.

### 2026-08-10 — the sidebar is unique and has no nav landmark, and the Recents list does not page

Settled the `[FIX]` that asked for "a stable Claude sidebar handle (nav landmark or data attribute)"
and, in the same walk, the PR #61 `[FIX]` that asked whether a long sidebar recycles. **Both close
without a selector change** — the first because the shipped narrowing turned out to be measurably
correct, the second because its premise does not exist.

**Method and environment**, recorded here rather than left as context (the 2026-07-29 lesson).
Playwright MCP, server invoked as `npx @playwright/mcp@latest` with no `--user-data-dir` and no
`--extension`; the profile was **already logged in** to claude.ai and gemini.google.com and no login
step was performed at any point, which is the behaviour the 2026-07-29 correction above predicts.
Probes were self-contained snippets that copied selector strings rather than importing them, and
returned counts, attribute *names*, and booleans — never conversation text. The account held **25
Claude conversations**, UI language `ko-KR`. `.playwright-mcp/` was removed at the end of the
session rather than left holding accessibility trees of the account's conversations.

**The sidebar is unique, measured on two routes** (`/new` and a `/chat/<id>` page):

| Measurement | `/new` | `/chat/<id>` |
|---|---|---|
| `aside` elements in the document | 1 | 1 |
| asides containing `a[href^="/chat/"]` | 1 | 1 |
| chat links inside that aside | 20 | 20 |
| chat links **outside** any aside | 0 | 0 |
| `nav` / `[role="navigation"]` landmarks | **0** | **0** |
| `[data-row-key^="chat:"]` rows | 20 | 20 |

This is the fact PR #58 could only derive. It dropped the Korean `aria-label` and narrowed a page's
asides by chat-link containment, and the open item objected — correctly — that containment was
inferred from the measurement rather than measured as unique. It now is: one aside, it is the one
with the links, and nothing outside it competes.

**The two alternatives the item proposed were measured and both rejected.** There is **no nav
landmark at all** — zero `nav`, zero `[role="navigation"]` — so the landmark half of the request has
no target. The aside *does* carry locale-independent attributes, `data-variant="web"` and
`data-density="comfortable"`, and they are the reason to state carefully why they are not used:
both are **configuration** values (the platform, and the user's density preference), so pinning
either value would break under a different setting, and matching on presence alone is no more
discriminating than the containment test already shipped. **No English-locale fixture was captured,
and none is needed** — the shipped selector never reads the label, so there is nothing for a
second-locale fixture to falsify.

One handle worth recording even though nothing reads it: sidebar rows carry
`data-row-key="chat:<uuid>"`, 20 of 20 on both routes — per-conversation identity with no `href`
parse and no locale.

**The Recents list does not page, and does not recycle.** Twelve rounds at 1200 ms, scrolling the
sidebar's own scroll port to its bottom each round:

| Round | rendered | cumulative | scrollTop | scrollHeight |
|---|---|---|---|---|
| 0 | 20 | 20 | 0 | 760 |
| 1 | 20 | 20 | 242 | 760 |
| 2–12 | 20 | 20 | 242 | 760 |

`scrollHeight` never moved off 760 px and the port clamped at 242 after the first step; rendered and
cumulative stayed equal at 20, so nothing was trimmed either. The sidebar instead exposes a
**"모두 보기 / View all"** control, and the full list lives at **`/recents`** — a
`table[data-cds="Table"]` (see the entry below) which rendered all 25 of the account's conversations
and grew by nothing across 20 further scroll rounds.

**What this does to the PR #61 item: its premise is void.** That item asked to stop the walk early
*if* a long sidebar recycles, because a target revealed mid-walk could be dropped again. But the
list is **statically capped at 20 by the UI** — `loadMoreConversations` cannot surface a row that is
not already rendered, so there is no mid-walk reveal to lose and no early exit that would help.

**A different and larger hazard replaces it, and it is new.** The bulk track walks the sidebar, so
it can reach **at most those 20 rows regardless of account size** — on this 25-conversation account
that is already 5 short, silently. Filed in `backlog.md`; it needs a route decision (move the track
to `/recents`), not a selector.

Scope limits: one account, 25 conversations, `ko-KR`, one window size. That the cap is exactly 20
is measured at this scale only, and whether `/recents` itself pages at a larger scale is **not**
established — 25 rows fit without paging, so no page boundary was ever crossed.

### 2026-08-10 — the project table is attribute-addressable but pinning it is a net loss; the artifact card has no attribute at all

Settled the `[FIX]` asking to "anchor `projectTable` / `artifactTitle` / `artifactKind` on measured
attributes". **Both halves come back negative, for different reasons** — the project table *has* a
measured attribute that it is not worth pinning to, and the artifact card has none at all. Same
session, method and account as the entry above.

The project route reached from `/projects` on this account is `/cowork/project/<uuid>`, which
`PROJECT_PATHS` in `src/adapters/claude/matches.ts` already covers, so no route change was needed.
Be precise about the scope: `PROJECT_PATHS` matches **two** families, `/cowork/project/<id>` and
`/project/<id>`, and only the first was exercised on 2026-08-10. Nothing below is evidence about
`/project/<id>` (`[unknown — not measured 2026-08-10]`).

**Hydration: absent → complete, with no partial state.** Sampled every 100 ms across an SPA
navigation from `/projects` into a project home (only the rounds where the shape changed are shown;
31 samples were taken over 3 s):

| t (ms) | route | `main table` | `[data-cds="DataTable"]` | tbody rows | chat links |
|---|---|---|---|---|---|
| −1 | `/projects` | 0 | 0 | 0 | 0 |
| 100–700 | `/cowork/project/<id>` | 0 | 0 | 0 | 0 |
| 800–3000 | `/cowork/project/<id>` | 1 | 1 | 1 | 1 |

This answers what the item asked — "what a project home renders before its table hydrates" — with
**nothing**. There is no window in which a table exists carrying zero rows, which is the same shape
as the message-list hydration measured 2026-07-25 (~600 ms of no `role="article"` at all, then the
full count). So a consumer that waits for `resolveProjectTable` to return non-null cannot latch onto
a half-built list; it either sees no table or sees the finished one.

**The table is attribute-addressable, and the attribute is what separates it from a markdown table:**

| Page | table | `data-cds` on it | inside `[data-cds="DataTable"]` | chat links |
|---|---|---|---|---|
| project home A | `main table` | `Table` | yes (ancestor depth 2) | 1 |
| project home B | `main table` | `Table` | yes | 4 |
| `/recents` | `main table` | `Table` | yes | 25 |
| `/chat/<id>`, assistant markdown table | `main table` | **none** | no | 0 |

The markdown table was observed **6 times across a scroll walk** of one conversation (it is
virtualized out at load and had to be scrolled into view), every time inside `.standard-markdown`,
every time without the attribute, and always with zero conversation links.

**The obvious use of this — pinning `selectors.projectTable` to
`main table[data-cds="Table"]` — was tried on this evidence and REVERTED.** Recorded here because
the reasoning is the useful part, and because the first draft of this entry got it wrong in a way
three reviewers caught.

The draft claimed the markdown-table ambiguity "was real rather than theoretical": that
`resolveProjectTable`'s anchor-less fallback to the *first* table would, on a `/chat/<id>` page,
hand the markdown table to every consumer including `projectToolbarMount`. **That failure is not
reachable.** Every project consumer is route-gated before it runs — `projectToolbarMount` only via
`syncButtons` → `isProjectPage` → `matchesProject` (`src/content/mount.ts`), the project bulk
click via `pickProjectAdapter(location.href)`, and `openProjectConversation` returns to the project home
first. On a conversation page none of them execute, so nothing was being handed anything. The
attribute would have been defence-in-depth against a route gate that already holds, not a fix
(AGENTS.md #5).

Against that near-zero reachable gain, pinning costs a **silent** failure. `resolveProjectTable`
returning null makes `listProjectConversations` yield `[]`, and the bulk panel renders `[]` as its
"no conversations" empty state — indistinguishable from a genuinely empty project. So a rename of
that one unversioned design-system attribute would tell a user with a full project that it holds
nothing, with no error, where the plain tag selector would have kept working. It would also rest on
an unmeasured assumption for the `/project/<id>` route family noted above.

**What the session changed instead is the missing-table case**, which is the real AGENTS.md #4 hole
and is independent of which selector is used: `listProjectConversations` now throws when it is on a
project route and resolves no table, rather than reporting an empty project. That guard is also the
precondition for pinning the attribute later — with it in place, attribute drift would be loud.

**The artifact card carries no attribute to anchor on. That is the result, not a gap in the
session.** Four kinds were surveyed — one pre-existing HTML artifact plus a Python, a Markdown and a
React artifact created in the account for this measurement, so each shape is attributable to a known
artifact:

| Kind | `artifactTitle` matches | `artifactKind` matches | text-column children | `data-*` on the card |
|---|---|---|---|---|
| HTML | 1 | 1 | 2 | none |
| PY | 1 | 1 | 2 | none |
| MD (`문서 · MD`) | 1 | 1 | 2 | none |
| JSX (`코드 · JSX`) | 1 | 1 | 2 | none |

The only `data-*` attribute anywhere inside a card is a single `data-cds="Button"` on the download
control. There is none on the card, the title, or the kind — so the fix the item requested cannot be
built, and the selectors stay class-token based.

**The hazard the item was filed against also did not appear.** It predicted that "a second
`text-xs line-clamp-1` node inside a card (a timestamp, a version badge) fails the whole conversation
export". Across all four kinds that token pair matched **exactly once**. The prediction about the
consequence was right — `artifactMarkers` requires exactly one non-empty match and throws otherwise
— but the condition was not observed, and the failure it produces is loud rather than a mislabelled
artifact (AGENTS.md #4).

What *is* structurally stable, recorded in case the utility classes churn: the text column inside
`artifactCell` held **exactly two children in all four cards**, title first and kind second. A
positional rewrite was considered and rejected — it trades utility-class fragility for a child-index
chain that is no less fragile, with no measured advantage.

Two incidental findings from the same dump, both filed rather than acted on. The card's download
button carries `aria-label="<title> 다운로드"` — localized and title-bearing, so not a clean title
source. And the **kind string is itself localized** (`문서 · MD`, `코드 · JSX`), while it reaches
Markdown and JSON verbatim inside `[Artifact: <title> (<kind>)]`, so the same artifact exports
differently per UI language.

Scope limits: one account, `ko-KR`, two projects (1 and 4 members), four artifact kinds. The
two-children structure and the single-match counts are established across those four kinds, not
across every kind Claude can render.

### 2026-08-11 — `/recents` holds the whole list and is walkable, but nothing links to it; an empty project renders no table at all

Settled the two `[FIX]`es that the 2026-08-10 session could only file: where the conversations
above the sidebar's 20-row cap actually live, and what an empty project home renders. Both answers
changed the shape of the fix, so read the two "consequence" paragraphs, not just the numbers.

**Method and environment.** Playwright MCP, `npx @playwright/mcp@latest`, no `--user-data-dir` and
no `--extension`; the profile was already logged in and no login step was performed. Probes were
self-contained snippets copying selector strings rather than importing them, and returned counts,
attribute names and booleans — no conversation text was returned by any probe. The account held
**26** conversations (25 on 2026-08-10) and **two** pre-existing projects; a third, empty project
was **created in the account for this measurement** (`pv-empty-project-probe`,
`/cowork/project/019fee6c-e6ad-77e1-9e39-9b718ee6e400`), since neither existing project was empty.

**`/recents` is the complete list, and it does not page.**

| Surface | conversation tables | rows | anchors per row | chat links |
|---|---|---|---|---|
| `/recents` `main table` | 1 (`data-cds="Table"`, inside `[data-cds="DataTable"]`) | 26 | 1 on 26/26 | 26 |
| the same page's `aside` | — | — | — | 20 |

So the sidebar cap is confirmed from the other side: 46 `a[href^="/chat/"]` exist on `/recents`,
26 in the table and 20 in the aside. A 12-round scroll walk of the table's port
(`.dframe-pane-scroller`, `overflow-y: auto`, 1500 ms dwell) held **26/26 rendered on every round**,
`scrollHeight` constant at 1369 and `scrollTop` clamping at 510 after the first step, with the
first row still rendered at the end — so the list is **fully rendered, not virtualized, and not
recycling**. `/recents` also tracked the account's growth (25 links on 2026-08-10 → 26 today),
which is the evidence that it is not itself capped at a fixed number.

*Scope limit:* "does not page" is established **at 26 conversations**. Whether `/recents` pages on a
much larger account is `[unknown — not measured]`, exactly as the sidebar's own shape was before
2026-08-10. Any walker built on this must keep a completeness signal rather than assume one round.

**The batch loop works: click a row, then `history.back()`.** From `/recents`, clicking a row's
anchor reached `/chat/<id>` with rendered rows in **1005 ms**; `history.back()` restored `/recents`
in **151 ms** with all **26** rows already present, and still 26 after a further 1500 ms settle. So
the project track's return-to-home shape (`returnToProjectHome` in `src/adapters/claude/index.ts`)
transfers to this surface unchanged. `/recents` carries **no** `wiggle-controls-actions` header bar;
its `main` exposes `[data-testid="page-header"]`, and the conversation table's parent is a plain
`div` whose only child is the table — the same mount shape `projectToolbarMount` already uses.

**Consequence, and the reason the planned fix changed: nothing in the DOM links to `/recents`.**
No `a[href="/recents"]` exists anywhere in the document. The sidebar's two entry points are
`<button>`s — `aria-label="View all"` at the section header and `모두 보기` at the list foot — and
neither carries a locale-independent handle (`data-cds="Button" data-size="xs"` is shared by dozens
of unrelated controls, and the labels are UI text). There is therefore **no way to move an
already-open bulk panel from `/chat/<id>` to `/recents`**: clicking is impossible without a
fabricated selector (AGENTS.md #5), and assigning `location` reloads the page, which destroys the
panel — the very reason `openConversation` clicks anchors instead. So the history bulk track is
offered **on `/recents` itself**, as the project track is offered on a project home, rather than
navigating there on the user's behalf.

**An empty project renders zero `main table`.** Measured on the project created above, against the
two populated ones:

| Project | `main table` | chat links in `main` | `[data-testid="project-doc-upload"]` |
|---|---|---|---|
| empty (`pv-empty-project-probe`) | **0** | 0 | 1 |
| 1 member | 1 | 1 | 1 |
| 4 members | 1 | 4 | 1 |
| (`/chat/<id>`, for contrast) | 0 | 0 | **0** |

**Consequence: the `backlog.md` diagnosis was wrong, and so was the fix it implied.** It held that
an empty project resolves `tables[0]` to "a knowledge/file table" and then throws on its rows. There
is no such table — a populated project home renders exactly **one** `main table`, the conversation
list, and an empty one renders none. What an empty project actually hits is the *other* branch: the
markup-drift error PR #62 added for "a project route that renders no table at all". That error
fires on every empty project. The discriminator is `[data-testid="project-doc-upload"]`, present on
both project homes measured (empty and populated) and absent on `/chat/<id>`: the project-home shell
having rendered, with no conversation table, **is** the empty project; the shell not having rendered
is still drift. Narrowing `resolveProjectTable` (which was tried first, on the backlog's premise) is
**not** the fix and was reverted — it would have traded the drift guard away for nothing.

**The shell is not a table-render signal — the two hydrate ~400 ms apart.** This was measured
*after* the first version of the fix shipped `shell present ⇒ empty project`, because review asked
what the shell actually proves. A 50 ms sampler installed on `/projects`, then an SPA click through
to the 4-member project:

| t (ms) | route | `project-doc-upload` | `main table` | chat links in `main` |
|---|---|---|---|---|
| 7 | `/projects` | 0 | 0 | 0 |
| 104 | project home | 1 | 0 | 0 |
| 520 | project home | 1 | 1 | 4 |

So a populated project spends **~350 ms** in a state indistinguishable from an empty one, and the
table and its links arrive together (never links without a table, never a table before the shell).
Consequence, recorded in `listProjectConversations`: the shell alone is not sufficient to call a
project empty. The adapter additionally requires **no `a[href^="/chat/"]` inside `main`** — a
project that has conversations still renders links to them however the wrapper changes, so list
drift stays loud instead of collapsing to "no conversations". The `main` scoping is load-bearing,
not incidental: the app shell's `aside` carries up to 20 recent-chat anchors matching that same
selector on every route measured here, so a document-wide probe would fail every empty project for
every account with any history. All project-home counts above are `main`-scoped for the same
reason. The remaining hole is a hydration slower than the
content layer's 3 s overlay-fallback grace, which is ~6× the measured 520 ms; no DOM signal
separates that from an empty project, so it is accepted and written down rather than assumed away.

Scope limits: one account, `ko-KR`, 26 conversations, three projects (0, 1 and 4 members), one
`/recents` walk, one hydration trace (SPA navigation; a cold full page load is
`[unknown — not measured]`). `/project/<id>` remains `[unknown — not measured]`.

## Gemini

### 2026-10-27 — v1.15.0 pre-release: notebook selectors hold at 106, a 106-member export saves 106, the page size is still 10

Release-gate session for the notebook adapter diff since v1.14.6 (#127/#128). Playwright MCP,
logged-in ko-KR account (no login step); the unpacked extension was already installed at 1.14.6
when the session opened, and was reloaded from `chrome://extensions` after `npm run build` to
**1.15.0**, load path `~/Dev/prompt-vault/dist`, clean tree at `05bf9fb`. The session ran past
local midnight. Counts, ids and booleans only.

- **Every notebook selector still matches.** Cold `page.goto` of `PV probe notebook`, sampled
  every 30 ms: `project-chat-history` + `project-list-skeleton` with 0 rows at 1965 ms, trigger
  `native`/`project` at 2029 ms, 10 rows with the skeleton still present at 2226 ms, **106** rows
  with the skeleton gone at 2535 ms. Settled: `notebookChatRow`, `notebookChatButton` and
  `notebookChatTitle` 106 each (one of each per row), 0 anchors in any row, `notebookEmptyState`
  0, `notebookSidebarLink` 2 (one per probe notebook, 1 to this one). Title numbers were exactly
  the created set (n = 1–108 without 32 and 58), newest first. `PV probe empty notebook`, entered
  through its sidebar link: skeleton at 1004 ms, then `notebook-empty-state` 1 with 0 rows and no
  skeleton at 1200 ms; its panel showed 0 checkboxes and 0 alerts.
- **The shipped export runs end to end at full size.** Trigger native inside
  `project-chat-history`, `aria-label` *이 노트북의 모든 채팅 다운로드*, `elementFromPoint` hit
  itself. Panel: 107 checkboxes (106 + *전체 선택*); select-all, JSON, *선택한 106개 내보내기*.
  ~8.5 min later (~4.9 s per member) it ended on the notebook home with
  *106개 중 106개 저장했습니다.*, no failure line, 0 alerts. On disk: 106 files; numbers = the
  created set; each 2 messages `user`>`assistant`, none empty; 106 distinct `/app/<16-hex>` URLs;
  each file's title and first prompt carry its own number (106 / 106).
- **Conversation toolbar, with the copy-for-sharing button.** `/app/<id>` reached from the
  sidebar: toolbar `native`, track `conversation`, **6** buttons, **6 / 6** hit themselves; the
  share button (index 4, `aria-label` *공유용 Markdown 사본 만들기*) opened
  `#prompt-vault-share-panel` ~3.1 s after the click (extraction runs first): `role="dialog"`,
  `aria-modal="true"`, focus inside, warning + term input + preview present, 3 buttons, 0 alerts.
  Escape closed it and returned focus to the share button. Nothing was copied or shared.
- **Initial page size re-measured: 10.** The first 31 sidebar rows held ≤ 8 exchanges each;
  after paging the sidebar to 125 rows, row 41 was the first ≥ 10. Cold load: 0 → **10** at
  944 ms, steady for 4 s; pinning `chat-history-container` to the top gave 15 at 798 ms, then 8 s
  of no growth (15 unique non-empty exchange ids). The shipped JSON button on the same cold page
  saved 30 messages (15 user / 15 assistant, alternating, none empty) in 24.8 s. Holds now at
  11 / 15 / 16 / 17 / 31 exchanges.
- **Cold-loaded conversations export as `Gemini conversation`.** On that cold load
  `document.title` stayed a bare `Google Gemini` for ≥ ~40 s, so the export's title (and filename)
  fell back to `Gemini conversation`; conversations reached through the sidebar carried their
  real title. `deriveTitle` is unchanged since v1.14.6, so this is not from the release diff. One
  conversation, two cold loads `[unknown — not measured more widely]`.
- **Rate limit.** Right after the 106-member export, 19 consecutive cold `page.goto` loads of
  sidebar conversations (~2 min) landed on `google.com/sorry` (HTTP 429, CAPTCHA). Still blocked
  4 min later, clear ~40 min later; not solved. 25 later in-app sidebar clicks paced 1.5–2.5 s
  apart were not blocked. Prefer paced in-app navigation over cold-load loops.
- Unmeasurable: the `/recents` zero-conversation item (the account holds conversations).

### 2026-10-27 — every toolbar and list trigger receives real clicks

Same session and method as the Claude entry of this date. Notebook `PV probe notebook`: trigger
mounted **native** (`data-prompt-vault-track="project"`), hit itself (1 / 1). A conversation
under `/app/<id>`: toolbar **native**, **6 / 6** buttons hit themselves. No Gemini ancestor
switches pointer events off.

### 2026-10-17 (later) — a 106-chat Notebook still renders whole; the trigger is legible in dark

Playwright MCP session, logged-in ko-KR account, unpacked `dist/` built from this branch and
reloaded from `chrome://extensions`. `PV probe notebook` was grown from 55 to 106 one-turn chats
from its own composer (52 sends, 51 chats: #57 routed later than the 30 s wait and #58, typed next, never became a chat of its own).
Counts exclude conversation text.

- **No paging at 106.** A cold `page.goto`, sampled every 30 ms: container with the skeleton and
  0 rows at 1.39 s, 10 rows with the skeleton at 1.67 s, then **106** rows with the skeleton gone at
  1.99 s. The list's `infinite-scroller` was 5136 px tall in a 270 px port (`overflow-y: scroll`);
  scrolling it and the window to the bottom and waiting 6 s added nothing. The rendered titles were
  exactly the created set (n = 1–108 without 32 and 58). Each of the 50 returns through the sidebar
  entry after sends #59–108 also showed every chat (the count rose by exactly one per return). So a
  settled list is the whole notebook through 106, and no load-more member ships.
- **Extension panel.** The notebook trigger's panel listed 106 members (107 checkboxes with
  *전체 선택*), newest first.
- **Trigger name.** The mounted trigger's `aria-label` read *이 노트북의 모든 채팅 다운로드* (the new
  `downloadNotebookBulkAriaLabel`), natively placed in `project-chat-history`.
- **Dark theme.** `page.emulateMedia({ colorScheme: 'dark' })` swapped `body.light-theme` for
  `dark-theme`; the filled trigger's classes recolored on their own:

| Theme | Text | Button background | Page behind |
|-------|------|-------------------|-------------|
| light | `rgb(255,255,255)` | `rgb(11,87,208)` | `rgb(250,249,249)` |
| dark | `rgb(6,46,111)` | `rgb(168,199,250)` | `rgb(15,15,15)` |

  About 6.4:1 (light) and 7.5:1 (dark) text contrast; an element screenshot in dark showed the
  label and icon clearly. No dark-theme override is needed.

### 2026-10-17 — a Notebook list fills behind a placeholder, empties on a marker, and exports end to end

Builds the Notebooks project track on the 2026-10-15 entry below. Playwright MCP session, logged-in
ko-KR account, viewport 941 px. `PV probe notebook` was grown from 2 to 55 one-turn chats from its
own composer (56 sends; #32 never routed, #10 routed late but exists), and `PV probe empty notebook`
was created with zero chats. Counts exclude conversation text.

- **The list fills in two steps behind a placeholder.** Sampled at 10–50 ms on every arrival
  (cold load, and returns through the sidebar entry): `project-chat-history` first, holding
  `project-list-skeleton[data-test-id="skeleton"]` and 0 rows; then the newest **10** rows with the
  skeleton STILL present; then every row with the skeleton gone. Measured at 31 chats (10 → 31,
  ~200 ms in the 10-row state, five arrivals) and at 55 (10 → 55, ~260 ms). No scrolling was
  needed for either: 55 rows rendered with the list's own `infinite-scroller` at 2688 × 326 px and
  scrolling it to the bottom added nothing. The rendered numbers matched the created set exactly
  (1–56 without 32). Behaviour past 55 is `[unknown — not measured]`, so no load-more member ships.
- **Empty is a positive marker.** The zero-chat notebook rendered
  `[data-test-id="notebook-empty-state"]` ~200 ms after the container, every time (three
  arrivals); the 55-chat notebook never rendered it in any sample. Hence
  `listProjectConversations`: skeleton up, or neither rows nor the marker → fail loud as still
  loading; rows and no skeleton → the list; marker → `[]`.
- **Arrival timing varies widely.** A cold `page.goto` put the container in at ~2.5 s with 2 chats
  but at **18.5–20 s** with 31; a return through the sidebar entry took 0.2–2.0 s. The extension's
  overlay trigger appeared at 2.6 s on a cold load and moved into the list (`native`, parent
  `project-chat-history`) at 16.6 s, before the rows arrived.
- **Opening and returning.** Clicking row *i*'s `button[data-test-id="navigate-to-recent-chat"]`
  opened the chat titled as row *i* (indices 30, 5, 0 of 31; `document.title` matched). Clicking the
  notebook's sidebar entry `a[href="/notebook/<uuid>"]` changed the route within ~50 ms with a
  `window` marker surviving, i.e. no reload. Row order was identical before and after each open.
- **Trigger chrome.** Gemini's text and outlined Material button classes inherit
  `--mat-button-text-label-text-color: #fff` inside the notebook view and rendered white on white;
  the filled `mat-mdc-unelevated-button` computed to `rgb(11, 87, 208)` behind white text and sits
  right-aligned above *이전 채팅*. The dark theme was not measured.
- **Built extension, end to end (1.14.6, unpacked `dist/`, reloaded from `chrome://extensions`).**
  The notebook panel listed 55 members under their titles. Exporting rows 0, 27 and 54 as Markdown
  visited three distinct `/app/<id>` routes, returning to the notebook between each, and ended on
  the notebook home with *3개 중 3개 저장했습니다*. The three files' headings and first prompts were
  `PV Probe 56`, `28` and `1` — the ticked rows. The empty notebook's panel showed the empty state.
  On a conversation page the sidebar panel showed the new `bulkHistoryNotebooksNotice` above 33
  rows; clicked before the sidebar had hydrated on a cold load it showed `errGeminiSidebarMissing`
  instead, which is the existing loud path, not a change.
- **Collapsed sidebar — the one way back disappears (review follow-up, same session).** With
  the sidebar collapsed (a preference that survived a reload) the document held **0**
  `a[href^="/notebook/"]` on both the notebook home and a member chat; no other link to the
  notebook was found. `history.back()` from a member chat changed the URL to the notebook but
  Gemini did **not** re-render it: the member chat stayed on screen, with no `project-chat-history`
  after 15 s. A run with that fallback saved its first member and failed the second. So the
  listing now refuses up front while the entry is missing (`errGeminiNotebookHomeLinkMissing`,
  "keep the sidebar open"), observed live; with the sidebar re-opened (its original state) the
  panel listed 55 and a 2-member export saved 2 of 2, each opened chat's `document.title` matching
  its row.

### 2026-10-15 — a Notebook home lists its chats as id-less buttons, and they leave the global sidebar

Clears the "Notebooks list markup is unmeasured" blocker. Playwright MCP session, logged-in
ko-KR account. A notebook (`PV probe notebook`) and two one-turn chats inside it were created for
the measurement; counts below exclude other conversation text.

- **Routes.** `/notebooks/create` renders a name textbox (`노트북 이름`) and an *아이디어 정리* /
  *학습* type choice; submitting lands on **`/notebook/<uuid>`** (singular, a 36-char UUID). A chat
  started from the notebook composer navigates to an ordinary **`/app/<16-hex>`** URL.
- **Sidebar.** `[data-test-id="notebooks-expandable-section"]` **no longer exists** (0 matches).
  The section is `div#sidenav-section-content-notebooks` (`data-test-id="expandable-section-content"`)
  inside an `expandable-section`, holding `project-sidenav-list` → `project-sidenav-list-item` →
  `gem-nav-list-item[data-test-id="project-item-button-gem"]` → `a[href^="/notebook/"]`. The create
  entry is `[data-test-id="new-notebook-button"]` / `a[href="/notebooks/create"]`. On a notebook
  chat's `/app/<id>` page the notebook's item stays `project-sidenav-list-item--selected`.
- **Member list.** The notebook home renders its chats under *이전 채팅* as
  `project-chat-history` → `infinite-scroller.project-chat-history-scroller` → `project-chat-row` →
  `button[data-test-id="navigate-to-recent-chat"]` → `h2[data-test-id="chat-title"]`, newest first.
  **No row carries its conversation id**: 0 anchors per row, and neither id appears anywhere in the
  row's `outerHTML`. Clicking the second row navigated to that chat's `/app/<16-hex>`. Enumerating
  members therefore needs a click per row; there is no href to read. Paging of a long member list
  (the scroller is an `infinite-scroller`) is `[unknown — 2 rows measured]`.
- **Second `infinite-scroller`.** The notebook home adds a third `infinite-scroller` beside the two
  the sidebar track already disambiguates (see 2026-08-20 below); the sidebar resolver was not
  re-run on `/notebook/` pages.
- **Notebook chats are absent from the global sidebar.** On `/app` and on a notebook chat's own
  page, the sidebar held 32 `a[href^="/app/"]` rows and **0** of them were the two notebook chats,
  although both were the account's newest conversations. The sidebar's filter menu offers only
  status filters (*전체* ✓ / *준비됨* / *확인 필요* / *진행 중*), none for notebooks. Consequence:
  the shipped sidebar bulk export cannot see any conversation that lives in a notebook.

### 2026-10-05 — expanded sidebar, exchange identity, and initial page samples

Same native Chrome session as the Claude bare-project measurement. Counts exclude
conversation text and identifiers. Elapsed times include operator/tool pauses and
do not measure network latency. No export or runtime change was performed.

**Gemini expanded sidebar:** paging produced 52, 72, 92, then 112 rows with equal
anchor counts at every recorded state. No expanded row-before-anchor state was
observed. A separate collapse/reopen sample retained 32 rows, removed their
anchors while collapsed, then restored all 32 anchors. Observation started
after startup; cold hydration and subframe transitions remain unknown.

**Gemini exchange identity:** A/B/A revisits of two existing conversations yielded
2/1/2 nonempty unique exchange IDs. A's ordered IDs matched after returning,
A/B shared no IDs, and A reused zero exchange nodes. This supports stability in
two sampled conversations, not a provider-wide identity contract. A transient
three-exchange view settled to two during the return; no new export was attempted.

**Gemini initial page:** an existing 31-exchange conversation initially rendered
10 exchanges. Native upward scrolling loaded 20, 30, then 31. This reconfirms
`INITIAL_PAGE_SIZE=10` for the sample. Sanitized observation trace:

```json
{"columns":["elapsedMs","sidebarRows","anchors","missing","exchanges"],"states":[[0,52,52,0,2],[10578,72,72,0,2],[11865,92,92,0,2],[39688,92,92,0,1],[39697,92,92,0,0],[40138,92,92,0,10],[40245,112,112,0,10],[111130,112,112,0,20],[150729,112,112,0,30],[164293,112,112,0,31]]}
```

**Unavailable fixture:** the Notebook section offered only creation, so Notebook
behavior remains unverified. No fixture was created. Observers and timers were stopped.

### 2026-07-25 — the exchange list pages in older turns on scroll-up, 10 at a time

Measured through Playwright MCP against the live logged-in page, on a conversation grown to 17
exchanges for the purpose. This is the finding the whole adapter is shaped around:

- **A fresh load renders only the newest 10 exchanges.** Measured three times, on conversations of
  11, 16 and 17 exchanges — every one rendered **10** (`scrollHeight` 6231, 5019 and 5019 against a
  `clientHeight` of 836). The page size did not vary with conversation length.
- **The rest arrive in batches as the walk nears the top of the loaded range.** On the 16-exchange
  conversation the rendered count went **10 → 16 in a single round** with `scrollHeight` 5019 →
  9129 (settling at 9614 as content laid out); on the 11-exchange one, 10 → 11 with 6231 → 7333.
- **Nothing is ever trimmed.** A 35-round up-then-down walk on an 11-exchange conversation held
  11/11 rendered on every round (`windowed: false`), and after a fresh load grew to the full count
  it never fell. So the list is **append-only**, like ChatGPT's `#history` — *not* a recycling
  virtualizer like Claude's message list, despite the element being named `infinite-scroller`. Do
  not generalize any provider's virtualization model to another.

Consequence: a one-shot `querySelectorAll` sees only the newest page. On the 17-exchange
conversation that is **10 of 17 exchanges — 41% silently missing** (AGENTS.md #4), which is why
`extract` walks the scroll port to the top before reading.

Because nothing is trimmed, the adapter does **one ordered read after** the walk rather than
accumulating across rounds. That is not merely simpler, it is the only option that preserves
order: Gemini's sole per-exchange identity is the container's opaque hex `id`, which cannot be
sorted. Document order is the conversation order.

### 2026-07-25 — Gemini offers no completeness oracle

Same session. `aria-setsize` resolved to **0 elements document-wide**, there is no `aria-posinset`,
and no numeric index attribute anywhere on the exchange containers — so none of the checks the
Claude adapter relies on (contiguity, starts-at-zero, declared total) are available here, and the
ids being opaque means a collected set cannot be compared against anything.

**The walk's settle dwell is therefore the only bound on completeness.** The adapter requires
`scrollTop === 0` **and** an unchanged `scrollHeight` **and** an unchanged rendered count, held for
6 consecutive rounds at 500 ms (~3 s of quiet). Position alone is not usable as a stop condition —
arriving at the top is precisely what *triggers* the next batch. The residual hazard is the same
shape as the ChatGPT `#history` dwell item in the review backlog: **a batch slower than ~3 s would
still truncate silently.** The dwell was sized against the only comparable latency this repo has
measured (ChatGPT's `#history` pages at 1418–2830 ms); the one Gemini batch that was timed landed
inside a single 350 ms round, so this errs slow deliberately. It is a heuristic, not a proof.

**That justification no longer holds, as of the 2026-07-28 re-measurement above.** The comparable
ChatGPT band is now **1509–7516 ms**, so a ~3 s dwell does not err slow against it — it sits roughly
2.5× under the observed worst case. Nothing about Gemini itself was re-measured, and Gemini's own
batch may well stay fast; what changed is that the *analogy* the dwell was sized by no longer supports
it. Re-measure Gemini's batch latency before treating the ~3 s dwell as conservative.

### 2026-07-25 — `aria-busy` on the response is a real stream-completion signal

Same session, sampling every 300 ms across a generating response. The streaming turn's `.markdown`
carried **`aria-busy="true"`**, flipping to `"false"` on completion — and it stayed `true` for
**~2.4 s after the response text stopped growing** (length frozen at 2697 characters while the
attribute was still `true`). So it is strictly stronger than a "has the content changed?"
heuristic, which would have declared that response finished 2.4 s early.

The input area simultaneously carried `button[aria-label="대답 생성 중지"]`, which disappeared on
completion — the same state, but behind a localized label, so the attribute is the machine-readable
form. The adapter fails loud on it rather than exporting a half-written answer; neither the ChatGPT
nor the Claude adapter has an equivalent signal to use.

### 2026-07-25 — Gemini's structural facts, as used by `src/adapters/gemini/selectors.ts`

Same session. Conversation URLs are `gemini.google.com/app/<16-hex-id>`; `/app` alone is the
new-chat route. Facts the adapter depends on:

- **An exchange, not a message, is the unit of structure.** `div.conversation-container` wraps a
  prompt *and* its reply; there is no per-message element. Measured on a 16-exchange conversation:
  all 16 containers held exactly one `user-query`, one `model-response` and one `.markdown` —
  **1:1:1, 16/16**. Containers are direct children of the scroll port.
- **The container `id` is the only per-exchange identity** (an opaque 16-hex value, e.g.
  `a1b2c3d4e5f60001`), and it is shared by both turns in the exchange. There is no per-message id.
- **A naive read of the user's prompt captures a screen-reader label.** `.query-text` holds
  `span.cdk-visually-hidden.screen-reader-user-query-label` *before* the prompt text, so
  `textContent` returned `"말씀하신 내용 Line one of my question."`. The label text is localized and
  therefore not matchable; the adapter reads `p.query-text-line` elements instead and strips the
  span on the fallback path.
- **A multi-line prompt is one `p.query-text-line` per line, and a blank line is an EMPTY one
  holding a single `<br>`.** Measured on two prompts the user had typed by hand: **136 line
  elements of which 42 were exactly empty**, with `querySelectorAll('br').length` also **42**; and
  **16 of which 4 were empty**, all four containing a `<br>`. Neither prompt had a whitespace-only
  line. Those empties are the paragraph breaks, so extraction must keep the interior ones — the
  first revision of the adapter dropped them with `.filter(Boolean)` and flattened all 42
  paragraph breaks of the 136-line prompt into one undifferentiated block (caught in review).
  Leading and trailing empties are trimmed, being padding rather than content.

  Worth recording for the next session: this was measured only after the *synthetic* route failed
  outright. Gemini's Quill composer rejected every attempt to inject a newline —
  `execCommand('insertLineBreak')` cleared the composer, a synthetic `paste` event was ignored as
  untrusted, and a `\n` inside `insertText` submitted the first line only. Reading the shape off
  conversations the user had already typed cost two page loads and settled it; do that first next
  time.
- **Response chrome sits outside the prose container**: `sources-list`, `thinking-overlay` and
  `message-actions` are siblings of the `.markdown`, not descendants (measured: none appear among
  its descendants), so serializing `.markdown` excludes them with no filtering.
- **Code fences declare their language in a header label that is a SIBLING of the `<pre>`** —
  `div.code-block-decoration` holding "Python" / "JSON" / "Markdown" — and tag **no `language-*`
  class** on the `<code>` (live: `class="code-container formatted …"`, with highlight.js `hljs-*`
  spans inside). This is a third convention, distinct from both Claude (class on the `<code>`) and
  ChatGPT (label *inside* the `<pre>`), and `codeLanguage()` in `src/core/html-to-markdown.ts` sees
  neither. The Gemini adapter therefore copies the label onto the `<code>` as a `language-…` class
  in a clone, and deletes the label and the copy-button row — left in place, being ordinary
  siblings, they would serialize as a paragraph of prose above the fence. One block in the same
  response rendered with **no decoration at all**, so an absent label is a normal case.
- **The code block's control row is `div.buttons`, a sibling of the `<pre>` holding two
  `gem-icon-button`s** (each wrapping a `button.mdc-icon-button > gem-icon > mat-icon`). Measured
  by dumping every descendant of all four `code-block`s in one response: the three labelled blocks
  had 31, 27 and 28 descendant elements including exactly two `gem-icon-button`s each, while the
  unlabelled block had **5** descendants total — `div.code-block > div.formatted-code-block-internal-container
  > div.animated-opacity > pre > code` and nothing else, no decoration and no control row. The
  adapter removes every matched `div.buttons` within a block regardless of count, so this number
  is a record of what was seen rather than something the code depends on.
- **`.markdown` is the prose container**, the same class name ChatGPT uses — the only selector that
  happens to coincide between providers. It carries `aria-live="polite"` and the `aria-busy` above.
- **Scroll port is attribute-addressable**: `infinite-scroller[data-test-id="chat-history-container"]`.
  Scoping by the test id is required, not cosmetic: the document contains a **second**
  `infinite-scroller` (the history sidebar) that also overflows.
- **`document.title` is `"<conversation title> - Google Gemini"`**, and while a conversation loads
  it is `"‎Google Gemini"` — prefixed with an invisible **U+200E** (charCode 8206). Stripped before
  the untitled-state comparison, which would otherwise silently fail to match.
- **Header bar**: `top-bar-actions > div.top-bar-actions > div.left-section | div.center-section |
  div.right-section`. The right section holds an empty upsell `div.buttons-container` followed by
  the real one, whose first control is `tts-control-v2` ("듣기"), then the conversation-actions
  menu. **Gemini has no Share button**, so unlike the other two providers there is no share control
  to sit beside; the export buttons are inserted before the `div.buttons-container` holding the TTS
  control.
- **Native button classes** (the source of `TOOLBAR_BUTTON_CLASS`), captured in full from the TTS
  button:

  ```
  mdc-icon-button mat-mdc-icon-button mat-mdc-button-base mat-mdc-tooltip-trigger tts-button
  mat-unthemed ng-star-inserted
  ```

  The adapter uses a subset, dropping `tts-button` (the speech control's own identity),
  `mat-mdc-tooltip-trigger` (an Angular Material directive these buttons do not use) and
  `ng-star-inserted` (a framework marker). Angular's per-build scoping attributes
  (`_ngcontent-ng-c…`, `ng-tns-c…`) appear on nearly every node and MUST NOT be selected on — they
  are regenerated on each Gemini deploy. As with Claude, a class string is the one kind of captured
  value nothing type-checks, so `test/adapters/gemini/toolbar-mount.test.ts` pins every token
  against the fixture's full reproduction of the string above. Keep the fixture's copy FULL;
  abbreviating it turns that guard into a tautology.

### 2026-07-25 — re-probe of the shipped adapter

Same session, after implementation: a self-contained probe reproducing the shipped selector strings
and walk (copied, not imported) was run against the live 17-exchange conversation.

| Measurement | Result |
|---|---|
| One-shot read on a fresh load | **10** exchanges (of 17) |
| Walk reached the settled top | yes, in 27 rounds |
| `scrollHeight` during the walk | 5019 → 10065 |
| Final ordered read | **17** exchanges → **34 messages** (17 user + 17 assistant) |
| Unreadable turns | 0 |
| Screen-reader label leaked into a prompt | 0 |
| Shortfall guard would fire | no |
| Scroll position restored | yes |
| Toolbar mount / anchor resolved | yes; insertion point `div.buttons-container`, anchor inside the mount |
| `toolbarButtonClass` tokens absent from the native button | 0 of 4 |

Re-probed a second time after review changed the walk, on the same 17-exchange conversation. Same
completeness result (10 one-shot → 17 walked, 34 messages, 0 unreadable, 0 label leaks), and two
numbers that turned review arguments into measurements:

- **A batch stalls for up to 4 rounds** (`maxStallRoundsSeen: 4` — 2 s at the 500 ms step). The walk
  spent 27 rounds of which only **21 covered distance**. The first revision charged every round to a
  distance-derived cap with a fixed ~13 rounds of slack, 6 of which the settle dwell always consumes;
  at 4 stall rounds per batch, a conversation needing nine batches would exhaust that and report
  "timed out" on a page where nothing was wrong. Travel and stalling are now separate budgets
  (`travelSteps 21` against `travelCapAtEnd 35`), and only movement is charged.
- **Restoring the pre-walk `scrollTop` would have moved the reader 5046 px** (`beforeTop 4111`,
  restored `9157`) — because paging grew the list from 5019 to 10065 ABOVE them. The walk restores
  distance from the bottom instead, which is invariant under prepending.

**Still unverified, and deliberately not guessed at** (tracked in `backlog.md`):

- **What a landing batch does to `scrollTop`.** A browser preserving visual position shifts the
  viewport down by the prepended height; scroll anchoring turned off, or a virtualizer managing its
  own spacer, would leave `scrollTop` at 0. The live walks only ever observed batches landing while
  the walk was still climbing, so neither outcome was isolated. The walk is written to survive both
  — that is what the settle condition's "is the list still changing?" term is for, and the test
  fake models both shapes explicitly (`batchLandingShiftsViewport`).
- ~~**Responses that render no `.markdown` at all.**~~ **Resolved 2026-07-29 — see the entry above.**
  The premise was wrong: a generated image and a Canvas/immersive response BOTH render a
  `.markdown`. Canvas fills it and exports fine; a generated image leaves it EMPTY, which reaches
  `unreadableExchangeError` — the retry advice that can never clear — rather than the "please report
  this" message this bullet assumed. Whether any shape renders no container at all is still open.
- ~~**Prompts carrying files or images.**~~ **Resolved 2026-07-29 — see the entry above.** The tiles
  sit inside `user-query` but outside `.query-text`, as
  `user-query-file-carousel > user-query-file-preview`. The old `user-query img` count of 0 was an
  artifact of no measured conversation having had an attachment. A name is available for a non-image
  file only, by joining `filename-label` with a lowercased `extension-label`; an image exposes none,
  so `[Image]` remains the honest limit (AGENTS.md #5).
- **The Gems and project routes**, and the **sidebar bulk track**. The sidebar was observed only in
  passing (33 `[data-test-id="conversation"]` anchors inside its own `infinite-scroller`); its
  paging shape was never measured.
- Measurements come from **one account and one conversation shape** (prose and code, no attachments,
  no Gems). The page size of 10 was stable at 11/16/17 exchanges — 31 as of the session below — but
  is not established at, say, 200, and it is the one number whose drift can quietly weaken a guard
  rather than break it, so it is listed in "Re-measure these numbers" at the top of this doc. A
  **smaller** page size than 10 is the dangerous direction: it makes `readUnwalkable`'s threshold
  under-trigger and lets a partial export through unnoticed.

### 2026-07-25 (second session) — the shipped extension's own walk, and the rendered toolbar

The re-probe above copied the shipped selectors and walk; this is the **built extension** (1.7.0,
reloaded from a fresh `npm run build` before measuring) doing it itself. Two conversations: the
17-exchange one measured previously, and a **31-exchange** one created for this test.

| Measurement | 17-exchange | 31-exchange |
|---|---|---|
| Exchanges rendered at fresh load | (not cold — see below) | **10** |
| Exported JSON `messages` | 34 | **62** |
| Roles | 17 / 17 | 31 / 31 |
| Messages with empty content | 0 | 0 |
| Exchanges rendered after the export | 17 | **31** |
| `scrollHeight` before → after | — | 3049 → 8152 |
| Wall clock | not timed | 13.1 s |
| `aria-setsize` document-wide | 0 | 0 |
| Downloads produced | 4 real files — json 16,710 B · md 15,049 B (36 headings) · pdf 37,805 B (`%PDF-` header present) · html 16,810 B (`<html>` present) | json only, 5,563 B |

- **The page size held at 10 on a 31-exchange conversation.** That extends the measurement behind
  `INITIAL_PAGE_SIZE` from 11/16/17 exchanges to 31 — still the newest 10 regardless of length.
- **62 messages against 31 exchanges**, so the walk paged in the 21 exchanges the cold load
  withheld. A one-shot read would have exported **20 of 62 messages — 68% missing, silently.**
- **The bottom-distance restore is confirmed on a real paging list.** Distance from the bottom was
  **72 px before the export and 72 px after** (`scrollTop` 2187 → 7290 while `scrollHeight` grew
  3049 → 8152). Restoring the raw `scrollTop` instead would have dropped the reader 5103 px earlier
  in the conversation. That hazard was previously argued from one observation of a walk in
  progress; it is now measured end to end.
- **The 17-exchange run counts only as a download result.** Its list was already fully loaded when
  the export ran: Gemini kept the walked state across a same-URL `page.goto` within the session, so
  its `renderedAtStart` was 17, not 10, and that run says nothing about paging. **Open a new tab**
  when a genuinely cold load is needed — a re-`goto` is not enough.
- `/app` (the new-chat route) mounted no buttons, which is `isConversationPage()`'s exclusion of it
  working rather than a failure.

Rendered toolbar, same session:

| Measurement | Result |
|---|---|
| Container | direct child of `div.right-section`, preceding `tts-control-v2` |
| `data-prompt-vault-placement` | `native` (not the overlay fallback) |
| Buttons / distinct `aria-label`s / glyph `svg`s | 4 / 4 / 4 |
| Button class | `mdc-icon-button mat-mdc-icon-button mat-mdc-button-base mat-unthemed` — the four `TOOLBAR_BUTTON_CLASS` tokens, nothing else |
| Computed color — light | `rgb(68,71,70)` on body background `rgb(253,252,252)` |
| Computed color — dark | `rgb(196,199,197)` on body background `rgb(15,15,15)` |
| Container rect | 160×40, `visibility: visible` |

Dark was reached with `page.emulateMedia({ colorScheme: 'dark' })`, which swapped
`body.light-theme` for `dark-theme`; the buttons' color inverted with it, so they follow Gemini's
theme tokens rather than carrying a fixed color. Unlike Claude there is **no equality check against
a neighbouring native control** available here: `tts-control-v2`'s button is a *filled* control
(background `rgb(157,210,255)` light, `rgb(31,59,155)` dark), so its computed color is not
comparable with a plain icon button's. The evidence is the inversion, not a match.

Scope limit: two conversations on one account, both prose/code or one-word answers, no attachments
and no Gems.

### 2026-07-29 — a generated image renders an EMPTY `.markdown`, not a missing one

Measured on a purpose-built conversation with three exchanges, replaying `readExchange`'s branches
verbatim per exchange:

| Exchange | `.markdown` | prose length | adapter verdict |
|----------|-------------|--------------|-----------------|
| prose reply | present | 2 | exports ok |
| **generated image** | **present** | **0** | **throws `unreadableExchangeError`** |
| Canvas / immersive | present | 221 | exports ok |

**The `[VERIFY]` item's premise is disproved.** It assumed these shapes "render no `.markdown`
container at all" and would surface through `unreadableResponseError`. Both named candidates render
one. The real failure is a *present-but-empty* container, which falls to `readExchange`'s
`if (!content) throw unreadableExchangeError()` — so the user is told the conversation *"may still
be loading — wait for it to finish, then try again"*, which is exactly the never-clearing retry loop
that `unreadableResponseError`'s doc comment exists to avoid. Wrong message, and the whole
conversation is still blocked.

The generated image lives in `model-response` beside the empty prose container, as
`generated-image > single-image > img[alt=", AI로 생성"]` (alt is localized and carries no file
name), alongside `image-loading-overlay` and `download-generated-image-button`.

**Canvas is not a failure.** The immersive response keeps its prose summary in `.markdown` and puts
the document behind an `immersive-entry-chip`; the panel's own content is not exported, which is an
omission, not a blocked export. So only the generated-image shape needs the escape marker the item
asked for.

### 2026-07-29 — how a prompt carries a file or an image

Same conversation, prompt = text + a 600×400 PNG + a `.txt`. The attachments sit inside `user-query`
but **outside** `.query-text` (`carouselInsideQueryText` 0, and `.query-text` holds no `<img>`), so
the existing `p.query-text-line` read is not polluted by them:

```
user-query > user-query-file-carousel > user-query-file-preview   (one per file)
```

| | image preview | non-image file |
|---|---|---|
| test id | `uploaded-img` | `uploaded-file` |
| markup | `<img alt="업로드된 이미지 미리보기">` | `filename-label` + `extension-label` |
| name available | **none** | `pv-probe-note` + `TXT` |

`user-query img` came back **1** here. The earlier "0 across every measured conversation" reading
was an artifact of no measured conversation having had an attachment — absence of the case, not
evidence of absence.

Two asymmetries decide what a marker can honestly say. For an **image**, Gemini exposes no file name
anywhere in the tile, and the `alt` is a *localized generic string* — so unlike Claude, where `alt`
IS the name, it must not be read as one; an image attachment can only ever get a generic `[Image]`.
For a **non-image file**, a `[File: pv-probe-note.txt]` marker is reachable, but only by joining
`filename-label` (basename, no extension) with a lowercased `extension-label` (rendered uppercase) —
a derivation, not a verbatim attribute read.

Scope limit: one purpose-built conversation on one account; video, music and Deep Research responses
were not exercised.

### 2026-08-10 — the sidebar pages at 20, append-only, with 1:1 anchor identity

Unblocks the roadmap item "Gemini adapter: bulk/sidebar export", whose blocker was that the sidebar
"was seen in passing … but its paging shape, scroll port, and whether it loads from the server were
never measured". All three are measured now. **This entry unblocks that work; it does not implement
it.** Same session and method as the two Claude entries above; the account held **93 Gemini
conversations**, UI language `ko-KR`.

**The scroll port must be resolved by containment, like Claude's aside.** The document holds two
`infinite-scroller` elements: the message list carries `data-test-id="chat-history-container"` (the
one `selectors.scrollContainer` already pins), and **the sidebar's carries no `data-test-id` at
all**. It is identifiable only as the scroller containing `[data-test-id="conversation"]` nodes.

**Paging shape**, 25 rounds at 1500 ms with the sidebar expanded, scrolling its port to the bottom
each round (only rounds where the count or height moved are shown; all 26 samples were retained and
the aggregates below were reconciled against them):

| Round | rendered | cumulative | scrollHeight |
|---|---|---|---|
| 0 | 31 | 31 | 1248 |
| 1 | 51 | 51 | 1888 |
| 2 | 71 | 71 | 2528 |
| 3 | 91 | 91 | 3168 |
| 4 | 93 | 93 | 3232 |
| 5–25 | 93 | 93 | 3232 |

- **The page size is 20** — three full pages after the initial 31, then a terminal short page of 2.
  The arithmetic closes exactly: 31 + 20 × 3 + 2 = **93**. The geometry says the same thing
  independently: each full page added **640 px = 20 × 32 px**, and the terminal page added
  **64 px = 2 × 32 px**. Treat the 32 px row height as incidental; it is the ratio holding across
  both readings that is the evidence. **The claim is about the deltas only** — the absolute
  heights do not divide out (31 items at 1248 px is 40.3 px each), because the port also carries a
  fixed ~256 px of non-row chrome. Do not derive a row count from an absolute `scrollHeight`.
- **Append-only, no recycling.** Rendered equalled cumulative at every round and finished at 93 = 93,
  so nothing was trimmed off the top. This is the ChatGPT `#history` model, and the **opposite** of
  Gemini's own message list, which pages older turns in on scroll-*up*. Do not carry either
  behaviour across from the other.
- **Every page landed inside a single 1500 ms round** — rounds 1, 2, 3 and 4 each grew, so no page
  needed a second round. That is a bound at this scale and this cadence, not a latency
  distribution; four samples say nothing about the tail, and the shipped dwell should not be sized
  from them.
- The walk settled and **stayed settled for 21 further rounds**, which is the terminal short page
  being confirmed rather than a stall being mistaken for an end.

**Identity is clean and 1:1**, which is what a bulk track needs and what the item never had:

| Measurement | Result |
|---|---|
| `[data-test-id="conversation"]` items | 93 |
| items containing an `a[href^="/app/"]` | 93 |
| distinct ids across those anchors | **93** |
| ids matching `^[0-9a-f]{16}$` | 93 |
| max anchors per item | 1 |
| `a[href^="/app/"]` **outside** a conversation item | **0** |

So a sidebar row is a `gem-nav-list-item[data-test-id="conversation"]` wrapping exactly one anchor
whose href is `/app/<16-hex>` — the same id shape `CONVERSATION_PATH` in
`src/adapters/gemini/matches.ts` already matches. One caveat for whoever implements this: with the
sidebar **collapsed**, a `/app` page still renders 31 conversation items but the earlier probe found
**0** `a[href^="/app/"]` in the document, so the anchors are not reachable until the sidebar is
opened. The open/collapsed distinction is load-bearing and is not something the item anticipated.

Scope limit: one account, 93 conversations, `ko-KR`, one window size. The 20-item page size is
established at this scale, and the terminal short page is the only direct evidence that the walk
terminates at all.

### 2026-08-10 — a Gem is not a project home; Gemini's project analogue is Notebooks

Settles half of the roadmap item "Gemini adapter: Gems / Projects track (`matchesProject` + the
project bulk members)", whose blocker was that "Gemini's Gems and project routes and their list
markup are unmeasured". **The Gems half is resolved as not-applicable.** Same session and account.

- Gems are listed at **`/gems/view`** under `[data-test-id="your-gems-list"]`; the account held one,
  at **`/gem/<12-hex>`**.
- **`/gem/<id>` renders no member list.** Measured on the Gem's own page after a 2.5 s settle:
  `div.conversation-container` **0**, `a[href^="/app/"]` in the content area **0**, with a
  `chat-history-container` present but empty plus a composer and
  `[data-test-id="empty-disclaimer"]`. It is a Gem-scoped **new chat** screen, not a home listing
  that Gem's conversations. There is therefore nothing for `matchesProject` to match and no member
  list to enumerate — the Gems half of the item is not blocked work, it is work that does not exist.
- **Gemini's actual project analogue is Notebooks**, which the item did not name:
  `[data-test-id="notebooks-expandable-section"]` in the sidebar, a `/notebooks/create` entry, and a
  `project-sidenav-list` custom element. **The account has zero notebooks**, so the section rendered
  only its create button and no list markup could be measured. That half stays blocked — on a
  narrower and more accurate blocker than the one it carried.

Conversations belonging to a Gem are not separated in the sidebar in any way this session measured;
whether they are distinguishable there at all is `[unknown — not measured 2026-08-10]`.

### 2026-08-20 — the sidebar selectors as shipped, and what the collapsed sidebar is (and is not) evidence for

Records what the bulk/sidebar implementation took from the 2026-08-10 session, so a later reader
can tell shipped selectors from measured ones. **No new live session was run for this entry** — it
adds no measurement, and every selector below traces to 2026-08-10 above.

Shipped in `src/adapters/gemini/selectors.ts`:

| Key | Selector | Evidence |
|---|---|---|
| `sidebarScroller` | `infinite-scroller` | Two exist; the sidebar's carries no `data-test-id`, so it is resolved by EXCLUDING `scrollContainer` and preferring the one containing rows |
| `sidebarConversationRow` | `gem-nav-list-item[data-test-id="conversation"]` | 93 rows, 1 anchor each |
| `sidebarConversationLink` | `a[href^="/app/"]` | 93 anchors, 93 distinct 16-hex ids, 0 outside a row |

Nothing localized and no Angular scoping class (`_ngcontent-*`, `ng-star-inserted`) is matched, per
the file's own rule — the measuring account was `ko-KR`, so the row labels are read as titles only.

**The collapsed sidebar is resolved by a discriminator, not by measuring the toggle.** The
2026-08-10 caveat (collapsed, a `/app` page renders 31 rows and **0** anchors) is acted on as
`rows > 0 && anchors === 0` → a visible `ExtractionError` asking the user to open the sidebar.
That inequality is exactly the measured shape and nothing more. Auto-expanding was rejected: the
sidebar's toggle button was **never measured**, and selecting one would be an invented selector
(AGENTS.md #5). So `[unknown — the sidebar toggle control was not measured 2026-08-10]` stands, and
re-measuring it is the prerequisite for ever expanding the sidebar automatically.

**The page-size oracle does NOT seed from the initial render**, unlike ChatGPT's. There the first
render measured exactly one page; here it is 31 against a page size of 20, so the size is derived
only from a settled batch the walk watched arrive. This asymmetry between the two providers is the
kind that survives only if it is written down.

**Current navigation behavior (2026-12-27, synthetic tests only).** The original
guard described below has since changed. Sidebar and Notebook navigation wait for
a changed, stable exchange fingerprint on the target route. Replacing nodes alone
does not qualify. When all ordered IDs match, at least one prompt must change,
since a remounted outgoing answer can finish streaming during navigation. An
unchanged view can time out even for a distinct chat. See
`test/adapters/gemini/navigation.test.ts` for the cases exercised locally.

**Historical behavior (2026-08-20).** **The SPA route flips before the exchange DOM swaps**, so a route match plus rendered exchanges is
NOT evidence that the target opened. `openConversation` therefore accepts an unchanged message
signature only once the rendered `div.conversation-container` nodes are different OBJECTS from the
ones captured before the click — a browser guarantee about node replacement, which is why it needs
no Gemini fact that has not been measured.

Read the provenance precisely, because two of these three claims are not live measurements:

- The route-before-DOM ordering is standard Angular router behaviour, **reproduced against the
  adapter in a harness, not measured on the live page.** No session has timed the gap between
  Gemini's URL update and its exchange swap, and none needs to: the fix reads whether a render
  happened, not how long one takes.
- **A minimum time dwell was shipped first and is what failed.** It moved the acceptance point
  from ~450 ms to ~1520 ms without changing what was accepted — the outgoing conversation was
  still resolved at 1521 ms, and an honest conversation whose swap landed at 2500 ms was resolved
  at 1520 ms with the previous chat's content. Elapsed time cannot separate "swapped to an
  identical-looking chat" from "has not swapped yet"; it only encodes an unmeasured prior about
  swap latency. Do not reintroduce a dwell here, at any length.
- Comparing the exchanges' id VALUES across the swap was rejected: whether Gemini's
  `conversation-container` ids are stable per conversation or regenerated per render is
  `[unknown — not measured 2026-08-10]`.

**This guard scopes to the unchanged-signature branch only.** When the signature *does* change,
`openConversation` resolves at once, with no settle counter and no node check — so it can still
hand the caller a mid-render list: an old exchange still mounted with a new container appended
beside it, or a target streaming its turns in one at a time. Both were reproduced against the
adapter in a harness (`backlog.md` → *QA pass on the Gemini bulk/sidebar track*); neither has been
observed on the live page, so whether Gemini produces those sequences is `[unknown — not
measured]`. `collectPagedExchanges` re-reads the DOM hundreds of ms later, which masks a
fast-completing swap, and `assertNotStreaming` covers the `aria-busy` case — but a reader should
not take the paragraph above as saying `openConversation` never returns mid-render. It says the
unchanged-signature branch does not.

Known residual, and it is a false negative rather than a benign one: **if Angular ever reuses the
exchange nodes in place** — rewriting their contents instead of replacing them — a conversation
that genuinely opened, and whose rendered shape happens to match the outgoing one, is never
accepted and the open times out. That conversation is skipped from the batch with a visible error.
Whether Gemini re-renders by replacement or by mutation is `[unknown — not measured]`, and it is
the first thing to measure if Gemini bulk runs start reporting skips. The direction is deliberate:
the alternative failure is the wrong conversation's content saved under the right conversation's
name with no error at all.

Residual, unchanged from 2026-08-10 and untouched by shipping: one account, 93 conversations, one
window size, one locale. Nothing here was exercised against a live logged-in Gemini session with
the built extension loaded — a load-unpacked smoke test of the bulk panel on Gemini is still owed.

## Capturing a fixture

- Fixtures are whole-page HTML (`document.documentElement.outerHTML`) in
  `test/fixtures/chatgpt/`. `test/adapters/chatgpt/extract.test.ts` loads one into happy-dom and
  passes that document to the adapter — passing a non-global document is what makes the adapter
  skip auto-scroll.
- Fixtures are committed to a public repo. Capture only from a conversation you are willing to
  publish, and check the HTML for account identifiers (email, display name, avatar URLs) before
  committing.
- What the 2026-09-29 capture had to strip, beyond `script`/`style`/`link`/`meta`: the whole
  left panel (`aside`, `nav` — every other conversation's title); every attribute on `<html>`
  and `<body>` (`data-theme-account-id`, `data-theme-user-id`); `img` sources; the new-chat
  page's suggestion rows (generated from the account's own work — a real project name leaked
  into the first capture); and **this extension's own UI** (`#prompt-vault-download-buttons`,
  `#prompt-vault-coach-mark`, `#prompt-vault-bulk-panel`) — the MCP browser has it loaded. After
  stripping, list every text node and `aria-label` outside `[data-turn-key]` and read them.
- `browser_evaluate` with `filename` saves the return value JSON-encoded; decode before writing
  the fixture. `browser_run_code_unsafe` cannot write files (no `import`).
