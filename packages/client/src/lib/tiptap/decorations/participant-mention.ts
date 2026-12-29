import { mergeRanges, stepChangedRanges } from '@/lib/tiptap/changed-ranges'
import { sourcePresentation } from '@/lib/tiptap/extensions/source-history'
import { findParticipantMentions, type ParticipantMentionCandidate } from '@cv/core/mentions/participants'
import { Extension } from '@tiptap/core'
import type { Node } from '@tiptap/pm/model'
import { Plugin, PluginKey, type Transaction } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'
import type { Editor } from '@tiptap/react'

type ParticipantMentionState = {
  candidates: readonly ParticipantMentionCandidate[]
  decorations: DecorationSet
}

const participantMentionKey = new PluginKey<ParticipantMentionState>(
  'participantMention',
)

/** Highlights known `@participant` mentions inline inside the composer editor. */
export const ParticipantMentionDecoration = Extension.create({
  name: 'participantMentionDecoration',

  addProseMirrorPlugins() {
    return [
      new Plugin<ParticipantMentionState>({
        key: participantMentionKey,
        state: {
          init(_, { doc }) {
            const candidates: readonly ParticipantMentionCandidate[] = []
            return { candidates, decorations: build(doc, candidates) }
          },
          apply(tr, prev) {
            const nextCandidates = tr.getMeta(participantMentionKey) as
              | readonly ParticipantMentionCandidate[]
              | undefined
            if (nextCandidates) {
              return {
                candidates: nextCandidates,
                decorations: build(tr.doc, nextCandidates),
              }
            }
            if (!tr.docChanged) return prev
            const mapped = prev.decorations.map(tr.mapping, tr.doc)
            if (
              prev.candidates.length === 0
              || tr.getMeta(sourcePresentation)
            ) {
              return { candidates: prev.candidates, decorations: mapped }
            }
            return {
              candidates: prev.candidates,
              decorations: updateChanged(tr, mapped, prev.candidates),
            }
          },
        },
        props: {
          decorations(state) {
            return participantMentionKey.getState(state)?.decorations
          },
        },
      }),
    ]
  },
})

/** Syncs the live list of session participants into a composer editor. */
export function setEditorParticipantCandidates(
  editor: Editor,
  candidates: readonly ParticipantMentionCandidate[],
) {
  editor.view.dispatch(
    editor.state.tr.setMeta(participantMentionKey, candidates),
  )
}

function build(
  doc: Node,
  candidates: readonly ParticipantMentionCandidate[],
): DecorationSet {
  if (candidates.length === 0) return DecorationSet.empty
  const decorations: Decoration[] = []
  doc.descendants((node, pos) => {
    if (!node.isBlock || !node.inlineContent) return
    collectBlockMentions(node, pos, candidates, decorations)
    return false
  })
  return DecorationSet.create(doc, decorations)
}

function updateChanged(
  tr: Transaction,
  mapped: DecorationSet,
  candidates: readonly ParticipantMentionCandidate[],
): DecorationSet {
  const toRemove: Decoration[] = []
  const toAdd: Decoration[] = []
  let lastPos = -1
  for (
    const range of mergeRanges(stepChangedRanges(tr), tr.doc.content.size, 1)
  ) {
    tr.doc.nodesBetween(range.from, range.to, (node, pos) => {
      if (!node.isBlock || !node.inlineContent) return
      if (pos === lastPos) return false
      lastPos = pos
      toRemove.push(...mapped.find(pos, pos + node.nodeSize))
      collectBlockMentions(node, pos, candidates, toAdd)
      return false
    })
  }
  const pruned = toRemove.length ? mapped.remove(toRemove) : mapped
  return toAdd.length ? pruned.add(tr.doc, toAdd) : pruned
}

function collectBlockMentions(
  node: Node,
  pos: number,
  candidates: readonly ParticipantMentionCandidate[],
  decorations: Decoration[],
): void {
  node.descendants((child, childPos) => {
    if (!child.isText || !child.text || !child.text.includes('@')) return
    const base = pos + 1 + childPos
    for (const match of findParticipantMentions(child.text, candidates)) {
      decorations.push(
        Decoration.inline(base + match.start, base + match.end, {
          class: 'mention participant-mention',
        }),
      )
    }
  })
}
