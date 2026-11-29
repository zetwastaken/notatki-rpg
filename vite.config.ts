import { defineConfig } from 'vite'

export default defineConfig({
  server: { proxy: { '/api': 'http://127.0.0.1:3000' } },
  build: {
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            // Keep Leaflet 1.9 and Geoman together so the global L exists before Geoman runs.
            { name: 'editor-core', test: /node_modules[\\/]@codemirror[\\/](?:view|state)[\\/]/, priority: 10 },
            { name: 'editor', test: /node_modules[\\/](?:@codemirror|@lezer|codemirror)[\\/]/ },
            { name: 'markdown', test: /node_modules[\\/](?:markdown-it|js-yaml|dompurify)[\\/]/ },
          ],
        },
      },
    },
  },
})
