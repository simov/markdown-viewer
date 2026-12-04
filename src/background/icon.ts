/**
 * The toolbar icon.
 *
 * The icon name lives in `state.settings.icon` (default / light / dark).
 *
 * **Storage must be ready before reading it.** The old implementation read
 * `state.settings.icon` directly, and `state` is empty until
 * `chrome.storage.sync.get()` resolves — that threw
 * `Cannot read properties of undefined (reading 'icon')` (one of the stacks in
 * upstream #288). Hence `await ready`.
 */
import {chromeApi} from '../types/chrome'

/** Toolbar icon sizes. */
const SIZES = [16, 19, 38, 48, 128]

export function createIcon(options: {
  getState: () => Record<string, any>
  /** Signals that storage is ready. */
  ready: Promise<void>
}): () => Promise<void> {
  return async () => {
    await options.ready

    const state = options.getState()
    const icon = state.settings?.icon ?? 'default'
    const path = SIZES.reduce<Record<string, string>>((all, size) => {
      all[size] = `/icons/${icon}/${size}x${size}.png`
      return all
    }, {})

    try {
      await new Promise<void>((resolve) => {
        chromeApi().action.setIcon({path}, () => {
          // Read lastError, otherwise Chrome logs "Unchecked runtime.lastError".
          void chromeApi().runtime.lastError
          resolve()
        })
      })
    } catch (err) {
      console.warn('[markdown-viewer] failed to set the toolbar icon', err)
    }
  }
}
