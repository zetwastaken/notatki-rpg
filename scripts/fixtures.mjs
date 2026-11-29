import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { crc32, deflateSync } from 'node:zlib'

const project = new URL('../', import.meta.url)
const mapConfig = JSON.parse(await readFile(new URL('config/maps.json', project), 'utf8'))

function chunk(type, data) {
  const bytes = Buffer.alloc(data.length + 12)
  bytes.writeUInt32BE(data.length)
  bytes.write(type, 4)
  data.copy(bytes, 8)
  bytes.writeUInt32BE(crc32(bytes.subarray(4, -4)), bytes.length - 4)
  return bytes
}

export function fixturePng(width, height, variant = 0) {
  const stride = width * 3 + 1
  const pixels = Buffer.alloc(stride * height)
  const base = [[64, 79, 64], [64, 77, 84], [85, 71, 60]][variant % 3]
  const tile = Math.max(8, Math.floor(width / 16))
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const index = y * stride + 1 + x * 3
      const u = x / width
      const v = y / height
      const wave = Math.sin(u * 10 + v * 5 + variant) + Math.cos(v * 13 - u * 8)
      const grid = (x % tile === 0 || y % tile === 0) ? 11 : 0
      const road = Math.abs(v - (0.55 + Math.sin(u * 4 + variant) * 0.19)) < 0.012
        || Math.abs(u - (0.44 + Math.sin(v * 5 + variant) * 0.10)) < 0.009
      const block = (x % tile > tile * 0.2 && x % tile < tile * 0.8
        && y % tile > tile * 0.2 && y % tile < tile * 0.78 && wave > 0.35)
      const delta = Math.round(wave * 12 - grid + (road ? 57 : block ? 20 : 0))
      for (let channel = 0; channel < 3; channel++) pixels[index + channel] = base[channel] + delta
    }
  }
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width)
  header.writeUInt32BE(height, 4)
  header[8] = 8
  header[9] = 2
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', header), chunk('IDAT', deflateSync(pixels)), chunk('IEND', Buffer.alloc(0)),
  ])
}

const sample = [
  '---', 'tags:', '  - kampania', '  - wyprawa', 'aliases: [Punkt odprawy]', '---', '',
  '# Dziennik wyprawy', '',
  '> [!note] Odprawa', '> Spotykamy się na Platformie.', '',
  'Sprawdź [[Miejsca/Katedra#Wejście|wejście do Katedry]] oraz [[Brakująca notatka]].', '',
  'Zobacz też [[Notatki graczy/Miejsca/Katedra#Taras|taras Katedry]].', '',
  '==Zanotuj drogę powrotną==. #kampania %%Notatka tylko w źródle%%', '',
  '- [x] Odprawa', '- [ ] Znaleźć bezpieczną trasę', '',
  '| Miejsce | Stan |', '| --- | --- |', '| Katedra | Obserwacja |', '',
  '![[Załączniki/Szkic.png|160x120]]', '', '![[Miejsca/Katedra#Wejście]]', '',
  '```md', '[[To jest kod]]', '```', '',
].join('\n')

export async function seedFixtures(root) {
  const playerRoot = path.join(root, 'vault', 'Players')
  const mapRoot = path.join(root, 'maps')
  const config = path.join(root, 'config')
  const playerConfig = {
    vaultPrefix: 'Notatki graczy',
    assetDirectories: ['Załączniki'],
    templates: [{ id: 'wyprawa', title: 'Raport z wyprawy', source: '_templates/Raport.md' }],
  }
  await Promise.all([mapRoot, config, ...['Miejsca', 'Załączniki', '_templates'].map((name) => path.join(playerRoot, name))]
    .map((folder) => mkdir(folder, { recursive: true })))
  async function seed(file, data) {
    await writeFile(file, data, { flag: 'wx' }).catch((error) => {
      if (error.code !== 'EEXIST') throw error
    })
  }
  await Promise.all([
    seed(path.join(root, 'vault', 'Prywatne MG.md'), '# Próbka prywatna\n'),
    seed(path.join(playerRoot, 'Dziennik wyprawy.md'), sample),
    seed(path.join(playerRoot, 'Miejsca', 'Katedra.md'), '# Katedra\n\n## Wejście\n\nDolna brama. ^brama\n\n## Taras\n\nWidok na Platformę.\n'),
    seed(path.join(playerRoot, 'Załączniki', 'Szkic.png'), fixturePng(160, 120, 1)),
    seed(path.join(playerRoot, '_templates', 'Raport.md'), '---\ntags: [wyprawa]\n---\n\n# Raport\n'),
    seed(path.join(config, 'maps.json'), JSON.stringify(mapConfig, null, 2)),
    seed(path.join(config, 'players.json'), JSON.stringify(playerConfig, null, 2)),
    ...mapConfig.map(({ source, width, height }, i) => seed(path.join(mapRoot, source), fixturePng(width, height, i))),
  ])
  return { playerRoot, mapRoot, mapConfig, playerConfig, config }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const root = path.resolve('.atlas-test')
  await seedFixtures(root)
  const content = [
    'PLAYER_DIR=./.atlas-test/vault/Players', 'MAP_DIR=./.atlas-test/maps', 'ATLAS_CONFIG_DIR=./.atlas-test/config',
    'PORT=3000', `ATLAS_UID=${process.getuid?.() ?? 1000}`, `ATLAS_GID=${process.getgid?.() ?? 1000}`, '',
  ].join('\n')
  await writeFile(path.join(root, 'compose.env'), content, { flag: 'wx' }).catch((error) => {
    if (error.code !== 'EEXIST') throw error
  })
  console.log('Vault testowy znajduje się w .atlas-test/vault.')
}
