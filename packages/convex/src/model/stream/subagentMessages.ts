import type { Id } from '../../_generated/dataModel'
import type { MutationCtx } from '../../_generated/server'
import { SIDE_CHAT_MESSAGE_PART_TYPE, type SideChatMessagePart } from '../../lib/sideChatMessage'
import { reserveOrDebounceTurn } from '../chat/reserve'
import { insertMessage } from '../messageContents'
import { syncActivity } from '../messages'
import { getSessionWithWorkspace } from '../session/folderContext'
import { getAccess, getActiveStream } from '../session/memberships'
import { availableSessionAgent } from './lifecycleReservations'
import type { TaskContext } from './subagentTasks'

function messageInput(input: unknown) {
  if (!input || typeof input !== 'object') return
  const { task, message } = input as Record<string, unknown>
  if (typeof message !== 'string' || !message.trim()) return
  const normalizedTask = typeof task === 'string' && task.trim()
    ? task.trim()
    : undefined
  return { task: normalizedTask, message: message.trim() }
}

async function messageTarget(
  ctx: MutationCtx,
  { stream, spawnable }: TaskContext,
  sessionId: Id<'sessions'>,
) {
  const session = await getSessionWithWorkspace(ctx, sessionId)
  if (!session || session.parent?.sessionId !== stream.sessionId) return
  const target = await availableSessionAgent(ctx, session)
  if (!target || !spawnable.some(agent => agent._id === target._id)) return

  const activeStream = await getActiveStream(ctx, sessionId)
  if (activeStream?.state.phase === 'stopping' || activeStream?.stopAt) return
  if (activeStream && activeStream.agentId !== target._id) return
  return { session, activeStream }
}

/** Sends a side-chat agent message to its parent main session and wakes its agent. */
async function sendMainChatMessage(
  ctx: MutationCtx,
  context: TaskContext,
  message: string,
) {
  const parentSessionId = context.session.sideChat?.parentSessionId
  if (!parentSessionId) {
    return { errorText: 'This chat is no longer linked to a main chat.' }
  }

  const mainSession = await getSessionWithWorkspace(ctx, parentSessionId)
  if (!mainSession || mainSession.settings?.disabled) {
    return { errorText: 'The main chat is unavailable.' }
  }
  if (mainSession.contextLock || mainSession.sessionFilesPending) {
    return { errorText: 'The main chat is temporarily busy updating its workspace.' }
  }

  const access = await getAccess(ctx, mainSession._id, context.stream.invokedBy)
  if (!access) return { errorText: 'The main chat is unavailable.' }

  const agent = await availableSessionAgent(ctx, mainSession)
  if (!agent) return { errorText: 'The main chat has no available agent.' }

  const activeStream = await getActiveStream(ctx, mainSession._id)
  const part: SideChatMessagePart = {
    type: SIDE_CHAT_MESSAGE_PART_TYPE,
    sessionId: context.session._id,
    agentName: context.parent.name,
    ...(context.session.title ? { title: context.session.title } : {}),
    text: message,
  }

  const { messageId } = await insertMessage(ctx, {
    sessionId: mainSession._id,
    sender: { type: 'agent', id: context.stream.agentId },
    role: 'user',
    status: 'done',
  }, [part])
  await syncActivity(ctx, mainSession._id, [part])

  await reserveOrDebounceTurn(ctx, {
    session: mainSession,
    messageId,
    activeStream,
    invokedBy: context.stream.invokedBy,
    silent: false,
  })

  return {
    output: activeStream
      ? 'Message sent to the main chat. It will be seen once the current turn finishes.'
      : 'Message sent to the main chat.',
  }
}

/** Sends plain text as the parent agent, or from a side chat back to its main chat. */
export async function sendTaskMessage(
  ctx: MutationCtx,
  context: TaskContext,
  input: unknown,
) {
  const request = messageInput(input)
  if (!request) return { errorText: 'A message is required.' }

  const { task, message } = request
  if (context.session.sideChat && (!task || task.toLowerCase() === 'main')) {
    return sendMainChatMessage(ctx, context, message)
  }

  if (!task) return { errorText: 'A task name and message are required.' }
  if (!context.canDelegate) {
    return { errorText: 'Delegation is no longer enabled.' }
  }

  const { children, stream } = context
  const sessionId = children.get(task)
  if (!sessionId) return { errorText: `Unknown task "${task}".` }
  const target = await messageTarget(ctx, context, sessionId)
  if (!target) return { errorText: `Task "${task}" is unavailable.` }
  const { session, activeStream } = target

  const parts = [{ type: 'text', text: message }]
  const { messageId } = await insertMessage(ctx, {
    sessionId,
    sender: { type: 'agent', id: stream.agentId },
    role: 'user',
    status: 'done',
  }, parts)
  await syncActivity(ctx, sessionId, parts)

  const started = await reserveOrDebounceTurn(ctx, {
    session,
    messageId,
    activeStream,
    invokedBy: stream.invokedBy,
    silent: false,
  })
  if (started) {
    await ctx.db.patch(started, {
      reportToParent: true,
      changeGroupId: stream.changeGroupId ?? String(stream._id),
    })
  } else if (activeStream) {
    await ctx.db.patch(activeStream._id, { reportToParent: true })
  }
  return { output: `Message sent to "${task}". Its report will arrive later.` }
}
