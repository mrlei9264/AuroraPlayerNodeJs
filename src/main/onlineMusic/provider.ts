import { MUSIC_PAGE_SIZE, type MusicEntry, type MusicPageResult, type MusicRequest, type MusicIssue } from '../../shared/onlineMusic'

export interface MusicProvider {
  request(input: MusicRequest): Promise<unknown>
  resolveTrack(id: string, signal: AbortSignal): Promise<string>
  dispose(): void
}

export class MusicError extends Error {
  constructor(readonly issue: MusicIssue) { super(issue) }
}

// Fixed recommendations and web previews have no upstream cursor.
export function pageOf(items: MusicEntry[], offset: number): MusicPageResult {
  const entries = items.slice(offset, offset + MUSIC_PAGE_SIZE)
  const next = offset + entries.length
  return { entries, total: items.length, nextOffset: next < items.length ? next : undefined }
}
