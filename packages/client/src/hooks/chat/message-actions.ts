import { useMessageStore } from '@/hooks/chat/messages'
import { useActiveSession, useActiveSessionId } from '@/hooks/chat/session'
import { useStreamStore } from '@/hooks/chat/stream'
import { flattenWindowPages } from '@/lib/chat/message-window-pages'
import { attachmentPartSelection, type PartAddress } from '@/lib/chat/parts'
import { api } from '@cv/convex/_generated/api'
import type { Id } from '@cv/convex/_generated/dataModel'
import type { DeleteMessageAttachmentArgs, DeleteMessagePartsArgs, DeleteMessagesFromArgs, DeleteWorkGroupArgs } from '@cv/convex/validators/messages'
import { isMessageContent, matchesPartSelection, partRemovalFilter } from '@cv/core/transcript-parts'
import { linkPreviewUrls } from '@cv/core/utils/markdown-links'
import { serializedSize } from '@cv/core/utils/size'
import type { OptimisticLocalStore } from 'convex/browser'
import { useMutation } from 'convex/react'
import type { FunctionReturnType } from 'convex/server'
import { useCallback } from 'react'

type WindowMessage = FunctionReturnType<typeof api.chat.messagesWindow>['page'][number]

export function useAbortStream() {
  const session = useActiveSession()
  const streamStore = useStreamStore()

  const stopMutation = useMutation(api.chat.stopStream).withOptimisticUpdate(
    (store, { sessionId, execution }) => {
      if (!execution) return
      const args = { sessionId }
      const stream = store.getQuery(api.chat.getActiveStream, args)
      if (
        stream?._id !== execution.streamId
        || stream.generation !== execution.generation
      ) {
        return
      }
      store.setQuery(api.chat.getActiveStream, args, {
        ...stream,
        status: 'stopping',
      })
    },
  )

  return useCallback(() => {
    const stream = streamStore.getStream()
    if (!session || stream?.status === 'stopping') return
    stopMutation({
      sessionId: session._id,
      execution: stream
        ? { streamId: stream._id, generation: stream.generation }
        : undefined,
    }).catch(console.error)
  }, [session, stopMutation, streamStore])
}

export function useDeleteMessage() {
  const sessionId = useActiveSessionId()
  const messageStore = useMessageStore()
  const deleteMutation = useMutation(
    api.chat.deleteMessage,
  ).withOptimisticUpdate((store, { sessionId, messageId, groupMembers = [] }) => {
    const selected = new Set([messageId, ...groupMembers])
    updateMessagePages(
      store,
      sessionId,
      (page) => page.filter((message) => !selected.has(message._id)),
    )
  })

  return useCallback(
    async (id: string, groupMembers?: string[]) => {
      if (!sessionId) return
      await deleteMutation({
        sessionId: sessionId as Id<'sessions'>,
        messageId: id as Id<'messages'>,
        groupMembers: groupMembers as Id<'messages'>[] | undefined,
      })
      for (const member of [id, ...(groupMembers ?? [])]) {
        messageStore.evict(member)
      }
    },
    [deleteMutation, messageStore, sessionId],
  )
}

export function useDeleteMessagesFrom() {
  const sessionId = useActiveSessionId()
  const deleteMutation = useMutation(
    api.chat.deleteMessagesFrom,
  ).withOptimisticUpdate((store, { sessionId, messageId, from }) => {
    const queries = store
      .getAllQueries(api.chat.messagesWindow)
      .filter((query) => query.args.sessionId === sessionId)
    const owner = queries.find(({ value }) =>
      value?.page.some(
        (message) =>
          message._id === messageId
          && (!from
            || matchesPartSelection(
              message.selectedVersion,
              message.segments,
              from.addresses,
              from.expected,
            )),
      )
    )
    const anchor = owner?.value?.page.find((message) => message._id === messageId)
    if (!owner || !anchor) return
    const start = from?.addresses[0]
    const remove = partRemovalFilter([], start)

    for (const query of queries) {
      if (!query.value) continue
      const previous = query.value.page
      const last = previous.at(-1)
      if (!last || last.position < anchor.position) continue
      if (
        start
        && last._id === anchor._id
        && last.segments.at(-1)!.segmentIndex < start.segmentIndex
      ) {
        continue
      }
      const page = previous.flatMap((message) => {
        if (message.position < anchor.position) return [message]
        if (message._id !== messageId || !from) return []
        return retainedMessageParts(message, remove, false)
      })
      store.setQuery(api.chat.messagesWindow, query.args, {
        ...query.value,
        page,
        hasNewer: false,
        atTail: true,
        hasMoreInRange: false,
      })
    }
  })

  return useCallback(
    async (id: string, from?: DeleteMessagesFromArgs['from']) => {
      if (!sessionId) return
      return deleteMutation({
        sessionId: sessionId as Id<'sessions'>,
        messageId: id as Id<'messages'>,
        from,
      })
    },
    [deleteMutation, sessionId],
  )
}

