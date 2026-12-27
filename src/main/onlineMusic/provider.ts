import { MUSIC_PAGE_SIZE, type MusicEntry, type MusicPageResult, type MusicRequest, type MusicIssue } from '../../shared/onlineMusic'

export interface MusicProvider {
  readonly userId: string
  readonly songs: Map<string, MusicEntry>
  request(input: MusicRequest): Promise<unknown>
  resolveTrack(id: string, signal: AbortSignal): Promise<string>
  dispose(): void
}

export class MusicError extends Error {
  constructor(readonly issue: MusicIssue) { super(issue) }
}

// Web previews have no upstream cursor.
export function pageOf(items: MusicEntry[], offset: number): MusicPageResult {
  const entries = items.slice(offset, offset + MUSIC_PAGE_SIZE)
  const next = offset + entries.length
  return { entries, total: items.length, nextOffset: next < items.length ? next : undefined }
}
