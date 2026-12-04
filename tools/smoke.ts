/**
 * End-to-end smoke test: install the built extension into **real Chrome** (headless=new), open
 * a real .md URL, and check that it really was rendered into HTML.
 *
 * This does not replace the manual checklist — those items need a human. But before delivery
 * it catches the coarsest problems: the extension does not install, the content script
 * throws on load, no compiler registers, the output is empty — things the manual checklist only catches by eye, usually at item 5.
 *
 * Usage: bun run tools/smoke.ts [chrome]
 *
 * ## Why the CDP `Extensions` domain instead of `--load-extension`
 *
 * Chrome 137+ turns `--load-extension` **off by default** (for security), and
 * `--disable-extensions-except` is not allowed at all in **branded** Chrome.
 * Measured: with either flag the **extension simply did not load**, and **nothing errored** —
 * our service worker was just missing from the targets, which easily looks like "something else broke".
 *
 * CDP has an **`Extensions` domain** (Chrome 13x and later):
 *
 * | Command | Purpose |
 * |---|---|
 * | `Extensions.loadUnpacked({path})` | install an unpacked extension, **returns its id** |
 * | `Extensions.setStorageItems({id, storageArea, values})` | write the extension storage directly |
 *
 * `setStorageItems` means "add an origin to the extension" **does not require** opening the options page
 * (`Target.createTarget` on a `chrome-extension://` URL lands on a chrome-error page, and
 * `Page.navigate` needs a workaround too).
 *
 * Also: **do not look for the extension id in the CDP targets** — Chrome's built-in component extensions
 * (`service_worker.js` plus the `systemPrivate` / `metricsPrivate` internal namespaces)
 * look exactly like ours and get mistaken for it.
 */
import {cp, mkdtemp, rm, writeFile, mkdir} from 'node:fs/promises'
import {existsSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join, resolve} from 'node:path'
import {NEW_DEFAULT_MATCH} from '../src/shared/storage-migrations'
import {chromePath, freePort} from './browsers'

const BROWSER = (process.argv[2] ?? 'chrome') as 'chrome' | 'firefox'
const PORT = 8791
/** A free port per run — see `freePort()` in `tools/browsers.ts`. */
let CDP_PORT = 0

const TEST_MD = `# 标题一

这是一段 **加粗** 与 *斜体* 的正文。

- 列表项 A
- 列表项 B

\`\`\`js
const x = 1
\`\`\`

\`\`\`python
@decorator
def greet(name):
    return True
\`\`\`

- [x] 已完成的任务
- [ ] 未完成的任务

中文硬折行
第二行

## 属性测试 {.lead}
`

/** The mermaid diagram: layout (elk) crashes on Firefox, so this diagram is the regression net. */
const MERMAID_MD = `# 图

\`\`\`mermaid
graph TD;
  A[开始] --> B{判断};
  B -->|是| C[继续];
  B -->|否| D[结束];
\`\`\`
`

/** The formulas R6 verifies: \\mathbb{R} / \\sum / Greek letters. */
const TEST_MATH = `# 公式

行内公式 $\\mathbb{R}$ 与 $\\sum_{i=1}^n x_i$，以及希腊字母 $\\alpha\\beta\\gamma$。

$$
\\int_0^1 x^2 \\, dx = \\frac{1}{3}
$$
`

const exists = existsSync

/** A tiny CDP client — just enough for this script. */
class CDP {
  private id = 0
  private pending = new Map<number, {resolve: (v: any) => void; reject: (e: any) => void}>()
  private logs: string[] = []
  private requests: string[] = []
  constructor(private ws: WebSocket) {
    ws.addEventListener('message', (event) => {
      const msg = JSON.parse(String((event as MessageEvent).data))
      if (msg.id !== undefined) {
        const entry = this.pending.get(msg.id)
        this.pending.delete(msg.id)
        if (!entry) return
        if (msg.error) entry.reject(new Error(JSON.stringify(msg.error)))
        else entry.resolve(msg.result)
        return
      }
      if (msg.method === 'Runtime.consoleAPICalled') {
        const text = (msg.params.args ?? [])
          .map((a: any) => a.value ?? a.description ?? a.type)
          .join(' ')
        this.logs.push(`[console.${msg.params.type}] ${text}`)
      }
      if (msg.method === 'Runtime.exceptionThrown') {
        const d = msg.params.exceptionDetails
        this.logs.push(`[exception] ${d.exception?.description ?? d.text}`)
      }
      if (msg.method === 'Log.entryAdded') {
        this.logs.push(`[log.${msg.params.entry.level}] ${msg.params.entry.text}`)
      }
      if (msg.method === 'Network.requestWillBeSent') {
        this.requests.push(msg.params.request?.url ?? '')
      }
    })
  }

