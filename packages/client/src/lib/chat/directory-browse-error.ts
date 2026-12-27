import { errorMessage } from '@cv/core/utils/errors'

/** Describes a folder browsing failure with a useful next step. */
export function directoryBrowseError(error: unknown): string {
  const message = errorMessage(error) ?? ''
  if (/\bENOENT\b|directory not found/i.test(message)) {
    return 'Directory not found'
  }
  if (/\b(EACCES|EPERM)\b|permission denied/i.test(message)) {
    return 'You don’t have access to this directory'
  }
  if (/\bENOTDIR\b/i.test(message)) {
    return 'This path isn’t a directory'
  }
  return 'Couldn’t open this folder'
}

/** Describes a filesystem mutation failure (create, rename, delete). */
export function fileOperationError(error: unknown, fallback: string): string {
  const message = errorMessage(error) ?? ''
  if (/\bEEXIST\b|already exists/i.test(message)) {
    return 'An item with that name already exists'
  }
  if (/\b(EACCES|EPERM)\b|permission denied/i.test(message)) {
    return 'Permission denied'
  }
  if (/\bENOENT\b/i.test(message)) {
    return 'Item not found'
  }
  if (/\bEBUSY\b/i.test(message)) {
    return 'Item is currently in use'
  }
  if (/\bENAMETOOLONG\b|too long/i.test(message)) {
    return 'Name is too long'
  }
  if (/cannot (delete|rename|contain)|invalid name|name is required/i.test(message)) {
    return message
  }
  return fallback
}
