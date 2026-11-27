// Read-only subset of ECMA-167 and the UDF metadata partition used by Blu-ray.
const sector = 2048
const maxDirectorySize = 16 * 1024 * 1024
const maxAllocationBytes = 1024 * 1024

export interface ImageExtent {
  offset: number | null
  length: number
}

export interface ImageFile {
  size: number
  extents: ImageExtent[]
}

interface FileEntry extends ImageFile {
  inline?: Buffer
}

interface Address {
  block: number
  partition: number
}

type ReadAt = (offset: number, length: number) => Promise<Buffer>

class InvalidUdf extends Error {}

function invalid(): never {
  throw new InvalidUdf('Invalid or unsupported Blu-ray UDF filesystem')
}

function descriptorTag(data: Buffer, start = 0): number {
  if (start + 16 > data.length) return -1
  let sum = 0
  for (let index = 0; index < 16; index++) {
    if (index !== 4) sum += data[start + index]
  }
  return (sum & 255) === data[start + 4] ? data.readUInt16LE(start) : -1
}

function addressAt(data: Buffer, start: number): Address {
  return { block: data.readUInt32LE(start + 4), partition: data.readUInt16LE(start + 8) }
}

export function sliceImageExtents(extents: ImageExtent[], start: number, length: number): ImageExtent[] {
  const result: ImageExtent[] = []
  let skip = start
  let remaining = length
  for (const extent of extents) {
    if (!remaining) break
    if (skip >= extent.length) {
      skip -= extent.length
      continue
    }
    const offset = extent.offset === null ? null : extent.offset + skip
    const size = Math.min(extent.length - skip, remaining)
    const previous = result.at(-1)
    if (previous?.offset != null && offset === previous.offset + previous.length) previous.length += size
    else result.push({ offset, length: size })
    remaining -= size
    skip = 0
  }
  if (remaining) invalid()
  return result
}

function directoryName(bytes: Buffer): string {
  if (bytes[0] === 8) return bytes.toString('latin1', 1)
  if (bytes[0] !== 16 || bytes.length % 2 !== 1) return ''
  let result = ''
  for (let index = 1; index < bytes.length; index += 2) result += String.fromCharCode(bytes.readUInt16BE(index))
  return result
}

class UdfVolume {
  private readonly partitions = new Map<number, ImageExtent[]>()

  constructor(private readAt: ReadAt, private imageSize: number) {}

  async mount(volume: Buffer, physical: Map<number, ImageExtent>, preferMirror: boolean): Promise<Address> {
    if (volume.readUInt32LE(212) !== sector) invalid()
    const mapEnd = 440 + volume.readUInt32LE(264)
    const numMaps = volume.readUInt32LE(268)
    if (mapEnd > volume.length || numMaps > (mapEnd - 440) / 2) invalid()
    const metadataMaps: { id: number; physical: ImageExtent; primary: number; mirror: number }[] = []
    let cursor = 440
    for (let id = 0; id < numMaps; id++) {
      if (cursor + 2 > mapEnd) invalid()
      const type = volume[cursor]
      const size = volume[cursor + 1]
      if (size < 2 || cursor + size > mapEnd) invalid()
      if (type === 1 && size === 6) {
        const partition = physical.get(volume.readUInt16LE(cursor + 4))
        if (partition) this.partitions.set(id, [partition])
      } else if (type === 2 && size === 64 && volume.toString('ascii', cursor + 5, cursor + 28) === '*UDF Metadata Partition') {
        const partition = physical.get(volume.readUInt16LE(cursor + 38))
        if (partition) metadataMaps.push({
          id, physical: partition,
          primary: volume.readUInt32LE(cursor + 40), mirror: volume.readUInt32LE(cursor + 44),
        })
      }
      cursor += size
    }
    for (const map of metadataMaps) {
      // The metadata file's short allocations are relative to the physical partition.
      this.partitions.set(-1, [map.physical])
      const candidates = preferMirror ? [map.mirror, map.primary] : [map.primary, map.mirror]
      for (const block of new Set(candidates)) {
        if (block === 0xffffffff) continue
        try {
          const entry = await this.readEntry({ block, partition: -1 })
          if (!entry.inline && entry.size > 0) {
            this.partitions.set(map.id, entry.extents)
            break
          }
        } catch (error) {
          if (!(error instanceof InvalidUdf)) throw error
        }
      }
      this.partitions.delete(-1)
    }
    const fileSet = await this.readBlocks(addressAt(volume, 248), sector)
    if (descriptorTag(fileSet) !== 256) invalid()
    return addressAt(fileSet, 400)
  }

