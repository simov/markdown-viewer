/**
 * Drives Firefox through **WebDriver BiDi** to run the smoke test.
 *
 * ## Why not the CDP approach used for Chrome
 *
 * Chrome's `Extensions.loadUnpacked` has no counterpart in Firefox;
 * Firefox's BiDi goes through `webExtension.install` (temporary add-on) + `script.evaluate`.
 * **The Firefox side had no automated verification at all** — this script adds it.
 *
 * Usage: bun run tools/ff-bidi.ts
 */
import {cp, mkdtemp, rm} from 'node:fs/promises'
import {existsSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join, resolve} from 'node:path'
import {NEW_DEFAULT_MATCH} from '../src/shared/storage-migrations'
import {firefoxPath, freePort} from './browsers'

const PORT = 8792
/** The BiDi port: a free one per run (`MDV_BIDI_PORT` overrides it). */
let BIDI_PORT = 0
const REPO = resolve(import.meta.dir, '..')
const ADDON_ID = 'markdown-viewer@outofindex.com'

const TEST_MD = `# 图

\`\`\`mermaid
graph TD;
  A[开始] --> B{判断};
  B -->|是| C[继续];
  B -->|否| D[结束];
\`\`\`

\`\`\`mermaid
sequenceDiagram
  用户->>扩展: 打开 .md
  扩展-->>用户: 渲染好的 HTML
\`\`\`

\`\`\`mermaid
classDiagram
  类A <|-- 类B
  类A : +方法()
\`\`\`

\`\`\`mermaid
stateDiagram-v2
  [*] --> 未开始
  未开始 --> 进行中
\`\`\`

\`\`\`mermaid
pie title 数据
  "甲" : 40
  "乙" : 60
\`\`\`

\`\`\`mermaid
journey
  标题: 一天
  第一节: 起床
\`\`\`

\`\`\`mermaid
gantt
  title 计划
  任务 :a1, 2024-01-01, 3d
\`\`\`

## 正文

这是一段 **加粗**。
`

/**
 * The URLs to test. Every URL given on the command line is tested; without any, only the local fixture.
 *
 * Example: `bun run tools/ff-bidi.ts https://bun.com/docs/runtime/sql.md`
 */
const RAW_TARGETS = process.argv.slice(2).filter((a) => !a.startsWith('-'))

/**
 * The probe: **appended to the end of the content-script bundle**, so it runs in the
 * **content script's realm** (Firefox's sandbox with Xray), not the page's realm.
 *
 * It measures the thing behind `d.Math.max is not a function`. The verified conclusion:
 * `d` is **GWT's (ELK's) `$wnd`**, and GWT's bootstrap reads
 * `var d; typeof window<"u" ? d=window : typeof f<"u" ? d=f : typeof self<"u" && (d=self)`
 * — in a browser the first branch always applies, so `d` = `window`; and in a Firefox
 * content script `window` is the page's Xray window, where `window.Math.max` is **not visible**.
 *
 * The build replaces that with `globalThis` (`patchMermaidGwtGlobal` in
 * `build/steps/vendor.ts`), so what matters here is the difference between
 * `globalThisMathMax` and `windowMathMax` — the line between "crashes before the patch" and "fine after it".
 *
 * The console output is captured as well — in Firefox a content script's logs only reach
 * the Browser Console, which BiDi cannot read; writing them into a DOM attribute makes them readable.
 */
const PROBE = `
;(function(){
  // How many times main.js was injected — 1 is correct.
  try {
    var n = Number(document.documentElement.getAttribute('data-inject-count') || '0') + 1
    document.documentElement.setAttribute('data-inject-count', String(n))
  } catch (e) {}
  function t(fn){ try { var v = fn(); return v === undefined ? 'undefined' : String(v) } catch(e){ return 'THREW:' + (e && e.message) } }
  var log = []
  try {
    var cw = console.warn, ce = console.error, cl = console.log, ci = console.info
    var pack = function(){ return Array.prototype.map.call(arguments, String).join(' ') }
    console.warn = function(){ log.push('warn ' + pack.apply(null, arguments)); cw.apply(console, arguments) }
    console.error = function(){ log.push('error ' + pack.apply(null, arguments)); ce.apply(console, arguments) }
    console.log = function(){ log.push('log ' + pack.apply(null, arguments)); cl.apply(console, arguments) }
    // console.info is captured too: mermaid's **success** signal ("N diagrams rendered")
    // goes through it, and without it the log only shows failures — no way to tell how many rendered.
    // (No backticks in here: this whole probe is a template literal.)
    console.info = function(){ log.push('info ' + pack.apply(null, arguments)); ci.apply(console, arguments) }
  } catch(e) {}
  function probe() {
    var r = {
      selfIsWindow: t(function(){ return self === window }),
      selfObjectIsObject: t(function(){ return self.Object === Object }),
      windowObjectIsObject: t(function(){ return window.Object === Object }),
      typeofGlobal: t(function(){ return typeof global }),
      globalThisIsWindow: t(function(){ return globalThis === window }),
      globalThisMathMax: t(function(){ return typeof (globalThis.Math && globalThis.Math.max) }),
      selfMathMax: t(function(){ return typeof (self.Math && self.Math.max) }),
      windowMathMax: t(function(){ return typeof (window.Math && window.Math.max) }),
      bareMathMax: t(function(){ return typeof Math.max }),
      // Facts about the startup chain: "never came up" and "came up but did not render" are told apart at a glance.
      chromeSendMessage: t(function(){ return typeof (globalThis.chrome && chrome.runtime && chrome.runtime.sendMessage) }),
      mdvState: t(function(){ return globalThis.mdv && globalThis.mdv.state ? 'set' : String(globalThis.mdv && globalThis.mdv.state) }),
      readyState: t(function(){ return document.readyState }),
      htmlMount: t(function(){ return document.getElementById('_html') ? 'yes' : 'no' }),
      bodyChildren: t(function(){ return document.body.children.length }),
      // Whether MathJax really initialised (the library sets version when it is evaluated).
      mathjax: t(function(){ return typeof globalThis.MathJax + ':' + (globalThis.MathJax && globalThis.MathJax.version) }),
      origin: t(function(){ return location.origin }),
      href: t(function(){ return location.href })
    }
    document.documentElement.setAttribute('data-probe', JSON.stringify(r))
    document.documentElement.setAttribute('data-mdvlog', log.join(' || '))
  }
  setTimeout(probe, 2500); setTimeout(probe, 5500); setTimeout(probe, 8500)
})();
`

