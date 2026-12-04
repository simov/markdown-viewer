import {expect, test} from 'bun:test'
import {emojinate} from '../../src/shared/emoji'

test('emojinate turns a shortcode into an image', () => {
  const html = emojinate(':smile:')
  expect(html).toContain('<img class="emojione"')
  expect(html).toContain('alt=":smile:"')
})

test('emojinate does not replace shortcodes inside a code block', () => {
  expect(emojinate('<code>:smile:</code>')).not.toContain('<img class="emojione"')
})

test('emojinate keeps an unknown shortcode as-is', () => {
  expect(emojinate(':not-an-emoji:')).toBe(':not-an-emoji:')
})
