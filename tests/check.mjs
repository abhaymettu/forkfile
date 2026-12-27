import assert from 'node:assert/strict'
import { brotliCompressSync, gzipSync, gunzipSync } from 'node:zlib'
import { createHash, randomBytes } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import * as fs from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pack, unpack } from '../forkfile.mjs'

const root = resolve(import.meta.dirname, '..')
const temp = fs.mkdtempSync(join(tmpdir(), 'forkfile-'))
const path = name => join(temp, name)
const read = name => fs.readFileSync(path(name))
const write = (name, contents) => fs.writeFileSync(path(name), contents)
const cli = join(root, 'forkfile.mjs')
const json = name => JSON.parse(read(name))

function command(exe, args, expected = 0, input, env) {
  const p = spawnSync(exe, args, {cwd: temp, encoding: 'utf8', timeout: 60000, input, env})
  if (p.error) throw p.error
  assert.equal(p.status, expected, `${exe} ${args.join(' ')}\n${p.stderr}\n${p.stdout}`)
  return p
}
const run = (...args) => command(process.execPath, [cli, ...args]).stdout
const fails = (...args) => command(process.execPath, [cli, ...args], 1).stderr
function compare(a, b) {
  for (const name of ['stdout', 'stderr', 'files']) {
    if (name === 'files') {
      const names = fs.readdirSync(path(a+'/files'))
      assert.deepEqual(names, fs.readdirSync(path(b+'/files')))
      for (const f of names) assert.deepEqual(read(a+'/files/'+f), read(b+'/files/'+f), f)
    } else assert.deepEqual(read(a+'/'+name), read(b+'/'+name), name)
  }
}

// Only the program interprets the text. A new input must affect actual
// trajectory bytes in the open file, even when the saved path is read-only.
function physical(model, decision, summary, trace, presets, other, bad) {
  const file = model + '.fork'
  const original = read(file)
  fs.chmodSync(path(file), 0o444)
  const saved = unpack(original)
  const history = Buffer.from(saved.entries.find(([key]) => key === trace)[1], 'base64')
  const input = (value, dest, status = 0) => command(process.execPath,
    [cli, 'resume', file, '--stdin', '-o', dest], status, value)
  const name = model+'-custom'
  const reply = input(decision+'\n', name)
  assert.match(reply.stdout, summary)
  const trajectory = read(name+'/files/'+trace)
  assert.deepEqual(trajectory.subarray(0,history.length), history)
  for (const dir of presets) assert.notDeepEqual(trajectory, read(dir+'/files/'+trace))
  input(other, name+'-other')
  assert.notDeepEqual(trajectory, read(name+'-other/files/'+trace))
  input(decision+'\r\n', name+'-again')
  compare(name, name+'-again')
  for (const value of ['', '1.5', '1\n0', '1\0', '0'.repeat(64), decision+'x', ...bad]) {
    assert.match(input(value, 'invalid', 1).stderr, /Guest exited.*Expected/)
    assert.ok(!fs.existsSync(path('invalid')))
  }
  assert.deepEqual(read(file), original)
  console.log(model+' physical input, divergent paths, return and invalid decisions passed')
}

