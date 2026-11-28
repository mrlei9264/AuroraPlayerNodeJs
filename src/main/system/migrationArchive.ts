import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { promises as fs, type Stats } from 'node:fs'
import type { FileHandle } from 'node:fs/promises'
import path from 'node:path'

const MAGIC = Buffer.from('AURORA-MIGRATION-1\n')
const HEADER_SIZE = MAGIC.length + 1 + 4 + 4 + 32
const METADATA_LIMIT = 128 * 1024 * 1024
const MANIFEST_LIMIT = 64 * 1024 * 1024
const CHUNK_SIZE = 4 * 1024 * 1024
const IV_SIZE = 12
const TAG_SIZE = 16
const DIGEST_SIZE = 32

interface SourceFile {
  id: string
  path: string
}

interface ManifestFile {
  id: string
  size: number
}

interface ArchiveFile extends ManifestFile {
  offset: number
}

export async function writeMigrationArchive(destination: string, metadata: Buffer, files: readonly SourceFile[], options?: { payloadKey: Buffer }): Promise<void> {
  const key = options?.payloadKey
  if (key) checkKey(key)
  if (!metadata.length || metadata.length > METADATA_LIMIT) throw new Error('Migration metadata is too large or empty')

  const ids = new Set<string>()
  const sources: { file: SourceFile; stat: Stats }[] = []
  for (const file of files) {
    const id = portablePath(file.id)
    if (ids.has(id) || comparablePath(file.path) === comparablePath(destination)) throw new Error('Invalid or duplicate archived file')
    ids.add(id)
    const stat = await fs.stat(file.path)
    if (!stat.isFile() || !Number.isSafeInteger(stat.size)) throw new Error(`Cannot back up file: ${file.path}`)
    sources.push({ file, stat })
  }

  const manifest = sources.map(({ file, stat }) => ({ id: file.id, size: stat.size }))
  const metadataDigest = hash(metadata)
  const plainManifest = Buffer.from(JSON.stringify(manifest))
  const manifestBytes = key ? encryptBlock(plainManifest, key, metadataDigest) : plainManifest
  if (manifestBytes.length > MANIFEST_LIMIT) throw new Error('Migration file manifest is too large')
  const integrity = hash(metadata, manifestBytes)
  const header = Buffer.alloc(HEADER_SIZE)
  MAGIC.copy(header)
  header[MAGIC.length] = key ? 1 : 0
  header.writeUInt32LE(metadata.length, MAGIC.length + 1)
  header.writeUInt32LE(manifestBytes.length, MAGIC.length + 5)
  integrity.copy(header, MAGIC.length + 9)

  const temporary = `${destination}.${randomUUID()}.tmp`
  try {
    await fs.mkdir(path.dirname(destination), { recursive: true })
    const output = await fs.open(temporary, 'wx', 0o600)
    try {
      await writeAll(output, header)
      await writeAll(output, metadata)
      await writeAll(output, manifestBytes)
      const chunk = Buffer.allocUnsafe(CHUNK_SIZE + IV_SIZE + TAG_SIZE)
      for (const source of sources) {
        await writePayload(output, source.file, source.stat, chunk, integrity, key)
      }
      await output.sync()
    } finally {
      await output.close()
    }
    await fs.rename(temporary, destination)
  } finally {
    await fs.rm(temporary, { force: true })
  }
}

export async function openMigrationArchive(file: string): Promise<MigrationArchive | null> {
  const handle = await fs.open(file, 'r')
  try {
    const { size } = await handle.stat()
    if (!Number.isSafeInteger(size)) throw new Error('Invalid migration archive size')
    const header = Buffer.alloc(Math.min(size, HEADER_SIZE))
    await readAll(handle, header, 0)
    if (!header.subarray(0, MAGIC.length).equals(MAGIC)) {
      await handle.close()
      return null
    }
    if (header.length !== HEADER_SIZE || header[MAGIC.length] > 1) throw new Error('Invalid migration archive header')

    const metadataSize = header.readUInt32LE(MAGIC.length + 1)
    const manifestSize = header.readUInt32LE(MAGIC.length + 5)
    const payloadOffset = HEADER_SIZE + metadataSize + manifestSize
    if (!metadataSize || metadataSize > METADATA_LIMIT || !manifestSize || manifestSize > MANIFEST_LIMIT || payloadOffset > size) {
      throw new Error('Invalid migration archive lengths')
    }

    const metadata = Buffer.allocUnsafe(metadataSize)
    const manifest = Buffer.allocUnsafe(manifestSize)
    await readAll(handle, metadata, HEADER_SIZE)
    await readAll(handle, manifest, HEADER_SIZE + metadataSize)
    const integrity = hash(metadata, manifest)
    if (!timingSafeEqual(integrity, header.subarray(MAGIC.length + 9))) throw new Error('Migration metadata is corrupted')
    return new MigrationArchive(handle, metadata, manifest, size, payloadOffset, integrity, header[MAGIC.length] === 1)
  } catch (error) {
    await handle.close().catch(() => undefined)
    throw error
  }
}

