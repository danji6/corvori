import { FullscreenEditor, fullscreenFill } from '@/components/ui/fullscreen-editor'
import { loadCodeMirrorLanguage } from '@/lib/codemirror/languages'
import { corvoriCodeMirrorTheme } from '@/lib/codemirror/theme'
import { cn } from '@/lib/utils'
import { closeBrackets, closeBracketsKeymap } from '@codemirror/autocomplete'
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands'
import { bracketMatching, foldGutter, foldKeymap, indentOnInput } from '@codemirror/language'
import { highlightSelectionMatches, search, searchKeymap } from '@codemirror/search'
import { Annotation, Compartment, EditorState, RangeSetBuilder, StateEffect, StateField, Transaction } from '@codemirror/state'
import { Decoration, type DecorationSet, drawSelection, dropCursor, EditorView, highlightActiveLine, highlightActiveLineGutter, highlightSpecialChars, keymap, lineNumbers } from '@codemirror/view'
import { useEffect, useImperativeHandle, useRef } from 'react'

import type { CodeMirrorEditorProps, CodeMirrorLineTarget } from './codemirror-editor'

const externalWrite = Annotation.define<boolean>()

const setTargetLines = StateEffect.define<CodeMirrorLineTarget | null>()

const targetLineDeco = Decoration.line({
  attributes: { 'data-highlighted': 'true' },
})

function buildTargetDecorations(
  state: EditorState,
  target: CodeMirrorLineTarget | null,
): DecorationSet {
  if (!target?.start || target.start > state.doc.lines) return Decoration.none

  const start = Math.max(1, target.start)
  const end = Math.min(state.doc.lines, target.end ?? start)
  if (end < start) return Decoration.none

  const builder = new RangeSetBuilder<Decoration>()
  for (let lineNo = start; lineNo <= end; lineNo++) {
    builder.add(
      state.doc.line(lineNo).from,
      state.doc.line(lineNo).from,
      targetLineDeco,
    )
  }

  return builder.finish()
}

type TargetHighlightState = {
  target: CodeMirrorLineTarget | null
  decorations: DecorationSet
}

const targetHighlightField = StateField.define<TargetHighlightState>({
  create: () => ({ target: null, decorations: Decoration.none }),
  update(value, tr) {
    let target = value.target
    let rebuild = false
    for (const effect of tr.effects) {
      if (effect.is(setTargetLines)) {
        target = effect.value
        rebuild = true
      }
    }
    if (rebuild || (tr.docChanged && tr.annotation(externalWrite) && target)) {
      return { target, decorations: buildTargetDecorations(tr.state, target) }
    }
    if (tr.docChanged) {
      return { target, decorations: value.decorations.map(tr.changes) }
    }
    return value
  },
  provide: (field) => EditorView.decorations.from(field, (value) => value.decorations),
})

function applyTarget(view: EditorView, target?: CodeMirrorLineTarget) {
  const start = target?.start
  const valid = Boolean(start && start >= 1 && start <= view.state.doc.lines)
  const highlight = setTargetLines.of(valid && target ? target : null)
  const scroll = valid
    ? EditorView.scrollIntoView(view.state.doc.line(start!).from, { y: 'center' })
    : undefined
  view.dispatch({ effects: scroll ? [highlight, scroll] : highlight })
}

