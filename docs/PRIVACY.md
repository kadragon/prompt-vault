# Privacy Policy — Prompt Vault (AI Chat Backup)

_Last updated: 2027-01-02_

Prompt Vault is a browser extension that backs up your AI chat conversations to local
files (Markdown, PDF, JSON, HTML). This policy explains what the extension does and does
not do with your data.

## What the extension accesses

Prompt Vault processes conversations in your browser. It does not upload conversation
content or exported files to the developer, an analytics service or any other server.

- On supported sites, a content script checks the page and its layout to place the export
  controls. For a single export it reads the open conversation from the page.
- For bulk export it reads conversation titles and links to build a picker. Sources include
  the sidebar, ChatGPT and Claude projects, Gemini notebooks and Claude's history page.
  It opens selected conversations in the current tab. Opening conversations or scrolling
  to load more messages or list entries can cause the site to request data from its servers
  as it would during normal browsing.
- The sharing tool displays possible email addresses and phone numbers and lets you
  preview a masked Markdown copy. Your choices and additional terms stay in memory
  while the dialog is open. Detection can miss sensitive information. Check the file
  before sharing it.

The extension creates Markdown, PDF, JSON or HTML files locally and uses the browser's
download mechanism. PDF fonts load from the installed package via chrome-extension:// URLs.

## Chrome Web Store Limited Use

Prompt Vault's use of information received from Chrome and from pages the user chooses
to export complies with the Chrome Web Store User Data Policy, including the Limited Use
requirements. The extension uses conversation content only to provide its disclosed
single purpose: creating the local export requested by the user. It does not transfer the
content to the developer or any third party, use it for advertising or creditworthiness,
or allow humans to read it.

## What the extension stores

- **Toolbar preferences.** Chrome's `storage.sync` holds only on/off choices for the
  export buttons. Chrome can sync these settings across your devices through your
  Google account if you enable Chrome Sync.
- **Pinning tip.** When the toolbar appears, the extension can show a tip about pinning
  its icon. Dismissing the tip asks Chrome to save a true/false flag in `storage.local`
  on this device. The flag contains no page or conversation information.

## Permissions and limits

- `storage` is the only requested API permission. The settings service worker handles
  toolbar updates. Neither storage area holds conversation content.
- Static content scripts match all HTTPS paths on `chatgpt.com`, `claude.ai` and
  `gemini.google.com` so they can handle navigation within each site. The manifest
  requests no separate `host_permissions`, cookies, tabs or downloads permissions.
  Pages on these hosts can access designated extension resources such as the PDF fonts,
  which can reveal that the extension is installed.
- The extension page policy restricts network connections to the extension itself.
  The extension uses no analytics or advertising identifiers and does not sell your data.

## Data retention and deletion

Remove the extension to clear its local settings and tip flag from this installation.
Chrome manages synced preferences. Uninstalling does not delete downloaded files.
Delete those separately, including any copies in folders you synchronize or back up.

## Changes to this policy

If the extension's data practices ever change, this policy will be updated and the "Last
updated" date above revised before the change ships.

## Contact

Questions about this policy: kadragon@knue.ac.kr
