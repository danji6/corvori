import { extractErrorMessage } from '@/lib/errors'
import { toastError } from '@/lib/notifications'
import { readTextPreview } from '@/lib/text-file-preview'
import { normalizeToLf, stripBom } from '@cv/core/workspace/edit'
import { isMarkdownPath, VIEWER_EDIT_MAX_BYTES, VIEWER_PATH, type ViewerDocument, type ViewerFile, type ViewerSaveResult } from '@cv/core/workspace/viewer'
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'

import type { AttachmentFileTab, FileTab, FileViewMode, HostFileTab } from './file-tabs'

export type DocumentLoadState =
  | { status: 'loading' }
  | { status: 'paged'; reason?: string }
  | { status: 'error'; message: string }
  | {
    status: 'ready'
    content: string
    diskContent: string
    diskVersion?: string
    trailingNewline: boolean
    writable: boolean
    readonlyReason?: 'too-large' | 'permissions' | 'attachment'
    /** Incremented when disk content is reloaded into an already-mounted editor. */
    reloadKey: number
  }

export type UseFileDocumentOptions = {
  tab: FileTab
  file?: ViewerFile
  missing?: boolean
  onDirtyChange: (dirty: boolean) => void
  onSaved: (version: string, size: number) => void
  onReauthorize: () => Promise<ViewerFile>
}

export function isMarkdownTab(tab: FileTab): boolean {
  if (isMarkdownPath(tab.path)) return true
  const media = tab.source === 'attachment'
    ? tab.mediaType?.split(';', 1)[0]?.toLowerCase()
    : undefined
  return media === 'text/markdown' || media === 'text/x-markdown'
}

function formatRichForSave(markdown: string, trailingNewline: boolean): string {
  if (!markdown) return ''
  return trailingNewline && !markdown.endsWith('\n')
    ? markdown + '\n'
    : markdown
}

async function fetchFullHostDocument(
  token: string,
  signal: AbortSignal,
): Promise<ViewerDocument | { fallback: 'paged'; reason: string }> {
  const response = await fetch(`${VIEWER_PATH}${token}/content?full=1`, { signal })
  if (response.status === 413) {
    return {
      fallback: 'paged',
      reason: 'Files larger than 1 MB open in read-only paged view.',
    }
  }
  if (response.status === 422) {
    const body = await response.json().catch(() => null) as { error?: string } | null
    return {
      fallback: 'paged',
      reason: body?.error ?? 'File opened in read-only paged view.',
    }
  }
  if (!response.ok) {
    throw new Error('This file changed or expired. Refresh to reload.')
  }
  return await response.json() as ViewerDocument
}

async function readFullAttachmentDocument(
  source: File | string,
  signal: AbortSignal,
): Promise<
  { content: string; trailingNewline: boolean } | { fallback: 'paged'; reason: string }
> {
  if (source instanceof File) {
    if (source.size > VIEWER_EDIT_MAX_BYTES) {
      return {
        fallback: 'paged',
        reason: 'Files larger than 1 MB open in read-only paged view.',
      }
    }
    const bytes = new Uint8Array(await source.arrayBuffer())
    signal.throwIfAborted()
    if (bytes.includes(0)) {
      return { fallback: 'paged', reason: 'File opened in read-only paged view.' }
    }
    try {
      const decoded = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
      const content = normalizeToLf(stripBom(decoded).text)
      return { content, trailingNewline: content.endsWith('\n') }
    } catch {
      return {
        fallback: 'paged',
        reason: 'File contains non-UTF-8 bytes and opened in read-only paged view.',
      }
    }
  }

  try {
    const preview = await readTextPreview(source, signal, VIEWER_EDIT_MAX_BYTES, {
      fatal: true,
    })
    if (preview.truncated) {
      return {
        fallback: 'paged',
        reason: 'Files larger than 1 MB open in read-only paged view.',
      }
    }
    const content = normalizeToLf(stripBom(preview.text).text)
    return { content, trailingNewline: content.endsWith('\n') }
  } catch (error) {
    if (error instanceof TypeError) {
      return {
        fallback: 'paged',
        reason: 'File contains non-UTF-8 bytes and opened in read-only paged view.',
      }
    }
    throw error
  }
}