function reuse(spec) {
  const capture = ['capture','state.wasm','case.json']
  const build = 'solver.prep'
  const fresh = [...capture, '--reuse', build, '-o']
  const noTool = {PATH: path('absent')}
  const offline = (args, status = 0, script = cli) =>
    command(process.execPath, [script, ...args], status, undefined, noTool)
  const configure = prefix => write('case.json', JSON.stringify({...spec, prefix}))
  configure('2')
  // Simulate the process disappearing between the private write and link.
  // A retry must ignore even a complete leftover staging file.
  write('interrupt.mjs', `
    import fs from 'node:fs'
    import {syncBuiltinESMExports} from 'node:module'
    fs.linkSync = () => process.exit(86)
    syncBuiltinESMExports()
  `)
  command(process.execPath, ['--import', './interrupt.mjs', cli, ...fresh, 'first.fork'], 86)
  assert.ok(!fs.existsSync(path(build)) && !fs.existsSync(path('first.fork')))
  assert.ok(fs.readdirSync(temp).some(s => s.startsWith('.forkfile-')))
  assert.match(run(...fresh, 'first.fork'), /Prepared solver.prep/)
  assert.deepEqual(read('first.fork'), read('2.fork'))
  const original = read(build)
  const code = Buffer.from(unpack(read('first.fork')).code, 'base64')
  assert.equal(original.length, 104 + code.length)
  assert.deepEqual(original.subarray(104), code)
  fs.chmodSync(path(build), 0o400)
  configure('7')
  assert.match(offline([...fresh, 'second.fork']).stdout, /Reused solver.prep/)
  assert.deepEqual(read('second.fork'), read('7.fork'))
  write('notes', 'new input only\n')
  write('case.json', JSON.stringify({...spec, prefix:'7', seed:42, args:['q2']}))
  offline([...capture, '-o', 'new.fork', '--reuse', build])
  const saved = unpack(read('new.fork'))
  assert.notEqual(saved.state.rng, unpack(read('7.fork')).state.rng)
  assert.equal(saved.state.ticks, 1)
  assert.deepEqual(saved.spec.args, ['q2'])
  run('run', 'state.wasm', 'case.json', 'left', '-o', 'new-full')
  run('resume', 'new.fork', 'left', '-o', 'new-branch')
  compare('new-full', 'new-branch')
  assert.match(read('new-branch/files/notes').toString(), /^new input only\nbuffered 7\n/)
  fs.unlinkSync(path('notes'))
  assert.match(offline([...fresh,'missing.fork'], 1).stderr, /notes/)
  assert.ok(!fs.existsSync(path('missing.fork')))
  write('notes', 'yesterday\n')
  configure('2')
  offline([...fresh, 'again.fork'])
  assert.deepEqual(read('again.fork'), read('first.fork'))

  const reject = (file, reason, script) => {
    const args = [...capture,'--reuse',file,'-o','bad.fork']
    assert.match(offline(args, 1, script).stderr, reason)
    assert.ok(!fs.existsSync(path('bad.fork')))
  }
  reject('./bad.fork', /separate paths/)
  reject('missing-dir/build', /Create missing-dir first/)
  reject('empty.prep', /wasm-opt/)
  assert.ok(!fs.existsSync(path('empty.prep')))
  fs.symlinkSync(build, path('link.prep'))
  reject('link.prep', /regular file/)
  for (const bytes of [original.subarray(0,20), original.subarray(0,-1), read('first.fork')]) {
    write('partial', bytes)
    reject('partial', /Damaged prepared/)
    assert.deepEqual(read('partial'), bytes)
  }
  const corrupt = Buffer.from(original)
  corrupt[corrupt.length-1] ^= 1
  write('partial', corrupt)
  reject('partial', /Damaged prepared/)
  // Same path, size and valid module, with one data byte changed.
  const raw = read('state.wasm')
  const different = Buffer.from(raw)
  const pos = different.indexOf('entered once')
  assert.ok(pos >= 0)
  different[pos] = 69
  assert.ok(WebAssembly.validate(different))
  write('state.wasm', different)
  reject(build, /Different Wasm/)
  write('state.wasm', raw)
  write('changed.mjs', fs.readFileSync(cli, 'utf8').replace("'-O1'", "'-O2'"))
  reject(build, /Preparation settings changed/, path('changed.mjs'))
  assert.deepEqual(read(build), original)
  assert.match(fails(...fresh, 'first.fork'), /Already exists/)
  assert.deepEqual(read('first.fork'), read('2.fork'))
  console.log('Fresh starts, changed executable and options, interrupted and damaged builds passed')
}

function piped(input, ...args) {
  return command(process.execPath, [cli, ...args], 0, input).stdout
}

function relayFixture(build) {
  build(join(root, 'tests/relay.c'), 'relay.wasm')
  const spec = {title:'Nested decisions', moment:'Continue or stop?', input:'lines',
    prefix:'start\n', choices:{again:'again\n', stop:'stop\n'}, files:{ticket:'ticket'}}
  const configure = settings => write('relay.json', JSON.stringify({...spec, ...settings}))
  const capture = ['capture', 'relay.wasm', 'relay.json', '-o', 'nested-0']
  write('ticket', 'one entry')
  for (const invalid of [{input:'other'}, {prefix:'cut off'}, {choices:{a:'1\n2\n', b:'3\n'}}]) {
    configure(invalid)
    assert.match(fails(...capture), /input "lines"|newline/)
    assert.ok(!fs.existsSync(path('nested-0')))
  }
  configure({})
  run(...capture)
  let prefix = ''
  let prior
  for (let i = 0; i <= 4; i++) {
    const fork = 'nested-'+i
    const {state, saved, entries} = unpack(read(fork))
    assert.equal(state.lines, i+1)
    assert.equal(state.offset, Buffer.byteLength(spec.prefix + prefix))
    assert.equal(state.ticks, i+2)
    assert.deepEqual(entries, [['history','']])
    if (prior) {
      assert.ok(saved.stack.length > prior.stack.length)
      assert.equal(Buffer.byteLength(saved.memory,'base64'), Buffer.byteLength(prior.memory,'base64') + 65536)
    }
    prior = saved
    run('resume', fork, 'stop', '-o', 'short-'+i)
    piped(prefix+'stop\n', 'run', 'relay.wasm', 'relay.json', '--stdin', '-o', 'full-'+i)
    compare('short-'+i, 'full-'+i)
    if (i === 4) break
    const line = randomBytes(17+i).toString('hex') + '\n'
    piped(line, 'relay', fork, '--stdin', '-o', 'nested-'+(i+1))
    prefix += line
  }
  assert.match(fails('relay', 'nested-0', 'stop', '-o', 'closed'), /without another question/)
  assert.ok(!fs.existsSync(path('closed')))
  console.log('Prefix, split reads, extra questions, growing memory, nested stack and buffered history passed')
}

