import { RightSidebarPanel } from '@/components/chat/right-sidebar-panel'
import { Sidebar } from '@/components/ui/sidebar'
import type { Id } from '@cv/convex/_generated/dataModel'
import { ConvexProvider, type ConvexReactClient } from 'convex/react'
import '@/globals.css'

const client = {
  action: async () => (await fetch('/ticket')).json(),
  watchQuery: () => ({ localQueryResult: () => null, onUpdate: () => () => {} }),
} as unknown as ConvexReactClient

export default function BrowserFixture() {
  return (
    <ConvexProvider client={client}>
      <Sidebar.Shell className='min-h-dvh'>
        <main className='flex-1' data-slot='message-row'>
          Chat <a href='https://example.test/'>Test link</a>
        </main>
        <Sidebar side='right' width={80} defaultCollapsed={false}>
          <RightSidebarPanel
            resize={{ initial: 520, save: () => {} }}
            collapsed={null}
            session={<div>Session settings</div>}
            grant={{
              sessionId: 'session' as Id<'sessions'>,
              userId: 'owner' as Id<'users'>,
              access: 'control',
              admin: true,
              owner: true,
            }}
          />
        </Sidebar>
      </Sidebar.Shell>
    </ConvexProvider>
  )
}
