import { LanguageDescription, type LanguageSupport } from '@codemirror/language'
import { languages } from '@codemirror/language-data'

const EXTENSION_ALIASES: Record<string, string> = {
  mts: 'file.ts',
  cts: 'file.ts',
  mjs: 'file.js',
  cjs: 'file.js',
  jsonc: 'file.json',
  json5: 'file.json',
  mdx: 'file.md',
  zsh: 'file.sh',
  fish: 'file.sh',
  env: 'file.sh',
}

function normalizedFilename(path: string): string {
  const base = path.split(/[\\/]/).pop() ?? path
  const dot = base.lastIndexOf('.')
  if (dot <= 0 || dot === base.length - 1) return base
  const ext = base.slice(dot + 1).toLowerCase()
  return EXTENSION_ALIASES[ext] ?? base
}

/** Dynamically loads the CodeMirror language support matching a filename. */
export async function loadCodeMirrorLanguage(
  filename?: string,
): Promise<LanguageSupport | null> {
  if (!filename) return null
  const desc = LanguageDescription.matchFilename(
    languages,
    normalizedFilename(filename),
  )
  if (!desc) return null
  return desc.load()
}