function traysControl() {
  // Use one fresh build for both paths, even if this toolchain differs
  // from the one used for the bundled sample.
  const dir = join(root, 'examples/trays')
  const spec = join(dir, 'case.json')
  command(process.env.WASI_CC || 'wasm32-wasi-clang', ['-O2', '-ffp-contract=off', '-Wl,--strip-all',
    '-Wl,--max-memory=134217728', join(dir, 'main.c'), '-o', 'trays.wasm'])
  run('capture', 'trays.wasm', spec, '-o', 'load.fork')
  const a = 'slide=11.25\n'
  const b = 'slide=6.' + String(randomBytes(1)[0]).padStart(3, '0') + '\n'
  piped(a, 'relay', 'load.fork', '--stdin', '-o', 'pass1.fork')
  piped(b, 'relay', 'pass1.fork', '--stdin', '-o', 'pass2.fork')
  for (const n of ['0', '8.5', '14']) {
    const c = 'slide=' + n + '\n'
    piped(c, 'resume', 'pass2.fork', '--stdin', '-o', 'child-'+n)
    piped(a+b+c, 'run', 'trays.wasm', spec, '--stdin', '-o', 'normal-'+n)
    compare('child-'+n, 'normal-'+n)
  }
  console.log('Fresh three-tray build and new recipient decisions matched uninterrupted Wasm')
}

function relayExample() {
  const original = fs.readFileSync(join(root, 'examples/trays.fork'))
  write('trays.fork', original)
  fs.chmodSync(path('trays.fork'), 0o444)
  const first = 'slide=11.25\n', second = 'slide=6.125\n'
  const next = (from, input, dest) => piped(input, 'relay', from, '--stdin', '-o', dest)
  const records = [unpack(original)]
  let from = 'trays.fork'
  for (const [input, dest] of [[first, 'trays-2.fork'], [second, 'trays-3.fork']]) {
    const before = read(from)
    assert.match(next(from, input, dest), /Advance/)
    run('relay', from, 'hold', '-o', dest+'-other')
    assert.notDeepEqual(unpack(read(dest)).entries, unpack(read(dest+'-other')).entries)
    next(from, input, dest+'-again')
    assert.deepEqual(read(dest+'-again'), read(dest))
    assert.deepEqual(read(from), before)
    records.push(unpack(read(dest)))
    from = dest
  }
  let history = Buffer.alloc(0)
  for (const [i, {code, spec, state, entries}] of records.entries()) {
    assert.equal(code, records[0].code)
    assert.equal(spec.prefix, '')
    assert.equal(state.lines, i)
    assert.equal(state.offset, [0,first.length,first.length+second.length][i])
    assert.equal(state.rng, [2721666575,2548481043,1291548673][i]) // 12, 13, 14 draws
    assert.deepEqual(entries.map(([k]) => k), ['positions.csv']) // load.csv already unlinked
    const file = Buffer.from(entries[0][1], 'base64')
    assert.equal(state.fds.find(([,d]) => d.name === 'positions.csv')[1].pos, file.length)
    assert.deepEqual(file.subarray(0, history.length), history)
    assert.ok(file.length > history.length)
    history = file
    assert.match(Buffer.from(state.out, 'base64').toString(), new RegExp('Tray '+(i+1)+' of 3 .*further\\?\\n$'))
  }
  run('compare', from, '-o', 'ends')
  for (const [choice, count] of [['hold',0], ['half',1], ['full',4]]) {
    const name = 'ends/'+choice
    assert.ok(read(name+'/stdout').toString().includes('Trays | 2, 3, '+count+' |'))
    assert.deepEqual(read(name+'/files/positions.csv').subarray(0,history.length), history)
    piped(first+second+records[0].spec.choices[choice], 'resume', 'trays.fork', '--stdin', '-o', 'all-'+choice)
    compare(name, 'all-'+choice)
    assert.equal(json(name+'/report.json').rng, 1553102460)
    assert.ok(json(name+'/report.json').hostCalls < json('all-'+choice+'/report.json').hostCalls)
  }
  next('trays.fork', 'slide=11.25\r\n', 'crlf')
  assert.equal(unpack(read('crlf')).state.offset, first.length+1)
  assert.deepEqual(unpack(read('crlf')).entries, records[1].entries)
  const reject = (reason, input, ...args) => {
    assert.match(command(process.execPath, [cli, ...args, '-o','unused'], 1, input).stderr, reason)
    assert.ok(!fs.existsSync(path('unused')))
  }
  for (const text of ['', '\n', '\r\n', 'slide=4', 'a\0\n', 's\rlide=2\n', first+second])
    reject(/one nonempty answer/, text, 'relay','trays.fork','--stdin')
  for (const text of ['slide=14.001\n', 'slide=1.0000\n', '2\n', 'slide=NaN\n'])
    reject(/Guest exited.*Expected/, text, 'relay','trays-2.fork','--stdin')
  reject(/one-shot/, '', 'relay', 'pump.fork', 'run')
  reject(/Another answer/, '', 'resume', 'trays-2.fork', 'half')
  reject(/Another answer/, '', 'compare', 'trays.fork')
  reject(/unused input/, first+second, 'resume', from, '--stdin')
  reject(/without another question/, '', 'relay', from, 'hold')
  assert.match(fails('relay','trays.fork','hold','-o','trays-2.fork'), /Already exists/)
  assert.deepEqual(unpack(read('trays-2.fork')), records[1])
  assert.deepEqual(read('trays.fork'), original)
  console.log('Successive independent choices, full trajectory, cursor, RNG, repeated files and invalid answers passed')
}

