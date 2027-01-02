import { HighlightStyle, syntaxHighlighting } from '@codemirror/language'
import { EditorView } from '@codemirror/view'
import { tags } from '@lezer/highlight'

const highlightStyle = HighlightStyle.define([
  {
    tag: [tags.comment, tags.lineComment, tags.blockComment, tags.docComment],
    color: 'var(--outline)',
    fontStyle: 'italic',
  },
  {
    tag: [tags.string, tags.special(tags.string), tags.regexp],
    color: 'var(--shiki-green)',
  },
  {
    tag: [
      tags.number,
      tags.bool,
      tags.null,
      tags.atom,
      tags.literal,
      tags.constant(tags.variableName),
      tags.color,
    ],
    color: 'var(--shiki-orange)',
  },
  {
    tag: [
      tags.keyword,
      tags.controlKeyword,
      tags.operatorKeyword,
      tags.definitionKeyword,
      tags.moduleKeyword,
      tags.modifier,
      tags.self,
      tags.standard(tags.typeName),
    ],
    color: 'var(--shiki-purple)',
  },
  {
    tag: [
      tags.function(tags.variableName),
      tags.function(tags.propertyName),
      tags.macroName,
    ],
    color: 'var(--shiki-blue)',
    fontStyle: 'italic',
  },
  {
    tag: [
      tags.className,
      tags.typeName,
      tags.namespace,
      tags.attributeName,
      tags.labelName,
    ],
    color: 'var(--shiki-yellow)',
    fontStyle: 'italic',
  },
  {
    tag: [
      tags.propertyName,
      tags.definition(tags.variableName),
      tags.definition(tags.propertyName),
    ],
    color: 'var(--shiki-cyan)',
  },
  {
    tag: [tags.tagName, tags.deleted, tags.invalid],
    color: 'var(--shiki-red)',
  },
  {
    tag: [tags.inserted],
    color: 'var(--shiki-green)',
  },
  {
    tag: [tags.changed],
    color: 'var(--shiki-orange)',
  },
  {
    tag: [
      tags.punctuation,
      tags.operator,
      tags.bracket,
      tags.angleBracket,
      tags.separator,
      tags.derefOperator,
    ],
    color: 'var(--outline)',
  },
  {
    tag: [tags.variableName],
    color: 'var(--shiki-fg)',
  },
  {
    tag: [tags.heading, tags.heading1, tags.heading2, tags.heading3],
    color: 'var(--shiki-blue)',
    fontWeight: '600',
  },
  {
    tag: [tags.strong],
    fontWeight: '600',
  },
  {
    tag: [tags.emphasis],
    color: 'var(--secondary)',
    fontStyle: 'italic',
  },
  {
    tag: [tags.strikethrough],
    textDecoration: 'line-through',
  },
  {
    tag: [tags.link, tags.url],
    color: 'var(--primary)',
    textDecoration: 'underline',
  },
  {
    tag: [tags.monospace],
    color: 'var(--shiki-cyan)',
  },
])

