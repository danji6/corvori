import { VIEWER_LEASE_MS, type ViewerFile } from '@cv/core/workspace/viewer'
import { randomUUID } from 'node:crypto'

import { type FileInfo, inspectFile, type ViewerRequest } from './access'

export type Lease = FileInfo & {
  request: ViewerRequest
  token: string
  lifetime: AbortController
  expiry: NodeJS.Timeout
}

const leases = new Map<string, Lease>()

export function lookupLease(token: string) {
  return leases.get(token)
}

export function revokeLease(token: string) {
  const grant = leases.get(token)
  if (!grant) return
  leases.delete(token)
  clearTimeout(grant.expiry)
  grant.lifetime.abort()
}

export function revokeViewers(sessionIds?: string[], userId?: string) {
  for (const grant of leases.values()) {
    if (userId && grant.request.userId !== userId) continue
    if (!sessionIds || sessionIds.includes(grant.request.sessionId)) {
      revokeLease(grant.token)
    }
  }
}

export function updateLeaseVersion(token: string, version: string, size: number) {
  const grant = leases.get(token)
  if (!grant) return
  grant.version = version
  grant.size = size
  grant.expiry.refresh()
}

function toViewerFile(
  info: FileInfo,
  token: string,
): ViewerFile {
  const { path, size, version, kind, writable, readonlyReason } = info
  return {
    path,
    size,
    version,
    kind,
    token,
    ...(writable !== undefined && { writable }),
    ...(readonlyReason && { readonlyReason }),
  }
}

function sameScope(a: ViewerRequest, b: ViewerRequest) {
  return a.userId === b.userId && a.sessionId === b.sessionId
    && a.path === b.path && a.workspace?.workspaceId === b.workspace?.workspaceId
    && a.workspace?.revision === b.workspace?.revision
}

/** Renew only after a fresh server authorization of the same file version. */
export async function grantViewer(request: ViewerRequest): Promise<ViewerFile> {
  const info = await inspectFile(request)
  const prior = request.previous ? leases.get(request.previous) : undefined
  if (prior && sameScope(prior.request, request)) {
    if (prior.path === info.path && prior.version === info.version) {
      prior.writable = info.writable
      prior.readonlyReason = info.readonlyReason
      prior.expiry.refresh()
      return toViewerFile(prior, prior.token)
    }
    revokeLease(prior.token)
  }
  const token = randomUUID()
  const expiry = setTimeout(() => revokeLease(token), VIEWER_LEASE_MS)
  expiry.unref()
  leases.set(token, {
    ...info,
    token,
    request,
    expiry,
    lifetime: new AbortController(),
  })
  return toViewerFile(info, token)
}