function historyLimit(build) {
  build(join(root, 'tests/history.c'), 'history.wasm')
  write('history.json', JSON.stringify({title:'History', moment:'Append?',
    input:'lines', choices:{exact:'=\n', trim:'T\n', file:'F\n', out:'O\n', err:'E\n'}}))
  run('capture', 'history.wasm', 'history.json', '-o', 'limit.fork')
  const original = read('limit.fork')
  const {state, entries} = unpack(original)
  const log = Buffer.from('abc' + '\0'.repeat(4) + '!Q' + 'abc'.repeat(513))
  assert.equal(Buffer.from(state.out, 'base64').toString(), 'abc'.repeat(513))
  assert.equal(Buffer.from(state.err, 'base64').toString(), 'd'.repeat(513))
  assert.deepEqual(entries, [['history', log.toString('base64')]])
  assert.deepEqual(state.fds.filter(([,d]) => d.name === 'history').map(([,d]) => d.pos), [8,log.length])
  run('relay','limit.fork','exact','-o','filled.fork')
  const filled = read('filled.fork')
  assert.equal(original[8], 1)
  assert.equal(filled[8], 2)
  run('relay','filled.fork','trim','-o','trimmed.fork')
  assert.equal(read('trimmed.fork')[8], 1)
  run('resume','trimmed.fork','exact','-o','regrown')
  piped('=\nT\n=\n','run','history.wasm','history.json','--stdin','-o','regrown-full')
  compare('regrown','regrown-full')
  const small = read('regrown/files/history')
  assert.equal(small.length, 12)
  assert.deepEqual(small.subarray(8), Buffer.from('XY\0='))
  assert.equal(Buffer.byteLength(unpack(filled).entries[0][1], 'base64'), 16*1024*1024 - 4*513)
  for (const extra of ['file','out','err']) {
    assert.match(fails('resume','filled.fork',extra,'-o','over'), /16777216 B in use, 1 B requested, 0 B left/)
    assert.ok(!fs.existsSync(path('over')))
  }
  run('resume','filled.fork','exact','-o','at-limit')
  const bytes = read('at-limit/files/history')
  assert.equal(bytes.length + read('at-limit/stdout').length + read('at-limit/stderr').length, 16*1024*1024)
  log.write('XY', 8)
  assert.deepEqual(bytes.subarray(0,log.length), log)
  assert.ok(bytes.subarray(log.length).every(b => b === 0))
  // Exercise both scheduling choices on any host, even with one libuv worker.
  for (const cpus of [1, 2]) {
    write('cpus.mjs', `
      import assert from 'node:assert/strict'
      import os from 'node:os'
      import zlib from 'node:zlib'
      import {syncBuiltinESMExports} from 'node:module'
      os.availableParallelism = () => ${cpus}
      const decode = zlib.brotliDecompress
      let asyncDecode = false
      zlib.brotliDecompress = (...args) => {
        asyncDecode = true
        return decode(...args)
      }
      syncBuiltinESMExports()
      process.on('exit', () => assert.equal(asyncDecode, ${cpus > 1}))
    `)
    const out = 'cpus-' + cpus
    command(process.execPath, ['--import','./cpus.mjs',cli,'resume','filled.fork','exact','-o',out],
      0, undefined, {PATH: path('absent'), UV_THREADPOOL_SIZE: '1'})
    compare(out, 'at-limit')
  }

  // Give an untouched interior block a valid digest but the wrong expanded
  // length. The completed run must fail before creating any output.
  const end = 45 + filled.readUInt32LE(41)
  const record = JSON.parse(gunzipSync(filled.subarray(45, end)))
  const blocks = record.entries[0][1].blocks
  const start = end + blocks[0][1], after = start + blocks[1][1]
  const short = brotliCompressSync(Buffer.alloc(1234))
  blocks[1] = [1, short.length]
  const meta = gzipSync(JSON.stringify(record))
  const broken = Buffer.concat([filled.subarray(0,45), meta, filled.subarray(end,start), short, filled.subarray(after)])
  broken.writeUInt32LE(meta.length,41)
  createHash('sha256').update(broken.subarray(41)).digest().copy(broken,9)
  write('short.fork', broken)
  assert.throws(() => unpack(broken), /Incorrect history block length/)
  assert.match(fails('resume','short.fork','exact','-o','short'), /Incorrect history block length/)
  assert.ok(!fs.existsSync(path('short')))

  // A failed large write must reach the CLI before it publishes a report.
  write('failed-write.mjs', `
    import fs from 'node:fs'
    import {syncBuiltinESMExports} from 'node:module'
    fs.writeFile = (path, data, options, done) => setImmediate(done, Error('Output full'))
    syncBuiltinESMExports()
  `)
  const error = command(process.execPath,
    ['--import','./failed-write.mjs',cli,'resume','filled.fork','exact','-o','failed'], 1)
  assert.match(error.stderr, /Output full/)
  assert.ok(!fs.existsSync(path('failed/report.json')))
  assert.equal(error.stdout, '')
  assert.deepEqual(original, read('limit.fork'))
  assert.deepEqual(filled, read('filled.fork'))
  console.log('Truncate, zero fill, independent cursors, vectored writes, exact limit and one extra byte passed')
}

