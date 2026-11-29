import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'

const asset = (path) => readFile(new URL(`../public/${path}`, import.meta.url))

test('favicon ICO entries agree with their bitmap headers and fit inside the file', async () => {
  const icon = await asset('favicon.ico')
  assert.equal(icon.readUInt16LE(0), 0)
  assert.equal(icon.readUInt16LE(2), 1)
  assert.equal(icon.readUInt16LE(4), 3)
  let nextOffset = 6 + 16 * 3
  for (const [index, size] of [16, 32, 48].entries()) {
    const entry = 6 + index * 16
    assert.equal(icon[entry], size)
    assert.equal(icon[entry + 1], size)
    assert.equal(icon.readUInt16LE(entry + 6), 32)
    const length = icon.readUInt32LE(entry + 8)
    const offset = icon.readUInt32LE(entry + 12)
    assert.equal(offset, nextOffset)
    assert.ok(offset + length <= icon.length)
    assert.equal(icon.readUInt32LE(offset), 40)
    assert.equal(icon.readInt32LE(offset + 4), size)
    assert.equal(icon.readInt32LE(offset + 8), size * 2)
    assert.equal(icon.readUInt16LE(offset + 12), 1)
    assert.equal(icon.readUInt16LE(offset + 14), 32)
    assert.equal(icon.readUInt32LE(offset + 16), 0)
    assert.equal(length, 40 + size * size * 4 + Math.ceil(size / 32) * 4 * size)
    nextOffset += length
  }
  assert.equal(nextOffset, icon.length)
})

test('PNG icons match the sizes declared for browser tabs and the Apple home screen', async () => {
  for (const [name, size] of [['favicon-16x16.png', 16], ['favicon-32x32.png', 32], ['apple-touch-icon.png', 180]]) {
    const image = await asset(name)
    assert.equal(image.subarray(0, 8).toString('hex'), '89504e470d0a1a0a')
    assert.equal(image.toString('ascii', 12, 16), 'IHDR')
    assert.equal(image.readUInt32BE(16), size)
    assert.equal(image.readUInt32BE(20), size)
  }
})
