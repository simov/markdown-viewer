/**
 * The theme list: theme name → CSS file name + light/dark mode. Pure data.
 *
 * Taken from the `state._themes` map in the old `content/index.js` (verbatim), minus the
 * two themes that were commented out there (air / splendor).
 *
 * `custom` is **not** in the list — it is not a CSS file (the code tests
 * `state.theme === 'custom'` separately), and the build asserts that every entry
 * corresponds to a real file.
 *
 * The five themes cleanrmd v0.2.0 added (basic / bolt / mvp / neat / classlesscss) are
 * included: 35 entries in total.
 *
 * Their light/dark mode was decided by reading each stylesheet:
 * - `mvp` → light: its dark block hangs off `:root[color-mode="user"]`, and the extension
 *   **never** sets a `color-mode` attribute (zero hits across the repository), so that
 *   block can never apply.
 * - `classlesscss` → light: the file has no `prefers-color-scheme` at all, only
 *   `:root, html[data-theme='light']` — there simply is no dark variant.
 * - `neat` / `basic` / `bolt` → auto: each has a working
 *   `@media (prefers-color-scheme: dark){:root{...}}` dark variant.
 *
 * `auto` means "the theme ships a usable dark variant, let the browser decide": the
 * `_color-dark` class the extension puts on the body only affects scrollbars / ToC /
 * anchor icons, it does **not** change the page background — the dark colours have to come
 * from the theme CSS itself. Getting this wrong degrades silently into "dark scrollbars
 * on a light theme".
 */

export type ThemeSpec = {
  file: string
  color: 'light' | 'dark' | 'auto'
}

/**
 * Freeze one entry. The theme list is shared read-only data — an accidental write must
 * fail loudly instead of quietly changing what every consumer sees (same treatment as
 * `emoji.ts`).
 */
const theme = (spec: ThemeSpec): ThemeSpec => Object.freeze(spec)

export const themeSpecs: Record<string, ThemeSpec> = Object.freeze({
  github: theme({file: 'github.css', color: 'light'}),
  'github-dark': theme({file: 'github-dark.css', color: 'dark'}),
  almond: theme({file: 'almond.css', color: 'light'}),
  awsm: theme({file: 'awsm.css', color: 'light'}),
  axist: theme({file: 'axist.css', color: 'light'}),
  bamboo: theme({file: 'bamboo.css', color: 'auto'}),
  basic: theme({file: 'basic.css', color: 'auto'}),
  bolt: theme({file: 'bolt.css', color: 'auto'}),
  bullframe: theme({file: 'bullframe.css', color: 'light'}),
  classlesscss: theme({file: 'classlesscss.css', color: 'light'}),
  holiday: theme({file: 'holiday.css', color: 'auto'}),
  kacit: theme({file: 'kacit.css', color: 'light'}),
  latex: theme({file: 'latex.css', color: 'light'}),
  marx: theme({file: 'marx.css', color: 'light'}),
  mini: theme({file: 'mini.css', color: 'light'}),
  modest: theme({file: 'modest.css', color: 'light'}),
  mvp: theme({file: 'mvp.css', color: 'light'}),
  neat: theme({file: 'neat.css', color: 'auto'}),
  new: theme({file: 'new.css', color: 'auto'}),
  'no-class': theme({file: 'no-class.css', color: 'auto'}),
  pico: theme({file: 'pico.css', color: 'auto'}),
  retro: theme({file: 'retro.css', color: 'dark'}),
  sakura: theme({file: 'sakura.css', color: 'light'}),
  'sakura-vader': theme({file: 'sakura-vader.css', color: 'dark'}),
  semantic: theme({file: 'semantic.css', color: 'light'}),
  simple: theme({file: 'simple.css', color: 'auto'}),
  'style-sans': theme({file: 'style-sans.css', color: 'light'}),
  'style-serif': theme({file: 'style-serif.css', color: 'light'}),
  stylize: theme({file: 'stylize.css', color: 'light'}),
  superstylin: theme({file: 'superstylin.css', color: 'auto'}),
  tacit: theme({file: 'tacit.css', color: 'light'}),
  vanilla: theme({file: 'vanilla.css', color: 'auto'}),
  water: theme({file: 'water.css', color: 'light'}),
  'water-dark': theme({file: 'water-dark.css', color: 'dark'}),
  writ: theme({file: 'writ.css', color: 'light'}),
})

/**
 * The list behind the UI theme dropdown: every key of `themeSpecs` plus `custom`.
 *
 * **`themeSpecs` is the single source of truth.** The popup used to keep its own
 * hand-copied array of theme names, which is why the five themes cleanrmd added
 * (basic / bolt / mvp / neat / classlesscss) were packaged into the extension but
 * **could not be selected at all** — the build-time assertion only compared
 * "artifact ↔ list", nobody compared "UI ↔ list". The UI now gets its list from the
 * background out of this data, so the two cannot drift apart again.
 *
 * `custom` is not a CSS file (the code tests `state.theme === 'custom'` separately), but it
 * **must** appear in the dropdown — it is the entry point for a user-uploaded theme.
 */
export const uiThemeList: readonly string[] = Object.freeze([
  ...Object.keys(themeSpecs),
  'custom',
])