export function useEditMessage() {
  const sessionId = useActiveSessionId()
  const messageStore = useMessageStore()

  const editMutation = useMutation(api.chat.editMessage).withOptimisticUpdate(
    (store, { sessionId, messageId, content }) => {
      if (content === undefined) return
      if (!content.trim()) {
        updateMessagePages(
          store,
          sessionId,
          (page) => page.filter((message) => message._id !== messageId),
        )
        return
      }

      updateMessagePages(store, sessionId, (page) =>
        page.map((message) => {
          if (message._id !== messageId) return message
          const parts = [{ type: 'text', text: content }]
          const saved = message.segments.flatMap(
            (segment) => segment.linkPreviews ?? [],
          )
          const previews = saved.length
            ? linkPreviewUrls(content)
              .map((url) => saved.find((entry) => entry.url === url))
              .filter((entry) => entry !== undefined)
            : []
          const sizeBytes = serializedSize(parts)
            + (previews.length ? serializedSize(previews) : 0)
          return {
            ...message,
            segments: [
              {
                segmentIndex: 0,
                parts,
                sizeBytes,
                ...(previews.length && { linkPreviews: previews }),
              },
            ],
            sizeBytes,
            hasOlderSegments: false,
            hasNewerSegments: false,
          }
        }))
    },
  )

  return useCallback(
    async (id: string, content?: string, removeReplyQuote?: true) => {
      if (!sessionId) return
      const deleted = await editMutation({
        sessionId: sessionId as Id<'sessions'>,
        messageId: id as Id<'messages'>,
        content,
        removeReplyQuote,
      })
      if (deleted) messageStore.evict(id)
    },
    [editMutation, messageStore, sessionId],
  )
}

export function useEditMessagePart() {
  const sessionId = useActiveSessionId()
  const messageStore = useMessageStore()

  const editMutation = useMutation(api.chat.editMessagePart).withOptimisticUpdate(
    (store, { sessionId, messageId, segmentIndex, partIndex, text }) => {
      if (!text.trim()) {
        removeMessagePartsFromPages(store, {
          sessionId,
          messageId,
          addresses: [{ segmentIndex, partIndex }],
        })
        return
      }
      updateMessagePages(
        store,
        sessionId,
        (page) =>
          page.map((message) =>
            message._id === messageId
              ? {
                ...message,
                segments: message.segments.map((segment) =>
                  segment.segmentIndex === segmentIndex
                    ? {
                      ...segment,
                      parts: segment.parts.map((part, i) =>
                        i === partIndex
                          ? { ...(part as object), text }
                          : part
                      ),
                    }
                    : segment
                ),
              }
              : message
          ),
      )
    },
  )

  return useCallback(async (
    id: string,
    address: PartAddress,
    text: string,
    removeReplyQuote?: true,
  ) => {
    if (!sessionId) return
    const result = await editMutation({
      sessionId: sessionId as Id<'sessions'>,
      messageId: id as Id<'messages'>,
      segmentIndex: address.segmentIndex,
      partIndex: address.partIndex,
      text,
      removeReplyQuote,
    })
    if (result.deleted) messageStore.evict(id)
  }, [editMutation, messageStore, sessionId])
}

export function useDeleteMessageParts() {
  const sessionId = useActiveSessionId()
  const messageStore = useMessageStore()
  const deleteMutation = useMutation(api.chat.deleteMessageParts)
    .withOptimisticUpdate(removeMessagePartsFromPages)

  return useCallback(async (args: Omit<DeleteMessagePartsArgs, 'sessionId'>) => {
    if (!sessionId) return
    if (
      await deleteMutation({
        ...args,
        sessionId: sessionId as Id<'sessions'>,
      })
    ) messageStore.evict(args.messageId)
  }, [deleteMutation, messageStore, sessionId])
}

export function useDeleteMessageAttachment() {
  const sessionId = useActiveSessionId()
  const messageStore = useMessageStore()
  const remove = useMutation(api.chat.deleteMessageAttachment)
    .withOptimisticUpdate((store, args) => {
      removeMessagePartsFromPages(store, {
        sessionId: args.sessionId,
        messageId: args.messageId,
        ...attachmentPartSelection(args),
      })
    })

  return useCallback(async (args: Omit<DeleteMessageAttachmentArgs, 'sessionId'>) => {
    if (!sessionId) return
    if (
      await remove({
        ...args,
        sessionId: sessionId as Id<'sessions'>,
      })
    ) messageStore.evict(args.messageId)
  }, [messageStore, remove, sessionId])
}

