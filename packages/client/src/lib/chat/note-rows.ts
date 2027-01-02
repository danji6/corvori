import type { RowTransition } from './row-expansion-state'
import type { MessageRow } from './rows'
import { isTranscriptDividerRow } from './sender-groups'
import type { MessageRecord } from './types'

type NoteRow = Extract<MessageRow, { kind: 'hidden' | 'note-group' }>

/** Groups the branch note with the first footer without reordering history. */
export function placeSideChatNote(
  rows: MessageRow[],
  getMetadata: (id: string) => MessageRecord | undefined,
) {
  const note = rows[0]
  if (note?.kind !== 'hidden') return
  if (!getMetadata(note.messageId)?.isBranchNote) return

  const footer = rows.findIndex((row) => row.kind === 'footer')
  if (footer < 0) return

  rows.shift()
  rows.splice(footer, 0, note)
}

/** Groups consecutive notes and attaches them to nearby message surfaces. */
export function groupNoteRows(
  rows: MessageRow[],
  keepIndividual: (messageId: string) => boolean,
): MessageRow[] {
  const result: MessageRow[] = []
  let index = 0
  while (index < rows.length) {
    const first = rows[index]
    if (first.kind !== 'hidden' || keepIndividual(first.messageId)) {
      result.push(first)
      index++
      continue
    }
    let end = index + 1
    while (
      rows[end]?.kind === 'hidden'
      && rows[end].senderGroupId === first.senderGroupId
      && !keepIndividual(rows[end].messageId)
    ) {
      end++
    }
    const count = end - index
    if (count === 1) {
      result.push(first)
    } else {
      const key = `notes:${first.messageId}`
      const members = rows.slice(index, end)
      result.push({
        kind: 'note-group',
        key,
        messageId: first.messageId,
        messageIds: members.map((row) => row.messageId),
        ...(first.senderGroupId && { senderGroupId: first.senderGroupId }),
        ...(first.grouped && { grouped: true }),
      })
      for (const row of members) {
        if (row.kind === 'hidden') {
          result.push({ ...row, placement: 'grouped', noteGroupId: key })
        }
      }
    }
    index = end
  }
  return attachNoteRows(result)
}

/** Keeps transcript order, folding trailing notes into their preceding footer or summary. */
function attachNoteRows(rows: MessageRow[]): MessageRow[] {
  for (let start = 0; start < rows.length; start++) {
    if (!isNoteBoundaryRow(rows[start])) continue

    let end = start + 1
    while (isNoteBoundaryRow(rows[end])) end++

    const previousRow = rows[start - 1]
    const nextRow = rows[end]
    if (canFoldTrailingNotes(previousRow, nextRow)) {
      const folded = foldTrailingNotes(rows, start)
      if (folded > 0) {
        start--
        continue
      }
      // Leave any remaining chips outside the surface once the host has notes.
      start = end - 1
      continue
    }

    const surfaceId = noteSurface(previousRow) ?? noteSurface(nextRow)
    if (surfaceId) {
      for (let index = start; index < end; index++) {
        const row = rows[index]
        if (!isNoteBoundaryRow(row)) continue
        rows[index] = row.kind === 'hidden' && !row.noteGroupId
          ? { ...row, noteSurfaceId: surfaceId, placement: 'inline' }
          : { ...row, noteSurfaceId: surfaceId }
      }
    }
    start = end - 1
  }
  return rows
}

function canFoldTrailingNotes(
  previousRow?: MessageRow,
  nextRow?: MessageRow,
) {
  if (!previousRow) return false
  if (previousRow.summary) {
    return previousRow.kind === 'group'
      || (previousRow.kind === 'footer' && Boolean(previousRow.reasoning))
  }
  const previousSurface = noteSurface(previousRow)
  return Boolean(
    previousSurface
      && noteSurface(nextRow) !== previousSurface
      && previousRow.kind === 'footer',
  )
}

/** Folds a leading note or note group into the immediately preceding footer or summary. */
function foldTrailingNotes(rows: MessageRow[], start: number): number {
  const host = rows[start - 1]
  const first = rows[start]
  if (!host || host.notes || !first) return 0

  if (first.kind === 'note-group') {
    let foldEnd = start + 1
    while (
      rows[foldEnd]?.kind === 'hidden'
      && (rows[foldEnd] as Extract<MessageRow, { kind: 'hidden' }>).noteGroupId
        === first.key
    ) {
      foldEnd++
    }
    rows[start - 1] = {
      ...host,
      notes: { key: first.key, messageIds: first.messageIds },
    }
    rows.splice(start, foldEnd - start)
    return foldEnd - start
  }

  if (first.kind === 'hidden') {
    rows[start - 1] = {
      ...host,
      notes: { key: `notes:${first.messageId}`, messageIds: [first.messageId] },
    }
    rows.splice(start, 1)
    return 1
  }

  return 0
}

function noteSurface(row?: MessageRow) {
  if (!row || row.summary || row.kind === 'header' || isTranscriptDividerRow(row)) {
    return
  }
  return row.senderGroupId ?? row.messageId
}

/** Hides collapsed groups' children while retaining individual message rows. */
export function projectNoteRows(
  rows: MessageRow[],
  open: ReadonlySet<string>,
  transitions?: ReadonlyMap<string, RowTransition>,
): MessageRow[] {
  return rows.filter((row) => {
    if (row.kind !== 'hidden' || !row.noteGroupId) return true
    if (open.has(row.noteGroupId)) return true
    const transition = transitions?.get(row.noteGroupId)
    return (
      transition?.phase === 'closing' && transition.mountedRows.has(row.key)
    )
  })
}

export function isNoteBoundaryRow(row?: MessageRow): row is NoteRow {
  return row?.kind === 'hidden' || row?.kind === 'note-group'
}
