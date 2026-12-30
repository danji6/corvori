import { DEFAULT_TITLE_SYSTEM_PROMPT, TITLE_EXCERPT_LENGTH, truncateTitleExcerpt } from '@cv/core/title-generation'
import { limitPreview, readMarkdownPreview } from '@cv/core/utils/markdown-preview'

import type { Doc, Id } from '../../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../../_generated/server'
import { error } from '../../errors'
import { isShellToolPart } from '../../lib/userShell'
import { queryMessageSegments } from '../messageContents'
import { hasMessageScript, hasSavedTitle, isTextPart } from '../messages'
import { modelSegmentParts } from '../promptEvaluation/messageParts'
import { resolve as resolveProviders } from '../provider/connections'
import { findCredentialsForModel } from '../provider/providers'
import { getByOwnerId as getSettings } from '../settings'
import { findUserBySubject } from '../users'
import { syncTitle } from '../userSessions'
import { getMembership } from './memberships'
import { readSegmentPage } from './segmentReader'
import { getSessionSegments } from './segments'

export async function _getTitleContext(
  ctx: QueryCtx,
  {
    sessionId,
    assistantText,
  }: { sessionId: Id<'sessions'>; assistantText?: string },
) {
  const session = await ctx.db.get(sessionId)
  if (!session || hasSavedTitle(session)) return null
  return readTitleContext(ctx, session, assistantText)
}

export async function _getRegenerateTitleContext(
  ctx: QueryCtx,
  { sessionId, subject }: { sessionId: Id<'sessions'>; subject: string },
) {
  const user = await findUserBySubject(ctx, subject)
  if (!user) error('Profile not initialized', 409)
  const membership = await getMembership(ctx, sessionId, user._id)
  if (!membership) error('Not found', 404)

  const session = await ctx.db.get(sessionId)
  if (!session) error('Not found', 404)
  return readTitleContext(ctx, session)
}

async function readTitleContext(
  ctx: QueryCtx,
  session: Doc<'sessions'>,
  assistantText?: string,
) {
  const settings = await getSettings(ctx, session.ownerId)
  const modelId = settings?.titleModel
  const opening = await firstExchange(
    ctx,
    session._id,
    Boolean(modelId),
    assistantText,
    session.sideChat?.branchPosition,
  )

  return {
    ...opening,
    modelId,
    systemPrompt: settings?.titleSystemPrompt ?? DEFAULT_TITLE_SYSTEM_PROMPT,
    credentials: modelId && opening.exchange
      ? findCredentialsForModel(
        await resolveProviders(ctx, session.ownerId),
        modelId,
      )
      : undefined,
  }
}

/** Derives a title from the first readable line of the opening message. */
function fallbackTitle(parts: unknown[]) {
  let codeTitle = ''
  for (const part of parts) {
    const opening = openingPartText(part)
    if (!opening) continue
    if (opening.isShell) {
      codeTitle ||= shellCommandTitle(opening.text)
      continue
    }
    const { prose, code } = openingTitles(opening.text)
    if (prose) return prose
    codeTitle ||= code
  }
  return codeTitle
}

function openingPartText(part: unknown) {
  if (isTextPart(part)) return { text: part.text, isShell: false }
  if (!isShellToolPart(part)) return null
  const command = part.input?.cmd?.trim()
  return command ? { text: `$ ${command}`, isShell: true } : null
}

function shellCommandTitle(command: string) {
  return limitPreview(command.split('\n', 1)[0] ?? '', 100)
}

function openingTitles(text: string) {
  const { prose, code } = readMarkdownPreview(text)
  return {
    prose: cleanTitle(prose.split('\n', 1)[0] ?? ''),
    code: limitPreview(code.split('\n', 1)[0] ?? '', 100),
  }
}

export function sanitizeTitle(raw: string) {
  const { prose, code } = readMarkdownPreview(raw)
  return cleanTitle(prose || code)
}

