import fs from 'fs'
import path from 'path'
import { randomUUID } from 'crypto'

export function writeFileAtomically(file: string, data: string | Buffer): void {
  const temporary = `${file}.${randomUUID()}.tmp`
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(temporary, data, { flag: 'wx' })
    fs.renameSync(temporary, file)
  } finally {
    fs.rmSync(temporary, { force: true })
  }
}
