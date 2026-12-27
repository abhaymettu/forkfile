// Alternate order within matched pairs, always with a new Node process and
// directory. Include launch, module validation, output writing and shutdown.
import { spawnSync } from 'node:child_process'
import { readFileSync, mkdtempSync, rmSync, readdirSync } from 'node:fs'
import { gzipSync } from 'node:zlib'
import { join, resolve, dirname } from 'node:path'
import { tmpdir } from 'node:os'
import assert from 'node:assert/strict'

const cli = resolve(import.meta.dirname, '../forkfile.mjs')
const [moduleFile, caseFile, forkFile, ...extra] = process.argv.slice(2)
assert(forkFile, 'Give the original .wasm, case.json and .fork')
const spec = JSON.parse(readFileSync(caseFile))
const inputs = [moduleFile, caseFile, ...Object.values(spec.files ?? {}).map(f => join(dirname(caseFile), f))]
const data = inputs.map(f => readFileSync(f))
const decisions = [
  ...Object.keys(spec.choices).map(choice => ({choice})),
  ...extra.map(input => ({choice: '--stdin', input}))
]
const scratch = mkdtempSync(join(tmpdir(), 'forkfile-measure-'))
const rows = []

function execute(mode, {choice, input}, dest) {
  const args = mode === 'run' ? [moduleFile, caseFile] : [forkFile]
  const start = performance.now()
  const proc = spawnSync(process.execPath, [cli, mode, ...args, choice, '-o', dest], {timeout: 60000, input})
  const wall = performance.now() - start
  assert.equal(proc.status, 0, String(proc.stderr))
  const {elapsedMs, guestMs, rewindMs, hostCalls} = JSON.parse(readFileSync(join(dest, 'report.json')))
  rows.push({choice, input, mode, wall, elapsedMs, guestMs, rewindMs, hostCalls})
}

try {
  for (let repeat = 0; repeat < 4; ++repeat) {
    for (const [i, decision] of decisions.entries()) {
      const base = join(scratch, repeat+'-'+i)
      const order = (repeat + i) % 2 ? ['resume', 'run'] : ['run', 'resume']
      for (const mode of order) execute(mode, decision, base + mode)
      const names = readdirSync(base+'run/files')
      assert.deepEqual(names, readdirSync(base+'resume/files'))
      for (const f of ['stdout', 'stderr', ...names.map(n => 'files/' + n)]) {
        assert.deepEqual(readFileSync(join(base+'run', f)), readFileSync(join(base+'resume', f)), f)
      }
    }
  }
} finally {
  rmSync(scratch, {recursive: true, force: true})
}

console.log(JSON.stringify({
  node: process.version, platform: process.platform, arch: process.arch,
  transfer: {originalBytes: Buffer.concat(data).length,
    compressedOriginalBytes: gzipSync(Buffer.concat(data)).length,
    packageBytes: readFileSync(forkFile).length, readerBytes: readFileSync(cli).length},
  rows
}, null, 2))