  private getExtents(address: Address, length: number): ImageExtent[] {
    const extents = this.partitions.get(address.partition)
    if (!extents) invalid()
    return sliceImageExtents(extents, address.block * sector, length)
  }

  private async readBlocks(address: Address, length: number): Promise<Buffer> {
    return this.readFile({ size: length, extents: this.getExtents(address, length) }, length)
  }

  async readEntry(address: Address): Promise<FileEntry> {
    const data = await this.readBlocks(address, sector)
    const tag = descriptorTag(data)
    if (tag !== 261 && tag !== 266) invalid()
    const size = Number(data.readBigUInt64LE(56))
    if (!Number.isSafeInteger(size) || size > this.imageSize) invalid()
    const header = tag === 266 ? 216 : 176
    const start = header + data.readUInt32LE(header - 8)
    const end = start + data.readUInt32LE(header - 4)
    if (end > data.length) invalid()
    const allocationType = data.readUInt16LE(34) & 7
    if (allocationType === 3) {
      if (size > end - start) invalid()
      return { size, extents: [], inline: data.subarray(start, start + size) }
    }
    if (allocationType > 2) invalid()
    const extents = await this.readAllocations(data.subarray(start, end), allocationType, address.partition)
    return { size, extents: sliceImageExtents(extents, 0, size) }
  }

  private async readAllocations(data: Buffer, type: number, partition: number): Promise<ImageExtent[]> {
    const width = [8, 16, 20][type]
    const extents: ImageExtent[] = []
    const continuations = new Set<string>()
    let descriptorBytes = data.length
    let cursor = 0
    while (cursor + width <= data.length) {
      const value = data.readUInt32LE(cursor)
      const length = value & 0x3fffffff
      const kind = value >>> 30
      if (!length) break
      const block = data.readUInt32LE(cursor + (type === 2 ? 12 : 4))
      const part = type === 0 ? partition : data.readUInt16LE(cursor + (type === 2 ? 16 : 8))
      if (kind === 3) {
        const key = `${part}:${block}`
        descriptorBytes += length
        if (length < 24 || descriptorBytes > maxAllocationBytes || continuations.has(key)) invalid()
        continuations.add(key)
        const next = await this.readBlocks({ block, partition: part }, length)
        if (descriptorTag(next) !== 258 || 24 + next.readUInt32LE(20) > next.length) invalid()
        data = next.subarray(24, 24 + next.readUInt32LE(20))
        cursor = 0
        continue
      }
      if (kind === 0) {
        for (const extent of this.getExtents({ block, partition: part }, length)) extents.push(extent)
      } else extents.push({ offset: null, length })
      cursor += width
    }
    return extents
  }

  async readFile(entry: FileEntry, limit: number): Promise<Buffer> {
    if (entry.size > limit) invalid()
    if (entry.inline) return entry.inline
    const output = Buffer.alloc(entry.size)
    let cursor = 0
    for (const extent of entry.extents) {
      if (extent.offset != null) {
        const data = await this.readAt(extent.offset, extent.length)
        if (data.length !== extent.length) invalid()
        data.copy(output, cursor)
      }
      cursor += extent.length
    }
    return output
  }

