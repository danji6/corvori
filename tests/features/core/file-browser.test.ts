/// <reference types="bun-types" />
import { fileNameStemLength, looksLikePath, matchesExtension, normalizeExtensions, splitPathForCompletion, validateEntryName } from '@cv/core/fs/browser'
import { describe, expect, test } from 'bun:test'

describe('validateEntryName', () => {
  test('accepts ordinary file and folder names', () => {
    expect(validateEntryName('notes')).toBeNull()
    expect(validateEntryName('report.2026.md')).toBeNull()
    expect(validateEntryName('.env')).toBeNull()
  })

  test('rejects empty, dot-relative, separator, and oversized names', () => {
    expect(validateEntryName('   ')).toBe('Name is required')
    expect(validateEntryName('.')).toBe('Invalid name')
    expect(validateEntryName('..')).toBe('Invalid name')
    expect(validateEntryName('a/b')).toBe('Name cannot contain path separators')
    expect(validateEntryName('a\\b')).toBe('Name cannot contain path separators')
    expect(validateEntryName('a\0b')).toBe('Name cannot contain path separators')
    expect(validateEntryName('a'.repeat(256))).toBe('Name is too long')
  })
})

describe('extension filtering', () => {
  test('normalizes extensions and matches case-insensitively', () => {
    const exts = normalizeExtensions(['json', '.ZIP', 'JSON', ''])
    expect(exts).toEqual(['.json', '.zip'])
    expect(matchesExtension('config.JSON', exts)).toBe(true)
    expect(matchesExtension('archive.zip', exts)).toBe(true)
    expect(matchesExtension('readme.md', exts)).toBe(false)
    expect(matchesExtension('anything', [])).toBe(true)
  })
})

describe('path detection and splitting', () => {
  test('distinguishes path prefixes from fuzzy keywords', () => {
    expect(looksLikePath('/')).toBe(true)
    expect(looksLikePath('~')).toBe(true)
    expect(looksLikePath('~/proj')).toBe(true)
    expect(looksLikePath('C:\\Users')).toBe(true)
    expect(looksLikePath('foo/bar')).toBe(true)
    expect(looksLikePath('prject')).toBe(false)
    expect(looksLikePath('')).toBe(false)
  })

  test('splits POSIX, home, and Windows paths into parent dir and prefix', () => {
    expect(splitPathForCompletion('/')).toEqual({ dir: '/', prefix: '' })
    expect(splitPathForCompletion('/ho')).toEqual({ dir: '/', prefix: 'ho' })
    expect(splitPathForCompletion('/home/user/')).toEqual({
      dir: '/home/user',
      prefix: '',
    })
    expect(splitPathForCompletion('/home/user/pro')).toEqual({
      dir: '/home/user',
      prefix: 'pro',
    })
    expect(splitPathForCompletion('~')).toEqual({ dir: '~', prefix: '' })
    expect(splitPathForCompletion('~/')).toEqual({ dir: '~', prefix: '' })
    expect(splitPathForCompletion('~/.co')).toEqual({
      dir: '~',
      prefix: '.co',
    })
    expect(splitPathForCompletion('C:\\')).toEqual({
      dir: 'C:\\',
      prefix: '',
    })
    expect(splitPathForCompletion('C:\\Users\\al')).toEqual({
      dir: 'C:\\Users',
      prefix: 'al',
    })
    expect(splitPathForCompletion('prject')).toBeNull()
  })
})

describe('rename selection helpers', () => {
  test('selects filename stem for files while keeping directories and dotfiles intact', () => {
    expect(fileNameStemLength('report.md', 'file')).toBe(6)
    expect(fileNameStemLength('archive.tar.gz', 'file')).toBe(11)
    expect(fileNameStemLength('.gitignore', 'file')).toBe(10)
    expect(fileNameStemLength('folder.v2', 'directory')).toBe(9)
  })
})
