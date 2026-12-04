/**
 * Locate the browser executables (shared by both harnesses).
 *
 * These scripts used to be Windows-only — the paths were hard-coded to
 * `C:/Program Files/Google/Chrome/Application/chrome.exe`. For an upstream maintainer (mostly
 * on Linux / macOS) that simply does not run, so the lookup is platform-aware and allows an
 * environment variable override.
 *
 * Priority: **environment variable > platform default paths > the command name on PATH**.
 *
 * The error thrown when nothing is found has to be directly actionable — "set
 * CHROME_PATH=<path>" is more useful than "Chrome not found".
 */
import {existsSync} from 'node:fs'
import {createServer} from 'node:net'

/**
 * Ask for a currently free port.
 *
 * Both harnesses used to use **hard-coded** debugging ports (9333 / 9445). A browser that did
 * not exit cleanly (Ctrl+C, closing the terminal, `kill -9` — none of them run `finally`) keeps
 * the port occupied, and the next run simply cannot connect — the only "fix" being to go kill
 * a process.
 *
 * Picking a free port every time means a leftover process **no longer conflicts**, so nothing
 * has to be killed at all. The port is requested from the kernel (`bind :0`) and released
 * immediately, then handed to the browser.
 */
export async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer()
    server.on('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      const port = typeof address === 'object' && address ? address.port : 0
      server.close(() => (port ? resolve(port) : reject(new Error('could not get a free port'))))
    })
  })
}

/** The default installation paths per platform. */
const CHROME_PATHS: Record<string, string[]> = {
  win32: [
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
    `${process.env.LOCALAPPDATA ?? ''}/Google/Chrome/Application/chrome.exe`,
  ],
  darwin: ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'],
  linux: [
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ],
}

const FIREFOX_PATHS: Record<string, string[]> = {
  win32: [
    'C:/Program Files/Mozilla Firefox/firefox.exe',
    'C:/Program Files (x86)/Mozilla Firefox/firefox.exe',
  ],
  darwin: ['/Applications/Firefox.app/Contents/MacOS/firefox'],
  linux: ['/usr/bin/firefox', '/usr/bin/firefox-esr', '/snap/bin/firefox'],
}

/** Candidate command names on PATH (the last resort). */
const CHROME_COMMANDS = ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser', 'chrome']
const FIREFOX_COMMANDS = ['firefox', 'firefox-esr']

function findBrowser(
  envVar: string,
  paths: Record<string, string[]>,
  commands: string[],
  label: string,
): string {
  const override = process.env[envVar]
  if (override) {
    if (!existsSync(override)) {
      throw new Error(`${envVar} points at a file that does not exist: ${override}`)
    }
    return override
  }

  for (const path of paths[process.platform] ?? []) {
    if (path && existsSync(path)) return path
  }

  for (const command of commands) {
    const found = Bun.which(command)
    if (found) return found
  }

  throw new Error(
    `cannot find ${label}. Set ${envVar}=<path to the executable>, or add it to PATH.\n` +
      `default paths tried: ${(paths[process.platform] ?? []).join(', ') || '(none for this platform)'}\n` +
      `commands tried: ${commands.join(', ')}`,
  )
}

/** The Chrome executable. Override with `CHROME_PATH`. */
export function chromePath(): string {
  return findBrowser('CHROME_PATH', CHROME_PATHS, CHROME_COMMANDS, 'Chrome')
}

/** The Firefox executable. Override with `FIREFOX_PATH`. */
export function firefoxPath(): string {
  return findBrowser('FIREFOX_PATH', FIREFOX_PATHS, FIREFOX_COMMANDS, 'Firefox')
}