function cleanTitle(text: string) {
  const cleaned = text
    .trim()
    .replace(/^["'`]+|["'`]+$/g, '')
    .replace(/^(title|chat|conversation)\s*[:-]\s*/i, '')
    .replace(/[.\s]+$/, '')
  return limitPreview(cleaned, 100)
}

/** Resolves a display title, falling back to the first user message. */
export function resolveTitle(
  title: string | undefined,
  messages: { role: string; parts: unknown[] }[],
): string {
  const trimmed = title?.trim()
  if (trimmed) return trimmed

  const user = messages.find((message) => message.role === 'user')
  const fallback = user ? fallbackTitle(user.parts) : ''
  return fallback || 'Untitled chat'
}

async function firstExchange(
  ctx: QueryCtx,
  sessionId: Id<'sessions'>,
  includeAssistant: boolean,
  assistantText?: string,
  afterPosition?: string,
) {
  const slices = await getSessionSegments(ctx, sessionId)
  const { page: messages } = await readSegmentPage(ctx, slices, {
    order: 'asc',
    bounds: afterPosition !== undefined
      ? { lower: afterPosition, lowerInclusive: false }
      : undefined,
    maxRows: 20,
  })

  const user = messages.find((m) => m.role === 'user')
  if (!user) return {}

  const { excerpt: userText, title: fallback } = await readOpening(
    ctx,
    user,
    includeAssistant,
  )
  if (!includeAssistant) return { fallback }

  if (assistantText === undefined || hasMessageScript(assistantText)) {
    assistantText = undefined
    const assistant = messages.find(
      (m) => m.role === 'assistant' && m.type !== 'summary',
    )
    if (assistant) assistantText = await readExcerpt(ctx, assistant)
  } else {
    assistantText = truncateTitleExcerpt(assistantText)
  }

  if (!userText.trim() && !assistantText?.trim()) return { fallback }

  const userLine = `User: ${userText}`
  const exchange = (
    assistantText === undefined
      ? userLine
      : `${userLine}\nAssistant: ${assistantText}`
  ).trim()
  return { fallback, exchange }
}

async function readOpening(
  ctx: QueryCtx,
  message: Doc<'messages'>,
  includeExcerpt: boolean,
) {
  let excerpt = ''
  let seenTextPart = false
  let proseTitle = ''
  let codeTitle = ''

  for await (const segment of queryMessageSegments(
    ctx,
    message._id,
    message.selectedVersion,
  )) {
    for (const part of await modelSegmentParts(ctx, segment)) {
      const opening = openingPartText(part)
      if (!opening) continue
      if (!proseTitle) {
        if (opening.isShell) {
          codeTitle ||= shellCommandTitle(opening.text)
        } else {
          const { prose, code } = openingTitles(opening.text)
          proseTitle = prose
          codeTitle ||= code
        }
      }
      if (includeExcerpt && excerpt.length < TITLE_EXCERPT_LENGTH) {
        if (seenTextPart) excerpt += ' '
        excerpt += opening.text.slice(0, TITLE_EXCERPT_LENGTH - excerpt.length)
        seenTextPart = true
      }
      const excerptFull = !includeExcerpt || excerpt.length === TITLE_EXCERPT_LENGTH
      if (proseTitle && excerptFull) {
        return { title: proseTitle, excerpt: truncateTitleExcerpt(excerpt) }
      }
    }
  }
  return {
    title: proseTitle || codeTitle,
    excerpt: truncateTitleExcerpt(excerpt),
  }
}

/** Reads only the selected segments needed for the title prompt. */
async function readExcerpt(ctx: QueryCtx, message: Doc<'messages'>) {
  let excerpt = ''
  let seenTextPart = false
  const segments = queryMessageSegments(
    ctx,
    message._id,
    message.selectedVersion,
  )

  for await (const segment of segments) {
    for (const part of await modelSegmentParts(ctx, segment)) {
      if (!isTextPart(part)) continue
      if (seenTextPart) excerpt += ' '
      seenTextPart = true
      excerpt += part.text.slice(0, TITLE_EXCERPT_LENGTH - excerpt.length)
      if (excerpt.length === TITLE_EXCERPT_LENGTH) {
        return truncateTitleExcerpt(excerpt)
      }
    }
  }
  return excerpt
}

export async function _patchTitle(
  ctx: MutationCtx,
  args: { sessionId: Id<'sessions'>; title: string },
) {
  const session = await ctx.db.get(args.sessionId)
  if (!session || hasSavedTitle(session)) return

  await ctx.db.patch(args.sessionId, {
    title: args.title,
    titleGenerationJobId: undefined,
  })
  await syncTitle(ctx, args.sessionId, args.title)
}
