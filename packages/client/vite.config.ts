import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { readFile } from 'node:fs/promises'
import path from 'path'
import { glob } from 'tinyglobby'
import { defineConfig, type Plugin } from 'vite'

import { attachmentDownloads } from './server/attachment-downloads.ts'
import { browserProxyPlugin } from './server/browser.ts'
import { desktopProof } from './server/frontend-proof.ts'
import { viewerPlugin } from './server/viewer.ts'

// `__dirname` is unavailable under Vite's native config loader
const root = import.meta.dirname

function fontLicenses(): Plugin {
  return {
    name: 'font-licenses',
    apply: 'build',
    async generateBundle() {
      const cwd = path.resolve(root, 'src/assets/fonts')
      const licenses = await glob('**/LICENSE.txt', { cwd })

      for (const license of licenses) {
        this.emitFile({
          type: 'asset',
          fileName: `assets/fonts/${license}`,
          source: await readFile(path.join(cwd, license)),
        })
      }
    },
  }
}

function allowedHosts(): string[] {
  const values = [
    process.env.FRONTEND_URL,
    ...(process.env.ALLOWED_HOSTS ?? '').split(','),
  ]

  const hosts = values.flatMap((value) => {
    const trimmed = value?.trim()
    if (!trimmed) return []

    try {
      return [new URL(trimmed).hostname]
    } catch {
      return [trimmed]
    }
  })

  return [...new Set(hosts)]
}

export default defineConfig({
  envDir: false,
  define: process.env.CORVORI_STATIC
    ? {
      'import.meta.env.VITE_CONVEX_URL': 'window.corvoriEndpoints.convexUrl',
      'import.meta.env.VITE_CONVEX_SITE_URL': 'window.corvoriEndpoints.siteUrl',
    }
    : undefined,
  build: {
    chunkSizeWarningLimit: 3000,
  },
  // Prevents cold starts / page reloads when the first xterm is mounted
  optimizeDeps: { include: ['@xterm/xterm', '@xterm/addon-fit'] },
  plugins: [
    desktopProof(),
    tailwindcss(),
    react(),
    fontLicenses(),
    browserProxyPlugin(),
    viewerPlugin(),
    attachmentDownloads(
      process.env.CORVORI_CONVEX_INTERNAL_URL ?? 'http://127.0.0.1:3210',
    ),
  ],
  preview: { allowedHosts: allowedHosts() },
  server: {
    allowedHosts: allowedHosts(),
    // Keep the checkout's development profile and runner lock outside Vite.
    fs: process.env.CORVORI_PROOF ? { allow: ['..', '../../node_modules'] } : undefined,
  },
  resolve: {
    alias: {
      '@': path.resolve(root, './src'),
      '@cv/client': path.resolve(root, './src'),
      '@cv/convex': path.resolve(root, '../convex/src'),
      '@cv/core': path.resolve(root, '../core/src'),
      '@cv/sidecar': path.resolve(root, '../sidecar/src'),
      '~': path.resolve(root, '../..'),
    },
    dedupe: [
      '@codemirror/state',
      '@codemirror/view',
      'prosemirror-changeset',
      'prosemirror-commands',
      'prosemirror-dropcursor',
      'prosemirror-gapcursor',
      'prosemirror-history',
      'prosemirror-keymap',
      'prosemirror-model',
      'prosemirror-schema-list',
      'prosemirror-state',
      'prosemirror-tables',
      'prosemirror-transform',
      'prosemirror-view',
    ],
  },
})
