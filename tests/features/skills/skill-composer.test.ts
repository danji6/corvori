/// <reference types="bun-types" />
import type { Id } from '@cv/convex/_generated/dataModel'
import type { ActionCtx } from '@cv/convex/_generated/server'
import { listComposerSkills, resolveSkillLinks } from '@cv/convex/model/skills/composerActions'
import { composerAssignedSkillAccess, composerProjectSkillAccess, composerSkillContext, composerToolkitSkillAccess } from '@cv/convex/model/skills/composerContext'
import { assignments } from '@cv/convex/model/skills/endpoints'
import { toolkitCatalogSchema, toolkitSkillCatalog } from '@cv/sidecar/toolkits/catalog'
import { afterEach, describe, expect, test } from 'bun:test'
import { getFunctionName } from 'convex/server'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { skillsDatabase } from '~/tests/helpers/skills-db'

const tempDirs: string[] = []
afterEach(() => {
  while (tempDirs.length) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

function makeSkillDir(root: string, relDir: string, name: string, body: string) {
  const dir = path.join(root, relDir, name)
  mkdirSync(dir, { recursive: true })
  writeFileSync(
    path.join(dir, 'SKILL.md'),
    `---\nname: ${name}\ndescription: ${name} instructions\n---\n\n${body}\n`,
  )
  return dir
}

async function runWithComposerFixture(
  options: {
    subject: string
    agentTools?: string[]
    hasActiveAgent?: boolean
  },
  run: (ctx: ActionCtx, sessionId: Id<'sessions'>) => Promise<void>,
) {
  const root = mkdtempSync(path.join(tmpdir(), 'corvori-composer-skills-'))
  tempDirs.push(root)

  const homeDir = path.join(root, 'home')
  const projectDir = path.join(root, 'project')
  const toolkitDir = path.join(root, 'toolkit')
  makeSkillDir(homeDir, 'skills', 'personal-only', 'Personal instructions.')
  makeSkillDir(homeDir, 'skills', 'shared-name', 'Personal version.')
  makeSkillDir(projectDir, '.agents/skills', 'project-only', 'Project instructions.')
  makeSkillDir(projectDir, '.agents/skills', 'shared-name', 'Project version.')
  makeSkillDir(toolkitDir, '.agents/skills', 'toolkit-only', 'Toolkit instructions.')

  const db = skillsDatabase()
  db.rows('users').push(
    { _id: 'owner', subject: 'sub-owner', role: 'admin' },
    { _id: 'member', subject: 'sub-member', role: 'user' },
    { _id: 'outsider', subject: 'sub-outsider', role: 'user' },
  )
  db.rows('agentHomes').push({
    _id: 'home1',
    ownerId: 'owner',
    originAgentId: 'agent1',
    path: homeDir,
    revision: 1,
  })
  db.rows('toolkits').push({
    _id: 'tk1',
    ownerId: 'owner',
    name: 'Ops Kit',
    root: toolkitDir,
    revision: 'rev-1',
    status: 'ready',
    skillsEnabled: true,
    disabledSkills: [],
  })
  db.rows('agents').push({
    _id: 'agent1',
    ownerId: 'owner',
    homeId: 'home1',
    toolkitIds: ['tk1'],
    // Explicitly omit 'skills' capability when testing capability decoupling
    tools: options.agentTools ?? [],
  })
  db.rows('agentSkills').push(
    {
      _id: 'as1',
      homeId: 'home1',
      ownerId: 'owner',
      skillId: 'sk1',
      name: 'personal-only',
    },
    {
      _id: 'as2',
      homeId: 'home1',
      ownerId: 'owner',
      skillId: 'sk2',
      name: 'shared-name',
    },
  )
  db.rows('sessionFolders').push({
    _id: 'folder1',
    ownerId: 'owner',
    name: 'Work',
    sources: [
      { id: 'src-1', path: projectDir, label: 'Repo', discoverSkills: true },
    ],
    sourceRevision: 1,
  })
  db.rows('sessions').push({
    _id: 'session1',
    ownerId: 'owner',
    folderId: 'folder1',
    ...(options.hasActiveAgent !== false && { activeAgentId: 'agent1' }),
    settings: {},
  })
  db.rows('userSessions').push(
    { _id: 'us1', sessionId: 'session1', userId: 'owner', role: 'owner' },
    { _id: 'us2', sessionId: 'session1', userId: 'member', role: 'member' },
  )

  const originalFetch = globalThis.fetch
  const secret = process.env.SIDECAR_SECRET
  const dataDir = process.env.CHAT_SIDECAR_DATA_DIR
  process.env.SIDECAR_SECRET = 'fixture-secret'
  process.env.CHAT_SIDECAR_DATA_DIR = path.join(root, 'data')

  const { readAssignedSkill } = await import('@cv/sidecar/agent-files/read-skill')
  const { readProjectSkill } = await import(
    '@cv/sidecar/agent-files/read-project-skill'
  )
  const { readSkillResource } = await import('@cv/sidecar/agent-files/read-skill')

  globalThis.fetch = (async (input, init) => {
    const url = String(input)
    const body = JSON.parse(String(init?.body ?? '{}'))
    if (url.endsWith('/agent-files/status')) {
      return Response.json({ exists: true, path: homeDir })
    }
    if (url.endsWith('/agent-files/metadata')) {
      return Response.json({
        entries: (body.names as string[]).map((name) => ({
          name,
          description: `${name} instructions`,
          path: path.join(homeDir, 'skills', name, 'SKILL.md'),
          canonicalDirectory: path.join(homeDir, 'skills', name),
        })),
      })
    }
    if (url.endsWith('/toolkits/catalog')) {
      // Skip sidecar manifest assertion for fixture toolkit by scanning sources directly
      const parsed = toolkitCatalogSchema.parse(body)
      const rewritten = {
        ...parsed,
        sources: parsed.sources.map((s) =>
          s.toolkitName ? { ...s, toolkitName: undefined, revision: undefined } : s
        ),
      }
      const res = await toolkitSkillCatalog(rewritten)
      return Response.json({
        ...res,
        entries: res.entries.map((entry) =>
          entry.origin === 'Toolkit: Ops Kit'
            ? { ...entry, skill_id: `${entry.name}@toolkit:ops kit` }
            : entry
        ),
      })
    }
    if (url.endsWith('/agent-files/read-skill')) {
      return Response.json(await readAssignedSkill(body))
    }
    if (url.endsWith('/agent-files/read-project-skill')) {
      return Response.json(await readProjectSkill(body))
    }
    if (url.endsWith('/toolkits/read')) {
      const dir = path.join(body.root, '.agents', 'skills', body.name)
      return Response.json(await readSkillResource(dir, body))
    }
    throw new Error(`Unexpected fetch ${url}`)
  }) as typeof fetch

  const ctx = {
    auth: {
      getUserIdentity: async () => ({ subject: options.subject }),
    },
    runQuery: async (ref: Parameters<typeof getFunctionName>[0], args: never) => {
      switch (getFunctionName(ref)) {
        case 'skills:_getComposerSkillContext':
          return composerSkillContext(db.ctx, args)
        case 'skills:_assignments':
          return assignments(db.ctx, args)
        case 'skills:_composerAssignedSkillAccess':
          return composerAssignedSkillAccess(db.ctx, args)
        case 'skills:_composerProjectSkillAccess':
          return composerProjectSkillAccess(db.ctx, args)
        case 'skills:_composerToolkitSkillAccess':
          return composerToolkitSkillAccess(db.ctx, args)
        default:
          throw new Error(`Unexpected query ${getFunctionName(ref)}`)
      }
    },
  } as unknown as ActionCtx

  try {
    await run(ctx, 'session1' as Id<'sessions'>)
  } finally {
    globalThis.fetch = originalFetch
    if (secret === undefined) delete process.env.SIDECAR_SECRET
    else process.env.SIDECAR_SECRET = secret
    if (dataDir === undefined) delete process.env.CHAT_SIDECAR_DATA_DIR
    else process.env.CHAT_SIDECAR_DATA_DIR = dataDir
  }
}

describe('composer skill listing & resolution', () => {
  test('non-admin session member lists and resolves all 3 origins even with skills capability off', async () => {
    await runWithComposerFixture(
      { subject: 'sub-member', agentTools: [] },
      async (ctx, sessionId) => {
        const listed = await listComposerSkills(ctx, { sessionId })
        expect(listed.map((s) => ({ id: s.skillId, path: s.path }))).toEqual([
          {
            id: 'personal-only@agent',
            path: 'agent://skills/personal-only/SKILL.md',
          },
          {
            id: 'shared-name@agent',
            path: 'agent://skills/shared-name/SKILL.md',
          },
          {
            id: 'project-only@project:src-1',
            path: '.agents/skills/project-only/SKILL.md',
          },
          {
            id: 'shared-name@project:src-1',
            path: '.agents/skills/shared-name/SKILL.md',
          },
          {
            id: 'toolkit-only@toolkit:ops kit',
            path: expect.stringContaining('/.agents/skills/toolkit-only/SKILL.md'),
          },
        ])

        const resolved = await resolveSkillLinks(ctx, {
          sessionId,
          refs: [
            'personal-only',
            'project-only',
            'toolkit-only',
            'shared-name',
            'shared-name@agent',
            'not-a-real-skill',
          ],
        })

        // Unrecognized ref is ignored; colliding bare name becomes skipped; others embed stripped body
        expect(resolved.map((r) => ({
          skillId: r.skillId,
          path: r.path,
          kind: r.snapshot?.kind,
          content: r.snapshot?.kind === 'text' ? r.snapshot.content : undefined,
          reason: r.snapshot?.kind === 'skipped' ? r.snapshot.reason : undefined,
        }))).toEqual([
          {
            skillId: 'personal-only@agent',
            path: 'agent://skills/personal-only/SKILL.md',
            kind: 'text',
            content: 'Personal instructions.',
            reason: undefined,
          },
          {
            skillId: 'project-only@project:src-1',
            path: '.agents/skills/project-only/SKILL.md',
            kind: 'text',
            content: 'Project instructions.',
            reason: undefined,
          },
          {
            skillId: 'toolkit-only@toolkit:ops kit',
            path: expect.stringContaining('/.agents/skills/toolkit-only/SKILL.md'),
            kind: 'text',
            content: 'Toolkit instructions.',
            reason: undefined,
          },
          {
            skillId: 'shared-name',
            path: 'shared-name',
            kind: 'skipped',
            content: undefined,
            reason: expect.stringContaining('$shared-name@agent'),
          },
          {
            skillId: 'shared-name@agent',
            path: 'agent://skills/shared-name/SKILL.md',
            kind: 'text',
            content: 'Personal version.',
            reason: undefined,
          },
        ])
      },
    )
  })

  test('resolves project skills even when no agent is active on the session', async () => {
    await runWithComposerFixture(
      { subject: 'sub-member', hasActiveAgent: false },
      async (ctx, sessionId) => {
        const listed = await listComposerSkills(ctx, { sessionId })
        expect(listed.map((s) => s.skillId)).toEqual([
          'project-only@project:src-1',
          'shared-name@project:src-1',
        ])
      },
    )
  })

  test('rejects non-members from listing or resolving composer skills', async () => {
    await runWithComposerFixture(
      { subject: 'sub-outsider' },
      async (ctx, sessionId) => {
        await expect(listComposerSkills(ctx, { sessionId })).rejects.toThrow()
        await expect(
          resolveSkillLinks(ctx, { sessionId, refs: ['project-only'] }),
        ).rejects.toThrow()
      },
    )
  })
})
