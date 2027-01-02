import { CodeMirrorEditor, type CodeMirrorEditorHandle } from '@/components/ui/codemirror-editor'
import { LoadingIndicator } from '@/components/ui/loading-indicator'
import { MarkdownEditor, type MarkdownEditorHandle } from '@/components/ui/markdown-editor'
import { RippleButton } from '@/components/ui/ripple-button'
import { TextPreviewSession } from '@/components/ui/text-file-viewer'
import { languageFromPath } from '@/lib/chat/tool-output'
import { missingLines } from '@/lib/viewer-pages'
import { VIEWER_PATH, type ViewerFile } from '@cv/core/workspace/viewer'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

import { FileFullscreenControls, FilePanelBanners, FilePanelHeader } from './file-panel-header'
import type { AttachmentFileTab, FileTab, HostFileTab } from './file-tabs'
import { useFileDocument } from './use-file-document'
import { usePreview } from './use-preview'

export function FilePanel({
  tab,
  onDirtyChange,
}: {
  tab: FileTab
  onDirtyChange: (id: string, dirty: boolean) => void
}) {
  const handleDirty = useCallback(
    (dirty: boolean) => onDirtyChange(tab.id, dirty),
    [onDirtyChange, tab.id],
  )
  return tab.source === 'attachment'
    ? <AttachmentFilePanel tab={tab} onDirtyChange={handleDirty} />
    : <HostFilePanel tab={tab} onDirtyChange={handleDirty} />
}

function HostFilePanel({
  tab,
  onDirtyChange,
}: {
  tab: HostFileTab
  onDirtyChange: (dirty: boolean) => void
}) {
  const {
    file,
    refresh,
    reauthorize,
    markSaved,
    error,
    offline,
    missing,
  } = usePreview(tab)

  const handleRefresh = useCallback(() => {
    refresh()
  }, [refresh])

  if (file && file.kind !== 'text') {
    return (
      <>
        <FilePanelHeader
          tab={tab}
          size={file.size}
          writable={false}
          markdown={false}
          viewMode='source'
          showEditorControls={false}
          showWrapToggle={false}
          lineWrapping={false}
          dirty={false}
          saving={false}
          savedNotice={false}
          onToggleViewMode={() => {}}
          onToggleLineWrapping={() => {}}
          onSave={() => {}}
          onRefresh={handleRefresh}
        />
        {offline && (
          <p
            role='status'
            className='border-border text-muted-foreground border-b px-3 py-1.5 text-xs'
          >
            Live updates unavailable. Refresh to check for changes.
          </p>
        )}
        <div className='grid min-h-0 flex-1 grid-cols-1 grid-rows-1'>
          <MediaPreview key={file.token} file={file} />
        </div>
      </>
    )
  }

  return (
    <TextDocumentPanel
      tab={tab}
      file={file}
      previewError={error}
      offline={offline}
      missing={missing}
      onDirtyChange={onDirtyChange}
      onRefresh={handleRefresh}
      onReauthorize={reauthorize}
      onSaved={markSaved}
    />
  )
}

function AttachmentFilePanel({
  tab,
  onDirtyChange,
}: {
  tab: AttachmentFileTab
  onDirtyChange: (dirty: boolean) => void
}) {
  const noopReauthorize = useCallback(
    () => Promise.reject(new Error('Attachments are read-only.')),
    [],
  )
  const noopSaved = useCallback(() => {}, [])
  return (
    <TextDocumentPanel
      tab={tab}
      onDirtyChange={onDirtyChange}
      onReauthorize={noopReauthorize}
      onSaved={noopSaved}
    />
  )
}

