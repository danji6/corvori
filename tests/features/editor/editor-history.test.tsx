/// <reference types="bun-types" />
import { PromptContentEditorView } from '@/components/chat/prompts/prompt-content-editor-view'
import { editorKit } from '@/lib/tiptap/kit'
import { serializeDocumentToMarkdown } from '@/lib/tiptap/serialize'
import { Editor, type JSONContent } from '@tiptap/core'
import { redoDepth, undoDepth } from '@tiptap/pm/history'
import { afterEach, describe, expect, test } from 'bun:test'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { setupReactDom } from '~/tests/setup/dom'

setupReactDom()

const editors: Editor[] = []
let root: Root | null = null

afterEach(() => {
  act(() => root?.unmount())
  root = null
  for (const editor of editors.splice(0)) editor.destroy()
  document.body.innerHTML = ''
})

function openKitEditor(content: string): Editor {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const editor = new Editor({
    element: host,
    extensions: editorKit(),
    content,
    contentType: 'markdown',
  })
  editors.push(editor)
  return editor
}

/** Reads the mounted TipTap instance off ProseMirror's DOM element. */
function mountedEditor(container: HTMLElement): Editor {
  const dom = container.querySelector('.ProseMirror') as
    | (HTMLElement & { editor?: Editor })
    | null
  if (!dom?.editor) throw new Error('Expected mounted TipTap editor')
  return dom.editor
}

describe('trailing node history', () => {
  test('does not record an undo entry on selection or focus of a terminal block', () => {
    const editor = openKitEditor('> quote')

    editor.view.dispatch(editor.state.tr.setSelection(editor.state.selection))

    expect(editor.state.doc.lastChild?.type.name).toBe('paragraph')
    expect(undoDepth(editor.state)).toBe(0)
    expect(editor.can().undo()).toBe(false)
  })

  test('does not clear redo or add an undo loop when undo restores a terminal block', () => {
    const editor = openKitEditor('> quote')

    editor.commands.clearContent()
    expect(undoDepth(editor.state)).toBe(1)

    editor.commands.undo()

    expect(serializeDocumentToMarkdown(editor)).toBe('> quote')
    expect(editor.state.doc.lastChild?.type.name).toBe('paragraph')
    expect(undoDepth(editor.state)).toBe(0)
    expect(redoDepth(editor.state)).toBe(1)
  })

  test('still undoes a trailing paragraph inserted alongside a user edit', () => {
    const editor = openKitEditor('Hello')

    editor.commands.focus('end')
    editor.commands.insertContent('\n\n> quote', { contentType: 'markdown' })
    expect(editor.state.doc.lastChild?.type.name).toBe('paragraph')

    editor.commands.undo()

    expect(serializeDocumentToMarkdown(editor)).toBe('Hello')
    expect(editor.state.doc.childCount).toBe(1)
    expect(undoDepth(editor.state)).toBe(0)
  })
})

describe('PromptContentEditorView undo history', () => {
  async function mountPrompt(props: {
    value: string
    doc?: JSONContent
    onChange?: (value: string) => void
  }) {
    const container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    const render = async (next: typeof props) => {
      await act(async () => {
        root!.render(
          <PromptContentEditorView
            value={next.value}
            doc={next.doc}
            onChange={next.onChange ?? (() => {})}
            fullscreenId='test-prompt'
          />,
        )
      })
    }
    await render(props)
    return { container, render }
  }

  test('starts with an empty undo stack on markdown that reformats on serialize', async () => {
    const { container } = await mountPrompt({ value: '# Title\nBody' })
    const editor = mountedEditor(container)

    expect(undoDepth(editor.state)).toBe(0)
    expect(editor.can().undo()).toBe(false)
    expect(serializeDocumentToMarkdown(editor)).toBe('# Title\n\nBody')
  })

  test('keeps undo empty when restoring a draft doc after mount', async () => {
    const { container, render } = await mountPrompt({ value: 'Stored prompt' })
    const editor = mountedEditor(container)
    const draftDoc: JSONContent = {
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Draft prompt' }] }],
    }

    await render({ value: 'Draft prompt', doc: draftDoc })

    expect(serializeDocumentToMarkdown(editor)).toBe('Draft prompt')
    expect(undoDepth(editor.state)).toBe(0)
  })

  test('keeps an external reset undoable after the user has edited', async () => {
    let latest = 'Initial prompt'
    const { container, render } = await mountPrompt({
      value: latest,
      onChange: (next) => {
        latest = next
      },
    })
    const editor = mountedEditor(container)

    act(() => {
      editor.commands.insertContent(' edited')
    })
    expect(undoDepth(editor.state)).toBe(1)

    await render({ value: 'Default prompt' })
    expect(serializeDocumentToMarkdown(editor)).toBe('Default prompt')

    act(() => {
      editor.commands.undo()
    })
    expect(serializeDocumentToMarkdown(editor)).toBe(latest)
  })
})
