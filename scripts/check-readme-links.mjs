#!/usr/bin/env node

import { execFileSync } from 'node:child_process'
import { lstatSync, readFileSync, realpathSync } from 'node:fs'
import { extname, relative, resolve } from 'node:path'

const root = realpathSync(resolve(import.meta.dirname, '..'))
const readme = 'README.md'
const tracked = new Set()
const directories = new Set([''])
const entries = execFileSync('git', ['ls-files', '--stage', '-z'], { cwd: root, encoding: 'utf8' })
for (const entry of entries.split('\0')) {
  if (!/^100(?:644|755) /.test(entry)) continue
  const path = entry.slice(entry.indexOf('\t') + 1)
  tracked.add(path)
  for (let slash = path.lastIndexOf('/'); slash > 0; slash = path.lastIndexOf('/', slash - 1)) {
    directories.add(path.slice(0, slash))
  }
}

function regularFile(path) {
  if (!tracked.has(path)) return false
  const target = resolve(root, path)
  return lstatSync(target, { throwIfNoEntry: false })?.isFile() && realpathSync(target) === target
}

function markdown(path) {
  return readFileSync(resolve(root, path), 'utf8')
    .replaceAll('\r\n', '\n')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/^ {0,3}(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:^ {0,3}\1[ \t]*$|(?![\s\S]))/gm, '')
}

const anchorCache = new Map()
function anchors(path) {
  if (!anchorCache.has(path)) {
    const text = markdown(path)
    const headings = new Set()
    const headingPattern = /^ {0,3}(?:#{1,6}[ \t]+(.+)|(\S[^\n]*)\n {0,3}(?:=+|-+)[ \t]*)$/gm
    for (const [, atx, setext] of text.matchAll(headingPattern)) {
      const heading = atx ? atx.replace(/[ \t]+#+\s*$/, '') : setext
      const base = heading
        .trim()
        .toLowerCase()
        .replace(/[^\p{L}\p{M}\p{N}_ -]/gu, '')
        .replaceAll(' ', '-')
      let id = base
      for (let n = 1; headings.has(id); n++) id = `${base}-${n}`
      headings.add(id)
    }
    for (const [, a, b, c] of text.matchAll(/<[^>]*\s(?:id|name)\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))/gi)) {
      headings.add(a ?? b ?? c)
    }
    anchorCache.set(path, headings)
  }
  return anchorCache.get(path)
}

if (!regularFile(readme)) throw new Error('README.md must be a tracked regular file')
const text = markdown(readme).replace(/`+[^`\n]+`+/g, '')
const links = new Set()
const destination =
  /(?:\]\(\s*|^ {0,3}\[[^\]\n]+\]:[ \t]*)(<[^>\n]+>|(?:[^\s()]|\([^\s()]*\))+)(?=[\s)]|$)/gm
for (const [, target] of text.matchAll(destination)) {
  links.add(target.startsWith('<') ? target.slice(1, -1) : target)
}
for (const [tag] of text.matchAll(/<(?:a|img)\b[^>]*>/gi)) {
  for (const [, a, b, c] of tag.matchAll(/\s(?:href|src)\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))/gi)) {
    links.add(a ?? b ?? c)
  }
}

for (const link of links) {
  if (/^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(link)) continue
  const [, pathname, fragment] = /^([^?#]*)(?:\?[^#]*)?(?:#(.*))?$/.exec(
    link.trim().replaceAll('&amp;', '&'),
  )
  const path = pathname
    ? relative(root, resolve(root, decodeURIComponent(pathname).replace(/^\/+/, '')))
    : readme
  if (directories.has(path)) continue
  if (regularFile(path)) {
    if (!fragment || extname(path).toLowerCase() !== '.md') continue
    if (anchors(path).has(decodeURIComponent(fragment))) continue
  }
  console.error(`README.md: unresolved local reference ${JSON.stringify(link)}`)
  process.exitCode = 1
}
