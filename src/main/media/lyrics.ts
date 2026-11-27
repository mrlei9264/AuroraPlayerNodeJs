import fs from 'fs'
import path from 'path'
import { inflateSync } from 'zlib'
import { DOMParser, type Element } from '@xmldom/xmldom'
import { ipcMain } from 'electron'
import { I } from '../../shared/channels'
import type { LyricsData, LyricsLine, LyricsWord } from '../../shared/types'
import { embeddedLyricsFromBuffer, probeEmbeddedLyrics } from './tags'
import { requestBuffer } from '../system/networkProxy'
import { decodeTextBuffer } from '../util'

const TS_RE = /\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]/g
const WORD_TS_RE = /<(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?>/g

function parseWords(content: string, start: number): LyricsWord[] | undefined {
  const stamps = Array.from(content.matchAll(WORD_TS_RE))
  if (!stamps.length) return undefined
  const words: LyricsWord[] = []
  let cursor = 0
  let time = start
  for (const stamp of stamps) {
    const nextTime = Number(stamp[1]) * 60 + Number(stamp[2]) + Number((stamp[3] ?? '').padEnd(3, '0')) / 1000
    // Ignore malformed timing while still removing its markup from displayed text.
    if (nextTime < time) return undefined
    const text = content.slice(cursor, stamp.index)
    if (text) words.push({ time, endTime: nextTime, text })
    time = nextTime
    cursor = stamp.index! + stamp[0].length
  }
  const tail = content.slice(cursor)
  if (tail) words.push({ time, text: tail })
  return words.length ? words : undefined
}

export function parseLrc(text: string): LyricsData {
  const lines: LyricsLine[] = []
  let title: string | undefined
  let artist: string | undefined
  let album: string | undefined
  let offsetMs = 0

  const raw = text.replace(/^\uFEFF/, '').split(/\r\n?|\n/)
  for (const line of raw) {
    const meta = line.match(/^\[([a-z]+):(.*)\]$/i)
    if (meta) {
      const key = meta[1].toLowerCase()
      const val = meta[2].trim()
      if (key === 'ti' || key === 'title') title = val
      else if (key === 'ar' || key === 'artist') artist = val
      else if (key === 'al' || key === 'album') album = val
      else if (key === 'offset') offsetMs = parseInt(val, 10) || 0
      continue
    }
    TS_RE.lastIndex = 0
    const matches: { time: number }[] = []
    let m: RegExpExecArray | null
    while ((m = TS_RE.exec(line)) !== null) {
      const min = parseInt(m[1], 10)
      const sec = parseInt(m[2], 10)
      const fracStr = m[3]
      let frac = 0
      if (fracStr) {
        frac = parseInt(fracStr.padEnd(3, '0').slice(0, 3), 10)
      }
      matches.push({ time: min * 60 + sec + frac / 1000 })
    }
    if (matches.length) {
      const content = line.replace(TS_RE, '').trim()
      const text = content.replace(WORD_TS_RE, '')
      const words = parseWords(content, matches[0].time)
      for (const mm of matches) {
        const shift = mm.time - matches[0].time
        lines.push({ time: mm.time, text, words: words?.map((word) => ({
          ...word, time: word.time + shift,
          endTime: word.endTime === undefined ? undefined : word.endTime + shift
        })) })
      }
    } else if (line.trim()) {
      lines.push({ time: -1, text: line.trim() })
    }
  }
  lines.sort((a, b) => {
    if (a.time < 0 && b.time < 0) return 0
    if (a.time < 0) return 1
    if (b.time < 0) return -1
    return a.time - b.time
  })
  return { lines, title, artist, album, offsetMs, source: lines.length ? 'external' : 'none' }
}

const maxLyricBytes = 2 * 1024 * 1024
const sidecarFormats = ['yrc', 'krc', 'qrc', 'ttml', 'lrc', 'ass', 'ssa', 'srt', 'vtt', 'txt']
const krcKey = Buffer.from('@Gaw^2tGQ61-\xce\xd2ni', 'latin1')

function stripMarkup(text: string): string {
  return text.replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]*>/g, '').trim()
}

function decodeEntities(text: string): string {
  return text.replace(/&(?:amp|lt|gt|quot|apos|#\d+|#x[\da-f]+);/gi, (entity) => {
    const name = entity.slice(1, -1).toLowerCase()
    const named: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }
    if (name in named) return named[name]
    const code = name.startsWith('#x') ? parseInt(name.slice(2), 16) : Number(name.slice(1))
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : ''
  })
}