type PutOutcome =
  | { ok: true; saved: ViewerSaveResult }
  | { ok: false; status: number; error: string; version?: string }

async function putDocument(
  token: string,
  content: string,
  expectedVersion: string,
  force: boolean,
): Promise<PutOutcome> {
  const response = await fetch(`${VIEWER_PATH}${token}/content`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ content, expectedVersion, ...(force && { force: true }) }),
  })
  if (response.ok) {
    return { ok: true, saved: (await response.json()) as ViewerSaveResult }
  }
  const body = await response.json().catch(() => null) as {
    error?: string
    version?: string
  } | null
  return {
    ok: false,
    status: response.status,
    error: body?.error ?? 'Failed to save file.',
    version: body?.version,
  }
}

function initialViewMode(tab: FileTab, markdown: boolean): FileViewMode {
  if (!markdown) return 'source'
  return tab.draft.viewMode ?? 'rich'
}

/** Manages full-document loading, TipTap/CodeMirror mode sync, saving, and external change conflicts. */
export function useFileDocument({
  tab,
  file,
  missing,
  onDirtyChange,
  onSaved,
  onReauthorize,
}: UseFileDocumentOptions) {
  const markdown = isMarkdownTab(tab)
  const [doc, setDoc] = useState<DocumentLoadState>({ status: 'loading' }) // dprint-ignore
  const [viewMode, setViewModeState] = useState<FileViewMode>(() => initialViewMode(tab, markdown)) // dprint-ignore
  const [lineWrapping, setLineWrappingState] = useState(() => tab.draft.lineWrapping ?? false)
  const [dirty, setDirtyState] = useState(() => tab.dirty)
  const [saving, setSaving] = useState(false)
  const [savedNotice, setSavedNotice] = useState(false)
  const [externalConflict, setExternalConflict] = useState(false)
  const [attempt, setAttempt] = useState(0)

  const docRef = useRef(doc)
  const dirtyRef = useRef(dirty)
  const viewModeRef = useRef(viewMode)
  useLayoutEffect(() => {
    docRef.current = doc
    dirtyRef.current = dirty
    viewModeRef.current = viewMode
  })

  // Latest text for each mode; richBaseline tracks TipTap's own serialization of clean content.
  const sourceTextRef = useRef(tab.draft.content ?? '')
  const richTextRef = useRef(tab.draft.content ?? '')
  const richBaselineRef = useRef<string | null>(null)
  const loadedVersionRef = useRef<string | undefined>(tab.draft.baseVersion)
  const savedTimerRef = useRef<ReturnType<typeof setTimeout>>(undefined)

  const setDirty = useCallback((next: boolean) => {
    dirtyRef.current = next
    setDirtyState(next)
    onDirtyChange(next)
  }, [onDirtyChange])

  useEffect(() => () => clearTimeout(savedTimerRef.current), [])

  // Load or reconcile document whenever the backing source or file version changes.
  useEffect(() => {
    if (tab.source === 'attachment') return loadAttachment(tab)
    if (!file || file.kind !== 'text') return
    return loadHost(tab, file)

    function loadAttachment(attachment: AttachmentFileTab) {
      if (attachment.byteLength && attachment.byteLength > VIEWER_EDIT_MAX_BYTES) {
        setDoc({
          status: 'paged',
          reason: 'Files larger than 1 MB open in read-only paged view.',
        })
        return
      }

      const controller = new AbortController()
      setDoc({ status: 'loading' })

      void readFullAttachmentDocument(attachment.sourceData, controller.signal)
        .then((result) => {
          if (controller.signal.aborted) return
          if ('fallback' in result) {
            setDoc({ status: 'paged', reason: result.reason })
            return
          }
          sourceTextRef.current = result.content
          richTextRef.current = result.content
          richBaselineRef.current = null
          setDoc({
            status: 'ready',
            content: result.content,
            diskContent: result.content,
            trailingNewline: result.trailingNewline,
            writable: false,
            readonlyReason: 'attachment',
            reloadKey: 0,
          })
        })
        .catch((error) => {
          if (controller.signal.aborted) return
          setDoc({ status: 'error', message: extractErrorMessage(error) })
        })

      return () => controller.abort()
    }

    function loadHost(hostTab: HostFileTab, viewerFile: ViewerFile) {
      if (
        viewerFile.readonlyReason === 'too-large'
        || viewerFile.size > VIEWER_EDIT_MAX_BYTES
      ) {
        setDoc({
          status: 'paged',
          reason: 'Files larger than 1 MB open in read-only paged view.',
        })
        return
      }

      const current = docRef.current
      // Already loaded this exact disk version — only sync writable flag if needed.
      if (current.status === 'ready' && loadedVersionRef.current === viewerFile.version) {
        const nextWritable = viewerFile.writable !== false
        if (current.writable !== nextWritable) {
          setDoc({
            ...current,
            writable: nextWritable,
            readonlyReason: viewerFile.readonlyReason,
          })
        }
        return
      }

      // Disk changed while user has unsaved edits: preserve edits and show conflict banner.
      if (current.status === 'ready' && dirtyRef.current) {
        setExternalConflict(true)
        return
      }

      const controller = new AbortController()
      if (current.status !== 'ready') setDoc({ status: 'loading' })

      void fetchFullHostDocument(viewerFile.token, controller.signal).then((result) => {
        if (controller.signal.aborted) return
        if ('fallback' in result) {
          setDoc({ status: 'paged', reason: result.reason })
          return
        }

        const hasRestoredDraft = hostTab.dirty
          && hostTab.draft.content !== undefined
        const draftStale = hasRestoredDraft
          && hostTab.draft.baseVersion !== undefined
          && hostTab.draft.baseVersion !== result.version
        if (draftStale) setExternalConflict(true)

        const initial = hasRestoredDraft ? hostTab.draft.content! : result.content
        loadedVersionRef.current = hasRestoredDraft && hostTab.draft.baseVersion
          ? hostTab.draft.baseVersion
          : result.version
        hostTab.patchDraft({ trailingNewline: result.trailingNewline })
        sourceTextRef.current = initial
        richTextRef.current = initial
        richBaselineRef.current = null

        setDoc((prev) => ({
          status: 'ready',
          content: initial,
          diskContent: result.content,
          diskVersion: loadedVersionRef.current,
          trailingNewline: result.trailingNewline,
          writable: viewerFile.writable !== false,
          readonlyReason: viewerFile.readonlyReason,
          reloadKey: prev.status === 'ready' ? prev.reloadKey + 1 : 0,
        }))
      }).catch((error) => {
        if (controller.signal.aborted) return
        if (docRef.current.status !== 'ready') {
          setDoc({ status: 'error', message: extractErrorMessage(error) })
        }
      })

      return () => controller.abort()
    }
  }, [tab, file, attempt])

  const handleRichBaseline = useCallback((baselineMarkdown: string) => {
    // Only record a clean baseline when entering rich mode without unsaved edits.
    if (!dirtyRef.current) {
      richBaselineRef.current = baselineMarkdown
      richTextRef.current = baselineMarkdown
    }
  }, [])

  const syncRichBaseline = useCallback((baselineMarkdown: string) => {
    richBaselineRef.current = baselineMarkdown
    richTextRef.current = baselineMarkdown
  }, [])

  const handleRichChange = useCallback((nextMarkdown: string) => {
    richTextRef.current = nextMarkdown
    const current = docRef.current
    if (current.status !== 'ready' || !current.writable) return

    const formatted = formatRichForSave(nextMarkdown, current.trailingNewline)
    const isClean = richBaselineRef.current !== null
      ? nextMarkdown === richBaselineRef.current
      : formatted === current.diskContent

    if (isClean) {
      tab.patchDraft({ content: undefined, baseVersion: undefined })
      setDirty(false)
    } else {
      tab.patchDraft({ content: formatted, baseVersion: current.diskVersion })
      setDirty(true)
    }
  }, [setDirty, tab])

  const handleSourceChange = useCallback((nextText: string) => {
    sourceTextRef.current = nextText
    const current = docRef.current
    if (current.status !== 'ready' || !current.writable) return
    if (nextText === current.diskContent) {
      tab.patchDraft({ content: undefined, baseVersion: undefined })
      setDirty(false)
    } else {
      tab.patchDraft({ content: nextText, baseVersion: current.diskVersion })
      setDirty(true)
    }
  }, [setDirty, tab])

  const toggleViewMode = useCallback(() => {
    if (!markdown) return
    const current = docRef.current
    const nextMode: FileViewMode = viewModeRef.current === 'rich'
      ? 'source'
      : 'rich'

    if (current.status === 'ready') {
      const nextContent = !dirtyRef.current
        ? current.diskContent
        : viewModeRef.current === 'rich'
        ? formatRichForSave(richTextRef.current, current.trailingNewline)
        : sourceTextRef.current
      sourceTextRef.current = nextContent
      richTextRef.current = nextContent
      richBaselineRef.current = null
      setDoc({ ...current, content: nextContent })
    }
    tab.patchDraft({ viewMode: nextMode })
    setViewModeState(nextMode)
  }, [markdown, tab])

  const toggleLineWrapping = useCallback(() => {
    setLineWrappingState((prev) => {
      const next = !prev
      tab.patchDraft({ lineWrapping: next })
      return next
    })
  }, [tab])

  const save = useCallback(async (force = false) => {
    const current = docRef.current
    if (
      tab.source === 'attachment'
      || !file
      || current.status !== 'ready'
      || !current.writable
      || !current.diskVersion
      || saving
      || (!dirtyRef.current && !force)
    ) return

    const payload = viewModeRef.current === 'rich'
      ? formatRichForSave(richTextRef.current, current.trailingNewline)
      : sourceTextRef.current

    setSaving(true)
    try {
      let outcome = await putDocument(file.token, payload, current.diskVersion, force)
      if (!outcome.ok && outcome.status === 404) {
        const renewed = await onReauthorize()
        if (!force && renewed.version !== current.diskVersion) {
          setExternalConflict(true)
          return
        }
        outcome = await putDocument(renewed.token, payload, current.diskVersion, force)
      }
      if (!outcome.ok) {
        if (outcome.status === 409) {
          setExternalConflict(true)
          return
        }
        toastError(new Error(outcome.error), 'Could not save file')
        return
      }

      const { version, size } = outcome.saved
      loadedVersionRef.current = version
      sourceTextRef.current = payload
      if (viewModeRef.current === 'rich') {
        richBaselineRef.current = richTextRef.current
      }
      tab.patchDraft({
        content: undefined,
        baseVersion: undefined,
        trailingNewline: payload.endsWith('\n'),
      })
      setExternalConflict(false)
      setDirty(false)
      setDoc((prev) =>
        prev.status === 'ready'
          ? {
            ...prev,
            diskContent: payload,
            diskVersion: version,
            trailingNewline: payload.endsWith('\n'),
          }
          : prev
      )
      onSaved(version, size)
      setSavedNotice(true)
      clearTimeout(savedTimerRef.current)
      savedTimerRef.current = setTimeout(() => setSavedNotice(false), 1800)
    } catch (error) {
      toastError(error, 'Could not save file')
    } finally {
      setSaving(false)
    }
  }, [tab, file, saving, onReauthorize, onSaved, setDirty])

  const reloadFromDisk = useCallback(() => {
    tab.patchDraft({ content: undefined, baseVersion: undefined })
    loadedVersionRef.current = undefined
    richBaselineRef.current = null
    setExternalConflict(false)
    setDirty(false)
    setAttempt((n) => n + 1)
  }, [setDirty, tab])

  const currentContent = useCallback(() => {
    const current = docRef.current
    if (current.status !== 'ready') return ''
    return viewModeRef.current === 'rich'
      ? formatRichForSave(richTextRef.current, current.trailingNewline)
      : sourceTextRef.current
  }, [])

  const deletedWhileDirty = Boolean(missing && dirty)

  return {
    doc,
    markdown,
    viewMode,
    lineWrapping,
    dirty,
    saving,
    savedNotice,
    externalConflict,
    deletedWhileDirty,
    handleRichBaseline,
    syncRichBaseline,
    handleRichChange,
    handleSourceChange,
    toggleViewMode,
    toggleLineWrapping,
    save,
    reloadFromDisk,
    currentContent,
  }
}