export class MigrationArchive {
  private files: ArchiveFile[] | null = null
  private validatedKey: Buffer | undefined

  constructor(
    private readonly handle: FileHandle,
    readonly metadata: Buffer,
    private readonly manifest: Buffer,
    private readonly size: number,
    private readonly payloadOffset: number,
    private readonly integrity: Buffer,
    readonly encrypted: boolean
  ) {}

  async getFileIds(payloadKey?: Buffer): Promise<ReadonlySet<string>> {
    return new Set(this.readFiles(payloadKey).map(({ id }) => id))
  }

  async extract(directory: string, targets: ReadonlyMap<string, string>, payloadKey?: Buffer): Promise<void> {
    const files = this.readFiles(payloadKey)
    if (files.length !== targets.size) throw new Error('Migration file manifest does not match the backup data')
    const paths = new Set<string>()
    const outputPaths = files.map(({ id }) => {
      const target = targets.get(id)
      if (target === undefined) throw new Error('Missing restored file path')
      const normalized = portablePath(target)
      if (paths.has(normalized)) throw new Error('Duplicate restored file path')
      paths.add(normalized)
      return target.split(/[/\\]/)
    })
    await fs.mkdir(directory, { recursive: true })
    const base = await fs.realpath(directory)
    const knownDirectories = new Set([base])
    const buffer = Buffer.allocUnsafe(CHUNK_SIZE + IV_SIZE + TAG_SIZE)
    for (const [index, file] of files.entries()) {
      const parts = outputPaths[index]
      let parent = base
      for (const part of parts.slice(0, -1)) {
        parent = path.join(parent, part)
        if (knownDirectories.has(parent)) continue
        await fs.mkdir(parent).catch((error: NodeJS.ErrnoException) => {
          if (error.code !== 'EEXIST') throw error
        })
        if (!(await fs.lstat(parent)).isDirectory()) throw new Error('Invalid migration output directory')
        knownDirectories.add(parent)
      }
      const output = path.join(parent, parts[parts.length - 1])
      await this.extractPayload(file, output, buffer, payloadKey)
    }
  }

  async close(): Promise<void> {
    await this.handle.close()
  }

  private readFiles(key: Buffer | undefined): ArchiveFile[] {
    if (this.encrypted) {
      if (!key) throw new Error('The migration archive requires a passphrase')
      checkKey(key)
    } else if (key) {
      throw new Error('The migration payload encryption does not match its metadata')
    }
    const keyHash = key && hash(key)
    if (this.files && (keyHash === undefined || this.validatedKey?.equals(keyHash))) return this.files

    const manifest = key ? decryptBlock(this.manifest, key, hash(this.metadata)) : this.manifest
    const parsed: unknown = JSON.parse(manifest.toString('utf8'))
    if (!Array.isArray(parsed)) throw new Error('Invalid migration file manifest')
    const occupiedIds = new Set<string>()
    let offset = this.payloadOffset
    const files = parsed.map((value: unknown): ArchiveFile => {
      if (!value || typeof value !== 'object') throw new Error('Invalid migration file record')
      const { id, size } = value as Partial<ManifestFile>
      if (typeof id !== 'string' || typeof size !== 'number' || !Number.isSafeInteger(size) || size < 0) throw new Error('Invalid migration file record')
      const normalized = portablePath(id)
      if (occupiedIds.has(normalized)) throw new Error('Duplicate migration file ID')
      occupiedIds.add(normalized)
      const file = { id, size, offset }
      offset += size + (this.encrypted ? encryptedChunkCount(size) * (IV_SIZE + TAG_SIZE) : DIGEST_SIZE)
      if (!Number.isSafeInteger(offset) || offset > this.size) throw new Error('Truncated migration archive')
      return file
    })
    if (offset !== this.size) throw new Error('Unexpected bytes after the last archived file')
    this.files = files
    this.validatedKey = keyHash
    return files
  }

  private async extractPayload(file: ArchiveFile, destination: string, buffer: Buffer, key: Buffer | undefined): Promise<void> {
    const output = await fs.open(destination, 'wx', 0o600)
    try {
      try {
        if (key) {
          let offset = file.offset
          for (let index = 0; index < encryptedChunkCount(file.size); index++) {
            const chunkSize = Math.min(CHUNK_SIZE, file.size - index * CHUNK_SIZE)
            const chunk = buffer.subarray(0, chunkSize + IV_SIZE + TAG_SIZE)
            await readAll(this.handle, chunk, offset)
            const plaintext = decryptBlock(chunk, key, fileAuthentication(this.integrity, file.id, index))
            await writeAll(output, plaintext)
            offset += chunk.length
          }
        } else {
          const digest = await copyPlainFile(this.handle, output, buffer, file.size, file.offset)
          const expected = Buffer.allocUnsafe(DIGEST_SIZE)
          await readAll(this.handle, expected, file.offset + file.size)
          if (!timingSafeEqual(expected, digest)) throw new Error(`Corrupted archived file: ${file.id}`)
        }
        await output.sync()
      } finally {
        await output.close()
      }
    } catch (error) {
      await fs.rm(destination, { force: true })
      throw error
    }
  }
}

