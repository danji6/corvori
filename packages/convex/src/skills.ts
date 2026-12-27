import { paginationOptsValidator } from 'convex/server'
import { v } from 'convex/values'

import { internalMutation, internalQuery } from './_generated/server'
import { authMutation, authQuery } from './functions'
import * as Completion from './model/skills/completion'
import { composerAssignedSkillAccess, composerProjectSkillAccess, composerSkillContext, composerToolkitSkillAccess } from './model/skills/composerContext'
import { assignedSkillAccess, projectSkillAccess } from './model/skills/context'
import * as Endpoints from './model/skills/endpoints'
import { claimExecution } from './model/skills/execution'
import * as Homes from './model/skills/homes'
import * as Imports from './model/skills/imports'
import * as Library from './model/skills/library'
import * as LibraryDeletion from './model/skills/libraryDeletion'
import * as Operations from './model/skills/operations'
import * as Preferences from './model/skills/preferences'
import { cleanupRecords } from './model/skills/removal'
import * as Uploads from './model/skills/uploads'
import * as Verification from './model/skills/verification'
import * as FileOperationsV from './validators/fileOperations'
import * as SkillsV from './validators/skills'

export const list = authQuery({
  args: SkillsV.skillListArgsValidator.fields,
  handler: Library.list,
})

export const deletionPreview = authQuery({
  args: { skillId: v.id('skills') },
  handler: LibraryDeletion.deletionPreview,
})

export const _removeDeletedAssignment = internalMutation({
  args: FileOperationsV.removeDeletedAssignmentArgsValidator.fields,
  handler: LibraryDeletion.removeDeletedAssignment,
})

export const _assignmentLibrary = internalQuery({
  args: { assignmentId: v.id('agentSkills') },
  handler: Library.assignmentLibrary,
})

export const setEnabled = authMutation({
  args: SkillsV.setSkillEnabledArgsValidator.fields,
  handler: Preferences.setEnabled,
})

export const verificationTargets = authQuery({
  args: SkillsV.verifySkillIdsValidator.fields,
  handler: Verification.verificationTargets,
})

export const _removeMissingSkill = internalMutation({
  args: SkillsV.removeMissingSkillArgsValidator.fields,
  handler: Verification.removeMissingSkill,
})

export const assigned = authQuery({
  args: { agentId: v.id('agents'), paginationOpts: paginationOptsValidator },
  handler: Library.assigned,
})

export const start = authMutation({
  args: FileOperationsV.startFileOperationArgsValidator.fields,
  handler: (ctx, { operation }) => Endpoints.start(ctx, operation),
})

export const retry = authMutation({
  args: { operationId: v.id('agentFileOperations') },
  handler: Operations.retry,
})

export const operation = authQuery({
  args: { operationId: v.id('agentFileOperations') },
  handler: Endpoints.operation,
})

export const generateUploadUrl = authMutation({
  args: {},
  handler: Uploads.generateUploadUrl,
})

export const recordUpload = authMutation({
  args: { uploadId: v.id('skillUploads'), storageId: v.id('_storage') },
  handler: Uploads.recordUpload,
})

export const _getUpload = internalQuery({
  args: {
    storageId: v.optional(v.id('_storage')),
    uploadId: v.optional(v.id('skillUploads')),
  },
  handler: Uploads.getUpload,
})

export const _verifyUpload = internalMutation({
  args: { uploadId: v.id('skillUploads') },
  handler: Uploads.verifyUpload,
})

export const _deleteUpload = internalMutation({
  args: { uploadId: v.id('skillUploads') },
  handler: Uploads.deleteUpload,
})

export const _assignments = internalQuery({
  args: SkillsV.skillAssignmentsArgsValidator.fields,
  handler: Endpoints.assignments,
})

export const _agent = internalQuery({
  args: { agentId: v.id('agents') },
  handler: Endpoints.agent,
})

export const _assignedSkillAccess = internalQuery({
  args: SkillsV.skillReadArgsValidator,
  handler: assignedSkillAccess,
})

export const _projectSkillAccess = internalQuery({
  args: SkillsV.projectSkillReadArgsValidator,
  handler: projectSkillAccess,
})

export const _getComposerSkillContext = internalQuery({
  args: SkillsV.composerSkillContextArgsValidator.fields,
  handler: composerSkillContext,
})

export const _composerAssignedSkillAccess = internalQuery({
  args: SkillsV.composerSkillReadArgsValidator.fields,
  handler: composerAssignedSkillAccess,
})

export const _composerProjectSkillAccess = internalQuery({
  args: SkillsV.composerProjectSkillReadArgsValidator.fields,
  handler: composerProjectSkillAccess,
})

export const _composerToolkitSkillAccess = internalQuery({
  args: SkillsV.composerToolkitSkillReadArgsValidator.fields,
  handler: composerToolkitSkillAccess,
})

export const _complete = internalMutation({
  args: FileOperationsV.completeAgentFileArgsValidator.fields,
  handler: Completion.complete,
})

export const _fail = internalMutation({
  args: FileOperationsV.failAgentFileArgsValidator.fields,
  handler: Completion.fail,
})

export const _prepareImportSkill = internalMutation({
  args: SkillsV.prepareSkillImportArgsValidator.fields,
  handler: Imports.prepare,
})

export const _finishImportSkill = internalMutation({
  args: SkillsV.finishSkillImportArgsValidator.fields,
  handler: Imports.finish,
})

export const _continueImport = internalMutation({
  args: SkillsV.continueSkillImportArgsValidator.fields,
  handler: Imports.continueImport,
})

export const _claimExecution = internalMutation({
  args: FileOperationsV.operationAttemptArgsValidator.fields,
  handler: claimExecution,
})

export const _copyAssignments = internalMutation({
  args: FileOperationsV.copySkillAssignmentsArgsValidator.fields,
  handler: Endpoints.copyAssignments,
})

export const _watchdog = internalMutation({
  args: FileOperationsV.operationAttemptArgsValidator.fields,
  handler: Endpoints.watchdog,
})

export const getHome = authQuery({
  args: { agentId: v.id('agents') },
  handler: Homes.getHome,
})

export const _reserveDestination = internalMutation({
  args: FileOperationsV.reserveHomeArgsValidator.fields,
  handler: Endpoints.reserveDestination,
})

export const _invalidateHomeCaches = internalMutation({
  args: FileOperationsV.invalidateAgentHomeArgsValidator.fields,
  handler: Endpoints.invalidateHomeCaches,
})

export const _cleanupHomeRecords = internalMutation({
  args: FileOperationsV.operationAttemptArgsValidator.fields,
  handler: cleanupRecords,
})