  static async connect(url: string): Promise<CDP> {
    const ws = new WebSocket(url)
    await new Promise<void>((resolvePromise, reject) => {
      ws.addEventListener('open', () => resolvePromise())
      ws.addEventListener('error', () => reject(new Error(`cannot connect to CDP: ${url}`)))
    })
    return new CDP(ws)
  }

  send(method: string, params: Record<string, unknown> = {}, sessionId?: string): Promise<any> {
    const id = ++this.id
    const payload: Record<string, unknown> = {id, method, params}
    if (sessionId) payload.sessionId = sessionId
    return new Promise((resolvePromise, reject) => {
      this.pending.set(id, {resolve: resolvePromise, reject})
      this.ws.send(JSON.stringify(payload))
    })
  }

  takeLogs(): string[] {
    return this.logs.splice(0, this.logs.length)
  }

  takeRequests(): string[] {
    return this.requests.splice(0, this.requests.length)
  }
}

async function waitFor<T>(
  fn: () => Promise<T | null | undefined>,
  timeoutMs: number,
  label: string,
): Promise<T> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    let value: T | null | undefined
    try {
      value = await fn()
    } catch {
      value = null // connection refused = not up yet, retry
    }
    if (value) return value
    if (Date.now() > deadline) throw new Error(`timed out waiting for: ${label}`)
    await Bun.sleep(200)
  }
}

/** Start a static server that serves the .md fixtures. */
function serveMarkdown(): {stop: () => void} {
  const server = Bun.serve({
    port: PORT,
    fetch(req) {
      const path = new URL(req.url).pathname
      if (path === '/test.md') {
        return new Response(TEST_MD, {headers: {'content-type': 'text/markdown; charset=utf-8'}})
      }
      if (path === '/mermaid.md') {
        return new Response(MERMAID_MD, {headers: {'content-type': 'text/markdown; charset=utf-8'}})
      }
      if (path === '/math.md') {
        return new Response(TEST_MATH, {headers: {'content-type': 'text/markdown; charset=utf-8'}})
      }
      return new Response('not found', {status: 404})
    },
  })
  return {stop: () => server.stop(true)}
}

type Check = [string, boolean]

