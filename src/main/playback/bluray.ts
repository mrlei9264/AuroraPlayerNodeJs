import fs from 'node:fs/promises'
import path from 'node:path'
import type { RemoteSource } from '../../shared/types'

export async function resolveBlurayInput(selection: string): Promise<{ url: string; fileName: string; fileSize?: number } | null> {
  try {
    const input = await fs.realpath(selection)
    const stats = await fs.stat(input)
    if (stats.isFile() && stats.size > 0 && path.extname(input).toLowerCase() === '.iso') {
      return { url: input, fileName: path.basename(input), fileSize: stats.size }
    }
    const marker = stats.isFile() && /[\\/]BDMV[\\/]index\.bdmv$/i.test(input)
    if (!stats.isDirectory() && !marker) return null
    const bdmv = marker ? path.dirname(input)
      : path.basename(input).toLowerCase() === 'bdmv' ? input : path.join(input, 'BDMV')
    const index = path.join(bdmv, 'index.bdmv')
    const file = await fs.open(index, 'r')
    try {
      const signature = Buffer.alloc(4)
      const { bytesRead } = await file.read(signature, 0, signature.length, 0)
      if (bytesRead !== signature.length || signature.toString('ascii') !== 'INDX') return null
    } finally {
      await file.close()
    }
    const disc = path.dirname(bdmv)
    return { url: index, fileName: path.basename(disc) || disc }
  } catch {
    return null
  }
}

export function blurayDevicePath(mediaPath: string): string {
  return path.extname(mediaPath).toLowerCase() === '.iso' ? mediaPath : path.dirname(path.dirname(mediaPath))
}

export function smbBlurayImagePath(source: Pick<RemoteSource, 'protocol' | 'host' | 'port' | 'basePath'>, remotePath: string): string | null {
  if (process.platform !== 'win32' || source.protocol !== 'smb' || (source.port && source.port !== 445)) return null
  if (!/^[\w.-]+$/.test(source.host) || !/\.iso$/i.test(remotePath)) return null
  const base = (source.basePath || '').split(/[\\/]/).filter(Boolean)
  const parts = [...base, ...remotePath.split('/').filter(Boolean)]
  if (!base.length || parts.some((part) => /^(?:\.|\.\.)$|[<>:"\\|?*]/.test(part))) return null
  return `\\\\${source.host}\\${parts.join('\\')}`
}