export function useDeleteWorkGroup() {
  const sessionId = useActiveSessionId()
  const messageStore = useMessageStore()
  const remove = useMutation(api.chat.deleteWorkGroup)
    .withOptimisticUpdate(removeWorkGroupFromPages)

  return useCallback(async (args: Omit<DeleteWorkGroupArgs, 'sessionId'>) => {
    if (!sessionId) return
    const deleted = await remove({
      ...args,
      sessionId: sessionId as Id<'sessions'>,
    })
    for (const id of deleted) messageStore.evict(id)
  }, [messageStore, remove, sessionId])
}

export function useRetryMessage() {
  const sessionId = useActiveSessionId()
  const retry = useMutation(api.chat.retryMessage)

  return useCallback((id: string) => {
    if (!sessionId) return
    retry({
      sessionId: sessionId as Id<'sessions'>,
      messageId: id as Id<'messages'>,
    }).catch(console.error)
  }, [retry, sessionId])
}

export function useSelectMessageVersion() {
  const sessionId = useActiveSessionId()
  const select = useMutation(api.chat.selectMessageVersion)

  return useCallback((id: string, version: number) => {
    if (!sessionId) return
    select({
      sessionId: sessionId as Id<'sessions'>,
      messageId: id as Id<'messages'>,
      version,
    }).catch(console.error)
  }, [select, sessionId])
}

function removeMessagePartsFromPages(
  store: OptimisticLocalStore,
  { sessionId, messageId, addresses, from, expected }: DeleteMessagePartsArgs,
) {
  const remove = partRemovalFilter(addresses, from)

  updateMessagePages(store, sessionId, (page) =>
    page.flatMap((message) => {
      if (message._id !== messageId) return [message]
      if (
        expected
        && !matchesPartSelection(
          message.selectedVersion,
          message.segments,
          addresses,
          expected,
        )
      ) return [message]
      return retainedMessageParts(message, remove, message.hasNewerSegments)
    }))
}

function removeWorkGroupFromPages(
  store: OptimisticLocalStore,
  { sessionId, selections }: DeleteWorkGroupArgs,
) {
  const pages = store
    .getAllQueries(api.chat.messagesWindow)
    .filter((query) => query.args.sessionId === sessionId)
    .flatMap(({ value }) => value ?? [])
  const messages = new Map(
    flattenWindowPages(pages).map((message) => [message._id, message]),
  )
  const removals = new Map<string, ReturnType<typeof partRemovalFilter>>()

  for (const { messageId, segments } of selections) {
    const message = messages.get(messageId)
    if (!message) return
    const matches = segments.every(({ addresses, expected }) =>
      matchesPartSelection(
        message.selectedVersion,
        message.segments,
        addresses,
        expected,
      )
    )
    if (!matches) return
    const addresses = segments.flatMap((segment) => segment.addresses)
    removals.set(messageId, partRemovalFilter(addresses))
  }

  updateMessagePages(store, sessionId, (page) => page.flatMap((message) => {
    const remove = removals.get(message._id)
    return remove
      ? retainedMessageParts(message, remove, message.hasNewerSegments)
      : [message]
  }))
}

function retainedMessageParts(
  message: WindowMessage,
  remove: (segment: number, index: number) => boolean,
  hasNewerSegments: boolean,
): WindowMessage[] {
  const segments = message.segments.flatMap((segment) => {
    const parts = segment.parts.filter((_, i) => !remove(segment.segmentIndex, i))
    if (!parts.length) return []
    if (parts.length === segment.parts.length) return [segment]
    return [{
      ...segment,
      parts,
      sizeBytes: serializedSize(parts) + serializedSize(segment.linkPreviews),
    }]
  })

  if (!segments.length) return []
  if (
    !message.hasOlderSegments
    && !hasNewerSegments
    && !segments.some((s) => s.parts.some(isMessageContent))
  ) return []

  return [{
    ...message,
    segments,
    hasNewerSegments,
    sizeBytes: segments.reduce((sum, s) => sum + s.sizeBytes, 0),
  }]
}

function updateMessagePages(
  store: OptimisticLocalStore,
  sessionId: Id<'sessions'>,
  updatePage: (page: WindowMessage[]) => WindowMessage[],
) {
  for (const query of store.getAllQueries(api.chat.messagesWindow)) {
    if (query.args.sessionId !== sessionId) continue
    const value = query.value
    if (!value) continue
    const page = updatePage(value.page)
    if (page === value.page) continue
    store.setQuery(api.chat.messagesWindow, query.args, { ...value, page })
  }
}