function parseMilliseconds(text: string, format?: string): LyricsLine[] {
  const lines: LyricsLine[] = []
  for (const raw of text.split(/\r\n?|\n/)) {
    const row = /^\[(\d+),(\d+)\](.*)$/.exec(raw.trim())
    if (!row) continue
    const start = Number(row[1])
    const end = start + Number(row[2])
    const body = row[3]
    const words: LyricsWord[] = []
    // QQ puts each time after its token. Kugou and NetEase put it before.
    const qrc = format === 'qrc' || (!/^\(\d+,\d+,\d+\)/.test(body) && !/^<\d+,\d+,\d+>/.test(body))
    if (qrc) {
      let cursor = 0
      for (const mark of body.matchAll(/\((\d+),(\d+)\)/g)) {
        const token = body.slice(cursor, mark.index)
        const time = Number(mark[1]) / 1000
        cursor = mark.index + mark[0].length
        if (token) words.push({ time, endTime: time + Number(mark[2]) / 1000, text: token })
      }
      const last = words.at(-1)
      if (last) last.text += body.slice(cursor)
    } else {
      const prefix = format === 'krc' || body.startsWith('<') ? /<(\d+),(\d+),\d+>/g : /\((\d+),(\d+),\d+\)/g
      const marks = Array.from(body.matchAll(prefix))
      marks.forEach((mark, index) => {
        const token = body.slice(mark.index + mark[0].length, marks[index + 1]?.index)
        const time = (Number(mark[1]) + (prefix.source.startsWith('<') ? start : 0)) / 1000
        if (token) words.push({ time, endTime: time + Number(mark[2]) / 1000, text: token })
      })
    }
    lines.push({ time: start / 1000, endTime: end / 1000, text: words.length ? words.map((word) => word.text).join('') : body, words: words.length ? words : undefined })
  }
  return lines
}

function clockSeconds(value: string): number {
  return value.replace(',', '.').split(':').reduce((total, part) => total * 60 + Number(part), 0)
}

function parseCaptions(text: string): LyricsLine[] {
  const lines: LyricsLine[] = []
  const timing = /^(?<start>(?:\d+:)?\d{2}:\d{2}[,.]\d{2,3})\s+-->\s+(?<end>(?:\d+:)?\d{2}:\d{2}[,.]\d{2,3})(?:\s.*)?$/
  for (const block of text.split(/\n[ \t]*\n/)) {
    const rows = block.split('\n')
    const index = rows.findIndex((row) => timing.test(row.trim()))
    if (index < 0) continue
    const match = timing.exec(rows[index].trim())!
    const time = clockSeconds(match.groups!.start)
    const endTime = clockSeconds(match.groups!.end)
    const caption = decodeEntities(stripMarkup(rows.slice(index + 1).join(' ')))
    if (endTime > time && caption) lines.push({ time, endTime, text: caption })
  }
  return lines
}

function parseAss(text: string): LyricsLine[] {
  const lines: LyricsLine[] = []
  let inEvents = false
  let columns = ['layer', 'start', 'end', 'style', 'name', 'marginl', 'marginr', 'marginv', 'effect', 'text']
  const clean = (value: string) => value.replace(/\{[^}]*\}/g, '').replace(/\\[nNh]/g, ' ')
  for (const raw of text.split('\n')) {
    const entry = raw.trim()
    if (entry.startsWith('[')) inEvents = /^\[events\]$/i.test(entry)
    if (!inEvents) continue
    const format = /^Format:\s*(.*)/i.exec(entry)
    if (format) columns = format[1].toLowerCase().split(',').map((field) => field.trim())
    const dialogue = /^Dialogue:\s*(.*)/i.exec(entry)
    if (!dialogue || columns.at(-1) !== 'text') continue
    const parts = dialogue[1].split(',')
    if (parts.length < columns.length) continue
    const time = clockSeconds(parts[columns.indexOf('start')] ?? '')
    const endTime = clockSeconds(parts[columns.indexOf('end')] ?? '')
    if (!Number.isFinite(time) || !Number.isFinite(endTime) || endTime <= time) continue
    const body = parts.slice(columns.length - 1).join(',')
    const marks = Array.from(body.matchAll(/\{[^}]*\\(?:kf|ko|k)(\d+)[^}]*\}/gi))
    const words: LyricsWord[] = []
    let tick = time
    marks.forEach((mark, index) => {
      const token = clean(body.slice(mark.index + mark[0].length, marks[index + 1]?.index))
      const next = tick + Number(mark[1]) / 100
      if (token) words.push({ time: tick, endTime: next, text: token })
      tick = next
    })
    const caption = clean(body).trim()
    const timedWords = words.length && words.map((word) => word.text).join('').trim() === caption ? words : undefined
    if (caption) lines.push({ time, endTime, text: caption, words: timedWords })
  }
  return lines
}

