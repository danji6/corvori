import { type Options as SanitizeSchema, defaultSchema } from 'rehype-sanitize'

/** Sanitizer schema extended with the custom nodes our remark plugins emit. */
export const sanitizeSchema: SanitizeSchema = {
  ...defaultSchema,
  tagNames: [
    ...(defaultSchema.tagNames ?? []),
    'label',
    'button',
    'md-group',
    'md-meta',
    'md-quoted',
    'md-mention',
    'md-skill-mention',
    'md-participant-mention',
    'md-streaming-cursor',
  ],
  attributes: {
    ...(defaultSchema.attributes ?? {}),
    code: [
      [
        'className',
        /^language-./,
        // Prevent math classes from getting stripped
        'math-inline',
        'math-display',
      ],
      'data*',
    ],
    'md-group': ['type', 'items', 'direction'],
    'md-meta': ['content'],
    'md-mention': ['path'],
    'md-skill-mention': ['path', 'origin'],
    'md-participant-mention': ['kind', 'participantid', 'name', 'triggersturn'],
    // Allow HTML with inline styling
    '*': [...(defaultSchema.attributes?.['*'] ?? []), 'style', 'className'],
  },
  protocols: {
    ...defaultSchema.protocols,
    href: [...(defaultSchema.protocols?.href ?? []), 'attachment'],
  },
}

/** Tags the sanitizer keeps; anything else renders as literal text. */
export const allowedTags = new Set(
  (sanitizeSchema.tagNames ?? []).map((tag) => tag.toLowerCase()),
)
