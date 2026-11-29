import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createApp } from '../server/app.mjs'
import { seedFixtures } from './fixtures.mjs'

const root = await mkdtemp(path.join(os.tmpdir(), 'notatki-rpg-playwright-'))
try {
  const config = await seedFixtures(root)
  const app = await createApp({ ...config, dist: path.resolve('dist') })
  const server = app.listen(3314, '127.0.0.1')
  server.on('error', async (error) => {
    console.error(error.message)
    await rm(root, { recursive: true, force: true })
    process.exitCode = 1
  })
  process.on('SIGTERM', () => {
    server.closeAllConnections()
    server.close(() => void rm(root, { recursive: true, force: true }))
  })
} catch (error) {
  await rm(root, { recursive: true, force: true })
  throw error
}