class Bidi {
  private id = 0
  private pending = new Map<number, {resolve: (v: any) => void; reject: (e: any) => void}>()
  private logs: string[] = []
  /** Every requested URL (`network.beforeRequestSent`). */
  readonly requests: string[] = []
  constructor(private ws: WebSocket) {
    ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(String((ev as MessageEvent).data))
      if (msg.id !== undefined) {
        const p = this.pending.get(msg.id)
        this.pending.delete(msg.id)
        if (!p) return
        if (msg.type === 'error') p.reject(new Error(`${msg.error}: ${msg.message}`))
        else p.resolve(msg.result)
        return
      }
      if (msg.method === 'log.entryAdded') {
        const e = msg.params
        this.logs.push(`[${e.level}] ${e.text ?? ''}`)
      }
      // Network: answers "was a CDN requested at all". The extension CSP **blocks** remote
      // scripts, but the request goes out first — if MathJax is looking for a CDN, it shows up here.
      if (msg.method === 'network.beforeRequestSent') {
        const url = msg.params?.request?.url
        if (typeof url === 'string') this.requests.push(url)
      }
    })
  }

  static async connect(url: string): Promise<Bidi> {
    const ws = new WebSocket(url)
    await new Promise<void>((res, rej) => {
      ws.addEventListener('open', () => res())
      ws.addEventListener('error', () => rej(new Error('cannot connect to BiDi')))
    })
    return new Bidi(ws)
  }

  /**
   * How long one BiDi command may take before it is abandoned.
   *
   * Without this a command that Firefox never answers (the classic case: `script.evaluate`
   * against a context that died with the previous navigation) leaves the promise pending
   * forever — the whole harness hangs with no log line saying which command it was stuck on.
   */
  static readonly SEND_TIMEOUT = 30000

  send(
    method: string,
    params: Record<string, unknown> = {},
    timeoutMs: number = Bidi.SEND_TIMEOUT,
  ): Promise<any> {
    const id = ++this.id
    return new Promise((res, rej) => {
      const timer = setTimeout(() => {
        // Drop the entry: a late reply must not resolve anything.
        this.pending.delete(id)
        rej(
          new Error(
            `BiDi command ${method} did not answer within ${timeoutMs}ms` +
              ' (the context is probably gone - did the page navigate?)',
          ),
        )
      }, timeoutMs)
      this.pending.set(id, {
        resolve: (value) => {
          clearTimeout(timer)
          res(value)
        },
        reject: (error) => {
          clearTimeout(timer)
          rej(error)
        },
      })
      try {
        this.ws.send(JSON.stringify({id, method, params}))
      } catch (err) {
        // The socket is already gone — fail this command instead of leaving it pending.
        clearTimeout(timer)
        this.pending.delete(id)
        rej(err as Error)
      }
    })
  }

  takeLogs(): string[] {
    return this.logs.splice(0, this.logs.length)
  }
}

/**
 * The hint shown when the port is occupied.
 *
 * This **no longer** kills every Firefox on the system. The old line was
 * `taskkill /F /IM firefox.exe` (Windows only, and it kills the user's own browser),
 * which for an upstream maintainer neither runs nor is safe. Now only **the process we started** is killed;
 * a leftover from a previous run gets an actionable hint instead of a silent cleanup.
 */
const PORT_HINT =
  '\n  the port is picked fresh every run, so this is probably not a port conflict: ' +
  'check the Firefox stderr above (process did not start / add-on install failed / profile problem).'

async function waitFor<T>(fn: () => Promise<T | null>, ms: number, label: string): Promise<T> {
  const end = Date.now() + ms
  for (;;) {
    try {
      const v = await fn()
      if (v) return v
    } catch {}
    if (Date.now() > end) throw new Error(`timed out waiting for: ${label}`)
    await Bun.sleep(300)
  }
}

