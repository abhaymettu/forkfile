#!/usr/bin/env node
// Forkfile. Everything a recipient needs apart from Node and a trusted .fork.
import * as fs from 'node:fs'
import { availableParallelism } from 'node:os'
import { isatty } from 'node:tty'
import { basename, dirname, join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { promisify } from 'node:util'
import { gzipSync, gunzipSync, brotliCompressSync, brotliDecompress, brotliDecompressSync, constants } from 'node:zlib'
import { pathToFileURL } from 'node:url'
import { Worker, parentPort, workerData } from 'node:worker_threads'

const MiB = 1024 ** 2
const PAGE = 65536
const MAX_PAGES = 2048
const MAX_FILES = 16 * MiB
const MAX_CODE = 16 * MiB
const WASI = 'wasi_snapshot_preview1'
const check = (ok, reason) => { if (!ok) throw new Error(reason) }
const hash = data => createHash('sha256').update(data).digest('hex')
const encode = bytes => bytes.toString('base64')
const decode = str => Buffer.from(str, 'base64')
const elapsed = start => +(performance.now() - start).toFixed(3)
const visible = str => str.replace(/[\x00-\x09\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, '�')
const own = (obj, key) => Object.hasOwn(obj, key)

function read(path, limit) {
  const stats = fs.lstatSync(path)
  check(stats.isFile() && stats.size <= limit, `Expected a regular file of at most ${limit} bytes at ${path}`)
  return fs.readFileSync(path)
}

function filename(s) {
  check(typeof s === 'string' && /^[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,119}$/.test(s)
    && !s.endsWith('.') && !/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(s),
  `Expected one portable filename, got ${JSON.stringify(s)}`)
  return s
}

// Accessing process.stdin can switch a pipe to nonblocking mode, causing
// synchronous reads to fail partway through a large answer.
function pipedInput(hint) {
  check(!isatty(0), hint)
  return fs.readFileSync(0)
}

// A decision boundary belongs to the program's input protocol. Never infer it
// from the number of bytes libc requested or from an EOF probe.
function lines(bytes, single = false) {
  const error = single ? 'Supply exactly one nonempty answer ending in a newline'
    : 'Supply nonempty lines, each ending in a newline'
  check(bytes.length && bytes.at(-1) === 10 && !bytes.includes(0), error)
  for (let start = 0; start < bytes.length;) {
    const end = bytes.indexOf(10, start)
    const content = bytes.subarray(start, end > start && bytes[end-1] === 13 ? end-1 : end)
    check(content.length && !content.includes(13) && (!single || end === bytes.length-1), error)
    start = end + 1
  }
}

function validateCase(c) {
  check(c.input === undefined || c.input === 'lines', 'Only input "lines" or the default byte stream is supported')
  for (const field of ['title', 'moment']) {
    check(typeof c[field] === 'string' && c[field].trim(), `Give the case a ${field}`)
  }
  check(c.choices && typeof c.choices === 'object' && !Array.isArray(c.choices)
    && new Set(Object.values(c.choices)).size >= 2, 'Give at least two distinct choice strings')
  for (const [name, value] of Object.entries(c.choices)) {
    check(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,55}$/.test(name) && typeof value === 'string',
      'Use short choice names with text input values')
    if (c.input === 'lines') lines(Buffer.from(value), true)
  }
  check(Array.isArray(c.args) && c.args.every(s => typeof s === 'string' && !s.includes('\0')), 'Invalid args')
  check(typeof c.prefix === 'string', 'Expected prefix text')
  if (c.input === 'lines' && c.prefix) lines(Buffer.from(c.prefix))
  check(Number.isInteger(c.seed) && c.seed >= 1 && c.seed <= 0xffffffff, 'Use a nonzero uint32 seed')
  check(!c.notices || typeof c.notices === 'string', 'Expected text in notices')
  check(Buffer.byteLength(JSON.stringify(c)) <= MiB, 'Case metadata exceeds 1 MiB')
  return c
}

export function loadCase(path) {
  const {files = {}, ...input} = JSON.parse(read(path, MiB))
  const spec = validateCase({args: [], seed: 1, prefix: '', ...input})
  for (const name of Object.keys(spec)) {
    check(['args','seed','prefix','title','moment','choices','notices','input'].includes(name), `Unknown case key ${name}`)
  }
  // The sender selects explicit sibling files. No glob, symlink, absolute path or parent.
  check(files && typeof files === 'object' && !Array.isArray(files), 'files must be a name mapping')
  const entries = []
  let left = MAX_FILES
  for (const [name, local] of Object.entries(files)) {
    const bytes = read(join(dirname(path), filename(local)), left)
    entries.push([filename(name), encode(bytes)])
    left -= bytes.length
  }
  return {spec, entries}
}

// A small decoder for the supported core Wasm profile. The engine validates types
// and section structure. Walk instructions (not raw bytes) to exclude hidden
// mutable state such as table.set and data.drop even in rarely reached code.
class Cursor {
  constructor(bytes) { this.b = bytes; this.i = 0 }
  get more() { return this.i < this.b.length }
  byte() { check(this.more, 'Truncated wasm'); return this.b[this.i++] }
  take(n) {
    this.i += n
    check(this.i <= this.b.length, 'Truncated wasm section')
    return this.b.subarray(this.i - n, this.i)
  }
  u32() {
    let result = 0
    for (let shift = 0; shift <= 28; shift += 7) {
      const b = this.byte()
      result += (b & 127) * 2 ** shift
      if (b < 128) return result
    }
    throw new Error('Invalid wasm integer')
  }
  leb() { while (this.byte() & 128) {} }
}

function uleb(n) {
  const arr = []
  do { arr.push((n & 127) | (n > 127 ? 128 : 0)); n >>>= 7 } while (n)
  return Buffer.from(arr)
}

function scanCode(c) {
  const n = c.u32()
  for (let i = 0; i < n; ++i) {
    const body = new Cursor(c.take(c.u32()))
    for (let j = body.u32(); j; --j) { body.u32(); body.byte() }
    while (body.more) {
      const op = body.byte()
      if ([0, 1, 5, 11, 15, 26, 27].includes(op) || (op >= 0x45 && op <= 0xc4)) continue
      if ([2, 3, 4, 12, 13, 16, 63, 64, 65, 66].includes(op) || (op >= 32 && op <= 36)) body.leb()
      else if (op === 14) { for (let j = body.u32() + 1; j; --j) body.leb() }
      else if (op === 17 || (op >= 40 && op <= 62)) { body.leb(); body.leb() }
      else if (op === 67) body.take(4)
      else if (op === 68) body.take(8)
      else if (op === 0xfc) {
        const ext = body.u32()
        if (ext === 10) { body.leb(); body.leb() } // memory.copy
        else if (ext === 11) body.leb() // memory.fill
        else check(ext <= 7, 'Unsupported bulk operation, passive segments or mutable table')
      } else throw new Error(`Unsupported wasm opcode 0x${op.toString(16)} (use scalar single-threaded WASI)`)
    }
  }
}

// Make every mutable integer global addressable, including the C stack
// pointer and Binaryen bookkeeping. Don't rely on toolchain symbol names.
function profile(bytes, expose = false) {
  check(bytes.length <= MAX_CODE, 'Module exceeds 16 MiB')
  const compiled = new WebAssembly.Module(bytes)
  const imports = WebAssembly.Module.imports(compiled)
  for (const {module, name, kind} of imports) {
    check(module === WASI && kind === 'function' && own(syscalls, name),
      `Unsupported import ${module}.${name}. Only the virtual WASI subset is available`)
  }
  check(imports.some(i => i.name === 'fd_read'), 'No WASI fd_read import. Supply a command that reads stdin')
  const exported = WebAssembly.Module.exports(compiled)
  check(exported.some(e => e.name === '_start' && e.kind === 'function') &&
        exported.some(e => e.name === 'memory' && e.kind === 'memory'), 'Expected _start and memory exports')
  const c = new Cursor(bytes)
  const output = [c.take(8)]
  const keys = []
  while (c.more) {
    const id = c.byte()
    let section = c.take(c.u32())
    const s = new Cursor(section)
    if (id === 5) {
      check(s.u32() === 1, 'One linear memory required')
      const flags = s.u32()
      check(flags <= 1 && s.u32() <= MAX_PAGES && (!flags || s.u32() <= MAX_PAGES),
        'Use non-shared wasm32 memory up to 128 MiB')
    } else if (id === 6) {
      const count = s.u32()
      for (let i = 0; i < count; i++) {
        const type = s.byte(), mutable = s.byte()
        if (mutable) {
          check(type === 127 || type === 126, 'Only i32/i64 mutable globals are portable')
          keys.push({name: `__fork_g${i}`, index: i, wide: type === 126})
        }
        const op = s.byte()
        if (op === 65 || op === 66) s.leb()
        else if (op === 67) s.take(4)
        else if (op === 68) s.take(8)
        else throw new Error('Unsupported global initializer')
        check(s.byte() === 11, 'Extended global initializer')
      }
    } else if (id === 7 && expose) {
      const count = s.u32()
      const additions = keys.flatMap(({name, index}) =>
        [uleb(name.length), Buffer.from(name), Buffer.of(3), uleb(index)])
      section = Buffer.concat([uleb(count + keys.length), section.subarray(s.i), ...additions])
    } else if (id === 8) throw new Error('Wasm start sections run before restore. Export _start instead')
    else if (id === 10) scanCode(s)
    if (expose) output.push(Buffer.of(id), uleb(section.length), section)
  }
  return {compiled, keys, bytes: expose ? Buffer.concat(output) : bytes}
}

// The sender can pin the result of this exact transformation. Change the
// revision for incompatible changes outside Binaryen (e.g. global exports).
const recipe = {
  revision: 1, tool: 'wasm-opt', cores: String(Math.min(4, availableParallelism())),
  args: ['-', '--asyncify', '-O1', '--pass-arg=asyncify-imports@wasi_snapshot_preview1.fd_read', '-o', '-']
}

export function prepare(raw) {
  const {compiled} = profile(raw)
  check(!WebAssembly.Module.exports(compiled).some(e => /^(asyncify_|__fork_g)/.test(e.name)),
    'Capture the original WASI command before Asyncify')
  const proc = spawnSync(recipe.tool, recipe.args, {
    input: raw, maxBuffer: MAX_CODE, timeout: 60_000,
    env: {PATH: process.env.PATH, BINARYEN_CORES: recipe.cores}
  })
  check(!proc.error, `Capture needs Binaryen wasm-opt on PATH (${proc.error?.message})`)
  check(proc.status === 0, `Binaryen failed. ${proc.stderr.toString().slice(0,900)}`)
  return preparedProgram(profile(proc.stdout, true).bytes)
}

function preparedProgram(bytes) {
  const program = profile(bytes)
  const exports = new Map(WebAssembly.Module.exports(program.compiled).map(e => [e.name, e.kind]))
  check(program.keys.every(k => exports.get(k.name) === 'global') &&
    ['get_state','start_unwind','stop_unwind','start_rewind','stop_rewind'].every(
      name => exports.get('asyncify_' + name) === 'function'), 'Incomplete Asyncify preparation')
  return program
}

// --reuse pins only the transformation. --warm also pins the simulation
// before any answer. Neither private file travels with a checkpoint.
const BUILD = Buffer.from('FORKPRE\x01')
const WARM = Buffer.from('FORKRUN\x01')
const digest = data => Buffer.from(hash(data), 'hex')

// A hard link publishes only complete bytes, without replacing a concurrent
// writer. Concurrent captures of the exact same build may both succeed.
function publishBuild(path, magic, payload) {
  const data = Buffer.concat([magic, digest(payload), payload])
  const dir = fs.mkdtempSync(join(dirname(path), '.forkfile-'))
  const temp = join(dir, 'build')
  try {
    writeNew(temp, data)
    fs.linkSync(temp, path)
  } catch (error) {
    if (error.code !== 'EEXIST' || !read(path, data.length).equals(data)) throw error
  } finally { fs.rmSync(dir, {recursive: true, force: true}) }
}

// A new host contract needs a new revision. Include even inputs that the
// guest overwrites or removes before the first read. Exclude UI text and
// answers, which the guest cannot observe until after the saved point.
function initialInputs({spec: {input, args, seed}, entries}) {
  const files = entries.map(([name, data]) => [name, hash(data)])
  return digest(JSON.stringify({host: 1, input, args, seed, files}))
}

function reusable(raw, path, dest, warm) {
  const flag = warm ? '--warm' : '--reuse'
  const magic = warm ? WARM : BUILD
  const canonical = p => join(fs.realpathSync(dirname(p)), basename(p)).toLowerCase()
  check(canonical(path) !== canonical(dest), `Choose separate paths for ${flag} and the checkpoint`)
  const source = digest(raw)
  const settings = cores => digest(JSON.stringify({...recipe, cores}))
  if (!fs.lstatSync(path, {throwIfNoEntry: false})) {
    const program = prepare(raw)
    const fields = [source, settings(recipe.cores)]
    let origin, firstBytes
    if (warm) {
      const {spec, entries} = warm
      const first = execute(program, {spec: {...spec, prefix: ''}, entries}, undefined, {framed: true})
      origin = first.captured
      firstBytes = pack(program, origin)
      fields.push(initialInputs(warm), firstBytes)
    } else fields.push(program.bytes)
    return {program, origin, firstBytes, publish: () => publishBuild(path, magic, Buffer.concat(fields))}
  }
  const data = read(path, warm ? 181 * MiB : MAX_CODE + 104)
  const payload = data.subarray(magic.length + 32)
  const hint = `Choose a new ${flag} file or omit ${flag}`
  check(data.subarray(0, magic.length).equals(magic) && payload.length > (warm ? 96 : 64) &&
    data.subarray(magic.length, magic.length + 32).equals(digest(payload)), 'Damaged prepared file. ' + hint)
  check(payload.subarray(0, 32).equals(source), 'Different Wasm executable. ' + hint)
  // A different CPU allowance does not invalidate an existing pinned build.
  check(['1','2','3','4'].some(n => payload.subarray(32, 64).equals(settings(n))), 'Preparation settings changed. ' + hint)
  if (!warm) return {program: preparedProgram(payload.subarray(64))}
  check(payload.subarray(64, 96).equals(initialInputs(warm)), 'Different starting inputs or host. ' + hint)
  const {code, ...origin} = readRecord(payload.subarray(96))
  check(origin.state.offset === 0 && !origin.state.lines && origin.spec.prefix === '', 'Expected a start before the first answer')
  return {program: preparedProgram(decode(code)), origin}
}

// A large virtual file travels as independent blocks. Keep the original
// frames until a write or length change touches them. They are views into
// the verified input, so each new host needs its own index and storage.
const BLOCK = 256 * 1024
const FAST = {params: {[constants.BROTLI_PARAM_QUALITY]: 1}}

// Group bytes at the same offset in consecutive four-byte words. Only
// choose this filter where it helps. No alignment or endianness assumed.
function shuffle(src) {
  const n = src.length >>> 2
  const dst = Buffer.alloc(src.length)
  for (let i = 0, j = 0; i < n; i++, j += 4) {
    dst[i] = src[j]
    dst[n+i] = src[j+1]
    dst[2*n+i] = src[j+2]
    dst[3*n+i] = src[j+3]
  }
  src.copy(dst, 4*n, 4*n)
  return dst
}

function unshuffle(src, dst) {
  const n = src.length >>> 2
  const words = new DataView(dst.buffer, dst.byteOffset, dst.length)
  // Put four lanes back with one store, including on big-endian hosts.
  for (let i = 0; i < n; i++) {
    const word = src[i] | (src[n+i] << 8) | (src[2*n+i] << 16) | (src[3*n+i] << 24)
    words.setUint32(4*i, word, true)
  }
  src.copy(dst, 4*n, 4*n)
}

const decompress = promisify(brotliDecompress)

function frame(src) {
  const direct = brotliCompressSync(src, FAST)
  const grouped = brotliCompressSync(shuffle(src), FAST)
  if (src.length <= Math.min(direct.length, grouped.length)) return [0, src]
  return direct.length <= grouped.length ? [1, direct] : [2, grouped]
}

class VirtualFile {
  constructor(input, storage) {
    if (input instanceof VirtualFile) input = Buffer.from(input.bytes())
    if (input instanceof SharedArrayBuffer) input = Buffer.from(new Uint8Array(input))
    if (typeof input === 'string') input = decode(input)
    this.length = input.length
    this.storage = storage ?? (Buffer.isBuffer(input) ? input : Buffer.alloc(input.length))
    this.frames = input.frames?.slice() ?? []
    this.loaded = []
  }
  load(i, parallel = false) {
    const [mode, bytes] = this.frames[i]
    const dst = this.storage.subarray(i*BLOCK, Math.min(this.length, (i+1)*BLOCK))
    const install = raw => {
      check(raw.length === dst.length, 'Incorrect history block length')
      if (mode === 2) unshuffle(raw, dst)
      else dst.set(raw)
      this.loaded[i] = true
    }
    if (!mode) return install(bytes)
    const limits = {maxOutputLength: dst.length, chunkSize: Math.max(64, dst.length+1)}
    if (parallel) return decompress(bytes, limits).then(install)
    install(brotliDecompressSync(bytes, limits))
  }
  // A read can keep the compressed copy. A write must retire it even
  // when the same block was read earlier by another descriptor.
  range(start, end, writing = false) {
    for (let i = Math.floor(start / BLOCK); i < this.frames.length && i*BLOCK < end; i++) {
      const entry = this.frames[i]
      if (!entry) continue
      if (!this.loaded[i]) this.load(i)
      if (writing) this.frames[i] = null
    }
    return this.storage.subarray(start, end)
  }
  bytes() { return this.range(0, this.length) }
  copy(dst, offset, start, end) { return this.range(start, end).copy(dst, offset) }
  write(src, pos) { return src.copy(this.range(pos, pos + src.length, true)) }
  resize(size) {
    const cut = Math.min(this.length, size)
    // A boundary inside an old block changes its logical length, even
    // if a sparse write lands several blocks beyond the old end.
    if (cut % BLOCK) this.range(cut-1, cut, true)
    if (size < this.length || size > this.storage.length) {
      const capacity = size < this.length ? size : Math.min(MAX_FILES, Math.max(size, 2 * this.length))
      const storage = Buffer.alloc(capacity)
      // Untouched frames still own their bytes. Avoid copying placeholder
      // zeros, and never keep the discarded tail of a truncated buffer.
      if (!this.frames.length) this.storage.copy(storage, 0, 0, cut)
      else {
        for (let i = 0; i * BLOCK < cut; i++) {
          if (!this.frames[i] || this.loaded[i])
            this.storage.copy(storage, i*BLOCK, i*BLOCK, Math.min(cut, (i+1)*BLOCK))
        }
        this.frames.length = Math.min(this.frames.length, Math.ceil(size / BLOCK))
      }
      this.storage = storage
    }
    this.length = size
  }
  store(parts) {
    const blocks = []
    for (let i = 0; i * BLOCK < this.length; i++) {
      const [mode, bytes] = this.frames[i] ??
        frame(this.storage.subarray(i*BLOCK, Math.min(this.length, (i+1)*BLOCK)))
      blocks.push([mode, bytes.length])
      parts.push(bytes)
    }
    return {length: this.length, blocks}
  }
}

// Virtual Preview 1 host. Nothing here opens a real descriptor, samples the
// machine's clock, reads its environment or asks the OS for random bytes.
const BADF = 8, EXIST = 20, INVAL = 28, NOENT = 44, NOTSUP = 58, SPIPE = 70, DENIED = 76
const TTY = 2, DIR = 3, FILE = 4

class World {
  constructor(spec, entries, state) {
    this.spec = spec
    this.args = ['simulation', ...spec.args].map(s => Buffer.from(s + '\0'))
    this.prefix = Buffer.from(spec.prefix)
    this.choice = null
    this.offset = state?.offset ?? 0
    this.inputBase = this.prefix.length || this.offset
    this.lineEnd = this.offset
    this.lines = state?.lines ?? 0
    this.rng = state?.rng ?? spec.seed
    this.ticks = state?.ticks ?? 0
    this.calls = 0
    this.files = new Map()
    this.fds = new Map(structuredClone(state?.fds) ?? [
      [0, {type: TTY, read: true}], [1, {type: TTY, write: true}],
      [2, {type: TTY, write: true}], [3, {type: DIR}]
    ])
    this.total = 0
    for (const [name, data] of entries) {
      this.add(filename(name), data)
    }
    this.streams = [null, new VirtualFile(state?.out ?? ''), new VirtualFile(state?.err ?? '')]
    this.charge(this.streams[1].length + this.streams[2].length)
    this.imports = {[WASI]: Object.fromEntries(Object.entries(syscalls).map(([name, fn]) =>
      [name, (...args) => {
        check(!this.unwinding && (!this.rewinding || name === 'fd_read'), 'Unexpected host call during stack transfer')
        this.calls++
        return fn.call(this, ...args)
      }]))}
  }
  save(framed) {
    const store = file => framed && file.length >= BLOCK ? file : encode(file.bytes())
    return {
      entries: [...this.files].map(([name, bytes]) => [name, store(bytes)]),
      state: {fds: [...this.fds], rng: this.rng, ticks: this.ticks, offset: this.offset,
        ...(this.spec.input === 'lines' ? {lines: this.lines} : {}),
        out: store(this.streams[1]), err: store(this.streams[2])}
    }
  }
  charge(n) {
    if (n > MAX_FILES - this.total) {
      throw new Error(`Virtual files and streams exceed 16 MiB. ${this.total} B in use, ${n} B requested, ${MAX_FILES - this.total} B left`)
    }
    this.total += n
  }
  add(name, bytes) {
    check(this.files.size < 256 && ![...this.files.keys()].some(key => key.toLowerCase() === name.toLowerCase()),
      'Too many files or a case-insensitive filename collision')
    const file = new VirtualFile(bytes)
    this.charge(file.length)
    this.files.set(name, file)
  }
  get mem() { return Buffer.from(this.e.memory.buffer) }
  span(p, n) {
    const b = this.mem
    check(p >= 0 && n >= 0 && p + n <= b.length, 'Invalid guest memory range')
    return b.subarray(p, p+n)
  }
  name(fd, p, n) {
    check(this.fds.get(fd)?.type === DIR, 'Expected a virtual directory')
    return filename(this.span(p, n).toString().replace(/^(\.\/)+/, ''))
  }
  stat(type, p, name) {
    const stat = this.span(p, 64)
    stat.fill(0)
    stat[16] = type
    stat.writeBigUInt64LE(1n, 24)
    if (name) stat.writeBigUInt64LE(BigInt(this.files.get(name).length), 32)
    return 0
  }
  vectors(p, count) {
    check(count >= 0 && count <= 1024, 'Invalid I/O vector count')
    const v = this.span(p, count * 8)
    return Array.from({length: count}, (_, i) =>
      this.span(v.readUInt32LE(i*8), v.readUInt32LE(i*8 + 4)))
  }
  resize(file, size) {
    if (size === file.length) return
    this.charge(size - file.length)
    file.resize(size)
  }
  seek(fd, off, whence, result) {
    const d = this.fds.get(fd)
    if (!d) return BADF
    if (d.type !== FILE) return SPIPE
    if (![0,1,2].includes(whence)) return INVAL
    const next = Number(off) + [0, d.pos, this.files.get(d.name).length][whence]
    if (next < 0 || next > MAX_FILES) return INVAL
    d.pos = next
    this.mem.writeBigUInt64LE(BigInt(next), result)
    return 0
  }
}

const syscalls = {
  args_sizes_get(argc, len) {
    this.mem.writeUInt32LE(this.args.length, argc)
    this.mem.writeUInt32LE(this.args.reduce((n,s) => n + s.length, 0), len)
    return 0
  },
  args_get(ptr, p) {
    for (const s of this.args) {
      this.mem.writeUInt32LE(p, ptr)
      s.copy(this.span(p, s.length))
      p += s.length
      ptr += 4
    }
    return 0
  },
  environ_sizes_get(count, len) {
    this.mem.writeUInt32LE(0, count)
    this.mem.writeUInt32LE(0, len)
    return 0
  },
  environ_get() { return 0 },
  random_get(p, n) {
    // xorshift32, one step per byte so chunk boundaries don't matter.
    const bytes = this.span(p, n)
    let x = this.rng
    for (let i = 0; i < n; ++i) {
      x ^= x << 13; x ^= x >>> 17; x ^= x << 5
      bytes[i] = x & 255
    }
    this.rng = x >>> 0
    return 0
  },
  clock_res_get(id, p) {
    if (id !== 0 && id !== 1) return INVAL
    this.mem.writeBigUInt64LE(1000000n, p)
    return 0
  },
  clock_time_get(id, precision, p) {
    if (id !== 0 && id !== 1) return INVAL
    const epoch = id === 0 ? 1704067200000000000n : 0n
    this.mem.writeBigUInt64LE(epoch + BigInt(this.ticks++) * 1000000n, p)
    return 0
  },
  fd_prestat_get(fd, p) {
    if (this.fds.get(fd)?.type !== DIR) return BADF
    this.mem.writeUInt32LE(0, p)
    this.mem.writeUInt32LE(1, p+4)
    return 0
  },
  fd_prestat_dir_name(fd, p, n) {
    if (this.fds.get(fd)?.type !== DIR || n < 1) return BADF
    this.mem[p] = 46 // "."
    return 0
  },
  fd_fdstat_get(fd, p) {
    const d = this.fds.get(fd)
    if (!d) return BADF
    const stat = this.span(p, 24)
    stat.fill(0)
    stat[0] = d.type
    stat[2] = d.append ? 1 : 0
    const rights = d.type === DIR ? 0x4002400n : (d.read ? 2n : 0n) | (d.write ? 64n : 0n)
      | (d.type === FILE ? 0x600024n : 0n)
    stat.writeBigUInt64LE(rights, 8)
    if (d.type === DIR) stat.writeBigUInt64LE(0x600066n, 16)
    return 0
  },
  fd_fdstat_set_flags(fd, flags) {
    const d = this.fds.get(fd)
    if (!d) return BADF
    if (flags & ~1 || d.type !== FILE) return NOTSUP
    d.append = !!(flags & 1)
    return 0
  },
  fd_filestat_get(fd, p) {
    const d = this.fds.get(fd)
    return d ? this.stat(d.type, p, d.name) : BADF
  },
  path_filestat_get(fd, flags, p, n, result) {
    const name = this.name(fd, p, n)
    return this.files.has(name) ? this.stat(FILE, result, name) : NOENT
  },
  path_open(dir, lookup, p, n, flags, rights, inherited, fdflags, result) {
    const name = this.name(dir, p, n)
    if (flags & 2 || fdflags & ~1) return NOTSUP
    if (!this.files.has(name)) {
      if (!(flags & 1)) return NOENT
      this.add(name, Buffer.alloc(0))
    } else if ((flags & 5) === 5) return EXIST
    const write = !!(rights & 64n)
    if (flags & 8) {
      if (!write) return DENIED
      this.resize(this.files.get(name), 0)
    }
    let fd = 4
    while (this.fds.has(fd)) fd++
    check(fd < 1024, 'Too many virtual descriptors')
    this.fds.set(fd, {type: FILE, name, pos: 0, append: !!(fdflags & 1), read: !!(rights & 2n), write})
    this.mem.writeUInt32LE(fd, result)
    return 0
  },
  path_unlink_file(dir, p, n) {
    const name = this.name(dir, p, n)
    if (!this.files.has(name)) return NOENT
    check(![...this.fds.values()].some(d => d.name === name), 'Cannot unlink an open virtual file')
    this.charge(-this.files.get(name).length)
    this.files.delete(name)
    return 0
  },
  fd_seek(fd, off, w, p) { return this.seek(fd, off, w, p) },
  fd_tell(fd, p) { return this.seek(fd, 0n, 1, p) },
  fd_close(fd) { return this.fds.delete(fd) ? 0 : BADF },
  fd_sync(fd) { return this.fds.has(fd) ? 0 : BADF },
  fd_filestat_set_size(fd, size) {
    const d = this.fds.get(fd)
    if (d?.type !== FILE || !d.write) return BADF
    if (size < 0n || size > BigInt(MAX_FILES)) return INVAL
    this.resize(this.files.get(d.name), Number(size))
    return 0
  },
  fd_read(fd, p, count, result) {
    if (this.rewinding) {
      this.finishRewind([fd, p, count, result])
    }
    const d = this.fds.get(fd)
    if (!d?.read) return BADF
    const vectors = this.vectors(p, count)
    const prefix = this.offset < this.prefix.length
    // Never coalesce prefix and choice, including on the uninterrupted path.
    let data = fd ? this.files.get(d.name) : prefix ? this.prefix : this.choice ?? Buffer.alloc(0)
    let pos = fd ? d.pos : prefix ? this.offset : this.offset - this.inputBase
    if (!fd && vectors.some(v => v.length)) {
      if (pos === data.length && this.capturing) {
        this.pause([fd, p, count, result])
        return 0
      }
      if (this.spec.input === 'lines') {
        check(pos < data.length, 'Another answer is needed. Use relay to save there or pipe the remaining lines via --stdin')
        // Limit read-ahead even in a full run. A long answer may take many
        // reads. Keep its end in absolute stream coordinates until consumed.
        if (this.lineEnd === this.offset) this.lineEnd += data.indexOf(10, pos) + 1 - pos
        data = data.subarray(0, pos + this.lineEnd - this.offset)
      }
    }
    let total = 0
    for (const dst of vectors) {
      const n = Math.min(dst.length, Math.max(0, data.length - pos))
      if (n) data.copy(dst, 0, pos, pos+n)
      pos += n
      total += n
      if (n < dst.length) break
    }
    if (fd) d.pos = pos
    else {
      this.offset += total
      if (total && this.offset === this.lineEnd) this.lines++
    }
    this.mem.writeUInt32LE(total, result)
    return 0
  },
  fd_write(fd, p, count, result) {
    const d = this.fds.get(fd)
    if (!d?.write) return BADF
    const vectors = this.vectors(p, count)
    const n = vectors.reduce((n, src) => n + src.length, 0)
    if (n) {
      const file = d.type === TTY ? this.streams[fd] : this.files.get(d.name)
      let pos = d.type === TTY || d.append ? file.length : d.pos
      if (pos + n > file.length) this.resize(file, pos + n)
      for (const src of vectors) pos += file.write(src, pos)
      if (d.type === FILE) d.pos = pos
    }
    this.mem.writeUInt32LE(n, result)
    return 0
  },
  proc_exit(status) { this.status = status; throw EXIT }
}
const EXIT = Symbol('WASI exit')

// A comparison may already have decoded these fields into read-only buffers.
const restoreBytes = value => value instanceof SharedArrayBuffer ? Buffer.from(value) : decode(value)

// Asyncify's unwind and rewind execute only generated bookkeeping between
// _start and the pending import. Borrow the first bytes of linear memory for
// that interval. Save the original bytes BEFORE unwind, restore them BEFORE
// satisfying the read. memory.size and the allocator's break never change.
const HEADER = 8
const BASE = HEADER + 8

function runGuest(program, {spec, entries, state, saved}, choice, {relay = false, framed = false} = {}) {
  const {compiled, keys} = program
  if (relay) check(saved && choice !== undefined && spec.input === 'lines',
    'Relay needs a checkpoint captured with input "lines". Use resume for a one-shot case')
  check(choice === undefined || choice === '--stdin' || own(spec.choices, choice),
    `Select a choice from ${Object.keys(spec.choices).join(', ')}`)
  const world = new World(spec, entries, state)
  world.capturing = choice === undefined || relay
  const e = world.e = new WebAssembly.Instance(compiled, world.imports).exports
  const before = world.streams[1].length
  let snapshot, reached, resumed
  if (choice === '--stdin') {
    world.choice = pipedInput('Pipe exact decision bytes into --stdin')
    check(world.choice.length <= MiB, 'Decision exceeds 1 MiB')
  } else if (choice !== undefined) world.choice = Buffer.from(spec.choices[choice])
  if (world.choice && spec.input === 'lines') lines(world.choice, relay)
  world.pause = readArgs => {
    reached = performance.now()
    const mem = world.mem
    check(!snapshot && mem.length <= MAX_PAGES * PAGE, 'Invalid capture memory size')
    snapshot = {
      memory: Buffer.from(mem), readArgs,
      globals: keys.map(({name}) => String(e[name].value))
    }
    mem.writeUInt32LE(BASE, HEADER)
    mem.writeUInt32LE(mem.length, HEADER + 4)
    world.unwinding = true
    e.asyncify_start_unwind(HEADER)
  }

  if (saved) {
    // Only a pre-input start can consume a new prefix during capture.
    check(Number.isSafeInteger(state.offset) && state.offset >= 0 && (choice === undefined
      ? state.offset === 0 && world.prefix.length : !world.prefix.length), 'Invalid resume input')
    const memory = restoreBytes(saved.memory)
    check(memory.length % PAGE === 0 && memory.length <= MAX_PAGES * PAGE, 'Invalid saved memory')
    e.memory.grow((memory.length - world.mem.length) / PAGE)
    check(keys.length === saved.globals.length, 'Missing global state')
    const restoreGlobals = () => keys.forEach(({name, wide}, i) => {
      e[name].value = wide ? BigInt(saved.globals[i]) : Number(saved.globals[i])
    })
    restoreGlobals()
    const stack = restoreBytes(saved.stack)
    const mem = world.mem
    check(stack.length && stack.length + BASE <= mem.length, 'Invalid stack size')
    memory.copy(mem)
    stack.copy(mem, BASE)
    mem.writeUInt32LE(BASE + stack.length, HEADER)
    mem.writeUInt32LE(mem.length, HEADER + 4)
    world.rewinding = true
    world.finishRewind = args => {
      check(e.asyncify_get_state() === 2 && world.mem.readUInt32LE(HEADER) === BASE &&
        args.every((x, i) => x === saved.readArgs[i]), 'Rewind missed the saved stdin read')
      e.asyncify_stop_rewind()
      // Asyncify leaves its temporary stack address in a mutable global.
      // Restore the exact pre-read image, including that scratch state.
      restoreGlobals()
      memory.copy(world.mem, 0, 0, BASE + stack.length)
      world.rewinding = false
      resumed = performance.now()
    }
    e.asyncify_start_rewind(HEADER)
  }

  const started = performance.now()
  try { e._start() }
  catch (error) {
    if (error !== EXIT) {
      if (world.unwinding) throw new Error(`Could not unwind within guest memory (${error.message})`)
      throw error
    }
  }
  const ended = performance.now()
  check(!world.rewinding, 'Guest never returned to the pending read')
  if (world.status) throw new Error(`Guest exited ${world.status}. ${preview(world.streams[2]).slice(-500)}`)
  if (world.capturing) {
    if (relay) check(snapshot, 'The program finished without another question. Use resume for the last answer')
    check(snapshot && e.asyncify_get_state() === 1, 'Command ended without a pending stdin read. No capture made')
    e.asyncify_stop_unwind()
    const end = world.mem.readUInt32LE(HEADER)
    check(end > BASE && end <= world.mem.length, 'Invalid or overflowing Asyncify stack')
    const stack = world.mem.subarray(BASE, end)
    // Drop the consumed host-side input. The guest may of course have
    // retained copies of it in linear memory or in output files.
    const captured = {spec: {...spec, prefix: ''}, ...world.save(framed), saved: {
      ...snapshot, memory: encode(snapshot.memory), stack: encode(stack)
    }}
    return {captured, warmupMs: reached - (resumed ?? started), rewindMs: resumed && resumed - started,
      captureMs: elapsed(reached), calls: world.calls}
  }
  if (spec.input === 'lines') check(world.offset === world.inputBase + world.choice.length,
    'The program finished with unused input. Supply only the remaining answers')
  return {world, before, ended, guestMs: ended - (resumed ?? started), rewindMs: resumed && resumed - started}
}

function complete({world, before, ended, guestMs, rewindMs}) {
  for (const [name, file] of world.files) world.files.set(name, file.bytes())
  world.streams = world.streams.map(file => file && file.bytes())
  return {world, continued: world.streams[1].subarray(before), historyMs: elapsed(ended), guestMs, rewindMs}
}

// Keep the synchronous API for callers and the capture and relay paths.
export function execute(program, record, choice, options = {}) {
  const branch = runGuest(program, record, choice, options)
  return branch.captured ? branch : complete(branch)
}

async function resume(program, record, choice) {
  const branch = runGuest(program, record, choice)
  const {files, streams} = branch.world
  // Only now is it known which blocks survived edits, truncation and unlink.
  await expand([...files.values(), ...streams.slice(1)])
  return complete(branch)
}

async function expand(files) {
  const pending = []
  for (const file of files) {
    file.frames.forEach((entry, i) => {
      if (entry?.[0] && !file.loaded[i]) pending.push([file, i])
    })
  }
  async function drain() {
    while (pending.length) {
      const [file, i] = pending.pop()
      await file.load(i, true)
    }
  }
  // Small batches and single-CPU processes finish faster inline. The
  // worker pool size alone does not tell us how many CPUs can run it.
  const width = 4
  if (pending.length >= 2 * width && availableParallelism() > 1) {
    await Promise.all(Array.from({length: width}, drain))
  }
}

const MAGIC = Buffer.from('FORKFILE')

// Wire order is files in directory order, then stdout and stderr. Keep
// the public unpack/execute representation (base64) independent of layout.
function mapHistory(record, convert) {
  const entries = record.entries.map(([name, data]) => [name, convert(data)])
  const state = {...record.state, out: convert(record.state.out), err: convert(record.state.err)}
  return {...record, entries, state}
}

export function pack(program, captured) {
  const parts = []
  const record = mapHistory(captured, data => {
    if (typeof data === 'string' && Buffer.byteLength(data, 'base64') < BLOCK) return data
    return (data instanceof VirtualFile ? data : new VirtualFile(data)).store(parts)
  })
  const meta = gzipSync(JSON.stringify({code: encode(program.bytes), ...record}), {level: 6})
  const version = parts.length ? 2 : 1
  const sizes = Buffer.alloc(parts.length ? 4 : 0)
  if (parts.length) sizes.writeUInt32LE(meta.length)
  const length = parts.reduce((n, bytes) => n + bytes.length, sizes.length + meta.length)
  check(length <= 180 * MiB, 'Compressed package too large')
  const bytes = Buffer.concat([MAGIC, Buffer.of(version), Buffer.alloc(32), sizes, meta, ...parts])
  digest(bytes.subarray(41)).copy(bytes, 9)
  return bytes
}

function readRecord(bytes) {
  const version = bytes[8]
  check(bytes.subarray(0, 8).equals(MAGIC) && (version === 1 || version === 2), 'Expected a Forkfile v1 or v2 package')
  const data = bytes.subarray(41)
  check(digest(data).equals(bytes.subarray(9, 41)), 'Damaged package. Check the original file and transfer it again')
  check(version === 1 || data.length >= 4, 'Missing checkpoint metadata')
  let pos = version === 1 ? data.length : 4 + data.readUInt32LE()
  check(pos <= data.length, 'Missing checkpoint metadata')
  const record = JSON.parse(gunzipSync(data.subarray(version === 1 ? 0 : 4, pos), {maxOutputLength: 235 * MiB}))
  validateCase(record.spec)
  check(record.saved && record.state && Array.isArray(record.entries) && record.entries.length <= 256, 'Incomplete checkpoint')
  let left = MAX_FILES
  const result = mapHistory(record, item => {
    if (typeof item === 'string') {
      left -= Buffer.byteLength(item, 'base64')
      check(left >= 0, 'Virtual files and streams exceed 16 MiB')
      return item
    }
    const {length, blocks} = item
    check(version === 2 && Number.isInteger(length) && length >= BLOCK && length <= left &&
      Array.isArray(blocks) && blocks.length === Math.ceil(length / BLOCK), 'Invalid history block list')
    left -= length
    const frames = blocks.map(([mode, size], i) => {
      const n = Math.min(BLOCK, length - i * BLOCK)
      check([0,1,2].includes(mode) && Number.isInteger(size) && size > 0 &&
        (mode === 0 ? size === n : size < n) && pos + size <= data.length, 'Invalid history block')
      const block = data.subarray(pos, pos + size)
      pos += size
      return [mode, block]
    })
    return {length, frames}
  })
  check(pos === data.length, 'Unexpected trailing history data')
  return result
}

export function unpack(bytes) {
  return mapHistory(readRecord(bytes), data =>
    typeof data === 'string' ? data : encode(new VirtualFile(data).bytes()))
}

function preview(output) {
  const file = output instanceof VirtualFile ? output : new VirtualFile(output)
  return file.range(Math.max(0, file.length - 4800), file.length).toString().slice(-1200).trimEnd()
}

function inspect(record, codeBytes = Buffer.byteLength(record.code, 'base64')) {
  const {spec, saved, entries, state} = record
  const length = data => typeof data === 'string' ? Buffer.byteLength(data, 'base64') : data.length
  console.log(visible([
    spec.title, spec.moment, '',
    preview(state.out),
    '', 'Choices', ...Object.entries(spec.choices).map(([name, s]) => `  ${name}  →  ${JSON.stringify(s)}`),
    '', 'Saved at an unfinished stdin read',
    ...(spec.input === 'lines' ? [`Decision ${state.lines+1}  ·  relay one line to save the next question, resume to finish`] : []),
    `  ${codeBytes} B WASI code, ${length(saved.memory)} B memory, ${length(saved.stack)} B call stack, ${saved.globals.length} mutable globals`,
    `  ${state.offset} B consumed on stdin, clock tick ${state.ticks}, deterministic random state`,
    ...entries.map(([name, data]) => {
      const cursors = state.fds.filter(([,d]) => d.name === name).map(([fd,d]) => `fd ${fd} at ${d.pos}`)
      return `  ${filename(name)}  ${length(data)} B  ${cursors.join(', ')}`.trimEnd()
    }),
    '', 'Offline requirements  ·  Node.js 22+ and forkfile.mjs',
    'Resume runs embedded WebAssembly. Only run trusted files.',
    spec.notices || ''
  ].join('\n')))
}

const exclusive = {flag: 'wx', mode: 0o600}
const writeFile = promisify(fs.writeFile)

function writeNew(path, data) {
  fs.writeFileSync(path, data, exclusive)
}
async function result(dir, {world, continued, guestMs, rewindMs, historyMs}, meta, print = true) {
  fs.mkdirSync(dir, {mode: 0o700})
  fs.mkdirSync(join(dir, 'files'), {mode: 0o700})
  const hashes = new Map()
  for (const [name, data] of world.files) {
    const path = join(dir, 'files', filename(name))
    // Hash the same immutable bytes while the large write is in flight.
    if (data.length >= 4*BLOCK) {
      const writing = writeFile(path, data, exclusive)
      hashes.set(name, hash(data))
      await writing
    } else {
      writeNew(path, data)
      hashes.set(name, hash(data))
    }
  }
  writeNew(join(dir, 'stdout'), world.streams[1])
  writeNew(join(dir, 'stderr'), world.streams[2])
  const report = {...meta, guestMs, rewindMs, historyMs, hostCalls: world.calls,
    stdoutBefore: world.streams[1].length - continued.length,
    stdoutAfter: continued.length, rng: world.rng, ticks: world.ticks,
    files: Object.fromEntries(hashes)}
  writeNew(join(dir, 'report.json'), JSON.stringify(report, null, 2) + '\n')
  if (print) console.log(visible(`${world.spec.title}  ·  ${meta.choice}\n${continued.toString().trimEnd()}\n\nSaved in ${dir}`))
  return hashes
}

// One answer per line, or one complete stdin stream per explicit file.
// Read and validate the whole list before starting the first simulation.
function inputs(args, spec) {
  let jobs = 1
  if (args[0] === '--jobs') {
    check(/^[1-4]$/.test(args[1]), 'Use --jobs 1, 2, 3 or 4 before --stdin or --inputs')
    jobs = Number(args[1])
    args = args.slice(2)
  }
  const choices = []
  let left = MAX_FILES
  function add(bytes) {
    const n = choices.length + 1
    check(n <= 256 && bytes.length <= left, 'Compare accepts up to 256 inputs totaling 16 MiB')
    check(bytes.length <= MiB, `Input ${n} exceeds 1 MiB`)
    if (spec.input === 'lines' || args[0] === '--stdin') {
      try { lines(bytes) } catch (error) { throw new Error(`Input ${n}. ${error.message}`) }
    }
    choices.push(bytes)
    left -= bytes.length
  }
  if (args[0] === '--stdin' && args.length === 1) {
    const bytes = pipedInput('Pipe one complete line per branch into --stdin')
    for (let i = 0; i < bytes.length;) {
      const end = bytes.indexOf(10, i)
      check(end >= 0, `Input ${choices.length+1} needs a final newline`)
      add(bytes.subarray(i, end+1))
      i = end+1
    }
    check(choices.length, 'Pipe at least one complete line per branch into --stdin')
  } else {
    check(args[0] === '--inputs' && args.length > 1, usage)
    for (const path of args.slice(1)) add(read(path, MiB))
  }
  jobs = Math.min(jobs, choices.length, availableParallelism())
  if (jobs > 1 && process.permission) {
    check(process.permission.has('worker'), 'Node disallows workers. Omit --jobs or use --jobs 1')
  }
  return {choices, jobs}
}

// The host can share an immutable starting image. No shared buffer is
// installed as writable guest memory, a branch file or an output stream.
async function startingImage(record) {
  const files = []
  const share = encoded => {
    const bytes = decode(encoded)
    const shared = new SharedArrayBuffer(bytes.length)
    new Uint8Array(shared).set(bytes)
    return shared
  }
  const image = mapHistory(record, data => {
    if (typeof data === 'string') return share(data)
    const bytes = Buffer.from(new SharedArrayBuffer(data.length))
    files.push(new VirtualFile(data, bytes))
    return {length: data.length, frames: data.frames.map((_, i) =>
      [0, bytes.subarray(i*BLOCK, (i+1)*BLOCK)])}
  })
  await expand(files)
  for (const file of files) file.bytes() // raw blocks
  image.saved = {...record.saved, memory: share(record.saved.memory), stack: share(record.saved.stack)}
  delete image.code // workers receive the compiled module
  return image
}

async function trial({dir, program, record, source, custom}, choice, first = false) {
  const started = performance.now()
  const branch = await resume(program, record, choice)
  if (first) fs.mkdirSync(dir, {mode: 0o700})
  const input = custom ? {choice: '--stdin', inputIndex: Number(choice)} : {choice}
  const report = {mode: 'resume', ...input, source, elapsedMs: elapsed(started)}
  const hashes = await result(join(dir, choice), branch, report, false)
  const summary = custom ? preview(branch.continued) : branch.continued.toString().trimEnd()
  const tail = summary.split('\n').slice(-2).join('\n    ')
  return {choice, hashes, tail}
}

async function runInputs(work) {
  const results = []
  for (const choice of Object.keys(work.record.spec.choices)) {
    try { results.push(await trial(work, choice)) }
    catch (error) { results.push({choice, error: error.message}) }
  }
  return results
}

function inWorker(work) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL(import.meta.url), {workerData: {batch: work}})
    let results
    worker.once('message', data => { results = data })
    worker.once('error', reject)
    worker.once('exit', code => {
      if (code || !results) reject(new Error(`Comparison worker stopped (exit ${code})`))
      else resolve(results)
    })
  })
}

