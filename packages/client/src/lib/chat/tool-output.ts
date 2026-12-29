import type { ReadAttachmentInput } from '@cv/core/types'
import type { ToolUIPart } from 'ai'

export type ReadFileOutput = {
  path: string
  content?: string
  nextByteOffset?: number
  totalLines?: number
  offset?: number
  truncated?: boolean
}

export type FileMutationOutput = {
  path: string
  diff?: string
  edits?: number
  bytes?: number
  checkpointId?: string
}

export function parseOutputValue<T extends object>(
  output: unknown,
): T | undefined {
  if (output && typeof output === 'object') return output as T
  if (typeof output !== 'string') return undefined

  try {
    const parsed: unknown = JSON.parse(output)
    if (parsed && typeof parsed === 'object') return parsed as T
  } catch {
    // Raw text output, e.g. tool failures
  }

  return undefined
}

export function parseToolOutput<T extends object>(
  part: ToolUIPart,
): T | undefined {
  if (part.state !== 'output-available') return undefined
  return parseOutputValue<T>(part.output)
}

type AttachmentResult = {
  kind?: string
  from?: 'end'
  offset?: number
  endOffset?: number
  content?: string
  matches?: AttachmentSearchHit[]
}

export type AttachmentSearchHit = {
  line?: number
  lineFromEnd?: number
  preview: string
  previewClipped?: boolean
}

export function attachmentToolActivity(part: ToolUIPart) {
  const input = part.input as Partial<ReadAttachmentInput> | undefined
  const output = parseToolOutput<AttachmentResult>(part)
  const search = output?.kind === 'search' || typeof input?.pattern === 'string'
  const fromEnd = (output?.from ?? input?.from) === 'end'
  const action = search ? 'search attachment' : 'read attachment'
  return { label: fromEnd ? `${action} from end` : action, output }
}

const EXTENSION_LANGS: Record<string, string> = {
  ts: 'typescript',
  mts: 'typescript',
  cts: 'typescript',
  tsx: 'tsx',
  js: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  jsx: 'jsx',
  json: 'json',
  jsonc: 'jsonc',
  css: 'css',
  scss: 'scss',
  less: 'less',
  html: 'html',
  py: 'python',
  sh: 'bash',
  bash: 'bash',
  zsh: 'zsh',
  fish: 'fish',
  ps1: 'powershell',
  yml: 'yaml',
  yaml: 'yaml',
  md: 'markdown',
  sql: 'sql',
  xml: 'xml',
  svg: 'xml',
  java: 'java',
  kt: 'kotlin',
  lua: 'lua',
  rs: 'rust',
  c: 'c',
  h: 'c',
  cpp: 'cpp',
  hpp: 'cpp',
  cs: 'csharp',
  go: 'go',
  php: 'php',
  swift: 'swift',
  rb: 'ruby',
  dart: 'dart',
}

export function languageFromPath(path: string | undefined): string | undefined {
  const base = path?.split(/[\\/]/).pop()?.toLowerCase()
  const dot = base ? base.lastIndexOf('.') : -1
  if (!base || dot <= 0 || dot === base.length - 1) return undefined
  return EXTENSION_LANGS[base.slice(dot + 1)]
}
