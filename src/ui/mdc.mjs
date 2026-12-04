/**
 * The MDC component bundle — the three components the options page and the popup use.
 *
 * ## Why the global is assigned by hand
 *
 * The old pipeline used rollup's `output: {format: 'iife', name: 'mdc'}`: rollup attaches
 * the module's exports to a global `mdc` (`var mdc = (function(){…})()`).
 *
 * `bun build --format iife` **exports nothing** — the exports are dropped and the output is
 * just `(()=>{…})()`, so the global `mdc` is never set. It is therefore assigned
 * explicitly here, and the build-time assertion catches it on the spot when that fails
 * (the artifact would be dead).
 *
 * `options/` and `popup/` use `mdc.ripple.MDCRipple`, `mdc.tabs.MDCTabBar` and
 * `mdc.textfield.MDCTextField`.
 *
 * ## Why tabs is imported from @material/tab-bar
 *
 * `@material/tabs` **has no 14.x** — it is frozen at 2.x and drags in the 0.x era
 * `@material/dom` / `@material/typography`, which conflict with what v14 needs. The v14 tab
 * bar lives in `@material/tab-bar` with the **same class name** (`MDCTabBar`), so the key
 * under the global stays `tabs`: every `mdc.tabs.MDCTabBar` call site in the old UI keeps
 * working unchanged.
 */
import {MDCRipple} from '@material/ripple'
import {MDCTabBar} from '@material/tab-bar'
import {MDCTextField} from '@material/textfield'

globalThis.mdc = {
  ripple: {MDCRipple},
  tabs: {MDCTabBar},
  textfield: {MDCTextField},
}