async function main(): Promise<void> {
  // A free port per run: a Firefox that did not exit cleanly cannot block this one
  // (Ctrl+C / closing the terminal / kill -9 never run `finally`, so leftovers are normal).
  BIDI_PORT = Number(process.env.MDV_BIDI_PORT ?? (await freePort()))

  const extDir = join(REPO, 'dist', 'firefox')
  if (!existsSync(join(extDir, 'manifest.json'))) {
    throw new Error('dist/firefox does not exist — run bun run build firefox first')
  }

  const profile = await mkdtemp(join(tmpdir(), 'mdv-ff-'))

  // ---- test copy: add an http origin to the extension and turn mermaid on by default ----
  //
  // BiDi **does not allow navigating to `moz-extension://`**, so the Chrome approach —
  // "open the extension's options page and write storage" — is not available. The **artifact** is
  // patched instead: the default origin table is a **readable literal** in the build output, so one http origin can be added.
  //
  // This only touches the **test copy**, never the dist/firefox that ships.
  const testExt = join(profile, 'ext')
  await cp(extDir, testExt, {recursive: true})

  // manifest: give the test copy the host permission for the target site.
  // The shipped manifest only has `file:///*` (remote is optional and needs a user click);
  // without it the extension **cannot enter** those pages — injection fails.
  //
  // The remote origin has to be in the default origin table too, or "nothing matches it" and the extension never takes over.
  // **Why the default target is not `http://localhost:<port>`**:
  // In Firefox a portless `http://localhost/*` host permission does not match
  // `http://localhost:8792/…` (Chrome does match it), and writing the port makes an illegal
  // match pattern — both routes are blocked, so a local http target can never be injected on Firefox,
  // and **nothing reports an error**. So the default is a **real external .md** (with 8
  // mermaid diagrams, which is the regression net); the local-server route stays with Chrome's smoke.ts.
  // A `file://` target needs a human to click the Firefox local-file permission, so it is no good as a default either.
  const targets = RAW_TARGETS.length
    ? RAW_TARGETS
    : ['https://raw.githubusercontent.com/mermaid-js/mermaid/refs/heads/develop/README.zh-CN.md']
  const httpOrigins = [...new Set(
    targets
      .filter((u) => u.startsWith('http://') || u.startsWith('https://'))
      .map((u) => new URL(u).origin),
  )]

  const mfPath = join(testExt, 'manifest.json')
  const mf = JSON.parse(await Bun.file(mfPath).text())
  // ⚠️ Build the match pattern from the origin, do **not** use `<all_urls>`:
  // measured, putting `<all_urls>` into host_permissions installs the extension but breaks every injection
  // (`tabs.onUpdated` stops reaching the background, the page does nothing) — in a temporary profile
  // that permission is not granted automatically as one would expect. Writing it per origin is stable.
  //
  // ⚠️ It must **not carry a port** either: Firefox's match patterns do not support ports
  // (`http://host:port/*` is illegal and the whole pattern is dropped). The cost is that
  // a `http://localhost:<port>` target cannot be tested on Firefox — use an external URL instead.
  mf.host_permissions = [
    ...(mf.host_permissions ?? []),
    ...httpOrigins.map((o) => {
      const u = new URL(o)
      return u.protocol + '//' + u.hostname + '/*'
    }),
  ]
  await Bun.write(mfPath, JSON.stringify(mf, null,  2))
  console.log('  [test copy] host_permissions: ' + JSON.stringify(mf.host_permissions))

  const bgFile = join(testExt, 'background', 'index.js')
  const bg = await Bun.file(bgFile).text()
  const originEntries = httpOrigins
    .map((o) => `      ${JSON.stringify(o)}: {header: true, path: true, match: NEW_DEFAULT_MATCH},`)
    .join('\n')
  const patched = bg
    .replace(
      /origins: \{\s*"file:\/\/": \{/,
      `origins: {\n${originEntries}\n      "file://": {`,
    )
    .replace('mermaid: false', 'mermaid: true')
    // Reported: **turning mathjax on breaks the whole chain on Firefox** (plain text, content script does not answer).
    // It is on by default so this path is covered every run, instead of waiting for another report.
    .replace('mathjax: false', 'mathjax: true')
  if (patched === bg) {
    throw new Error('the test-copy patch did not match — did the artifact structure change?')
  }

  // For bisecting: `MDV_DROP_FILES=/vendor/mathjax/tex-mml-chtml.js` turns a file in the
  // injection list into null (filtered out at the end of `injectionFiles`), test copy only.
  // It locates "which file breaks the whole chain as soon as it is included".
  let finalBg = patched
  for (const file of (process.env.MDV_DROP_FILES ?? '').split(',').filter(Boolean)) {
    const before = finalBg
    finalBg = finalBg.split(JSON.stringify(file)).join('null')
    console.log(
      '  [bisect] dropped ' + file + ': ' + (finalBg === before ? '**no match**' : 'ok')
    )
  }
  // ---- an observable channel for the background side ----
  //
  // When "the page does nothing" on Firefox, **the background says nothing**: BiDi's
  // `log.entryAdded` only covers the page realm, and the background (event page) console goes to
  // the Browser Console, which the script cannot read. So "background not loaded", "detection did not match"
  // and "injection threw" — three completely different failures — look identical in the test.
  //
  // So the test copy's background gets a listener appended: it hooks the **same**
  // `tabs.onUpdated` as detect and writes every event plus the injection attempt into the page DOM.
  // Seeing `data-bg-trace` means the background is alive and executeScript works;
  // not seeing it means the problem is further upstream (background not loaded / no host permission).
  const TRACE_BG = `
;(function(){
  var api = (typeof chrome !== 'undefined' && chrome) || (typeof browser !== 'undefined' && browser)
  if (!api || !api.tabs || !api.scripting) return
  // func is serialised and injected, so it **must not** reference closure variables — only
  // location / document. (No backticks in here: this whole listener is a template literal.)
  var MARK = function () {
    var el = document.documentElement
    var cur = el.getAttribute('data-bg-trace') || ''
    el.setAttribute('data-bg-trace', cur + ' | onUpdated:' + location.href + ':' + document.readyState)
  }
  api.tabs.onUpdated.addListener(function (id, info) {
    try {
      api.scripting.executeScript({target: {tabId: id}, func: MARK}).catch(function () {})
    } catch (e) {}

    // Does the liveness ping work at all on Firefox? The background's probe() depends on it,
    // and when it fails the script is judged "not up" → the whole list is injected a second time.
    if (info.status === 'complete') {
      try {
        api.tabs.sendMessage(id, {message: 'ping'}, function (response) {
          var err = api.runtime && api.runtime.lastError
          var text = 'ping=' + JSON.stringify(response) + ' lastError=' + (err && err.message)
          try {
            api.scripting.executeScript({
              target: {tabId: id},
              func: function (t) { document.documentElement.setAttribute('data-ping', t) },
              args: [text],
            }).catch(function () {})
          } catch (e) {}
        })
      } catch (e) {}
    }
  })

})();
`
  await Bun.write(bgFile, finalBg + '\n' + TRACE_BG)

  // For debugging: `MDV_WRAP_FILE=/vendor/mathjax/tex-mml-chtml.js` wraps that file in a
  // try/catch inside the **test copy** and writes the thrown error into the DOM.
  // Firefox's `executeScript` **still resolves** when a file throws (the error only reaches the Browser Console),
  // so without this wrapper the real cause is never visible.
  // For debugging: `MDV_BREAK_FILE=/vendor/mathjax/tex-mml-chtml.js` replaces that file in the test copy
  // with a bare `throw` — verifying that one throwing file does not take down the main.js after it.
  const breakFile = process.env.MDV_BREAK_FILE
  if (breakFile) {
    await Bun.write(join(testExt, breakFile.replace(/^\//, '')), "throw new Error('boom')\n")
    console.log('  [debug] replaced ' + breakFile + ' with a throw')
  }

  const wrapFile = process.env.MDV_WRAP_FILE
  if (wrapFile) {
    const target = join(testExt, wrapFile.replace(/^\//, ''))
    const code = await Bun.file(target).text()
    const wrapped =
      'try{\n' +
      code +
      '\n}catch(e){document.documentElement.setAttribute("data-mj-error",' +
      '((e&&e.name)+": "+(e&&e.message)+" @"+String((e&&e.stack)||"").slice(0,300)))}'
    await Bun.write(target, wrapped)
    console.log('  [debug] wrapped ' + wrapFile + ' in try/catch')
  }

  // The probe: appended to the end of the content-script bundle, running in the **content script's realm**.
  const contentFile = join(testExt, 'content', 'main.js')
  const content = await Bun.file(contentFile).text()
  await Bun.write(contentFile, content + '\n' + PROBE)

  // ---- artifact probe: ask the mermaid crash site which object `d` really is ----
  //
  // The `d` in the error is a minified name; the artifact literally reads
  // `function IPt(e){var n;return e=d.Math.max(e,2),…}` — and `d` is GWT's `$wnd`.
  // So ask it directly at that call site: `d === globalThis` or `d === window`,
  // and whether `d.Math.max` is a function.
  //
  // With the patch **in effect** it should show `sameGlobalThis=true` and `Math.max=function`.
  // Test copy only, never the shipped dist/firefox.
  const mermaidFile = join(testExt, 'vendor', 'mermaid.min.js')
  const mermaidSrc = await Bun.file(mermaidFile).text()
  const hit = /return ([A-Za-z0-9_$]+)=([A-Za-z0-9_$]+)\.Math\.max\(/.exec(mermaidSrc)
  if (!hit) {
    throw new Error('the artifact probe did not match — did mermaid change how it is minified?')
  }
  const ns = hit[2]
  const probeLine =
    `console.error("[PROBE] $wnd(${ns})=" + typeof ${ns}` +
    ` + " sameGlobalThis=" + (${ns} === globalThis)` +
    ` + " sameSelf=" + (${ns} === self)` +
    ` + " sameWindow=" + (${ns} === window)` +
    ` + " Math=" + typeof (${ns} && ${ns}.Math)` +
    ` + " Math.max=" + typeof (${ns} && ${ns}.Math && ${ns}.Math.max)` +
    ` + " isWorker=" + (typeof importScripts === "function")` +
    ` + " realmMath.max=" + typeof (Math && Math.max)` +
    ` + " realmSelfMathMax=" + typeof (self && self.Math && self.Math.max)` +
    ` + " realmGlobalThisMathMax=" + typeof (globalThis && globalThis.Math && globalThis.Math.max));`
  await Bun.write(
    mermaidFile,
    mermaidSrc.replace(hit[0], probeLine + hit[0]),
  )
  console.log('  [artifact probe] inserted at mermaid\'s $wnd use site')
  const server = Bun.serve({
    port: PORT,
    fetch(req) {
      const p = new URL(req.url).pathname
      if (p === '/test.md') {
        return new Response(TEST_MD, {headers: {'content-type': 'text/markdown; charset=utf-8'}})
      }
      return new Response('not found', {status: 404})
    },
  })

  const proc = Bun.spawn(
    [
      // Cross-platform: `FIREFOX_PATH` > platform defaults > PATH. See tools/browsers.ts.
      firefoxPath(),
      `--remote-debugging-port=${BIDI_PORT}`,
      '--remote-allow-hosts=localhost,127.0.0.1',
      '--profile',
      profile,
      '--no-remote',
      'about:blank',
    ],
    {stdout: 'ignore', stderr: 'pipe'},
  )
  const stderr: string[] = []
  void (async () => {
    const r = proc.stderr.getReader()
    const d = new TextDecoder()
    for (;;) {
      const {done, value} = await r.read()
      if (done) break
      stderr.push(d.decode(value))
    }
  })()

  let failed = false
  try {
    const bidi = await waitFor(
      async () => {
        const ws = new WebSocket(`ws://127.0.0.1:${BIDI_PORT}/session`)
        await new Promise<void>((res, rej) => {
          ws.addEventListener('open', () => res())
          ws.addEventListener('error', () => rej(new Error('not up yet')))
        })
        return new Bidi(ws)
      },
      30000,
      'Firefox BiDi',
    )
    console.log('✓ BiDi connected')

    await bidi.send('session.new', {capabilities: {alwaysMatch: {}}})
    console.log('✓ session.new done')

    const installed = await bidi.send('webExtension.install', {
      extensionData: {type: 'path', path: testExt},
    })
    console.log('✓ extension installed:', JSON.stringify(installed))

    // The extension's internal UUID: BiDi **does not allow** navigating to about:debugging,
    // but Firefox records it in the profile's prefs.js —
    // user_pref("extensions.webextensions.uuids", "{...:"<addonId>":"<uuid>"}")
    await Bun.sleep(1500)
    const prefs = await Bun.file(join(profile, 'prefs.js')).text()
    const uuid = (
      prefs.match(
        /extensions\.webextensions\.uuids[^\n]*markdown-viewer@outofindex\.com[^\n]*?([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/,
      ) || []
    )[1]
    const extUrl = uuid ? `moz-extension://${uuid}/` : ''
    console.log('  extension internal URL:', extUrl || '(not found)')

    if (!extUrl) {
      throw new Error('could not get the extension internal UUID (not found in prefs.js)')
    }

    // **Subscribing is mandatory**: without it not a single `log.entryAdded` arrives and
    // `takeLogs()` stays empty — which looks like "Firefox has no logs at all" when in fact
    // the harness was not listening. This is the shortest path for debugging anything on the Firefox side.
    await bidi.send('session.subscribe', {events: ['log.entryAdded']})
    // Network events: answers "was a CDN requested". Silently skipped when the Firefox version lacks them.
    try {
      await bidi.send('session.subscribe', {events: ['network.beforeRequestSent']})
      console.log('✓ subscribed to network.beforeRequestSent')
    } catch (err) {
      console.log('  (network event subscription unavailable: ' + (err as Error).message + ')')
    }
    console.log('✓ subscribed to log.entryAdded')

    const ctx = await bidi.send('browsingContext.create', {type: 'tab'})
    const context = ctx.context

    // **Warm-up**: the extension was just installed, the background has not started and storage is not filled in.
    // Navigating right away makes the first page miss detection (`state.origins` is still empty),
    // with **no error at all** — which looks exactly like "the extension does not work".
    // Open a blank page first and wait a moment so the background can get its state ready.
    await bidi.send('browsingContext.navigate', {context, url: 'about:blank', wait: 'complete'})
    await Bun.sleep(3000)

    // Seeding the extension's options page is **optional**. The default origin table already has `file://`,
    // and BiDi does not allow navigating `moz-extension://` — so a failure here does not affect
    // the file:// tests below (that is the default origin).
    try {
      await bidi.send('browsingContext.navigate', {
        context,
        url: `${extUrl}options/index.html`,
        wait: 'complete',
      })
      await Bun.sleep(2000)
      const seeded = await bidi.send('script.evaluate', {
        expression: `new Promise((resolve) => {
          try {
            chrome.storage.sync.set({
              origins: {'http://localhost': {header: true, path: true, match: ${JSON.stringify(
                NEW_DEFAULT_MATCH,
              )}}},
              'content': {mermaid: true, mathjax: false, syntax: false, toc: false, autoreload: false, emoji: false},
              compiler: 'markdown-it', theme: 'github', raw: false
            }, () => resolve(chrome.runtime.lastError ? 'ERR:' + chrome.runtime.lastError.message : 'ok'))
          } catch (e) { resolve('THREW:' + e.message) }
        })`,
        target: {context},
        awaitPromise: true,
      })
      console.log('  seeding origins (http://localhost):', JSON.stringify(seeded?.result?.value))
    } catch (err) {
      console.log('  (skipped seeding the http origin: ' + (err as Error).message + ')')
    }

    // `file://TESTMD` is a placeholder: the test .md is written into the profile and replaced with its real path.
    const resolveUrl = async (target: string): Promise<string> => {
      if (!target.includes('TESTMD')) return target
      const mdFile = join(profile, 'test.md')
      await Bun.write(mdFile, TEST_MD)
      return 'file:///' + mdFile.replace(/\\/g, '/')
    }

    // **Warm-up #2 (mandatory)**: `about:blank` does not wake the background — there is no host permission
    // and no content script there, so `tabs.onUpdated` returns immediately in the background.
    // And a Firefox MV3 event page only starts when there is an event, so the first **real** navigation
    // races the background startup: the same URL may render this time and do nothing the next (measured repeatedly).
    // Waking it once with the first target before the real checks is what makes the result reproducible.
    await bidi
      .send('browsingContext.navigate', {
        context,
        url: await resolveUrl(targets[0]),
        wait: 'complete',
      })
      .catch(() => {})
    await Bun.sleep(4000)

    // Test every target.
    for (const target of targets) {
      console.log('\n===== ' + target + ' =====')
      const url = await resolveUrl(target)
      await bidi.send('browsingContext.navigate', {
        context,
        url,
        wait: 'complete',
      })

      // **Polling instead of a fixed sleep**: a fixed 9s may be too early (rendering is not done and
      // an empty DOM is misread as "not injected") or too late (wasted). This asks every 500ms
      // whether `#_html` exists, and prints the **injection time** — the direct evidence for
      // "is it stuck retrying boot".
      const started = Date.now()
      let injectedMs: number | null = null
      for (let i = 0; i < 40; i++) {
        await Bun.sleep(500)
        const probe = await bidi.send('script.evaluate', {
          expression: "!!document.getElementById('_html')",
          target: {context},
          awaitPromise: true,
        })
        if (probe?.result?.value) {
          injectedMs = Date.now() - started
          break
        }
      }
      // **What the user perceives is "the page is showing"**: `#_html` is hidden by CSS by default,
      // and only `scroll`'s `reveal()` changes that. It runs after the renderers,
      // so any renderer that "hangs" leaves the page white.
      // This polls until it becomes visible, measuring the **real** time.
      const visibleStart = Date.now()
      let visibleMs: number | null = null
      for (let i = 0; i < 100; i++) {
        const probe = await bidi.send('script.evaluate', {
          expression:
            "(function(){var el=document.getElementById('_html');return !!el && el.style.visibility === 'visible'})()",
          target: {context},
          awaitPromise: true,
        })
        if (probe?.result?.value) {
          visibleMs = Date.now() - visibleStart
          break
        }
        await Bun.sleep(250)
      }
      console.log(
        '  injection time: ' + (injectedMs === null ? '**not injected within 20s**' : injectedMs + 'ms') +
          ' | time to visible: ' + (visibleMs === null ? '**still white after 25s**' : '+' + visibleMs + 'ms')
      )
      // After it is visible, give the renderers a moment to finish, and wait past the probe's **first snapshot**
      // (PROBE writes `data-probe` at 2500ms; reading earlier gives an empty value).
      await Bun.sleep(2600)

      const dom = await bidi.send('script.evaluate', {
        expression: 'document.body.innerHTML',
        target: {context},
        awaitPromise: true,
      })
      const html = String(dom?.result?.value ?? '')

      // In-page diagnostics plus the **content-script-realm probe** (the probe writes its result into a DOM attribute
      // because BiDi's script.evaluate only runs in the page realm and cannot see into the sandbox).
      const diag = await bidi.send('script.evaluate', {
        expression: `JSON.stringify({
          contentType: document.contentType,
          injected: !!document.getElementById('_html'),
          themeLink: !!document.getElementById('_theme'),
          href: location.href,
          probe: document.documentElement.getAttribute('data-probe'),
          mdvlog: document.documentElement.getAttribute('data-mdvlog'),
          bgTrace: document.documentElement.getAttribute('data-bg-trace'),
          fileTrace: document.documentElement.getAttribute('data-file-trace'),
          mjError: document.documentElement.getAttribute('data-mj-error'),
          injectCount: document.documentElement.getAttribute('data-inject-count'),
          ping: document.documentElement.getAttribute('data-ping')
        })`,
        target: {context},
        awaitPromise: true,
      })
      const d = JSON.parse(String(diag?.result?.value ?? '{}')) as Record<string, any>
      console.log('  contentType:', d.contentType, '| injected:', d.injected, '| href:', d.href)
      // The only evidence from the background side: no line here = background not loaded / no host permission / injection rejected.
      console.log('  [background onUpdated trace] ' + (d.bgTrace || '(empty — the background never reached onUpdated)'))
      if (d.mjError) console.log('  [mathjax threw] ' + d.mjError)
      console.log('  main.js injection count: ' + (d.injectCount ?? '(unknown)'))
      if (d.ping) console.log('  [liveness ping] ' + d.ping)
      // Whether the page is showing (scroll's reveal flips `#_html` from hidden to visible).
      const visible = await bidi.send('script.evaluate', {
        expression:
          "(function(){var el=document.getElementById('_html');return el ? (el.style.visibility || '(not set)') : '(no #_html)'})()",
        target: {context},
        awaitPromise: true,
      })
      const visibleState = String(visible?.result?.value ?? '?')
      console.log('  #_html visibility: ' + visibleState)
      if (d.probe) console.log('  [content-script realm probe] ' + d.probe)

      // Only the mermaid lines of the content-script log are picked: `[PROBE]` spams five lines and pushes
      // the important "diagram N failed to render" past the 1200-character cutoff — exactly what matters.
      const mdvlog = String(d.mdvlog ?? '')
      const interesting = mdvlog
        .split(' || ')
        .filter((line) =>
          /mermaid|scroll|failed|timeout|white screen|visible/i.test(line) &&
          !line.includes('[PROBE]'),
        )
        .map((line) => line.replace(/^(?:error|warn|info|log)\s+/, ''))
      if (interesting.length) {
        console.log('  [content script log]')
        for (const line of interesting) console.log('    ' + line.slice(0, 300))
      } else if (mdvlog) {
        console.log('  [content script log] ' + mdvlog.slice(0, 600))
      }

      const svgCount = (html.match(/<svg/g) ?? []).length
      const mjxCount = (html.match(/<mjx-container/g) ?? []).length
      const isLocal = target.includes('localhost')
      // The criterion for "none failed" is not "there is an SVG" — there can be an SVG while three diagrams crashed
      // (which is what was reported: 3 of 8 failing with `d.Math.max is not a function`).
      const mermaidFailed = /mermaid:.*failed to render|diagram\(s\) failed to render/.test(mdvlog)
      // In the test copy mathjax is **on by default**: a failed MathJax initialisation (say
      // `MathJax.loader.checkVersion is not a function`) breaks the whole injection chain,
      // so this assertion guards both "mathjax works" and "the chain was not broken by it".
      const mathjaxOk = /"mathjax":"object:/.test(String(d.probe ?? ''))
      const checks: [string, boolean][] = [
        ['the body was rendered into HTML', html.includes('<h1') || html.includes('<h2')],
        ['the mermaid diagram was rendered as SVG', svgCount > 0],
        ['the SVG is not empty', /<svg[^>]*>.{50,}/s.test(html)],
        ['no raw fence left', !html.includes('```mermaid')],
        ['mermaid reported no failed diagram', !mermaidFailed],
        ['MathJax initialised (version is set)', mathjaxOk],
        ['main.js was injected exactly once', d.injectCount === '1'],
        // CSS sets `#_html, #_toc { visibility: hidden }` and only `scroll`'s `reveal()`
        // flips it back. **Without this check a white screen also passed as "all green"**
        // — which is how the white screens of earlier rounds slipped through.
        ['the page is really showing (#_html visible)', visibleState === 'visible'],
        // Typesetting: asserted only for the fixture that **ships formulas** (other targets may have none).
        // Do not judge by "is there a `\frac` in the DOM" — MathJax's output keeps the original TeX
        // in `<annotation>`, which is correct behaviour.
        ...(target.includes('mermaid-regression')
          ? ([['the formulas were typeset into MathJax output (mjx-container)', mjxCount > 0]] as [string, boolean][])
          : []),
        // Seven diagram types, one SVG each — "which diagram type crashes" is the clue in that report
        ...(isLocal ? ([['all seven diagram types were drawn (7 SVGs)', svgCount >= 7]] as [string, boolean][]) : []),
      ]
      console.log('  SVG count: ' + svgCount + ' | mjx-container count: ' + mjxCount)
      let bad = 0
      for (const [label, ok] of checks) {
        console.log(`${ok ? '  ✓' : '  ✗'} ${label}`)
        if (!ok) bad++
      }
      if (bad) {
        failed = true
        console.log(`  DOM excerpt:\n${html.slice(0, 800)}`)
      }
    }

    const logs = bidi.takeLogs()
    // **Request origin tally**: everything outside the extension itself (moz-extension://) and the target site
    // is a suspect "external dependency". A CSP-blocked CDN request reports nothing to the page console,
    // it only leaves a promise that never settles — so the request side is the only place to look.
    if (bidi.requests.length) {
      const hosts = new Map<string, number>()
      for (const url of bidi.requests) {
        let host = url
        try {
          host = new URL(url).host || new URL(url).protocol
        } catch {
          /* keep as-is */
        }
        hosts.set(host, (hosts.get(host) ?? 0) + 1)
      }
      console.log('\n— request origins (host: count) —')
      for (const [host, count] of [...hosts].sort((a, b) => b[1] - a[1]).slice(0, 12)) {
        console.log('  ' + host + '：' + count)
      }
      const external = [...hosts.keys()].filter(
        (host) => !/^(?:moz-extension|data|blob)/.test(host) && !host.includes('8.147.106.8'),
      )
      if (external.length) {
        console.log('  ⚠️ requests outside the target site and the extension: ' + external.join(', '))
        // Print the full URL — a request with an **illegal scheme** like `sre:` fails outright,
        // and that failure is silent (neither a parse failure nor CSP reaches the page console).
        const odd = bidi.requests.filter((url) => {
          try {
            const parsed = new URL(url)
            return !/^(?:https?|moz-extension|data|blob)$/.test(parsed.protocol)
          } catch {
            return true
          }
        })
        for (const url of [...new Set(odd)].slice(0, 6)) {
          console.log('    ' + url.slice(0, 160))
        }
      } else {
        console.log('  ✓ no requests outside "target site + extension" (no CDN)')
      }
    }
    if (logs.length) {
      console.log('\n— page log —')
      for (const l of logs.slice(0, 25)) console.log('  ' + l)
    }
    if (failed) {
      console.log('\n✗ some checks failed')
    } else {
      console.log('\n✓ all checks passed')
    }
  } catch (err) {
    failed = true
    console.error('failed:', (err as Error).message + PORT_HINT)
    console.error('--- Firefox stderr ---\n' + stderr.join('').slice(-2000))
  } finally {
    await shutdown(proc, server, profile)
  }
  // Exit **explicitly**. Even after the cleanup above, an open handle keeps Bun's event loop
  // alive — the BiDi WebSocket is still connected, and a process that printed its summary and
  // then sits there looks exactly like a hung test run. Everything has been printed by now, so
  // there is nothing left to flush.
  process.exit(failed ? 1 : 0)
}

/**
 * Tear down the browser and the profile — **every step bounded**.
 *
 * A bare `await proc.exited` never settles on Windows: `proc.kill()` only signals the process
 * Bun spawned, and Firefox re-execs, so the real browser is a different pid that keeps its
 * content processes (and the profile directory) alive. The symptom was the worst kind: the
 * summary printed "✓ all checks passed" and the command then waited forever, leaving a dozen
 * `firefox.exe` behind — indistinguishable from a slow run.
 */
async function shutdown(
  proc: ReturnType<typeof Bun.spawn>,
  server: {stop: () => void},
  profile: string,
): Promise<void> {
  const STEP_TIMEOUT = 3000

  proc.kill()
  await Promise.race([proc.exited, Bun.sleep(STEP_TIMEOUT)])

  // Take the whole tree down by pid first. `taskkill /T` because content processes hang off it.
  if (process.platform === 'win32') {
    Bun.spawnSync(['taskkill', '/PID', String(proc.pid), '/T', '/F'], {
      stdout: 'ignore',
      stderr: 'ignore',
    })
  } else {
    proc.kill('SIGKILL')
  }
  await Promise.race([proc.exited, Bun.sleep(STEP_TIMEOUT)])

  // **The pid above is usually the launcher, not the browser.** Firefox on Windows re-execs
  // itself to load the profile, so the process holding it has a different pid — the launch
  // handle exits cleanly while the real browser keeps running with its content processes. The
  // one thing every one of them shares is the `-profile <dir>` argument, so that is what to match
  // on. Without this step a run leaves a dozen `firefox.exe` behind.
  killByProfile(profile)
  await Bun.sleep(500)

  server.stop()

  // Removing the profile can block on Windows while a handle is still open. It lives under the
  // system temp directory, so giving up on it is harmless — but waiting forever is not.
  await Promise.race([
    rm(profile, {recursive: true, force: true}).catch(() => {}),
    Bun.sleep(STEP_TIMEOUT),
  ])
}

/**
 * Kill every browser process started with `-profile <profile>`.
 *
 * Matched by the profile path instead of by pid: Firefox re-execs on startup, so the pid the
 * harness holds is the **launcher**, while the browser that really holds the profile is a
 * different process with its own content processes. The profile directory is unique per run,
 * which makes it a reliable key — and it is also why this cannot touch the user's own browser.
 *
 * Best effort on purpose: an unreadable process list must not fail the run, and a leftover
 * browser under the temp directory is not worth an error.
 */
function killByProfile(profile: string): void {
  try {
    if (process.platform === 'win32') {
      Bun.spawnSync(
        [
          'powershell',
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          'Get-CimInstance Win32_Process -Filter "name=\'firefox.exe\'" | ' +
            'Where-Object { $_.CommandLine -and $_.CommandLine.Contains($env:MDV_FF_PROFILE) } | ' +
            'ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }',
        ],
        {env: {...process.env, MDV_FF_PROFILE: profile}, stdout: 'ignore', stderr: 'ignore'},
      )
    } else {
      Bun.spawnSync(['pkill', '-f', profile], {stdout: 'ignore', stderr: 'ignore'})
    }
  } catch {
    /* best effort */
  }
}

await main()