function revisions(build) {
  build(join(root, 'tests/revise.c'), 'revise.wasm')
  const input = {title:'Revisions', moment:'Correction?', input:'lines', seed:77, choices:{north:'N\n',south:'S\n'}}
  write('revise.json', JSON.stringify(input))
  run('capture','revise.wasm','revise.json','-o','rev-0')
  const size = 262144
  const original = read('rev-0')
  assert.equal(original[8], 2)
  const first = unpack(original)
  const {code, ...snapshot} = first
  assert.deepEqual(unpack(pack({bytes: Buffer.from(code,'base64')}, snapshot)), first)
  const old = Buffer.from(first.entries[0][1], 'base64')

  // A large, all-inline package from a v1 writer must still advance.
  const inline = gzipSync(JSON.stringify(first))
  const v1 = Buffer.concat([Buffer.from('FORKFILE\x01'), createHash('sha256').update(inline).digest(), inline])
  write('rev-v1', v1)
  run('relay','rev-v1','north','-o','upgraded')
  assert.equal(read('upgraded')[8], 2)

  // Multiple large files, small inline siblings and incomplete words.
  const words = old.subarray(2*size,3*size)
  const entries = [1,2,3].map(i => ['series'+i, Buffer.concat([words,words.subarray(0,4096+i)]).toString('base64')])
  entries.splice(1, 0, ['tiny','YQ=='])
  const mixed = pack({bytes: Buffer.from(code,'base64')}, {...snapshot,entries})
  assert.deepEqual(unpack(mixed).entries, entries)
  // Finish with a single host worker. The guest modifies the journal while
  // the sibling files retain their partial words, lengths and content hashes.
  write('siblings.fork', pack({bytes: Buffer.from(code,'base64')},
    {...snapshot, entries: [...snapshot.entries, ...entries]}))
  command(process.execPath, [cli,'resume','siblings.fork','--stdin','-o','siblings'], 0,
    'N\nS\nN\nN\n', {PATH: path('absent'), UV_THREADPOOL_SIZE: '1'})
  const report = json('siblings/report.json')
  for (const [name, encoded] of entries) {
    const bytes = Buffer.from(encoded, 'base64')
    assert.deepEqual(read('siblings/files/'+name), bytes)
    assert.equal(report.files[name], createHash('sha256').update(bytes).digest('hex'))
  }

  // A damaged frame is covered by the outer digest even if the solver
  // would only append and never read the affected bytes.
  const damaged = Buffer.from(original)
  damaged[damaged.length-1] ^= 1
  write('broken-rev', damaged)
  assert.match(fails('relay','broken-rev','north','-o','no-copy'), /Damaged/)
  assert.ok(!fs.existsSync(path('no-copy')))

  // Also check layout bounds independently of a valid transfer checksum.
  const end = 45 + original.readUInt32LE(41)
  function layout(change) {
    const record = JSON.parse(gunzipSync(original.subarray(45, end)))
    change(record.entries[0][1])
    const meta = gzipSync(JSON.stringify(record))
    const bytes = Buffer.concat([original.subarray(0,45), meta, original.subarray(end)])
    bytes.writeUInt32LE(meta.length,41)
    createHash('sha256').update(bytes.subarray(41)).digest().copy(bytes,9)
    return bytes
  }
  assert.throws(() => unpack(layout(file => file.blocks.pop())), /block list/)
  assert.throws(() => unpack(layout(file => file.blocks[0][0] = 3)), /history block/)
  assert.throws(() => unpack(layout(file => file.blocks[0][1] = 0)), /history block/)
  assert.throws(() => unpack(layout(file => file.length = 17*1024*1024)), /block list/)

  let prefix = ''
  for (const [i, choice] of ['north','south','north'].entries()) {
    const next = 'rev-'+(i+1)
    run('relay','rev-'+i,choice,'-o',next)
    prefix += input.choices[choice]
    const {state, entries} = unpack(read(next))
    const data = Buffer.from(entries[0][1], 'base64')
    const cut = (17-i)*size + (i === 1 ? 0 : 31+i)
    const end = (20+i)*size+i
    assert.equal(data.length, end+13)
    assert.deepEqual(data.subarray(5*size,14*size), old.subarray(5*size,14*size))
    assert.ok(data.subarray(cut,end).every(x => !x))
    assert.deepEqual(data.subarray(end, end+11), data.subarray((i+1)*size-3,(i+1)*size+8))
    assert.equal(data.subarray(end+11).toString(), input.choices[choice])
    assert.deepEqual(state.fds.filter(([,d]) => d.name === 'journal').map(([,d]) => d.pos),
      [end+11, cut+4096, end+13])
    assert.equal(Buffer.from(state.out,'base64').subarray(size).toString(), '?'+prefix)
    assert.equal(Buffer.from(state.err,'base64').length, size+11*(i+1))
  }
  assert.deepEqual(unpack(read('upgraded')), unpack(read('rev-1')))
  const last = read('rev-3')
  run('compare','rev-3','-o','revisions')
  for (const [name, line] of Object.entries(input.choices)) {
    piped(prefix+line,'run','revise.wasm','revise.json','--stdin','-o',name+'-direct')
    compare('revisions/'+name,name+'-direct')
    assert.equal(json('revisions/'+name+'/report.json').rng, json(name+'-direct/report.json').rng)
  }
  assert.notDeepEqual(read('revisions/north/files/journal'), read('revisions/south/files/journal'))
  for (const name of ['files/journal','stdout','stderr']) {
    assert.deepEqual(read('siblings/'+name), read('revisions/north/'+name))
  }
  assert.equal(report.rng, json('revisions/north/report.json').rng)
  assert.deepEqual(original, read('rev-0'))
  assert.deepEqual(last, read('rev-3'))
  console.log('History framing, cross-block edits, truncate and regrow, append, large streams and branches passed')
}