async function compare(dir, {compiled, keys}, record, source, batch) {
  if (batch && batch.choices.length > 1) record = await startingImage(record)
  const work = {dir, program: {compiled, keys}, record, source}
  const names = Object.keys(record.spec.choices)
  if (!batch) {
    for (const name of names) filename(name)
    check(new Set(names.map(s => s.toLowerCase())).size === names.length, 'Choice names collide on some filesystems')
  }
  console.log(visible(record.spec.title + '\n' + record.spec.moment + '\n'))
  console.log(visible(preview(record.state.out)))
  const digests = []
  function show({choice, tail, hashes}) {
    digests.push(hashes)
    console.log(visible('\n' + choice + '  →  ' + tail))
  }
  if (!batch) {
    for (const choice of names) show(await trial(work, choice, !digests.length))
  } else {
    const {choices, jobs} = batch
    fs.mkdirSync(dir, {mode: 0o700})
    const groups = Array.from({length: jobs}, () => ({}))
    choices.forEach((bytes, i) => { groups[i % jobs][i+1] = bytes })
    const tasks = groups.map(choices => ({
      ...work, custom: true, record: {...record, spec: {...record.spec, choices}}
    }))
    const runs = tasks.slice(1).map(inWorker)
    const finished = await Promise.allSettled([runInputs(tasks[0]), ...runs])
    for (const [i, end] of finished.entries()) {
      if (end.status === 'rejected') {
        throw new Error(`Cannot confirm inputs ${Object.keys(groups[i]).join(', ')}. ${end.reason.message}. Check ${dir}`)
      }
    }
    const results = finished.flatMap(end => end.value)
    for (const item of results.sort((a,b) => a.choice - b.choice)) {
      if (own(item, 'error')) console.error(visible(`Input ${item.choice} failed. ${item.error}`))
      else show(item)
    }
    check(digests.length === choices.length,
      `${digests.length} of ${choices.length} inputs completed. Check partial outputs in ${dir}`)
  }
  const files = new Set(digests.flatMap(d => [...d.keys()]))
  const changed = [...files].filter(key => new Set(digests.map(d => d.get(key))).size > 1)
  console.log(visible('\nFiles that differ  ·  ' + (changed.join(', ') || 'none') + '\nSaved in ' + dir))
}