const editorTheme = EditorView.theme({
  '&': {
    height: '100%',
    backgroundColor: 'var(--surface-container-lowest)',
    color: 'var(--on-surface)',
    fontSize: '0.8125rem',
    fontFamily: 'var(--font-mono, ui-monospace, SFMono-Regular, Menlo, monospace)',
  },
  '&.cm-focused': {
    outline: 'none',
  },
  '.cm-scroller': {
    overflow: 'auto',
    fontFamily: 'inherit',
    lineHeight: '1.5',
  },
  '.cm-content': {
    paddingBlock: '0.5rem',
    caretColor: 'var(--primary)',
  },
  '.cm-line': {
    paddingInline: '0.75rem 3.25rem',
  },
  '.cm-cursor, .cm-dropCursor': {
    borderLeftColor: 'var(--primary)',
    borderLeftWidth: '2px',
  },
  '&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection':
    {
      backgroundColor: 'color-mix(in oklab, var(--primary) 24%, transparent)',
    },
  '.cm-gutters': {
    backgroundColor: 'var(--surface-container-lowest)',
    color: 'var(--base-muted-foreground)',
    borderRight: '1px solid var(--base-border)',
    userSelect: 'none',
  },
  '.cm-lineNumbers .cm-gutterElement': {
    paddingInline: '0.75rem 0.5rem',
    minWidth: '2.75rem',
  },
  '.cm-foldGutter .cm-gutterElement': {
    paddingInline: '0.2rem',
    cursor: 'pointer',
  },
  '.cm-activeLine': {
    backgroundColor: 'color-mix(in oklab, var(--on-surface) 4%, transparent)',
  },
  '.cm-activeLineGutter': {
    backgroundColor: 'color-mix(in oklab, var(--on-surface) 6%, transparent)',
    color: 'var(--on-surface)',
  },
  '.cm-line[data-highlighted="true"]': {
    backgroundColor: 'color-mix(in oklab, var(--primary) 16%, transparent)',
  },
  '.cm-matchingBracket': {
    backgroundColor: 'color-mix(in oklab, var(--primary) 20%, transparent)',
    outline: '1px solid color-mix(in oklab, var(--primary) 45%, transparent)',
    borderRadius: '2px',
  },
  '.cm-selectionMatch': {
    backgroundColor: 'color-mix(in oklab, var(--secondary) 22%, transparent)',
    borderRadius: '2px',
  },
  '.cm-searchMatch': {
    backgroundColor: 'color-mix(in oklab, var(--shiki-yellow) 26%, transparent)',
    borderRadius: '2px',
  },
  '.cm-searchMatch.cm-searchMatch-selected': {
    backgroundColor: 'color-mix(in oklab, var(--primary) 32%, transparent)',
    outline: '1px solid var(--primary)',
  },
  '.cm-foldPlaceholder': {
    backgroundColor: 'var(--surface-container-high)',
    border: '1px solid var(--base-border)',
    color: 'var(--base-muted-foreground)',
    borderRadius: '4px',
    paddingInline: '0.35rem',
  },
  '.cm-panels': {
    backgroundColor: 'var(--surface-container-low)',
    color: 'var(--on-surface)',
    borderColor: 'var(--base-border)',
  },
  '.cm-panels.cm-panels-top': {
    borderBottom: '1px solid var(--base-border)',
  },
  '.cm-search': {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: '0.375rem',
    padding: '0.5rem 0.75rem',
    fontSize: '0.75rem',
    fontFamily: 'var(--font-sans, inherit)',
  },
  '.cm-search input.cm-textfield': {
    backgroundColor: 'var(--surface-container-lowest)',
    color: 'var(--on-surface)',
    border: '1px solid var(--base-input)',
    borderRadius: '0.5rem',
    padding: '0.25rem 0.5rem',
    fontSize: '0.75rem',
    outline: 'none',
  },
  '.cm-search input.cm-textfield:focus': {
    borderColor: 'var(--primary)',
  },
  '.cm-search button.cm-button': {
    backgroundImage: 'none',
    backgroundColor: 'var(--surface-container-high)',
    color: 'var(--on-surface)',
    border: '1px solid var(--base-border)',
    borderRadius: '0.5rem',
    padding: '0.2rem 0.5rem',
    cursor: 'pointer',
    fontSize: '0.75rem',
    textTransform: 'none',
  },
  '.cm-search button.cm-button:hover': {
    backgroundColor: 'var(--surface-container-highest)',
  },
  '.cm-search button[name="close"]': {
    backgroundColor: 'transparent',
    border: 'none',
    color: 'var(--base-muted-foreground)',
    cursor: 'pointer',
    fontSize: '1rem',
    lineHeight: '1',
    padding: '0.125rem 0.25rem',
    borderRadius: '0.375rem',
  },
  '.cm-search label': {
    display: 'inline-flex',
    alignItems: 'center',
    gap: '0.25rem',
    color: 'var(--base-muted-foreground)',
    fontSize: '0.75rem',
  },
})

/** CodeMirror 6 theme matching Corvori's Material You and Shiki CSS variables. */
export const corvoriCodeMirrorTheme = [
  editorTheme,
  syntaxHighlighting(highlightStyle),
]