async function writePayload(output: FileHandle, file: SourceFile, before: Stats, buffer: Buffer, integrity: Buffer, key: Buffer | undefined): Promise<void> {
  const source = await fs.open(file.path, 'r')
  try {
    assertUnchanged(await source.stat(), before, file.path)
    if (key) {
      for (let index = 0; index < encryptedChunkCount(before.size); index++) {
        const offset = index * CHUNK_SIZE
        const chunk = buffer.subarray(0, Math.min(CHUNK_SIZE, before.size - offset))
        await readAll(source, chunk, offset)
        await writeAll(output, encryptBlock(chunk, key, fileAuthentication(integrity, file.id, index)))
      }
    } else {
      await writeAll(output, await copyPlainFile(source, output, buffer, before.size, 0))
    }
    assertUnchanged(await source.stat(), before, file.path)
  } catch (error) {
    throw new Error(`Cannot back up file: ${file.path}`, { cause: error })
  } finally {
    await source.close()
  }
}

async function copyPlainFile(source: FileHandle, output: FileHandle, buffer: Buffer, size: number, start: number): Promise<Buffer> {
  const digest = createHash('sha256')
  for (let offset = 0; offset < size;) {
    const chunk = buffer.subarray(0, Math.min(size - offset, CHUNK_SIZE))
    await readAll(source, chunk, start + offset)
    offset += chunk.length
    digest.update(chunk)
    await writeAll(output, chunk)
  }
  return digest.digest()
}

async function readAll(handle: FileHandle, buffer: Buffer, position: number): Promise<void> {
  let offset = 0
  while (offset < buffer.length) {
    const { bytesRead } = await handle.read(buffer, offset, buffer.length - offset, position + offset)
    if (!bytesRead) throw new Error('Unexpected end of backup data')
    offset += bytesRead
  }
}

async function writeAll(handle: FileHandle, buffer: Buffer): Promise<void> {
  let offset = 0
  while (offset < buffer.length) {
    const { bytesWritten } = await handle.write(buffer, offset, buffer.length - offset, null)
    if (!bytesWritten) throw new Error('Unable to write backup data')
    offset += bytesWritten
  }
}

function hash(...parts: Buffer[]): Buffer {
  const hash = createHash('sha256')
  for (const part of parts) hash.update(part)
  return hash.digest()
}

function encryptBlock(plaintext: Buffer, key: Buffer, associatedData: Buffer): Buffer {
  const iv = randomBytes(IV_SIZE)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  cipher.setAAD(associatedData)
  return Buffer.concat([iv, cipher.update(plaintext), cipher.final(), cipher.getAuthTag()])
}

function decryptBlock(payload: Buffer, key: Buffer, associatedData: Buffer): Buffer {
  if (payload.length < IV_SIZE + TAG_SIZE) throw new Error('Invalid encrypted migration block')
  const decipher = createDecipheriv('aes-256-gcm', key, payload.subarray(0, IV_SIZE))
  decipher.setAAD(associatedData)
  decipher.setAuthTag(payload.subarray(-TAG_SIZE))
  return Buffer.concat([decipher.update(payload.subarray(IV_SIZE, -TAG_SIZE)), decipher.final()])
}

function fileAuthentication(integrity: Buffer, id: string, index: number): Buffer {
  const sequence = Buffer.allocUnsafe(4)
  sequence.writeUInt32LE(index)
  return Buffer.concat([integrity, sequence, Buffer.from(id)])
}

function encryptedChunkCount(size: number): number {
  // A zero-length file still has an authentication tag.
  return Math.max(1, Math.ceil(size / CHUNK_SIZE))
}

function checkKey(key: Buffer): void {
  if (key.length !== 32) throw new Error('Invalid migration encryption key')
}

function assertUnchanged(current: Stats, before: Stats, sourcePath: string): void {
  if (!current.isFile() || current.size !== before.size || current.mtimeMs !== before.mtimeMs || current.ctimeMs !== before.ctimeMs
    || current.dev !== before.dev || current.ino !== before.ino) throw new Error(`File changed during backup: ${sourcePath}`)
}

function portablePath(value: string): string {
  const parts = value.split(/[/\\]/)
  const invalid = parts.some((part) => !part || part === '.' || part === '..' || /[<>:"|?*\u0000-\u001f]/.test(part) || /[. ]$/.test(part)
    || /^(?:con|conin\$|conout\$|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(part))
  if (invalid || value.length > 32_767) throw new Error('Invalid portable migration file path')
  return parts.join('/').toLowerCase()
}

function comparablePath(file: string): string {
  const absolute = path.resolve(file)
  return process.platform === 'win32' ? absolute.toLowerCase() : absolute
}
