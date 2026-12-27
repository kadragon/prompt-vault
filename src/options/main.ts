// Options page entry: load the persisted settings and render the form, wiring each change
// back to chrome.storage.sync. All DOM/logic lives in view.ts (injected `doc` + `save`) so
// this file is just the storage/document wiring. The content script picks up saves live via
// chrome.storage.onChanged (src/content/index.ts), so there is no explicit "apply".

import { DEFAULT_SETTINGS, loadSettings, type ToolbarSettings } from '../settings/store';
import { renderOptions } from './view';

async function main(): Promise<void> {
  const app = document.getElementById('app');
  if (!app) return;
  // A storage read failure must not leave a blank options page: fall back to the defaults
  // so the form still renders and the user can (re)configure.
  let settings = DEFAULT_SETTINGS;
  try {
    settings = await loadSettings();
  } catch {
    settings = DEFAULT_SETTINGS;
  }
  renderOptions(document, app, settings, async (next, key) => {
    // Dispatch before yielding: the popup can close immediately after the click.
    const value = key === 'bulk' || key === 'share' ? next[key] : next.formats[key];
    const stored: ToolbarSettings | null = await chrome.runtime.sendMessage({ key, value });
    if (!stored) throw new Error('Settings write failed');
    return stored;
  });
}

void main();