/** CodeMirror 6 editor with syntax highlighting, search, folding, and line targeting. */
export function CodeMirrorEditorView({
  initialContent,
  filename,
  onChange,
  onSave,
  editable = true,
  lineWrapping = false,
  target,
  fullscreenId,
  toolbar,
  ariaLabel = 'File editor',
  className,
  ref,
}: CodeMirrorEditorProps) {
  const hostRef = useRef<HTMLDivElement>(null)
  const viewRef = useRef<EditorView | null>(null)
  const onChangeRef = useRef(onChange)
  const onSaveRef = useRef(onSave)
  const initialRef = useRef({ initialContent, editable, lineWrapping, ariaLabel })
  const compartments = useRef({
    language: new Compartment(),
    editable: new Compartment(),
    wrap: new Compartment(),
  })

  useEffect(() => {
    onChangeRef.current = onChange
    onSaveRef.current = onSave
  })

  useEffect(() => {
    const host = hostRef.current
    if (!host) return
    const {
      initialContent: doc,
      editable: isEditable,
      lineWrapping: wrap,
      ariaLabel: label,
    } = initialRef.current
    const { language, editable: editSlot, wrap: wrapSlot } = compartments.current

    const state = EditorState.create({
      doc,
      extensions: [
        lineNumbers(),
        highlightActiveLineGutter(),
        highlightSpecialChars(),
        history(),
        foldGutter(),
        drawSelection(),
        dropCursor(),
        indentOnInput(),
        bracketMatching(),
        closeBrackets(),
        highlightActiveLine(),
        highlightSelectionMatches(),
        search({ top: true }),
        corvoriCodeMirrorTheme,
        targetHighlightField,
        EditorView.contentAttributes.of({ 'aria-label': label }),
        language.of([]),
        editSlot.of([
          EditorState.readOnly.of(!isEditable),
          EditorView.editable.of(isEditable),
        ]),
        wrapSlot.of(wrap ? EditorView.lineWrapping : []),
        keymap.of([
          {
            key: 'Mod-s',
            preventDefault: true,
            run: () => {
              if (!onSaveRef.current) return false
              onSaveRef.current()
              return true
            },
          },
          ...closeBracketsKeymap,
          ...defaultKeymap,
          ...searchKeymap,
          ...historyKeymap,
          ...foldKeymap,
          indentWithTab,
        ]),
        EditorView.updateListener.of((update) => {
          if (!update.docChanged) return
          if (update.transactions.some((tr) => tr.annotation(externalWrite))) return
          onChangeRef.current?.(update.state.doc.toString())
        }),
      ],
    })

    const view = new EditorView({ state, parent: host })
    viewRef.current = view
    return () => {
      view.destroy()
      viewRef.current = null
    }
  }, [])

  useEffect(() => {
    const view = viewRef.current
    if (!view) return
    view.dispatch({
      effects: compartments.current.editable.reconfigure([
        EditorState.readOnly.of(!editable),
        EditorView.editable.of(editable),
      ]),
    })
  }, [editable])

  useEffect(() => {
    const view = viewRef.current
    if (!view) return
    view.dispatch({
      effects: compartments.current.wrap.reconfigure(
        lineWrapping ? EditorView.lineWrapping : [],
      ),
    })
  }, [lineWrapping])

  useEffect(() => {
    let cancelled = false

    void loadCodeMirrorLanguage(filename).then((support) => {
      if (cancelled || !viewRef.current) return
      viewRef.current.dispatch({
        effects: compartments.current.language.reconfigure(support ?? []),
      })
    }).catch(() => {})

    return () => {
      cancelled = true
    }
  }, [filename])

  useEffect(() => {
    const view = viewRef.current
    if (!view) return
    applyTarget(view, target?.start ? target : undefined)
  }, [target])

  useImperativeHandle(
    ref,
    () => ({
      write: (content) => {
        const view = viewRef.current
        if (!view || view.state.doc.toString() === content) return
        view.dispatch({
          changes: { from: 0, to: view.state.doc.length, insert: content },
          annotations: [externalWrite.of(true), Transaction.addToHistory.of(false)],
        })
      },
      focus: () => {
        viewRef.current?.focus()
      },
      scrollToTarget: (nextTarget) => {
        if (viewRef.current) applyTarget(viewRef.current, nextTarget)
      },
    }),
    [],
  )

  const surface = (
    <div
      data-slot='codemirror-container'
      className={cn(
        'bg-m3-surface-container-lowest relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden',
        className,
        fullscreenId && fullscreenFill,
      )}
    >
      {fullscreenId && (
        <FullscreenEditor.Toolbar className='mr-3'>
          {toolbar}
        </FullscreenEditor.Toolbar>
      )}
      <div ref={hostRef} className='min-h-0 flex-1 overflow-hidden' />
    </div>
  )

  if (!fullscreenId) return surface
  return <FullscreenEditor id={fullscreenId}>{surface}</FullscreenEditor>
}