  async readDirectory(address: Address): Promise<Map<string, Address>> {
    const data = await this.readFile(await this.readEntry(address), maxDirectorySize)
    const entries = new Map<string, Address>()
    for (let cursor = 0; cursor + 38 <= data.length;) {
      const tag = descriptorTag(data, cursor)
      if (tag === 0) {
        cursor = (Math.floor(cursor / sector) + 1) * sector
        continue
      }
      if (tag !== 257) invalid()
      const length = data[cursor + 19]
      const nameStart = cursor + 38 + data.readUInt16LE(cursor + 36)
      const end = nameStart + length
      if (end > data.length) invalid()
      if ((data[cursor + 18] & 0x0c) === 0 && length) {
        const name = directoryName(data.subarray(nameStart, end)).toUpperCase()
        if (name) entries.set(name, addressAt(data, cursor + 20))
      }
      cursor += Math.ceil((end - cursor) / 4) * 4
    }
    return entries
  }
}

export interface BlurayImage {
  playlists: string[]
  clips: string[]
  readPlaylist(name: string, limit: number): Promise<Buffer | null>
  clipFile(name: string): Promise<ImageFile | null>
}

async function discoverDisc(volume: UdfVolume, root: Address): Promise<BlurayImage | null> {
  const bdmv = (await volume.readDirectory(root)).get('BDMV')
  if (!bdmv) return null
  const entries = await volume.readDirectory(bdmv)
  const playlist = entries.get('PLAYLIST')
  const stream = entries.get('STREAM')
  if (!entries.has('INDEX.BDMV') || !playlist || !stream) return null
  const playlists = await volume.readDirectory(playlist)
  const clips = await volume.readDirectory(stream)
  return {
    playlists: [...playlists.keys()].filter((name) => /^\d{5}\.MPLS$/.test(name)),
    clips: [...clips.keys()].filter((name) => /^\d{5}\.M2TS$/.test(name)),
    async readPlaylist(name, limit) {
      const address = playlists.get(name)
      if (!address) return null
      const file = await volume.readEntry(address)
      return file.size <= limit ? volume.readFile(file, limit) : null
    },
    async clipFile(name) {
      const address = clips.get(name)
      if (!address) return null
      const file = await volume.readEntry(address)
      return !file.inline && file.size > 0 ? file : null
    },
  }
}

export async function readBlurayImage(imageSize: number, readAt: ReadAt): Promise<BlurayImage | null> {
  if (!Number.isSafeInteger(imageSize) || imageSize < 257 * sector) return null
  const last = Math.floor(imageSize / sector) - 1
  for (const anchorBlock of new Set([256, last - 256, last])) {
    const anchor = await readAt(anchorBlock * sector, sector)
    if (descriptorTag(anchor) !== 2) continue
    for (const address of [16, 24]) {
      const bytes = anchor.readUInt32LE(address) & 0x3fffffff
      const start = anchor.readUInt32LE(address + 4) * sector
      if (bytes < sector || bytes > maxAllocationBytes || start + bytes > imageSize) continue
      const physical = new Map<number, ImageExtent>()
      let descriptor: Buffer | undefined
      for (let cursor = start; cursor + sector <= start + bytes; cursor += sector) {
        const data = await readAt(cursor, sector)
        const tag = descriptorTag(data)
        if (tag === 8) break
        if (tag === 5) {
          const offset = data.readUInt32LE(188) * sector
          const length = data.readUInt32LE(192) * sector
          if (offset + length <= imageSize) physical.set(data.readUInt16LE(22), { offset, length })
        } else if (tag === 6) descriptor = data
      }
      if (!descriptor) continue
      for (const mirror of [false, true]) {
        const volume = new UdfVolume(readAt, imageSize)
        try {
          const root = await volume.mount(descriptor, physical, mirror)
          const disc = await discoverDisc(volume, root)
          if (disc) return disc
        } catch (error) {
          if (!(error instanceof InvalidUdf)) throw error
        }
      }
    }
  }
  return null
}
