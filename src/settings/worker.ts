import { FORMAT_KEYS, saveSetting, type ToolbarSetting } from './store';

function isSetting(key: unknown): key is ToolbarSetting {
  return key === 'bulk' || key === 'share' || FORMAT_KEYS.some((format) => format === key);
}

// Both the popup and embedded options UI use this page. Only accept one boolean
// preference at a time and finish the write even if the sender disappears.
chrome.runtime.onMessage.addListener((message: unknown, sender, respond) => {
  if (sender.url !== chrome.runtime.getURL('src/options/index.html')) return;
  if (!message || typeof message !== 'object' || !('key' in message) || !('value' in message)) return;
  const { key, value } = message;
  if (!isSetting(key) || typeof value !== 'boolean') return;

  void saveSetting(key, value).then(respond, () => respond(null));
  return true;
});
