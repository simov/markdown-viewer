/**
 * Strip the Markdown frontmatter and pull out the title. Pure function.
 *
 * Ported from the frontmatter closure in the old `content/index.js` — the difference is
 * that the old one also set `document.title`; this one only returns the title and the
 * caller sets it.
 */

export type Frontmatter = {
  markdown: string
  title?: string
}

export function stripFrontmatter(markdown: string): Frontmatter {
  // YAML: --- ... ---
  const yaml = /^-{3}([\s\S]+?)-{3}\n?/.exec(markdown)
  if (yaml) {
    const title = /title: (?:'|")*(.*)(?:'|")*/.exec(yaml[1])
    return {
      markdown: markdown.slice(yaml[0].length),
      title: title ? title[1] : undefined,
    }
  }

  // TOML: +++ ... +++
  const toml = /^\+{3}([\s\S]+?)\+{3}\n?/.exec(markdown)
  if (toml) {
    const title = /title = (?:'|"|`)*(.*)(?:'|"|`)*/.exec(toml[1])
    return {
      markdown: markdown.slice(toml[0].length),
      title: title ? title[1] : undefined,
    }
  }

  return {markdown, title: undefined}
}