function stripHistory() {
  const dir = join(root, 'examples/strip')
  const spec = join(dir, 'case.json')
  command(process.env.WASI_CC || 'wasm32-wasi-clang', ['-O2', '-ffp-contract=off', '-Wl,--strip-all',
    '-Wl,--max-memory=134217728', join(dir, 'main.c'), '-o', 'strip.wasm'])
  const capture = ['capture','strip.wasm',spec,'--reuse','strip.prep','-o']
  run(...capture, 'warm.fork')
  const answers = [38,62,53,45,1 + randomBytes(1)[0] % 99,37,51,67].map(n => n+'\n')
  piped(answers.join(''), 'run','strip.wasm',spec,'--stdin','-o','strip-full')
  const data = read('strip-full/files/strip.f32')
  assert.equal(data.length, 16380 * 1024)
  let current = 'warm.fork'
  for (let i = 0; i < answers.length; i++) {
    const snapshot = unpack(read(current))
    const size = (8188 + 1024*i) * 1024
    assert.equal(snapshot.state.lines, i)
    assert.equal(snapshot.state.fds.find(([,d]) => d.name === 'strip.f32')[1].pos, size)
    assert.ok(Buffer.from(snapshot.entries[0][1], 'base64').equals(data.subarray(0,size)))
    if (i === answers.length - 1) break
    const next = 'interval-'+(i+2)+'.fork'
    piped(answers[i], 'relay',current,'--stdin','-o',next)
    current = next
  }
  piped(answers.at(-1), 'resume',current,'--stdin','-o','strip-finish')
  compare('strip-full', 'strip-finish')
  assert.equal(json('strip-finish/report.json').rng, json('strip-full/report.json').rng)
  const extra = {...JSON.parse(fs.readFileSync(spec)), args:['extra'], prefix:answers.slice(0,-1).join('')}
  write('extra.json', JSON.stringify(extra))
  run('capture','strip.wasm','extra.json','--reuse','strip.prep','-o','four-more.fork')
  assert.match(fails('resume','four-more.fork','half','-o','overflow'), /exceed 16 MiB.*4096 B requested/)
  assert.ok(!fs.existsSync(path('overflow')))
  console.log('Eight heater decisions, every history prefix, uninterrupted run and oversized last write passed')
}