function TextDocumentPanel({
  tab,
  file,
  previewError,
  offline,
  missing,
  onDirtyChange,
  onRefresh,
  onReauthorize,
  onSaved,
}: {
  tab: FileTab
  file?: ViewerFile
  previewError?: string
  offline?: boolean
  missing?: boolean
  onDirtyChange: (dirty: boolean) => void
  onRefresh?: () => void
  onReauthorize: () => Promise<ViewerFile>
  onSaved: (version: string, size: number) => void
}) {
  const state = useFileDocument({
    tab,
    file,
    missing,
    onDirtyChange,
    onSaved,
    onReauthorize,
  })
  const markdownRef = useRef<MarkdownEditorHandle>(null)
  const codeRef = useRef<CodeMirrorEditorHandle>(null)
  const lastReloadKey = useRef(0)

  const { doc, viewMode, syncRichBaseline } = state

  // Push clean external reloads into the mounted editor without remounting it.
  useEffect(() => {
    if (doc.status !== 'ready') return
    if (doc.reloadKey === lastReloadKey.current) return
    lastReloadKey.current = doc.reloadKey
    if (viewMode === 'rich') {
      markdownRef.current?.write(doc.content, { emitUpdate: false })
      const snapshot = markdownRef.current?.read()
      if (snapshot) syncRichBaseline(snapshot.markdown)
    } else {
      codeRef.current?.write(doc.content)
    }
  }, [doc, viewMode, syncRichBaseline])

  const handleRefresh = useCallback(() => {
    state.reloadFromDisk()
    onRefresh?.()
  }, [state, onRefresh])

  const location = useMemo(
    () =>
      tab.source !== 'attachment' && file
        ? { target: tab.target, position: tab.position, size: file.size }
        : undefined,
    [tab, file],
  )

  const size = tab.source === 'attachment' ? tab.byteLength : file?.size
  const readyDoc = state.doc.status === 'ready' ? state.doc : undefined
  const writable = Boolean(readyDoc?.writable)
  const readonlyLabel = state.doc.status === 'paged'
    ? 'Read-only'
    : readyDoc && !readyDoc.writable
    ? readyDoc.readonlyReason === 'attachment'
      ? 'Attachment'
      : 'Read-only'
    : undefined

  const totalLines = readyDoc
    ? readyDoc.content ? readyDoc.content.split('\n').length : 0
    : undefined
  const lineWarning = readyDoc && tab.source !== 'attachment'
    ? missingLines(tab.target, totalLines)
    : undefined

  const fatalError = !state.deletedWhileDirty && previewError
    ? previewError
    : state.doc.status === 'error'
    ? state.doc.message
    : undefined

  const fullscreenToolbar = readyDoc
    ? (
      <FileFullscreenControls
        name={tab.name}
        markdown={state.markdown}
        viewMode={state.viewMode}
        writable={writable}
        dirty={state.dirty}
        saving={state.saving}
        onToggleViewMode={state.toggleViewMode}
        onSave={() => void state.save(false)}
      />
    )
    : undefined

  return (
    <>
      <FilePanelHeader
        tab={tab}
        size={size}
        writable={writable}
        readonlyLabel={readonlyLabel}
        markdown={state.markdown}
        viewMode={state.viewMode}
        showEditorControls={Boolean(readyDoc)}
        showWrapToggle={state.viewMode === 'source'}
        lineWrapping={state.lineWrapping}
        dirty={state.dirty}
        saving={state.saving}
        savedNotice={state.savedNotice}
        onToggleViewMode={state.toggleViewMode}
        onToggleLineWrapping={state.toggleLineWrapping}
        onSave={() => void state.save(false)}
        onRefresh={onRefresh ? handleRefresh : undefined}
        onCopy={state.currentContent}
      />
      <FilePanelBanners
        offline={offline}
        externalConflict={state.externalConflict}
        deletedWhileDirty={state.deletedWhileDirty}
        pagedNotice={state.doc.status === 'paged' ? state.doc.reason : undefined}
        lineWarning={lineWarning}
        saving={state.saving}
        onReload={handleRefresh}
        onOverwrite={() => void state.save(true)}
        onCopy={state.currentContent}
      />
      <div className='grid min-h-0 flex-1 grid-cols-1 grid-rows-1 overflow-hidden'>
        {fatalError
          ? (
            <div className='m-auto flex flex-col items-center gap-3 p-4 text-center'>
              <p role='alert' className='text-sm'>{fatalError}</p>
              <RippleButton variant='surface' size='sm' onClick={handleRefresh}>
                Try again
              </RippleButton>
            </div>
          )
          : state.doc.status === 'paged'
          ? (
            <TextPreviewSession
              key={tab.source === 'attachment' ? tab.key : file?.token}
              location={location}
              source={tab.source === 'attachment'
                ? tab.sourceData
                : `${VIEWER_PATH}${file!.token}/content`}
              language={languageFromPath(tab.path)}
            />
          )
          : readyDoc
          ? (
            state.viewMode === 'rich'
              ? (
                <MarkdownEditor
                  key={`${tab.id}:rich`}
                  ref={markdownRef}
                  variant='plain'
                  initialContent={readyDoc.content}
                  editable={writable}
                  target={tab.source === 'attachment' ? undefined : tab.target}
                  fullscreenId={`file-${tab.id}`}
                  toolbar={fullscreenToolbar}
                  onBaseline={state.handleRichBaseline}
                  onChange={state.handleRichChange}
                  onSave={writable ? () => void state.save(false) : undefined}
                />
              )
              : (
                <CodeMirrorEditor
                  key={`${tab.id}:source`}
                  ref={codeRef}
                  initialContent={readyDoc.content}
                  filename={tab.path}
                  editable={writable}
                  lineWrapping={state.lineWrapping}
                  target={tab.source === 'attachment' ? undefined : tab.target}
                  fullscreenId={`file-${tab.id}`}
                  toolbar={fullscreenToolbar}
                  ariaLabel={tab.name}
                  onChange={state.handleSourceChange}
                  onSave={writable ? () => void state.save(false) : undefined}
                />
              )
          )
          : (
            <div className='m-auto'>
              <LoadingIndicator />
            </div>
          )}
      </div>
    </>
  )
}

function MediaPreview({ file }: { file: ViewerFile }) {
  const [failed, setFailed] = useState(false)
  const source = VIEWER_PATH + file.token + '/content'
  if (failed) {
    return (
      <p role='alert' className='m-auto p-4 text-sm'>
        This {file.kind} cannot be previewed. Check its format and size.
      </p>
    )
  }
  const props = {
    src: source,
    onError: () => setFailed(true),
    className: 'm-auto max-h-full max-w-full object-contain',
  }
  return file.kind === 'image'
    ? <img {...props} alt={file.path} />
    : <video {...props} aria-label={file.path} controls playsInline preload='metadata' />
}
