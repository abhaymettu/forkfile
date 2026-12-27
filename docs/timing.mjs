import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const csv = readFileSync(new URL('times.csv', import.meta.url), 'utf8').trim().split(/\r?\n/)
const [header, ...rows] = csv.map(line => line.split(','))
assert.equal(header.join(','), 'model,mode,sequence,send,fork,replay4,replay8,withRetriesFork,withRetries4,withRetries8')
const times = new Map()
for (const [model, mode, sequence, send, ...values] of rows) {
  const key = [model, mode, sequence, send].join('/')
  assert(!times.has(key), key)
  assert.equal(values.length, 6)
  const seconds = values.map(Number)
  assert(seconds.every(n => Number.isFinite(n) && n > 0), key)
  times.set(key, seconds)
}
assert.equal(times.size, 96)

const rounded = n => n.toFixed(3)
const median = ns => ns.toSorted((a, b) => a - b)[1]
for (const offset of [0, 3]) {
  console.log(offset ? '\nIncluding retries through first acknowledgement' : 'Completed sequences')
  console.log('Model, session, sends, first leads, lasting leads, median Forkfile, median replay, paired saving [min, max] (s)')
  for (const [model, count] of [['survey', 12], ['heater', 4]]) {
    for (const mode of ['clean', 'returning']) {
      const runs = [1, 2, 3].map(seq => {
        const deltas = []
        let fork, replay
        for (let send = 1; send <= count; send++) {
          const key = [model, mode, seq, send].join('/')
          assert(times.has(key), key)
          const [f, four, eight] = times.get(key).slice(offset)
          fork = f
          replay = Math.min(four, eight)
          deltas.push(replay - fork)
        }
        const first = deltas.findIndex(d => d > 0) + 1
        const lastLoss = deltas.findLastIndex(d => d <= 0)
        return { fork, replay, saving: deltas.at(-1), first: first || '-',
          lasting: lastLoss === count - 1 ? '-' : lastLoss + 2 }
      })
      const field = key => runs.map(run => run[key])
      const savings = field('saving')
      console.log([model, mode, count, field('first').join('/'), field('lasting').join('/'),
        rounded(median(field('fork'))), rounded(median(field('replay'))),
        rounded(median(savings)) + ' [' + rounded(Math.min(...savings)) + ', ' + rounded(Math.max(...savings)) + ']'
      ].join(', '))
    }
  }
}
