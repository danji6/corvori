import type { MessageRecord } from '@/lib/chat'
import type { SegmentGroups } from '@/lib/chat/rows'
import { isTextUIPart } from '@/lib/chat/ui-parts'
import type { Id } from '@cv/convex/_generated/dataModel'
import type { PartAddress } from '@cv/convex/validators/messages'
import { MAX_REWORD_SELECTION_CHARS } from '@cv/core/reword'
import type { Editor } from '@tiptap/react'

import { normalizeSelectionText } from '../message-edit-selection'

type BaseRewordSelection = {
  rect: DOMRect
  messageId: Id<'messages'>
  version: number
  part: PartAddress
  original: string
  selection: string
}

export type MessageRewordSelection = BaseRewordSelection & {
  mode: 'message'
  body: Element
  range: Range
  offset: number
}

export type EditorRewordSelection = BaseRewordSelection & {
  mode: 'editor'
  editor: Editor
  from: number
  to: number
  range?: Range
}

export type RewordSelection = MessageRewordSelection | EditorRewordSelection

type CaptureOptions = {
  messageId: string
  record: MessageRecord | undefined
  slices: SegmentGroups[]
  range: Range | undefined
}

const textBody = '[data-quote-part] .chat-markdown'

function bodyAt(node: Node) {
  const element = node instanceof Element ? node : node.parentElement
  return element?.closest(textBody)
}

/** Snapshots the editable text, position, and anchor before menu focus changes. */
export function captureRewordSelection(
  { messageId, record, slices, range }: CaptureOptions,
): MessageRewordSelection | undefined {
  if (!record || !range) return
  const body = bodyAt(range.startContainer)
  if (!body || body !== bodyAt(range.endContainer)) return
  const selection = range.toString().trim()
  if (!selection || selection.length > MAX_REWORD_SELECTION_CHARS) return
  const address = body.closest<HTMLElement>('[data-quote-part]')?.dataset.quotePart
  if (!address) return
  const [segmentIndex, partIndex] = address.split(':').map(Number)
  const part = slices.find((slice) => slice.segmentIndex === segmentIndex)
    ?.parts[partIndex]
  if (!part || !isTextUIPart(part) || part.state === 'streaming') return

  const prefix = range.cloneRange()
  prefix.selectNodeContents(body)
  prefix.setEnd(range.startContainer, range.startOffset)
  return {
    mode: 'message',
    body,
    messageId: messageId as Id<'messages'>,
    version: record.selectedVersion,
    part: { segmentIndex, partIndex },
    selection,
    original: part.text,
    offset: normalizeSelectionText(prefix.toString()).length,
    range,
    rect: range.getBoundingClientRect(),
  }
}

type EditorCaptureOptions = {
  editor: Editor
  messageId: string
  version: number
  part: PartAddress
  draft: string
}

/** Snapshots the active ProseMirror selection and viewport rect while editing a message. */
export function captureEditorRewordSelection({
  editor,
  messageId,
  version,
  part,
  draft,
}: EditorCaptureOptions): EditorRewordSelection | undefined {
  const { from, to, empty } = editor.state.selection
  if (empty) return
  const selection = editor.state.doc.textBetween(from, to, '\n').trim()
  if (!selection || selection.length > MAX_REWORD_SELECTION_CHARS) return
  const range = editorSelectionRange(editor, from, to)
  return {
    mode: 'editor',
    editor,
    from,
    to,
    range,
    messageId: messageId as Id<'messages'>,
    version,
    part,
    original: draft,
    selection,
    rect: rangeRect(range) ?? editorSelectionRect(editor, from, to),
  }
}

/** Builds a DOM range covering a ProseMirror position span for highlighting. */
export function editorSelectionRange(
  editor: Editor,
  from: number,
  to: number,
): Range | undefined {
  if (from >= to || editor.isDestroyed) return
  try {
    const start = editor.view.domAtPos(from)
    const end = editor.view.domAtPos(to)
    const range = document.createRange()
    range.setStart(start.node, start.offset)
    range.setEnd(end.node, end.offset)
    return range
  } catch {
    return undefined
  }
}

function rangeRect(range: Range | undefined): DOMRect | undefined {
  if (!range) return
  const rect = range.getBoundingClientRect()
  return rect.width > 0 || rect.height > 0 ? rect : undefined
}

/** Measures the bounding rect covering a ProseMirror position range. */
export function editorSelectionRect(editor: Editor, from: number, to: number): DOMRect {
  const domRect = rangeRect(editorSelectionRange(editor, from, to))
  if (domRect) return domRect
  try {
    const start = editor.view.coordsAtPos(from)
    const end = editor.view.coordsAtPos(to)
    const left = Math.min(start.left, end.left)
    const right = Math.max(start.right, end.right)
    const top = Math.min(start.top, end.top)
    const bottom = Math.max(start.bottom, end.bottom)
    return new DOMRect(left, top, Math.max(1, right - left), Math.max(1, bottom - top))
  } catch {
    return editor.view.dom.getBoundingClientRect()
  }
}