function parseTtml(text: string): LyricsLine[] {
  if (/<!DOCTYPE/i.test(text)) return []
  const document = new DOMParser().parseFromString(text, 'application/xml')
  const root = document.documentElement
  if (root?.localName !== 'tt') return []
  const apple = Boolean(root.lookupNamespaceURI('itunes'))
  const frameRate = Number(root.getAttribute('ttp:frameRate')) || 30
  const tickRate = Number(root.getAttribute('ttp:tickRate')) || 1
  const units: Record<string, number> = { h: 3600, m: 60, s: 1, ms: .001, f: 1 / frameRate, t: 1 / tickRate }
  const seconds = (value: string | null): number | undefined => {
    if (!value) return undefined
    if (/^(?:\d+:)?\d{2}:\d{2}(?:\.\d+)?$/.test(value)) return clockSeconds(value)
    const match = /^(\d+(?:\.\d+)?)(h|m|s|ms|f|t)$/.exec(value)
    return match ? Number(match[1]) * units[match[2]] : undefined
  }
  const timing = (node: Element, parentStart: number, parentEnd?: number) => {
    const begin = node.getAttribute('begin')
    const end = node.getAttribute('end')
    const duration = seconds(node.getAttribute('dur'))
    const beginOffset = seconds(begin)
    const endOffset = seconds(end)
    const time = (apple && begin?.includes(':') ? 0 : parentStart) + (beginOffset ?? 0)
    const specifiedEnd = endOffset === undefined ? undefined : (apple && end?.includes(':') ? 0 : parentStart) + endOffset
    const limit = Math.min(specifiedEnd ?? Infinity, duration === undefined ? Infinity : time + duration, parentEnd ?? Infinity)
    return { time, endTime: Number.isFinite(limit) ? limit : undefined }
  }
  const lines: LyricsLine[] = []
  const visit = (node: Element, parentStart: number, parentEnd?: number, depth = 0) => {
    if (depth > 64 || node.localName === 'head') return
    const { time, endTime } = timing(node, parentStart, parentEnd)
    if (endTime !== undefined && endTime <= time) return
    if (node.localName === 'p') {
      const caption = (node.textContent ?? '').replace(/\s+/g, ' ').trim()
      if (!caption) return
      const words: LyricsWord[] = []
      for (const child of Array.from(node.childNodes)) {
        if (child.nodeType !== 1 || !(child as Element).hasAttribute('begin')) continue
        const span = child as Element
        const token = span.textContent ?? ''
        const word = timing(span, time, endTime)
        if (token.trim() && (word.endTime === undefined || word.endTime > word.time)) words.push({ ...word, text: token })
      }
      const wordText = words.map((word) => word.text).join('').replace(/\s+/g, ' ').trim()
      lines.push({ time, endTime, text: caption, words: wordText === caption && words.length ? words : undefined })
      return
    }
    for (const child of Array.from(node.childNodes)) {
      if (child.nodeType === 1) visit(child as Element, time, endTime, depth + 1)
    }
  }
  visit(root, 0)
  return lines
}