function fixture() {
  const cc = process.env.WASI_CC || 'wasm32-wasi-clang'
  const build = (src, dest) => command(cc, ['-O2', '-Wl,--strip-all', '-Wl,--max-memory=134217728', src, '-o', dest])
  historyLimit(build)
  revisions(build)
  relayFixture(build)
  build(join(root, 'tests/state.c'), 'state.wasm')
  write('stock', 'abcdef')
  write('once', '!')
  write('notes', 'yesterday\n')
  const spec = {title: 'A shop', moment: 'Stock update', choices: {left: 'A', right: 'B'},
    files: {stock:'stock', notes:'notes', once:'once'}, args: ['q'], seed: 5678}
  for (const x of [2,7]) {
    write('case.json', JSON.stringify({...spec, prefix: String(x)}))
    const fork = x+'.fork'
    run('capture', 'state.wasm', 'case.json', '-o', fork)
    const initial = read(fork)
    const record = unpack(initial)
    assert.equal(record.spec.prefix, '')
    assert.ok(!record.entries.some(([name]) => name === 'once'))
    assert.ok(Buffer.byteLength(record.saved.memory, 'base64') >= 400000)
    assert.ok(record.saved.stack.length > 0)
    const a = x*3+2, b = a*3+1, c = b*3
    const token = randomBytes(8).toString('hex')
    const pipe = args => command(process.execPath, [cli, ...args], 0, 'C'+token)
    pipe(['resume', fork, '--stdin', '-o', x+'new'])
    pipe(['run', 'state.wasm', 'case.json', '--stdin', '-o', x+'direct'])
    compare(x+'new', x+'direct')
    const transformed = Array.from(token, (ch, i) => c * ch.charCodeAt(0) + i)
    assert.equal(read(x+'new/stdout').toString().split('\n')[2], transformed.join(' ')+' ')
    console.log('Off-menu decision chosen after capture matched the uninterrupted run')
    assert.ok(record.state.rng !== spec.seed && record.state.ticks === 1)
    assert.equal(record.state.offset, 1)
    assert.deepEqual(record.state.fds.map(([,d]) => d).filter(d => d.name === 'stock').map(d => d.pos), [1,3])
    for (const [name, letter] of Object.entries(spec.choices)) {
      const dest = x + name
      run('run', 'state.wasm', 'case.json', name, '-o', dest+'-ordinary')
      run('resume', fork, name, '-o', dest)
      compare(dest, dest+'-ordinary')
      const expected = a * (1 + b * (1 + c + letter.charCodeAt(0)))
      assert.equal(read(dest+'/stdout').toString(), `entered once ${x}\nready\nscore ${expected}\n`)
      assert.equal(read(dest+'/stderr').toString(), `last ${x}\n`)
      assert.equal(read(dest+'/files/stock').toString(), expected % 2 ? 'aYcdef' : 'aNcdef')
      assert.ok(read(dest+'/files/notes').toString().startsWith(`yesterday\nbuffered ${x}\n${expected} `))
      const report = json(dest+'/report.json')
      const direct = json(dest+'-ordinary/report.json')
      assert.equal(report.ticks, 2)
      assert.equal(report.rng, direct.rng)
      assert.ok(report.hostCalls < direct.hostCalls)
      console.log(`prefix ${x}, choice ${letter}, nested score ${expected}`)
    }
    assert.deepEqual(read(fork), initial)
  }
  reuse(spec)
  write('case.json', JSON.stringify({...spec, files: {x:'../stock'}}))
  assert.match(fails('capture','state.wasm','case.json','-o','bad.fork'), /portable filename/)
  write('case.json', JSON.stringify(spec))
  write('unsupported.c', '__attribute__((import_module("env"),import_name("io"))) int io(void); int main(void){return io();}')
  build('unsupported.c', 'bad.wasm')
  assert.match(fails('capture','bad.wasm','case.json','-o','bad.fork'), /Unsupported import env.io/)
  write('no-pause.c', '#include <stdio.h>\nint main(int argc, char **argv){return argc > 10 ? getchar() : 0;}')
  build('no-pause.c', 'end.wasm')
  assert.match(fails('capture','end.wasm','case.json','--reuse','end.prep','-o','bad.fork'), /without a pending/)
  assert.ok(!fs.existsSync(path('end.prep')))
  assert.ok(!fs.existsSync(path('bad.fork')))
  console.log('Nested locals, virtual host and rejected states passed')
}

