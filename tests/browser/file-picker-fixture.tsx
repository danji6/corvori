import { FileHostProvider, useOpenAttachment } from '@/components/chat/files/file-tabs'
import { SmoothText } from '@/components/chat/messages/smooth-text'
import { RightSidebarPanel } from '@/components/chat/right-sidebar-panel'
import { FilePickerDialog } from '@/components/file-picker/file-picker-dialog'
import { FileStrip } from '@/components/ui/file-strip'
import { Sidebar } from '@/components/ui/sidebar'
import type { FileItem } from '@/hooks/file-previews'
import { ConvexQueryCacheProvider } from 'convex-helpers/react/cache'
import '@/globals.css'
import { type FileBrowserEntry, type FilePickerMode, matchesExtension, normalizeExtensions, splitPathForCompletion } from '@cv/core/fs/browser'
import { ConvexProvider, type ConvexReactClient } from 'convex/react'
import { getFunctionName } from 'convex/server'
import { useMemo, useState } from 'react'

type FsNode =
  | { kind: 'directory'; children: Map<string, FsNode> }
  | { kind: 'file' }

function createMockTree(): FsNode {
  return {
    kind: 'directory',
    children: new Map<string, FsNode>([
      [
        'workspace',
        {
          kind: 'directory',
          children: new Map<string, FsNode>([
            [
              'alpha',
              {
                kind: 'directory',
                children: new Map<string, FsNode>([
                  ['README.md', { kind: 'file' }],
                  ['config.json', { kind: 'file' }],
                ]),
              },
            ],
            ['beta', { kind: 'directory', children: new Map() }],
            ['.hidden', { kind: 'directory', children: new Map() }],
            ['notes.txt', { kind: 'file' }],
            ['package.json', { kind: 'file' }],
          ]),
        },
      ],
      [
        'projects',
        {
          kind: 'directory',
          children: new Map<string, FsNode>([
            ['corvori', { kind: 'directory', children: new Map() }],
            ['corvori-docs', { kind: 'directory', children: new Map() }],
          ]),
        },
      ],
    ]),
  }
}