export function parseLyrics(text: string, format?: string): LyricsData {
  const normalized = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').trim()
  const qrc = /\bLyricContent\s*=\s*(["'])([\s\S]*?)\1/i.exec(normalized)
  const content = qrc ? decodeEntities(qrc[2]) : normalized
  let lines: LyricsLine[]
  if (/^\[\d+,\d+\]/m.test(content)) lines = parseMilliseconds(content, qrc ? 'qrc' : format)
  else if (format === 'ttml' || /<(?:[\w-]+:)?tt[\s>]/i.test(content)) lines = parseTtml(content)
  else if (/^\[events\]\s*$/im.test(content)) lines = parseAss(content)
  else if (format === 'vtt' || format === 'srt' || /-->\s+\d{2}:\d{2}/.test(content)) lines = parseCaptions(content)
  else if (/^\s*</.test(content) && !/^\s*<\d/.test(content)) lines = []
  else return parseLrc(content)
  const tags = parseLrc(content.split('\n').filter((line) => /^\[[a-z]+:/i.test(line.trim())).join('\n'))
  return { ...tags, lines: lines.sort((a, b) => a.time - b.time), source: lines.some((line) => line.text.trim()) ? 'external' : 'none' }
}

function parseLyricBuffer(buffer: Buffer, format?: string): LyricsData {
  if (buffer.length > maxLyricBytes) return emptyLyrics()
  if (buffer.toString('ascii', 0, 4) === 'krc1') {
    const compressed = Buffer.from(buffer.subarray(4))
    for (let i = 0; i < compressed.length; i++) compressed[i] ^= krcKey[i % krcKey.length]
    return parseLyrics(decodeTextBuffer(inflateSync(compressed, { maxOutputLength: maxLyricBytes })), 'krc')
  }
  if (buffer.subarray(0, 11).equals(Buffer.from('9825b0ace3028368e8fc6c', 'hex'))) return emptyLyrics()
  return parseLyrics(decodeTextBuffer(buffer), format)
}

function emptyLyrics(): LyricsData {
  return { lines: [], offsetMs: 0, source: 'none' }
}

function fromEmbedded(value: ReturnType<typeof embeddedLyricsFromBuffer>): LyricsData {
  if (!value) return emptyLyrics()
  const data = typeof value === 'string' ? parseLyrics(value) : { ...emptyLyrics(), lines: value }
  return data.lines.some((line) => line.text.trim()) ? { ...data, source: 'embedded' } : emptyLyrics()
}

function sidecarPath(mediaPath: string, ext: string) {
  const dot = mediaPath.lastIndexOf('.')
  return (dot > Math.max(mediaPath.lastIndexOf('/'), mediaPath.lastIndexOf('\\')) ? mediaPath.slice(0, dot) : mediaPath) + '.' + ext
}

export class LyricsService {
  constructor(private readRemote: (sourceId: number, remotePath: string) => Promise<Buffer | null>) {}

  init(): void {
    ipcMain.handle(
      I.lyricsLoad,
      async (_e, _mediaId: number, url: string, remote: boolean, sourceId?: number | null, remotePath?: string | null) => {
        try {
          if (!remote) return await this.loadLocal(url)
          if (sourceId != null && remotePath) return await this.loadRemoteFile(remotePath, (name) => this.readRemote(sourceId, name))
          const address = new URL(url)
          if (!['https:', 'http:'].includes(address.protocol)) return emptyLyrics()
          return await this.loadRemoteFile(address.pathname, async (name) => {
            const candidate = new URL(address)
            candidate.pathname = name
            const result = await requestBuffer(candidate.toString(), {
              timeoutMs: 3000,
              maxBytes: maxLyricBytes,
              headers: name === address.pathname ? { Range: 'bytes=0-262143' } : undefined,
            })
            return result.ok ? result.data : null
          })
        } catch {
          return emptyLyrics()
        }
      },
    )
  }

  private async loadLocal(url: string): Promise<LyricsData> {
    let best = emptyLyrics()
    // Folder entries are case-sensitive on some platforms and may use upper-case extensions.
    const folder = path.dirname(url)
    const names = await fs.promises.readdir(folder).catch(() => [] as string[])
    const byName = new Map(names.map((name) => [name.toLowerCase(), name]))
    for (const format of sidecarFormats) {
      try {
        const expected = path.basename(sidecarPath(url, format))
        const name = byName.get(expected.toLowerCase())
        if (!name) continue
        const file = await fs.promises.open(path.join(folder, name), 'r')
        let data: LyricsData
        try {
          const { size } = await file.stat()
          if (size > maxLyricBytes) continue
          const buffer = Buffer.alloc(size)
          const { bytesRead } = await file.read(buffer)
          data = parseLyricBuffer(buffer.subarray(0, bytesRead), format)
        } finally {
          await file.close()
        }
        if (data.lines.some((line) => line.words?.length)) return data
        if (data.source !== 'none' && (best.source === 'none' || data.lines.some((line) => line.time >= 0) && !best.lines.some((line) => line.time >= 0))) best = data
      } catch { /* Try the next local lyric format. */ }
    }
    const embedded = fromEmbedded(await probeEmbeddedLyrics(url))
    if (embedded.lines.some((line) => line.words?.length) || best.source === 'none' ||
      (!best.lines.some((line) => line.time >= 0) && embedded.lines.some((line) => line.time >= 0))) return embedded
    return best
  }

  private async loadRemoteFile(mediaPath: string, read: (name: string) => Promise<Buffer | null>): Promise<LyricsData> {
    try {
      const buffer = await read(sidecarPath(mediaPath, 'lrc'))
      if (buffer) {
        const data = parseLyricBuffer(buffer, 'lrc')
        if (data.source !== 'none') return data
      }
    } catch { /* Fall back to embedded lyrics if the sidecar cannot be read. */ }
    const head = await read(mediaPath)
    return fromEmbedded(head ? embeddedLyricsFromBuffer(head) : undefined)
  }
}
