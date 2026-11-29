import { spawn } from 'node:child_process'
import path from 'node:path'
import { seedFixtures } from './fixtures.mjs'

const fixture = await seedFixtures(path.resolve('.atlas-test'))
const children = [
  spawn(process.execPath, ['--watch', 'server/start.mjs'], {
    stdio: 'inherit', env: {
      ...process.env, HOST: '127.0.0.1', PORT: '3000', MAP_ROOT: fixture.mapRoot, PLAYER_ROOT: fixture.playerRoot,
      PLAYER_CONFIG: path.join(fixture.config, 'players.json'),
    },
  }),
  spawn(process.execPath, ['node_modules/vite/bin/vite.js', '--strictPort'], { stdio: 'inherit' }),
]
let stopping = false
function stop(code = 0) {
  if (stopping) return
  stopping = true
  process.exitCode = code
  for (const child of children) child.kill()
}
for (const child of children) child.on('exit', (code) => stop(code ?? 1))
process.on('SIGINT', () => stop())
process.on('SIGTERM', () => stop())
