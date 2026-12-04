/**
 * The localisation entry point for UI text (shared by `popup/` and `options/`).
 *
 * ## Why the language can only "follow the browser"
 *
 * `chrome.i18n.getMessage` looks up the message for the **browser's UI language**
 * (`_locales/<lang>/messages.json`), and an extension **cannot** switch it at runtime. So
 * there is no language picker here: for a Chinese UI use a Chinese browser (or set
 * `intl.locale.requested` to `zh-CN`).
 *
 * Adding a manual switch would mean dropping `chrome.i18n` — fetching
 * `/_locales/xx/messages.json` and layering a lookup table on top, which is a different
 * design.
 *
 * ## Why a missing message returns the key itself
 *
 * `getMessage` returns an **empty string** for an unknown key, which renders as blank space —
 * you cannot tell "untranslated" from "the rendering broke". Returning the key at least makes
 * the missing entry identifiable at a glance.
 *
 * ## Why this file lives under popup/
 *
 * `options/index.html` already loads `/popup/index.js` (both pages share the same `Popup()`),
 * so putting the shared `t()` under `popup/` introduces no new directory convention.
 */
var t = (key, substitutions) => {
  try {
    return chrome.i18n.getMessage(key, substitutions) || key
  } catch (err) {
    // `getMessage` throws on illegal characters in the key — that must not take the whole UI
    // down.
    console.warn('[markdown-viewer] failed to look up message: ' + key, err)
    return key
  }
}
