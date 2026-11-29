import path from 'node:path'
import { createApp, readConfig } from './app.mjs'

const app = await createApp({
  playerRoot: process.env.PLAYER_ROOT,
  mapRoot: process.env.MAP_ROOT,
  mapConfig: await readConfig(process.env.MAP_CONFIG ?? 'config/maps.json'),
  playerConfig: await readConfig(process.env.PLAYER_CONFIG ?? 'config/players.json', true),
  dist: path.resolve('dist'),
})
const port = Number(process.env.PORT ?? '3000')
app.listen(port, process.env.HOST ?? '0.0.0.0', () => console.log(`Atlas Opacus nasłuchuje na porcie ${port}.`))
