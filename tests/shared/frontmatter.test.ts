import {expect, test} from 'bun:test'
import {stripFrontmatter} from '../../src/shared/frontmatter'

test('stripFrontmatter pulls the title out of YAML frontmatter', () => {
  expect(stripFrontmatter('---\ntitle: T\n---\nbody')).toEqual({markdown: 'body', title: 'T'})
})

test('stripFrontmatter pulls the title out of TOML frontmatter', () => {
  expect(stripFrontmatter('+++\ntitle = T\n+++\nbody')).toEqual({markdown: 'body', title: 'T'})
})

test('stripFrontmatter returns the input unchanged when there is no frontmatter', () => {
  const result = stripFrontmatter('# hi\n\nbody')
  expect(result.markdown).toBe('# hi\n\nbody')
  expect(result.title).toBeUndefined()
})

test('stripFrontmatter returns no title when there is none', () => {
  const result = stripFrontmatter('---\nauthor: me\n---\nbody')
  expect(result.markdown).toBe('body')
  expect(result.title).toBeUndefined()
})
