/// <reference types="bun-types" />
import { userShellEnvironment } from '@cv/sidecar/shell/environment'
import { shellInvocation } from '@cv/sidecar/shell/system-shell'
import { describe, expect, test } from 'bun:test'

/** Paths, not bare names, so nothing depends on the host's own PATH. */
const POSIX = '/usr/bin/bash'
const POWERSHELL = 'C:\\Program Files\\PowerShell\\7\\pwsh.exe'
const CMD = 'C:\\Windows\\System32\\cmd.exe'

test('shell jobs omit unset variables before PTY serialization', () => {
  const cache = process.env.XDG_CACHE_HOME
  try {
    delete process.env.XDG_CACHE_HOME
    const env = userShellEnvironment({ AGENT_DIR: undefined, SESSION_DIR: '/session' })
    expect(Object.keys(env)).not.toContain('XDG_CACHE_HOME')
    expect(Object.keys(env)).not.toContain('AGENT_DIR')
    expect(env.SESSION_DIR).toBe('/session')

    process.env.XDG_CACHE_HOME = '/cache'
    expect(userShellEnvironment().XDG_CACHE_HOME).toBe('/cache')
  } finally {
    if (cache === undefined) delete process.env.XDG_CACHE_HOME
    else process.env.XDG_CACHE_HOME = cache
  }
})

describe('shellInvocation', () => {
  test('picks the invocation style from the program name', () => {
    expect(shellInvocation('echo hi', POSIX)).toEqual({
      file: POSIX,
      args: ['-lc', 'echo hi'],
    })
    expect(shellInvocation('echo hi', CMD)).toEqual({
      file: CMD,
      args: ['/d', '/s', '/c', 'echo hi'],
    })
  })

  test('encodes for PowerShell, which would otherwise re-parse the quoting', () => {
    const { file, args } = shellInvocation('Write-Output "a b"', POWERSHELL)

    expect(file).toBe(POWERSHELL)
    expect(args.slice(0, 4)).toEqual([
      '-NoProfile',
      '-ExecutionPolicy',
      'Bypass',
      '-EncodedCommand',
    ])
    expect(Buffer.from(args[4], 'base64').toString('utf16le')).toBe(
      'Write-Output "a b"',
    )
  })

  test('names the shell it could not find, rather than failing at spawn', () => {
    expect(() => shellInvocation('echo hi', 'definitely-not-a-shell')).toThrow(
      'Shell not found: definitely-not-a-shell',
    )
  })

  test('an empty override falls through to the platform default', () => {
    expect(shellInvocation('echo hi', '   ').file).toBe(
      shellInvocation('echo hi').file,
    )
  })
})
