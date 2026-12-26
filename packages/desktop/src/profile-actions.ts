import { writeJson } from '@cv/core/atomic-json'
import { APP_NAME } from '@cv/core/const'
import { defaultProfileRoot, managedLocation, moveName, readLocation, saveLocation } from '@cv/core/profile-location'
import { planProfileMove, type ProfileMove } from '@cv/core/profile-move'
import { app, dialog } from 'electron'
import { join } from 'node:path'
import { runProfileWorker } from './profile-worker'
import type { PromptFn } from './prompts'
import { profile, profileManaged } from './settings'

function storageSize(bytes: number) {
  const gigabytes = bytes >= 1024 ** 3
  const size = bytes / 1024 ** (gigabytes ? 3 : 2)
  return `${size.toFixed(1)} ${gigabytes ? 'GiB' : 'MiB'}`
}

export async function chooseProfileMove(ask: PromptFn, local: boolean) {
  if (await profileManaged()) {
    throw new Error('The profile location is externally managed.')
  }
  const { filePaths } = await dialog.showOpenDialog({
    title: `Choose an empty ${APP_NAME} folder or its parent`,
    properties: ['openDirectory', 'createDirectory'],
  })
  if (!filePaths.length) return
  const plan = await planProfileMove(profile.root, filePaths[0])
  const confirmed = await ask({
    title: 'Move profile and restart?',
    description: [
      `From: ${plan.source}`,
      `To: ${plan.target}`,
      `${storageSize(plan.size)} to copy · ${storageSize(plan.available)} available`,
      'This moves all local data and credentials.',
      local
        ? 'The server needs to restart.'
        : 'Your local profile will be moved.',
    ].join('\n\n'),
    confirmText: 'Move and restart',
  })
  if (confirmed) return plan
}

export function scheduleMove({ source, target, parentId, targetId }: ProfileMove) {
  writeJson(join(defaultProfileRoot(), moveName), { source, target, parentId, targetId })
  app.relaunch()
  app.quit()
}

async function offerCleanup(ask: PromptFn, local: boolean) {
  if (managedLocation()) return
  const location = readLocation()
  if (!location?.previous || location.path !== profile.root) return
  if (location.database && !local) return
  const remove = await ask({
    title: 'Remove old profile files?',
    description: [
      `Your profile is now in ${location.path}`,
      `Permanently delete the old files in ${location.previous.path}?`,
    ].join('\n\n'),
    cancelText: 'Keep files',
    confirmText: 'Remove old files',
    variant: 'destructive',
  })
  if (!remove) {
    saveLocation({ ...location, previous: undefined })
    return
  }
  await runProfileWorker(['cleanup', location.id])
}

export async function cleanup(ask: PromptFn, local: boolean) {
  try {
    await offerCleanup(ask, local)
  } catch (error) {
    dialog.showErrorBox('Could not clean up the old profile', String(error))
  }
}
