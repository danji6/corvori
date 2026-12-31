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

function sameScope(a: ViewerRequest, b: ViewerRequest) {
  return a.userId === b.userId && a.sessionId === b.sessionId
    && a.path === b.path && a.workspace?.workspaceId === b.workspace?.workspaceId
    && a.workspace?.revision === b.workspace?.revision
}

/** Renew only after a fresh server authorization of the same file version. */
export async function grantViewer(request: ViewerRequest): Promise<ViewerFile> {
  const info = await inspectFile(request)
  const prior = request.previous ? leases.get(request.previous) : undefined
  const { path, size, version, kind } = info
  if (prior && sameScope(prior.request, request)) {
    if (prior.path === path && prior.version === version) {
      prior.expiry.refresh()
      return { path, size, version, kind, token: prior.token }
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
  return { path, size, version, kind, token }
}
