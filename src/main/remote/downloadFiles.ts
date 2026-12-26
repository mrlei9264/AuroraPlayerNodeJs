import fs from 'node:fs'
import path from 'node:path'
import type { DownloadTask } from '../../shared/types'

export const partialPath = (task: Pick<DownloadTask, 'id' | 'localPath'>) =>
  task.localPath + '.' + task.id + '.part'

export const pathKey = (file: string) => path.resolve(file).toLowerCase()

export function reservePath(requested: string, reserved: Set<string>) {
  const { dir, name, ext } = path.parse(requested)
  let target = requested
  for (let n = 2; reserved.has(pathKey(target)) || fs.existsSync(target); n++) {
    target = path.join(dir, name + ' (' + n + ')' + ext)
  }
  reserved.add(pathKey(target))
  return target
}

// A file may appear after queueing. Never unlink or replace that file.
export async function publishDownload(part: string, requested: string, reserved: Set<string>) {
  let target = requested
  for (;;) {
    try {
      try {
        await fs.promises.link(part, target)
      } catch (error) {
        if (!['EPERM', 'ENOTSUP', 'EXDEV', 'ENOSYS', 'EINVAL'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error
        await fs.promises.copyFile(part, target, fs.constants.COPYFILE_EXCL)
      }
      await fs.promises.unlink(part).catch(() => {})
      return target
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
      reserved.add(pathKey(target))
      target = reservePath(requested, reserved)
    }
  }
}

export class ConnectionPool {
  private waiting: Array<() => void> = []
  constructor(private free: number) {}
  async use<T>(work: () => Promise<T>): Promise<T> {
    if (this.free > 0) this.free--
    else await new Promise<void>(resolve => this.waiting.push(resolve))
    try { return await work() }
    finally {
      const next = this.waiting.shift()
      if (next) next()
      else this.free++
    }
  }
}