const usage = `Forkfile  ·  share a decision inside a running simulation

  node forkfile.mjs inspect FILE.fork
  node forkfile.mjs relay FILE.fork CHOICE -o NEXT.fork
  node forkfile.mjs resume FILE.fork CHOICE -o NEW_DIRECTORY
  node forkfile.mjs compare FILE.fork -o NEW_DIRECTORY
  node forkfile.mjs compare FILE.fork [--jobs N] --stdin -o NEW_DIRECTORY
  node forkfile.mjs compare FILE.fork [--jobs N] --inputs FILE... -o NEW_DIRECTORY

For senders
  node forkfile.mjs capture COMMAND.wasm CASE.json [--reuse BUILD | --warm START] -o FILE.fork
  node forkfile.mjs run COMMAND.wasm CASE.json CHOICE -o NEW_DIRECTORY

Use --stdin in place of CHOICE to pipe a new decision.
For compare, pipe one line per branch or give one whole input file per branch.
Outputs are numbered from 1. Use 1 to 4 jobs (default 1, limited by available CPUs).
Relay takes one complete line in a case with input "lines". Resume runs to the end.
Inspect only reads data. Other commands execute trusted WebAssembly.
Capture needs Binaryen wasm-opt on the first build. All commands work offline.
--reuse saves only the build. Each capture starts a new simulation.
--warm saves the run before the first answer. Each capture applies the current prefix.
Use a private path. The first capture creates it and later captures verify it.`

