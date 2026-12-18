import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { VitePWA } from 'vite-plugin-pwa'

// In development, /api goes to the Pages Functions server started by `npm run dev:api`.
const api = { '/api': { target: 'http://localhost:8788', changeOrigin: false } }

export default defineConfig({
  server: { proxy: api },
  preview: { proxy: api },
  plugins: [
    react(),
    VitePWA({
      registerType: 'autoUpdate',
      includeAssets: ['favicon.svg', 'apple-touch-icon.png'],
      manifest: {
        name: 'Word Garden',
        short_name: 'Word Garden',
        description: "Chris's vocabulary garden: words grow with spaced practice.",
        theme_color: '#2b7a4b',
        background_color: '#f3f6f2',
        display: 'standalone',
        orientation: 'any',
        start_url: '.',
        icons: [
          { src: 'icons/icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: 'icons/icon-512.png', sizes: '512x512', type: 'image/png' },
          { src: 'icons/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
      workbox: {
        globPatterns: ['**/*.{js,css,html,svg,png,woff2}'],
        // Notion sign-in pages are real server routes, never the cached app shell.
        navigateFallbackDenylist: [/^\/api\//],
        runtimeCaching: [
          {
            urlPattern: ({ url }) => url.origin === 'https://fonts.googleapis.com' || url.origin === 'https://fonts.gstatic.com',
            handler: 'CacheFirst',
            options: { cacheName: 'fonts', expiration: { maxEntries: 20, maxAgeSeconds: 60 * 60 * 24 * 365 } },
          },
          {
            // Recorded pronunciations: cache once, then they play offline.
            urlPattern: ({ url }) => url.origin === 'https://api.dictionaryapi.dev' && url.pathname.startsWith('/media/'),
            handler: 'CacheFirst',
            options: { cacheName: 'word-audio', expiration: { maxEntries: 3000 }, cacheableResponse: { statuses: [0, 200] } },
          },
          {
            // Natural-voice sounds: the same text always has the same address, so keep each one and play it offline.
            // Only real sounds are kept; a refusal (signed out, this month's limit) is asked again later.
            urlPattern: ({ url, sameOrigin }) => sameOrigin && url.pathname === '/api/speech/audio',
            handler: 'CacheFirst',
            options: { cacheName: 'speech-audio', expiration: { maxEntries: 5000 }, cacheableResponse: { statuses: [200] } },
          },
        ],
      },
    }),
  ],
})
