# Migrating from 5.3 to 6.0

6.0 is a rewrite. Most of it is invisible, but three things are not: the browser
version floor, the storage migration, and the fact that **some defaults changed for
new installs only**.

## 1. Before upgrading

**Chrome 120+ / Firefox 121+.** Firefox before 121 never starts an MV3 background
page, so 6.0 cannot work there at all — the extension would install and then do
nothing. Both manifests now declare the floor, so the browser refuses the install
instead.

**`file://` needs a permission that is off by default.** Firefox 153 split local
file access out of the site permissions; Chrome has always had it separate:

- Firefox: `about:addons` → Markdown Viewer → Permissions → **Access local files on your computer**
- Chrome: `chrome://extensions` → Details → **Allow access to file URLs**

Firefox 153 split this out of the site permissions and it starts **off for every
extension, including ones that were already installed** — so an upgrade from 5.3 can
land in a state where local files silently stop working until the user enables it
once. Chrome has had it separate all along and keeps the setting across updates.

Symptom when missing: the extension appears to do nothing on local files, and the
background logs `no local file access permission`.

## 2. What is migrated automatically

| Stored state | What happens |
|---|---|
| `compiler` is `commonmark`, `remarkable` or `showdown` | switched to `markdown-it`; the old per-compiler keys are left in place and nothing reads them |
| `match` is exactly the old built-in default | replaced by the case-insensitive one (`(?i)`), so `.MD` is detected again. **A regular expression you wrote yourself is never touched** |
| A leftover `csp` key | removed |
| An origin from before v3.5 whose regex was stored as a string | no longer crashes the background |
| Missing keys | filled from the defaults, one key at a time; **existing values are never overwritten** |

The migration is idempotent and runs on every storage change. It used to re-add a
dead `csp` key each time, and it used to throw on very old configurations.

## 3. What is **not** migrated

**Compiler defaults.** `cjk`, `tasklists` and `attrs` are on for **new installs**
and after pressing **Defaults**, but an existing profile keeps whatever it has.

This is deliberate. All three used to default to `false`, and a stored `false` is
indistinguishable from a user who explicitly turned the option off — `attrs` in
particular is the one a careful user would turn off. A value-comparison migration
would silently re-enable it for exactly those users.

Consequence: two people on 6.0 can behave differently. When a report says "it does
not work", ask whether it is a fresh install first.

Note that **Defaults** resets more than the compiler options: it restores the theme,
the content width, the content switches and the compiler, and keeps only the
origins. It is not a way to pick up new defaults cheaply.

## 4. Removed

- The compilers `commonmark`, `remarkable` and `showdown` — broken for years, and
  `marked` was broken since 2023 as well (it is fixed now).
- The `webRequest` optional permission. Autoreload is plain polling and no longer
  asks for a permission at runtime.
- The one-off "wakeup" reload path.

## 5. Rolling back to 5.3

Storage only ever gains keys, and 5.3 ignores keys it does not know, so a downgrade
is safe **except for one thing**:

The migrated `match` value starts with the `(?i)` prefix. 6.0 strips that prefix and
compiles with the `i` flag; 5.3 passes the raw string to `new RegExp()`, where
`(?i)` is a **syntax error** — every origin would stop matching and markdown
detection would break. If you downgrade, re-enter the path matching regular
expression by hand (or clear the `match` key) before relying on it.

## 6. If something looks wrong

- `docs/automation.md` — the two browser harnesses and how to run them
- `docs/manual-testing.md` — what still needs a human
- Every failure path in the extension logs something: open the **Browser Console**
  (Firefox) or the service worker console (Chrome) and look for lines starting with
  `[markdown-viewer]`.