try {
  if (process.argv.includes('--build')) {
    fixture()
    if (!process.argv.includes('--fixture-only')) stripHistory()
  }
  if (!process.argv.includes('--fixture-only')) {
    write('pump.fork', fs.readFileSync(join(root, 'examples/pump.fork')))
    if (process.argv.includes('--build')) traysControl()
    relayExample()
    const original = read('pump.fork')
    fs.chmodSync(path('pump.fork'), 0o444)
    const info = run('inspect', 'pump.fork')
    assert.match(info, /4059 hydraulic solves/)
    fs.symlinkSync(cli, path('reader.mjs'))
    const linked = (...args) => command(process.execPath, [path('reader.mjs'), ...args]).stdout
    assert.equal(linked('inspect', 'pump.fork'), info)
    write('import.mjs', "import { unpack } from './reader.mjs'\nconsole.log(typeof unpack)\n")
    const imported = command(process.execPath, ['import.mjs', 'inspect', 'pump.fork'])
    assert.equal(imported.stdout, 'function\n')
    assert.equal(imported.stderr, '')
    console.log('Direct CLI, symlink and side-effect-free module import passed')
    assert.deepEqual(fs.readdirSync(temp).filter(x => x.startsWith('pump')), ['pump.fork'])
    for (const [choice, level] of [['run','127.99'],['stop','105.84'],['auto','111.91']]) {
      const out = run('resume', 'pump.fork', choice, '-o', choice)
      assert.ok(!out.includes('READY') && out.includes('tank 2 ' + level + ' ft'))
      assert.equal(json(choice+'/report.json').stdoutBefore, 138)
    }
    const plans = run('compare', 'pump.fork', '-o', 'plans')
    assert.match(plans, /Files that differ  ·  tank.csv/)
    for (const name of ['stop','auto','run']) compare('plans/'+name, name)
    write('hopper.fork', fs.readFileSync(join(root, 'examples/hopper.fork')))
    run('compare', 'hopper.fork', '-o', 'tray')
    for (const [name, n] of [['hold',0],['narrow',2],['wide',9]]) {
      assert.ok(read('tray/'+name+'/stdout').toString().includes('Step 1860   '+n+' delivered'))
    }
    physical('hopper', 'gate=22.5', /4 delivered/, 'positions.csv',
      ['tray/narrow','tray/hold','tray/wide'], 'gate=27.375',
      ['gate=42.001','gate=-1','gate=NaN','gate=','gate=2.1234','gate=1.','gate=13\n\n'])
    physical('pump', 'speed=0.953', /speed 0.953/, 'tank.csv',
      ['run','stop','auto'], 'speed=1.025',
      ['speed=0.899','speed=1.101','speed=01','speed=1e0','speed=1.0001'])
    assert.match(fails('resume','pump.fork','run','-o','missing/branch'), /Create missing first/)
    assert.ok(!fs.existsSync(path('missing')))
    linked('resume', 'pump.fork', 'run', '-o', 'again')
    compare('again', 'run')
    assert.match(fails('resume','pump.fork','stop','-o','again'), /Already exists/)
    assert.match(fails('resume','pump.fork','typo','-o','unused'), /Select a choice/)
    const damaged = Buffer.from(original)
    damaged[damaged.length-10] ^= 1
    write('damaged.fork', damaged)
    assert.match(fails('resume','damaged.fork','run','-o','unused'), /Damaged/)
    assert.ok(!fs.existsSync(path('unused')))
    assert.deepEqual(read('pump.fork'), original)
    console.log('Offline example, independent branches, repeatability and failure paths passed')
  }
} finally {
  fs.rmSync(temp, {recursive: true, force: true})
}
