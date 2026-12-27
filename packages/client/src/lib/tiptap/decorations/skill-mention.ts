import { mergeRanges, stepChangedRanges } from '@/lib/tiptap/changed-ranges'
import { setEditorMathSkillRefs } from '@/lib/tiptap/decorations/math'
import { sourcePresentation } from '@/lib/tiptap/extensions/source-history'
import { findSkillMentions } from '@cv/core/mentions/skills'
import { Extension } from '@tiptap/core'
import type { Node } from '@tiptap/pm/model'
import { Plugin, PluginKey, type Transaction } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'
import type { Editor } from '@tiptap/react'

type SkillMentionState = {
  refs: ReadonlySet<string>
  decorations: DecorationSet
}

const skillMentionKey = new PluginKey<SkillMentionState>('skillMention')

/** Highlights known `$skill` references inline inside the composer editor. */
export const SkillMentionDecoration = Extension.create({
  name: 'skillMentionDecoration',

  addProseMirrorPlugins() {
    return [
      new Plugin<SkillMentionState>({
        key: skillMentionKey,
        state: {
          init(_, { doc }) {
            const refs: ReadonlySet<string> = new Set()
            return { refs, decorations: build(doc, refs) }
          },
          apply(tr, prev) {
            const nextRefs = tr.getMeta(skillMentionKey) as
              | ReadonlySet<string>
              | undefined
            if (nextRefs) {
              return { refs: nextRefs, decorations: build(tr.doc, nextRefs) }
            }
            if (!tr.docChanged) return prev
            const mapped = prev.decorations.map(tr.mapping, tr.doc)
            if (prev.refs.size === 0 || tr.getMeta(sourcePresentation)) {
              return { refs: prev.refs, decorations: mapped }
            }
            return {
              refs: prev.refs,
              decorations: updateChanged(tr, mapped, prev.refs),
            }
          },
        },
        props: {
          decorations(state) {
            return skillMentionKey.getState(state)?.decorations
          },
        },
      }),
    ]
  },
})

/** Syncs the live set of available skill names and IDs into a composer editor. */
export function setEditorSkillRefs(
  editor: Editor,
  refs: ReadonlySet<string>,
) {
  editor.view.dispatch(editor.state.tr.setMeta(skillMentionKey, refs))
  setEditorMathSkillRefs(editor, refs)
}

function build(doc: Node, refs: ReadonlySet<string>): DecorationSet {
  if (refs.size === 0) return DecorationSet.empty
  const decorations: Decoration[] = []
  doc.descendants((node, pos) => {
    if (!node.isBlock || !node.inlineContent) return
    collectBlockSkillMentions(node, pos, refs, decorations)
    return false
  })
  return DecorationSet.create(doc, decorations)
}

function updateChanged(
  tr: Transaction,
  mapped: DecorationSet,
  refs: ReadonlySet<string>,
): DecorationSet {
  const toRemove: Decoration[] = []
  const toAdd: Decoration[] = []
  let lastPos = -1
  for (const range of mergeRanges(stepChangedRanges(tr), tr.doc.content.size, 1)) {
    tr.doc.nodesBetween(range.from, range.to, (node, pos) => {
      if (!node.isBlock || !node.inlineContent) return
      if (pos === lastPos) return false
      lastPos = pos
      toRemove.push(...mapped.find(pos, pos + node.nodeSize))
      collectBlockSkillMentions(node, pos, refs, toAdd)
      return false
    })
  }
  const pruned = toRemove.length ? mapped.remove(toRemove) : mapped
  return toAdd.length ? pruned.add(tr.doc, toAdd) : pruned
}

function collectBlockSkillMentions(
  node: Node,
  pos: number,
  refs: ReadonlySet<string>,
  decorations: Decoration[],
): void {
  node.descendants((child, childPos) => {
    if (!child.isText || !child.text || !child.text.includes('$')) return
    const base = pos + 1 + childPos
    for (const match of findSkillMentions(child.text)) {
      if (!refs.has(match.ref) && !refs.has(match.name)) continue
      decorations.push(
        Decoration.inline(base + match.start, base + match.end, {
          class: 'mention skill-mention',
        }),
      )
    }
  })
}
