import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import * as fs from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { unpack } from '../forkfile.mjs'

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

function fixture() {
  const cc = process.env.WASI_CC || 'wasm32-wasi-clang'
  const build = (src, dest) => command(cc, ['-O2', '-Wl,--strip-all', '-Wl,--max-memory=134217728', src, '-o', dest])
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
  if (process.argv.includes('--build')) fixture()
  if (!process.argv.includes('--fixture-only')) {
    write('pump.fork', fs.readFileSync(join(root, 'examples/pump.fork')))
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
