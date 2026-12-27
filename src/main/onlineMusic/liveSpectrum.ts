import { createConnection, type Socket } from 'node:net'
import type { IpcMainInvokeEvent } from 'electron'
import type { MpvMain } from 'electron-mpv-video/main'
import { MusicError } from './provider'
import { E } from '../../shared/channels'
import { LIVE_BANDS_HZ } from '../../shared/audioSpectrum'

// Keep native open and input-ipc-server on the main side. The pinned mpv
// service verifies the sender's window and player ownership here.
interface SessionAccess {
  getOwnedSession(event: IpcMainInvokeEvent, id: string): {
    setProperty(name: string, value: string): void
    open(source: string): void
  }
}

export function ownedPlayer(native: MpvMain | null, event: IpcMainInvokeEvent, id: string) {
  if (!native || !id) throw new MusicError('engine')
  try { return (native as unknown as SessionAccess).getOwnedSession(event, id) }
  catch { throw new MusicError('engine') }
}

export function attachSpectrum(player: ReturnType<typeof ownedPlayer>, pipe: string, event: IpcMainInvokeEvent, playerId: string) {
  player.setProperty('input-ipc-server', pipe)
  return observeSpectrum(pipe, levels => {
    if (!event.sender.isDestroyed()) event.sender.send(E.liveSpectrum, { playerId, levels })
  })
}

// Keep the original channels first. Filter only a mono copy, measure all
// channels together, then discard the measurement channels before output.
// The pan filter preserves the astats metadata on each outgoing frame.
function meter(channels: number) {
  const layout = channels === 1 ? 'mono' : 'stereo'
  const output = channels === 1 ? 'c0=c0' : 'c0=c0|c1=c1'
  const pads = (prefix: string) => LIVE_BANDS_HZ.map((_, i) => '[' + prefix + i + ']').join('')
  const graph = [
    'aformat=channel_layouts=' + layout + ',asplit=2[dry][meter]',
    '[meter]aformat=channel_layouts=mono,asplit=' + LIVE_BANDS_HZ.length + pads('in'),
    ...LIVE_BANDS_HZ.map((hz, i) =>
      '[in' + i + ']bandpass=f=' + hz + ':t=o:w=0.67,aformat=channel_layouts=mono[out' + i + ']'),
    '[dry]' + pads('out') + 'amerge=inputs=' + (LIVE_BANDS_HZ.length + 1) +
      ',astats=metadata=1:reset=1:measure_perchannel=RMS_level:measure_overall=none,pan=' + layout + '|' + output
  ].join(';')
  return '@aurora:lavfi=[' + graph + ']'
}

// Subscribe to the existing player's JSON IPC. Only per-band dB levels leave
// this process. No second decoder, media URL lookup or audio recording.
function observeSpectrum(pipe: string, emit: (levels: number[]) => void) {
  let socket: Socket | undefined
  let timer: NodeJS.Timeout | undefined
  let stopped = false
  let retries = 0
  let channels = 0

  function connect() {
    const client = socket = createConnection(pipe)
    let buffer = ''
    const send = (command: (string | number)[]) => client.write(JSON.stringify({ command }) + '\n')
    client.setEncoding('utf8')
    client.on('connect', () => {
      send(['observe_property', 1, 'audio-params'])
      send(['observe_property', 2, 'af-metadata/aurora'])
    })
    client.on('data', chunk => {
      buffer += chunk
      if (buffer.length > 65536) return client.destroy()
      let end: number
      while ((end = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, end)
        buffer = buffer.slice(end + 1)
        let event
        try { event = JSON.parse(line) } catch { continue }
        if (stopped || event?.event !== 'property-change' || !event.data) continue
        if (event.name === 'audio-params') {
          const count = Number(event.data['channel-count'])
          // Never remix surround audio merely to display a visualization.
          if ((count === 1 || count === 2) && !channels) {
            channels = count
            send(['af', 'add', meter(count)])
          }
        } else if (event.name === 'af-metadata/aurora' && channels) {
          const levels = LIVE_BANDS_HZ.map((_, i) => Number(event.data['lavfi.astats.' + (channels + i + 1) + '.RMS_level']))
          emit(levels.map(db => Number.isFinite(db) ? db : -160))
        }
      }
    })
    client.on('error', () => client.destroy())
    client.on('close', () => {
      if (!stopped && retries++ < 8) timer = setTimeout(connect, 300)
    })
  }

  // Allow the native pipe to become available.
  timer = setTimeout(connect, 250)
  return () => {
    stopped = true
    clearTimeout(timer)
    socket?.destroy()
  }
}