async function main(): Promise<void> {
  // A free port per run: a Chrome that did not exit cleanly cannot block this one.
  CDP_PORT = await freePort()

  if (BROWSER !== 'chrome') {
    console.log('⚠️  only the Chrome smoke test is implemented (Firefox uses a different extension debugging protocol).')
    console.log('   use the manual checklist for Firefox.')
    return
  }

  const repoRoot = resolve(import.meta.dir, '..')
  const extDir = join(repoRoot, 'dist', 'chrome')
  const work = await mkdtemp(join(tmpdir(), 'mdv-smoke-'))

  // Copy the artifact and edit the manifest there — **never** touch the one in dist/ that ships.
  const testExt = join(work, 'ext')
  await cp(extDir, testExt, {recursive: true})
  const manifestPath = join(testExt, 'manifest.json')
  const manifest = JSON.parse(await Bun.file(manifestPath).text())
  // On install Chrome **silently** grants the host permissions listed in `host_permissions`;
  // `optional_host_permissions` needs a user click, which automation cannot do.
  manifest.host_permissions = [...(manifest.host_permissions ?? []), 'http://localhost/*']
  await writeFile(manifestPath, JSON.stringify(manifest, null, 2))

  const profile = join(work, 'profile')
  await mkdir(profile, {recursive: true})

  const server = serveMarkdown()
  // Cross-platform: `CHROME_PATH` > platform defaults > PATH. See tools/browsers.ts.
  const chromeExe = chromePath()
  const proc = Bun.spawn(
    [
      chromeExe,
      '--headless=new',
      '--disable-gpu',
      '--no-first-run',
      '--no-default-browser-check',
      `--user-data-dir=${profile}`,
      `--remote-debugging-port=${CDP_PORT}`,
      '--remote-allow-origins=*',
      '--enable-logging=stderr',
      // UI language: `MDV_SMOKE_LANG=zh-CN bun run tools/smoke.ts chrome`
      // verifies that `_locales/zh_CN` is really selected by the browser (the default follows the system).
      // Without it Chrome uses English, so **both languages have to be run once** to count as verified.
      ...(process.env.MDV_SMOKE_LANG ? [`--lang=${process.env.MDV_SMOKE_LANG}`] : []),
      'about:blank',
    ],
    {stdout: 'ignore', stderr: 'pipe'},
  )
  const chromeStderr: string[] = []
  void (async () => {
    const reader = proc.stderr.getReader()
    const decoder = new TextDecoder()
    for (;;) {
      const {done, value} = await reader.read()
      if (done) break
      chromeStderr.push(decoder.decode(value))
    }
  })()

  let failed = false
  try {
    const version = await waitFor(
      async () => {
        const res = await fetch(`http://127.0.0.1:${CDP_PORT}/json/version`)
        return res.ok ? await res.json() : null
      },
      20000,
      'Chrome started',
    ).catch((err) => {
      throw new Error(`${err.message}\n--- Chrome stderr ---\n${chromeStderr.join('').slice(-2000)}`)
    })
    const cdp = await CDP.connect(version.webSocketDebuggerUrl)

    // ---- install the extension (CDP Extensions domain, bypassing the disabled --load-extension) ----
    const loaded = await cdp.send('Extensions.loadUnpacked', {path: testExt})
    const extensionId: string = loaded.id
    console.log(`✓ extension loaded (id ${extensionId})`)

    // ---- add an origin to the extension ----
    //
    // Both routes were tried:
    // 1. `Extensions.setStorageItems` → all three storage areas report
    //    **"No associated browser context."** (the extension is installed, but this CDP
    //    connection has no associated browser context).
    // 2. Open the extension's own options page and call `chrome.storage.sync.set` there —
    //    that is a real extension page with the full storage API.
    //
    // Route 2 it is: navigate there **using the real id returned by `loadUnpacked`**.
    // (Guessing the id from the CDP targets picked a Chrome component extension, so navigation
    // inevitably landed on a chrome-error page — that was the harness's original failure.)
    const storageValues = {
      // Use the **real default match** (with its `(?i)` prefix), do not write another one —
      // this used to say '\\.(?:md)$', which hid "the default match does not even compile in JS"
      // for several rounds of testing.
      origins: {'http://localhost': {header: true, path: true, match: NEW_DEFAULT_MATCH}},
      // These are **the shipped defaults** (`defaultState()` in `src/background/storage.ts`), so
      // the run covers the configuration a fresh install actually gets. `syntax` in particular:
      // the Prism half (especially **non-core languages** being injected into the isolated world
      // by the background) has to be exercised for real — it throws nothing and reports nothing;
      // when broken it just degrades quietly to plain text.
      'content': {autoreload: false, emoji: true, mathjax: true, mermaid: true, syntax: true, toc: true},
      compiler: 'markdown-it',
      theme: 'github',
      raw: false,
    }

    const {targetInfos} = await cdp.send('Target.getTargets')
    const pageTarget = targetInfos.find((t: any) => t.type === 'page')
    if (!pageTarget) throw new Error('no usable tab found')
    const optsAttached = await cdp.send('Target.attachToTarget', {
      targetId: pageTarget.targetId,
      flatten: true,
    })
    const optsSession = optsAttached.sessionId
    await cdp.send('Runtime.enable', {}, optsSession)
    await cdp.send('Page.enable', {}, optsSession)
    await cdp.send(
      'Page.navigate',
      {url: `chrome-extension://${extensionId}/options/index.html`},
      optsSession,
    )
    await Bun.sleep(2500)

    const diag = await cdp.send(
      'Runtime.evaluate',
      {
        expression:
          'JSON.stringify({href: location.href, storage: typeof chrome !== "undefined" && chrome.storage ? "yes" : "no"})',
        returnByValue: true,
      },
      optsSession,
    )
    const diagText: string = diag.result?.value ?? '(no return value)'
    console.log(`  [diagnostics] options page: ${diagText}`)
    if (!diagText.includes('"storage":"yes"')) {
      const interesting = chromeStderr
        .join('')
        .split('\n')
        .filter((l) => /extension|Extension|ERROR|manifest/i.test(l))
        .slice(0, 25)
        .join('\n')
      throw new Error(
        `the options page has no chrome.storage: ${diagText}\n--- Chrome log (extension related) ---\n${interesting}`
      )
    }

    // ---- i18n: is the UI text really localised ----
    //
    // This group guards against three **silent** failures:
    // 1. `t()` is undefined (`i18n.js` not loaded / wrong order) → the page is blank;
    // 2. a message key is wrong → the UI shows the key itself (`t()`'s fallback);
    // 3. navigation branches on `innerText` → once translated nothing is clickable (it uses `data-nav` now).
    const i18nRaw = await cdp.send(
      'Runtime.evaluate',
      {
        expression: `(function(){
          var nav = Array.prototype.map.call(document.querySelectorAll('.nav a'), function(a){ return a.textContent.trim() })
          var before = {
            nav: nav,
            placeholder: (document.querySelector('.m-textfield input[placeholder]') || {}).placeholder || '',
            switches: document.querySelectorAll('.mdc-switch-label').length,
            lang: chrome.i18n.getUILanguage(),
            extName: chrome.i18n.getMessage('ext_name'),
            desc: chrome.i18n.getMessage('ext_desc'),
          }
          var settings = document.querySelector('.nav a[data-nav="settings"]')
          if (settings) settings.click()
          var after = {
            originsHidden: document.querySelector('.m-origins').classList.contains('hidden'),
            settingsHidden: document.querySelector('.m-settings').classList.contains('hidden'),
          }
          var origins = document.querySelector('.nav a[data-nav="origins"]')
          if (origins) origins.click()
          return JSON.stringify({before: before, after: after})
        })()`,
        returnByValue: true,
      },
      optsSession,
    )
    const i18nParsed = JSON.parse(String(i18nRaw.result?.value ?? '{}'))
    const i18nBefore = i18nParsed.before ?? {}
    const i18nAfter = i18nParsed.after ?? {}
    const navTexts: string[] = Array.isArray(i18nBefore.nav) ? i18nBefore.nav : []
    /** The shape of a message key (`nav_origins`). Seeing this in the UI means it was not translated. */
    const looksLikeKey = (text: unknown): boolean =>
      typeof text === 'string' && /^[a-z][a-z0-9]*(?:_[a-z0-9]+)+$/.test(text)
    const i18nChecks: Check[] = [
      ['the UI language can be read', typeof i18nBefore.lang === 'string' && i18nBefore.lang.length > 0],
      [
        'the extension name went through __MSG_ substitution (not __MSG_ext_name__)',
        typeof i18nBefore.extName === 'string' &&
          i18nBefore.extName.length > 0 &&
          !String(i18nBefore.extName).includes('__MSG_'),
      ],
      [
        'the description went through __MSG_ substitution too',
        typeof i18nBefore.desc === 'string' &&
          i18nBefore.desc.length > 0 &&
          !String(i18nBefore.desc).includes('__MSG_'),
      ],
      ['all three navigation labels have content', navTexts.length === 3 && navTexts.every((text) => text.length > 0)],
      [
        'the navigation labels are not message keys (t() really works)',
        navTexts.length === 3 && navTexts.every((text) => !looksLikeKey(text)),
      ],
      [
        'the input placeholder is localised',
        String(i18nBefore.placeholder).length > 0 && !looksLikeKey(i18nBefore.placeholder),
      ],
      ['the switch labels rendered', Number(i18nBefore.switches) > 0],
      [
        'clicking Settings really switches panels (branching on data-nav, not innerText)',
        i18nAfter.originsHidden === true && i18nAfter.settingsHidden === false,
      ],
    ]
    console.log(
      `  [diagnostics] UI language: ${i18nBefore.lang} | navigation: ${navTexts.join(' / ')} | ` +
        `placeholder: ${JSON.stringify(i18nBefore.placeholder)} | switches: ${i18nBefore.switches}`
    )

    const seed = await cdp.send(
      'Runtime.evaluate',
      {
        expression: `new Promise((resolve) => {
          try {
            chrome.storage.sync.set(${JSON.stringify(storageValues)}, () =>
              resolve(chrome.runtime.lastError ? 'ERR:' + chrome.runtime.lastError.message : 'ok'))
          } catch (err) {
            resolve('THREW:' + err.message)
          }
        })`,
        awaitPromise: true,
        returnByValue: true,
      },
      optsSession,
    )
    const seedResult = seed.result?.value
    if (seedResult !== 'ok') {
      throw new Error(`failed to write the origins: ${JSON.stringify(seedResult)}`)
    }
    console.log('✓ origins and settings written')

    // ---- open a real .md ----
    async function openPage(path: string): Promise<{sessionId: string; html: string}> {
      const page = await cdp.send('Target.createTarget', {url: `http://localhost:${PORT}${path}`})
      const attached = await cdp.send('Target.attachToTarget', {targetId: page.targetId, flatten: true})
      const sessionId = attached.sessionId
      await cdp.send('Runtime.enable', {}, sessionId)
      await cdp.send('Page.enable', {}, sessionId)
      await cdp.send('Network.enable', {}, sessionId)
      await Bun.sleep(3500)
      const dom = await cdp.send(
        'Runtime.evaluate',
        {expression: 'document.body.innerHTML', returnByValue: true},
        sessionId,
      )
      return {sessionId, html: dom.result?.value ?? ''}
    }

    const md = await openPage('/test.md')
    const mdChecks: Check[] = [
      ['the body was rendered into HTML (no longer plain text)', md.html.includes('<h1') || md.html.includes('<h2')],
      ['heading 1 is in the DOM', md.html.includes('标题一')],
      ['bold became <strong>', /<strong>[\s\S]*加粗/.test(md.html)],
      ['italics became <em>', /<em>[\s\S]*斜体/.test(md.html)],
      ['the list became <li>', md.html.includes('<li')],
      ['the code block became <pre', md.html.includes('<pre')],
      ['no raw markdown leaked through (no bare ``` fence)', !md.html.includes('```')],
      // ---- defaults (fresh install / Defaults button) ----------------------
      //
      // These three go through the **whole chain**: `compilerSpecs.defaults` → storage → the
      // `boot` reply → the content script building the compiler. The unit tests stop at the
      // compiler and cannot check "did the default really reach the isolated world" — if that part breaks the tests stay green.
      ['the task list rendered as checkboxes (tasklists on by default)', md.html.includes('type="checkbox"')],
      [
        'a hard-wrapped CJK line got no space inserted (cjk on by default)',
        !md.html.includes('中文硬折行\n第二行') && md.html.includes('中文硬折行第二行'),
      ],
      ['the attrs class took effect (attrs on by default)', /class="lead"/.test(md.html)],
      // ---- Prism (syntax highlighting) -------------------------------------
      //
      // The criterion is that **real token classes** appear in the DOM, not "the code block is
      // still there". `boolean` (Python's True/False/None) and `decorator` (@decorator) are
      // token types **only Python has** — js / css / markup have neither. So their presence
      // proves that **a non-core language was injected into the isolated world by the
      // background**, and into the very world our Prism lives in (the real mechanism behind
      // upstream #271). If this path breaks there is no exception, no error — it degrades quietly to plain text.
      ['the python block carries language-python', md.html.includes('class="language-python"')],
      ['a non-core language (python) is highlighted — Python-only boolean token present', md.html.includes('class="token boolean"')],
      ['a non-core language (python) is highlighted — Python-only decorator token present', md.html.includes('class="token decorator')],
    ]

    // ---- R6: how MathJax 4's font variants behave in a **real browser** ----
    //
    // The criteria (not "no dynamic requests"):
    // 1. the formulas were typeset (mjx-container);
    // 2. **no request leaves the extension origin** — not a single cdn.jsdelivr.net (MathJax
    //    fetches the font-variant character data from there by default, and the extension pages' CSP rejects remote scripts);
    // 3. the characters really are in the DOM (not raw TeX).
    const math = await openPage('/math.md')
    const mathRequests = cdp.takeRequests()
    const remoteRequests = mathRequests.filter(
      (u) => /^https?:\/\//.test(u) && !u.startsWith(`http://localhost:${PORT}/`),
    )
    const cdnRequests = mathRequests.filter((u) => u.includes('cdn.jsdelivr.net'))
    const mathChecks: Check[] = [
      ['the formulas were rendered as MathJax output (mjx-container)', math.html.includes('mjx-container')],
      ['no request leaves the extension origin (no cdn.jsdelivr.net)', cdnRequests.length === 0 && remoteRequests.length === 0],
      ['the formula characters really are in the DOM (not raw TeX)', math.html.includes('∑') || math.html.includes('α')],
      ['double-struck (\\mathbb) uses the variant font, not a fallback', math.html.includes('NCM-DS')],
    ]

    // ---- mermaid: can layout (elk) actually draw the diagram ----
    //
    // This diagram had **never been verified automatically** — mermaid crashes on Firefox
    // (`d.Math.max is not a function`), and the smoke harness had no diagram at all, so it
    // stayed a blind spot. It is part of the regression net now.
    const mermaidPage = await openPage('/mermaid.md')
    const mermaidChecks: Check[] = [
      ['the mermaid diagram was rendered as SVG', mermaidPage.html.includes('<svg')],
      ['the SVG is not empty (something was really drawn)', /<svg[^>]*>.{50,}/s.test(mermaidPage.html)],
      ['no raw fence left in the mermaid diagram', !mermaidPage.html.includes('```mermaid')],
    ]

    console.log('')
    let bad = 0
    console.log('— rendering —')
    for (const [label, ok] of mdChecks) {
      console.log(`${ok ? '  ✓' : '  ✗'} ${label}`)
      if (!ok) bad++
    }
    console.log('— R6 mathjax (real browser) —')
    for (const [label, ok] of mathChecks) {
      console.log(`${ok ? '  ✓' : '  ✗'} ${label}`)
      if (!ok) bad++
    }
    console.log('— mermaid (real browser) —')
    for (const [label, ok] of mermaidChecks) {
      console.log(`${ok ? '  ✓' : '  ✗'} ${label}`)
      if (!ok) bad++
    }
    console.log('— i18n (real browser) —')
    for (const [label, ok] of i18nChecks) {
      console.log(`${ok ? '  ✓' : '  ✗'} ${label}`)
      if (!ok) bad++
    }
    if (cdnRequests.length) {
      console.log('  these CDN requests should not happen:')
      for (const u of cdnRequests.slice(0, 10)) console.log('    ' + u)
    }
    if (remoteRequests.length) {
      console.log('  these remote requests should not happen:')
      for (const u of remoteRequests.slice(0, 10)) console.log('    ' + u)
    }

    const logs = cdp.takeLogs()
    const noisy = logs.filter((l) => !/favicon|net::ERR_FILE_NOT_FOUND|DevTools/.test(l))
    if (noisy.length) {
      console.log('\n— page log —')
      for (const line of noisy.slice(0, 20)) console.log('  ' + line)
    }

    if (bad) {
      failed = true
      console.log(`\n✗ ${bad} failed. DOM excerpt:\n${md.html.slice(0, 1200)}`)
    } else {
      console.log(
        `\n✓ all ${mdChecks.length + mathChecks.length + mermaidChecks.length + i18nChecks.length} checks passed`,
      )
    }
  } finally {
    proc.kill()
    server.stop()
    await rm(work, {recursive: true, force: true})
  }

  if (failed) process.exit(1)
}

await main()