function normalizePath(raw: string): string {
  const expanded = raw === '~' ? '/workspace' : raw.replace(/^~\//, '/workspace/')
  const trimmed = expanded.replace(/\/+$/, '')
  return trimmed || '/'
}

function resolveNode(
  root: FsNode,
  rawPath: string,
): { node: FsNode; parent: FsNode | null; name: string; fullPath: string } | null {
  const fullPath = normalizePath(rawPath)
  if (fullPath === '/') {
    return { node: root, parent: null, name: '', fullPath: '/' }
  }
  const parts = fullPath.split('/').filter(Boolean)
  let current: FsNode = root
  let parent: FsNode | null = null
  for (const part of parts) {
    if (current.kind !== 'directory') return null
    const next = current.children.get(part)
    if (!next) return null
    parent = current
    current = next
  }
  return { node: current, parent, name: parts.at(-1) ?? '', fullPath }
}

function listChildren(
  dirNode: Extract<FsNode, { kind: 'directory' }>,
  dirPath: string,
  options: {
    showHidden?: boolean
    includeFiles?: boolean
    extensions?: string[]
  },
): FileBrowserEntry[] {
  const exts = normalizeExtensions(options.extensions)
  const entries: FileBrowserEntry[] = []
  for (const [name, child] of dirNode.children) {
    if (!options.showHidden && name.startsWith('.')) continue
    if (child.kind === 'file') {
      if (!options.includeFiles) continue
      if (!matchesExtension(name, exts)) continue
    }
    const entryPath = dirPath === '/' ? `/${name}` : `${dirPath}/${name}`
    entries.push({ name, path: entryPath, kind: child.kind })
  }
  entries.sort((a, b) =>
    a.kind !== b.kind
      ? a.kind === 'directory'
        ? -1
        : 1
      : a.name.localeCompare(b.name)
  )
  return entries
}

function createMockClient() {
  const tree = createMockTree()

  return {
    watchQuery(reference: Parameters<typeof getFunctionName>[0]) {
      const result = getFunctionName(reference) === 'users:getProfile'
        ? { role: 'admin' }
        : { _id: 'session', workspace: { path: '/workspace' } }
      return { localQueryResult: () => result, onUpdate: () => () => {} }
    },
    async action(
      reference: Parameters<typeof getFunctionName>[0],
      args: Record<string, unknown>,
    ) {
      const name = getFunctionName(reference)

      if (name === 'actions/workspaces:listFiles') {
        return {
          files: [
            'alpha/README.md',
            'alpha/config.json',
            'notes.txt',
            'package.json',
          ],
          truncated: false,
        }
      }

      if (
        name === 'actions/workspaces:openLinkedFile'
        || name === 'actions/workspaces:openPickerFile'
      ) {
        const rawPath = String(args.path)
        const path = rawPath.startsWith('/')
          ? rawPath
          : `/workspace/${rawPath.replace(/^workspace:\/\//, '')}`
        const token = typeof args.previous === 'string'
          ? args.previous
          : crypto.randomUUID()
        return {
          kind: 'text',
          path,
          size: 4096,
          version: '1',
          token,
          writable: true,
        }
      }

      if (name === 'actions/workspaces:listDirectories') {
        const target = String(args.path ?? '/workspace')
        const found = resolveNode(tree, target)
        if (!found) {
          throw new Error(`ENOENT: no such file or directory '${target}'`)
        }
        const isFile = found.node.kind === 'file'
        const dirPath = isFile
          ? found.fullPath.slice(0, found.fullPath.lastIndexOf('/')) || '/'
          : found.fullPath
        const dirResolved = resolveNode(tree, dirPath)
        if (!dirResolved || dirResolved.node.kind !== 'directory') {
          throw new Error(`ENOTDIR: '${target}'`)
        }
        const parent = dirPath === '/'
          ? undefined
          : dirPath.slice(0, dirPath.lastIndexOf('/')) || '/'
        return {
          path: dirPath,
          parent,
          entries: listChildren(dirResolved.node, dirPath, {
            showHidden: Boolean(args.showHidden),
            includeFiles: Boolean(args.includeFiles),
            extensions: args.extensions as string[] | undefined,
          }),
          selectedPath: isFile ? found.fullPath : undefined,
        }
      }

      if (name === 'actions/workspaces:completePath') {
        const query = String(args.query ?? '')
        const split = splitPathForCompletion(query)
        if (!split) return { query, parentPath: '', entries: [] }
        const dirResolved = resolveNode(tree, split.dir)
        if (!dirResolved || dirResolved.node.kind !== 'directory') {
          return { query, parentPath: '', entries: [] }
        }
        const showHidden = Boolean(args.showHidden) || split.prefix.startsWith('.')
        const all = listChildren(dirResolved.node, dirResolved.fullPath, {
          showHidden,
          includeFiles: Boolean(args.includeFiles),
          extensions: args.extensions as string[] | undefined,
        })
        const needle = split.prefix.toLowerCase()
        const entries = needle
          ? all.filter((entry) => entry.name.toLowerCase().includes(needle))
          : all
        return { query, parentPath: dirResolved.fullPath, entries }
      }

      if (name === 'actions/workspaces:createDirectory') {
        const parentPath = String(args.parentPath)
        const entryName = String(args.name)
        const parent = resolveNode(tree, parentPath)
        if (!parent || parent.node.kind !== 'directory') {
          throw new Error(`ENOENT: '${parentPath}'`)
        }
        if (parent.node.children.has(entryName)) {
          throw new Error('EEXIST: An item with that name already exists')
        }
        parent.node.children.set(entryName, {
          kind: 'directory',
          children: new Map(),
        })
        const createdPath = parent.fullPath === '/'
          ? `/${entryName}`
          : `${parent.fullPath}/${entryName}`
        return { name: entryName, path: createdPath, kind: 'directory' }
      }

      if (name === 'actions/workspaces:renameEntry') {
        const target = String(args.path)
        const newName = String(args.newName)
        const found = resolveNode(tree, target)
        if (!found || !found.parent || found.parent.kind !== 'directory') {
          throw new Error(`ENOENT: '${target}'`)
        }
        if (found.parent.children.has(newName) && newName !== found.name) {
          throw new Error('EEXIST: An item with that name already exists')
        }
        found.parent.children.delete(found.name)
        found.parent.children.set(newName, found.node)
        const parentPath = found.fullPath.slice(0, found.fullPath.lastIndexOf('/')) || '/'
        const renamedPath = parentPath === '/'
          ? `/${newName}`
          : `${parentPath}/${newName}`
        return { name: newName, path: renamedPath, kind: found.node.kind }
      }

      if (name === 'actions/workspaces:deleteEntry') {
        const target = String(args.path)
        const found = resolveNode(tree, target)
        if (!found || !found.parent || found.parent.kind !== 'directory') {
          throw new Error(`ENOENT: '${target}'`)
        }
        found.parent.children.delete(found.name)
        return { deleted: found.fullPath }
      }

      throw new Error(`Unsupported fixture action: ${name}`)
    },
  } as unknown as ConvexReactClient
}

/** Interactive browser fixture exercising directory, file, and any picker modes. */
export function FilePickerFixture() {
  const client = useMemo(() => createMockClient(), [])
  const [open, setOpen] = useState(false)
  const [mode, setMode] = useState<FilePickerMode>('directory')
  const [extensions, setExtensions] = useState<string[] | undefined>(undefined)
  const [selected, setSelected] = useState('')

  if (new URLSearchParams(location.search).has('viewer')) {
    return (
      <ConvexProvider client={client}>
        <ConvexQueryCacheProvider>
          <FileHostProvider>
            <Sidebar.Shell className='h-dvh'>
              <main className='min-w-0 flex-1 space-y-4 p-4'>
                <SmoothText
                  agentLinks
                  part={{
                    type: 'text',
                    text:
                      '[Section](/workspace/notes.txt:275-290) [Start](/workspace/notes.txt:2) [All](/workspace/notes.txt) [Readme](/workspace/alpha/README.md) [Readme range](/workspace/alpha/README.md:3-4) [Readme item](/workspace/alpha/README.md:6)',
                  }}
                />
                <SmoothText
                  agentLinks
                  part={{
                    type: 'text',
                    state: 'streaming',
                    text: '[Gone](/workspace/notes.txt:500)',
                  }}
                />
                <FixtureAttachments />
              </main>
              <Sidebar side='right' width={80} defaultCollapsed={false}>
                <RightSidebarPanel
                  session='Session'
                  resize={{ initial: 520, save: () => {} }}
                />
              </Sidebar>
            </Sidebar.Shell>
          </FileHostProvider>
        </ConvexQueryCacheProvider>
      </ConvexProvider>
    )
  }

  function openPicker(nextMode: FilePickerMode, nextExtensions?: string[]) {
    setMode(nextMode)
    setExtensions(nextExtensions)
    setOpen(true)
  }

  return (
    <ConvexProvider client={client}>
      <div className='flex flex-wrap gap-2 p-4'>
        <button onClick={() => openPicker('directory')}>Pick directory</button>
        <button onClick={() => openPicker('file')}>Pick file</button>
        <button onClick={() => openPicker('file', ['.json'])}>
          Pick JSON file
        </button>
        <button onClick={() => openPicker('any')}>Pick any</button>
      </div>
      <output aria-label='Selected path'>{selected}</output>
      <FilePickerDialog
        open={open}
        onOpenChange={setOpen}
        mode={mode}
        extensions={extensions}
        onSelect={setSelected}
      />
    </ConvexProvider>
  )
}

function FixtureAttachments() {
  const openAttachment = useOpenAttachment()
  const files = useMemo<FileItem[]>(
    () => [
      {
        id: 'att-txt',
        url: 'data:text/plain;charset=utf-8,some%20text',
        file: new File(['some text'], 'snippet.txt', { type: 'text/plain' }),
        originalFile: new File(['some text'], 'snippet.txt', { type: 'text/plain' }),
        byteLength: 9,
      },
      {
        id: 'att-md',
        url: 'data:text/markdown;charset=utf-8,%23%20Attached%20Doc',
        file: new File(['# Attached Doc'], 'attached.md', { type: 'text/markdown' }),
        originalFile: new File(['# Attached Doc'], 'attached.md', {
          type: 'text/markdown',
        }),
        byteLength: 14,
      },
    ],
    [],
  )
  return (
    <FileStrip
      files={files}
      onOpenTextFile={openAttachment}
      noAnimation
      className='p-0'
    />
  )
}
