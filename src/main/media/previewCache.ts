import fs from 'node:fs/promises'
import path from 'node:path'
import type { LibraryRepository } from '../library/repository'

const day = 86400000
const generated = /^(?:frames\.json|contact-(?:10x3|3x2)\.jpg|\d+\.jpg|(?:contact|\d+)-[\w-]+\.tmp\.jpg)$/
const cover = /^\d+-[a-f0-9-]{36}\.(?:jpg|png|webp|bmp)$/i

async function read(dir: string) {
  return fs.readdir(dir, { withFileTypes: true }).catch(() => [])
}

// Only files created by the preview service and orphaned generated covers
// are eligible. Never recursively delete the shared temp directory.
export async function inspectCache(root: string, repo: LibraryRepository, limitMB: number,
  action: 'inspect' | 'trim' | 'clear', source?: number) {
  await fs.mkdir(root, {recursive:true})
  const library = repo.loadAll()
  const live = new Map(library.map(item => [item.id, item]))
  const used = new Set(library.map(item => item.coverPath).filter(Boolean))
  const stats = { previews: 0, covers: 0, removed: 0, directory: root, sources: {} as Record<number, number> }
  const now = Date.now()
  for (const entry of await read(path.dirname(root))) {
    if (!entry.isFile() || !cover.test(entry.name)) continue
    const file = path.join(path.dirname(root), entry.name)
    const info = await fs.stat(file).catch(() => null)
    if (!info) continue
    if (action !== 'inspect' && source === undefined && !used.has(file) && now - info.mtimeMs > day && await fs.unlink(file).then(() => true, () => false)) stats.removed += info.size
    else stats.covers += info.size
  }
  const groups: Array<{ id: number; dir: string; time: number; files: Array<{ file: string; size: number }> }> = []
  for (const media of await read(root)) {
    if (!media.isDirectory() || !/^\d+$/.test(media.name)) continue
    const parent = path.join(root, media.name)
    for (const version of await read(parent)) {
      if (!version.isDirectory() || !/^[0-9a-f]{20}(-small)?$/.test(version.name)) continue
      const dir = path.join(parent, version.name)
      const files = []
      for (const entry of await read(dir)) {
        if (!entry.isFile() || !generated.test(entry.name)) continue
        const file = path.join(dir, entry.name)
        const info = await fs.stat(file).catch(() => null)
        if (info) { files.push({ file, size: info.size }); stats.previews += info.size }
      }
      groups.push({ id: Number(media.name), files, dir, time: (await fs.stat(dir)).mtimeMs })
    }
  }
  for (const group of groups.sort((a,b) => a.time - b.time)) {
    const sourceId = live.get(group.id)?.sourceId ?? 0
    const evict = action === 'clear' ? source === undefined || sourceId === source :
      action === 'trim' && (stats.previews > limitMB * 1024 ** 2 || now - group.time > 60 * day || !live.has(group.id))
    for (const {file, size} of group.files) {
      if (evict && await fs.unlink(file).then(() => true, () => false)) {
        stats.removed += size
        stats.previews -= size
      } else stats.sources[sourceId] = (stats.sources[sourceId] ?? 0) + size
    }
    if (evict) {
      await fs.rmdir(group.dir).catch(() => {})
      await fs.rmdir(path.dirname(group.dir)).catch(() => {})
    }
  }
  return stats
}