async function main([cmd, ...args]) {
  if (!cmd || ['-h','--help','help'].includes(cmd)) return console.log(usage)
  const path = args[0]
  if (cmd === 'inspect' && args.length === 1) return inspect(readRecord(read(path, 181 * MiB)))
  let build, flag
  if (cmd === 'capture' && args.length === 6) {
    const index = args[2] === '-o' ? 4 : 2
    flag = args[index]
    build = args.splice(index, 2)[1]
    check(['--reuse', '--warm'].includes(flag) && build, usage)
  }
  const options = cmd === 'compare' && args.length > 3 ? args.splice(1, args.length-3) : null
  const expected = {resume: 4, relay: 4, compare: 3, capture: 4, run: 5}
  check(own(expected, cmd) && args.length === expected[cmd] && args.at(-2) === '-o', usage)
  const dest = args.at(-1)
  const parent = dirname(dest)
  for (const dir of build ? [parent, dirname(build)] : [parent]) {
    check(fs.statSync(dir, {throwIfNoEntry: false})?.isDirectory(),
      `Output parent must be an existing directory. Create ${dir} first or choose another path`)
  }
  check(!fs.existsSync(dest), `Already exists. Choose a new output path instead of ${dest}`)
  const start = performance.now()
  if (cmd === 'resume' || cmd === 'relay' || cmd === 'compare') {
    const bytes = read(path, 181 * MiB)
    const record = readRecord(bytes)
    const program = profile(decode(record.code))
    if (cmd === 'compare') return compare(dest, program, record, hash(bytes), options && inputs(options, record.spec))
    if (cmd === 'relay') {
      const {captured, rewindMs, warmupMs, captureMs, calls} = execute(program, record, args[1], {relay: true, framed: true})
      const t = performance.now()
      const next = pack(program, captured)
      writeNew(dest, next)
      const stored = elapsed(t)
      inspect(captured, program.bytes.length)
      console.log(visible(`Saved ${dest}  ·  ${next.length} B\nRewind ${rewindMs.toFixed(3)} ms   Advance ${warmupMs.toFixed(3)} ms   Capture ${captureMs} ms   Compress and write ${stored} ms   Host calls ${calls}`))
      return
    }
    const finishing = resume(program, record, args[1])
    const source = hash(bytes)
    return result(dest, await finishing, {mode: cmd, choice: args[1], source, elapsedMs: elapsed(start)})
  }
  const raw = read(path, MAX_CODE)
  const config = loadCase(args[1])
  if (cmd === 'run') {
    const branch = execute(profile(raw), config, args[2])
    return result(dest, branch, {mode: cmd, choice: args[2], source: hash(raw), elapsedMs: elapsed(start)})
  }
  const {program, origin, firstBytes, publish} = build
    ? reusable(raw, build, dest, flag === '--warm' && config)
    : {program: prepare(raw)}
  const prepared = elapsed(start)
  const input = origin ? {...origin, spec: config.spec} : config
  const {captured, warmupMs, captureMs} = origin && !config.spec.prefix
    ? {captured: input, warmupMs: 0, captureMs: 0}
    : execute(program, input, undefined, {framed: true})
  const t = performance.now()
  const bytes = firstBytes && !config.spec.prefix ? firstBytes : pack(program, captured)
  if (publish) publish()
  writeNew(dest, bytes)
  const stored = elapsed(t)
  if (build) console.log(visible(`${publish ? 'Prepared' : 'Reused'} ${build}  ·  ${origin ? 'before the first answer' : 'fresh simulation'}`))
  inspect(captured, program.bytes.length)
  console.log(visible(`Saved ${dest}  ·  ${bytes.length} B\n${origin ? 'Prepare start' : 'Prepare'} ${prepared} ms   ${origin ? 'Advance' : 'Warmup'} ${warmupMs.toFixed(3)} ms   Capture ${captureMs} ms   Compress and write ${stored} ms`))
}

// The entry path can be a symlink (including /tmp on macOS).
if (import.meta.main ?? (process.argv[1] && fs.existsSync(process.argv[1]) &&
    pathToFileURL(fs.realpathSync(process.argv[1])).href === import.meta.url)) {
  const run = parentPort && workerData?.batch
    ? runInputs(workerData.batch).then(results => parentPort.postMessage(results))
    : main(process.argv.slice(2))
  run.catch(error => {
    console.error(visible(`Forkfile · ${error.message}`))
    process.exitCode = 1
  })
}
