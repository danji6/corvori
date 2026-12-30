import type { ActionCtx } from '@cv/convex/_generated/server'
import { patchSegmentParts } from '@cv/convex/model/messageContents'
import { _trackOffloadedOutput } from '@cv/convex/model/stream/lifecycleCleanup'
import { resumeExecScript } from '@cv/convex/model/workspaceExec/engine'
import type { ScriptPart } from '@cv/convex/model/workspaceExec/parts'
import { commitExecResult, reserveExecResults } from '@cv/convex/model/workspaceExec/resultCommit'
import { savedExecResult } from '@cv/convex/model/workspaceExec/resultRecords'
import { EXEC_LIMITS } from '@cv/core/workspace/exec'
import type { ToolSet } from 'ai'
import { getFunctionName } from 'convex/server'
import { lifecycleDatabase } from './lifecycle-db'

type Setup = Parameters<typeof resumeExecScript>[2]

export function execResultFixture() {
  const db = lifecycleDatabase({
    sessions: [
      { _id: 'main', tailSegmentId: 'seg_main', segments: [{ segmentId: 'seg_main' }] },
      {
        _id: 'child',
        parent: { sessionId: 'main' },
        tailSegmentId: 'seg_child',
        segments: [{ segmentId: 'seg_child' }],
      },
    ],
    messageSegments: [
      { _id: 'seg_main', originSessionId: 'main' },
      { _id: 'seg_child', originSessionId: 'child' },
    ],
    sessionSegments: [
      { _id: 'ss_main', sessionId: 'main', segmentId: 'seg_main', order: 0 },
      { _id: 'ss_child', sessionId: 'child', segmentId: 'seg_child', order: 0 },
    ],
  })
  const blobs = new Map<string, Blob>()
  let nextCall = 0
  let nextBlob = 0
  let mutationTail = Promise.resolve()
  const faults = { store: 0, afterCommit: 0 }
  const storage = {
    store: async (blob: Blob) => {
      if (faults.store > 0 && blob.size > EXEC_LIMITS.payload) {
        faults.store--
        throw new Error('Simulated unavailable storage')
      }
      const id = `blob-${++nextBlob}`
      blobs.set(id, blob)
      return id
    },
    get: async (id: string) => blobs.get(id) ?? null,
    delete: async (id: string) => blobs.delete(id),
  }

  function run(code: string, tools: ToolSet = {}, sessionId = 'main') {
    const toolCallId = `call-${++nextCall}`
    const messageId = `message-${toolCallId}`
    const contentId = `contents-${toolCallId}`
    const streamId = `stream-${toolCallId}`
    const execution = { streamId: streamId as never, generation: 1 }
    const parent: ScriptPart = {
      type: 'tool-exec',
      toolCallId,
      state: 'input-available',
      input: { code },
    }
    const segmentId = `seg_${sessionId}`
    const content = {
      _id: contentId,
      messageId,
      sessionId,
      segmentId,
      version: 1,
      parts: [parent],
    }
    db.rows('messages').push({
      _id: messageId,
      segmentId,
      position: `00000000000000${nextCall}!${messageId}!2`,
      status: 'processing',
    })
    db.rows('messageContents').push(content)
    db.rows('streams').push({
      _id: streamId,
      sessionId,
      generation: 1,
      state: {
        phase: 'streaming',
        processingMessageId: messageId,
        processingContentId: contentId,
      },
    })
    const setup = {
      output: { _id: messageId, parts: content.parts },
      messages: [],
      toolRuntime: {
        tools,
        current: { names: Object.keys(tools) },
        frozen: { names: Object.keys(tools) },
        assertAccess: async () => {},
      },
    } as unknown as Setup
    const result = resumeExecScript(context(content), execution, setup,
      Date.now() + 30_000)
    return { result, execution, content, parent: () => content.parts[0]! }
  }

  function context(
    content: { sessionId: string; messageId: string; parts: ScriptPart[] },
  ) {
    return {
      runMutation: (
        ref: Parameters<typeof getFunctionName>[0],
        args: never,
      ) => {
        const mutation = mutationTail.then(async () => {
          switch (getFunctionName(ref)) {
            case 'streams:_patchMessage':
              await patchSegmentParts(
                db.ctx,
                content.sessionId as never,
                content.messageId as never,
                content as never,
                (args as { parts: ScriptPart[] }).parts,
              )
              return true
            case 'streams:_trackOffloadedOutput':
              return _trackOffloadedOutput(db.ctx, args)
            case 'streams:_reserveExecResults':
              return reserveExecResults(db.ctx, args)
            case 'streams:_commitExecResult': {
              const result = await commitExecResult(db.ctx, args)
              if (faults.afterCommit > 0) {
                faults.afterCommit--
                throw new Error('Simulated lost commit response')
              }
              return result
            }
            default:
              return true
          }
        })
        mutationTail = mutation.then(() => {}, () => {})
        return mutation
      },
      runQuery: async (
        ref: Parameters<typeof getFunctionName>[0],
        args: never,
      ) => {
        if (getFunctionName(ref) === 'streams:_savedExecResult') {
          return savedExecResult(db.ctx, args)
        }
        return true
      },
      storage,
    } as unknown as ActionCtx
  }

  return { ...db, faults, context, run, blobs, storage }
}
