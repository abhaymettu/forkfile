# Forkfile

Send a running WebAssembly simulation to a colleague. Even after you shut it down, they can try their own answers offline from the same moment.

**The tank log is still open.** EPANET has finished 4,059 hydraulic solves over 14 simulated days. Your colleague takes over at midnight, 5,424 bytes into `tank.csv`, and chooses a setting for pump 9.

<p>
  <picture>
    <source media="(max-width: 767px)" srcset="docs/hero-small.svg">
    <img src="docs/hero.svg" alt="After 14 days, pump.fork waits for input with tank 2 at 119.9320 ft and tank.csv open at byte 5424. In a new process, run, auto and stop give 127.99, 111.91 and 105.84 ft at 03:00. A new speed of 0.953 gives 125.84 ft.">
  </picture>
</p>

The [three presets](examples/pump/case.json) don’t include 95.3% speed. The file carries the program, its suspended calls and its memory, so you can try that speed too. Each choice adds three hours to its own copy of the log.

## When to send the running program

Use Forkfile when the warmup is expensive and the model has no convenient restart point. The recipient needs only the checkpoint, [one JavaScript file](forkfile.mjs) and Node.js.

If the warmup is cheap, send the inputs and replay from scratch in parallel. That’s especially attractive when a collaborator can keep the workers running or the checkpoint carries a long output log.

If your solver already has a restart format, time that first. A custom checkpoint can be smaller if you know what to save. EPANET’s [hydraulic results](examples/README.md#day-15-at-midnight) preserve past flows, but can’t return you to the caller waiting for a pump setting.

For a native process on compatible Linux hosts, consider CRIU. A container image alone gives you the environment without the suspended calls. Forkfile narrows the problem to a single-threaded WebAssembly program and a virtual host.

## Returning from a read in another process

The [C driver](examples/pump/main.c) starts EPANET with `EN_NOSAVE`, flushes the tank log and [reads an answer](examples/decision.h) with `getchar()`. There’s no save or load code in the model.

Copying linear memory preserves the C stack but misses the Wasm engine’s active calls. Forkfile uses Binaryen Asyncify to [unwind those calls](FORMAT.md#where-execution-stops) at the first unanswered stdin read. It saves memory before borrowing part of it to hold the frames and locals.

The **152,327-byte** [pump checkpoint](examples/pump.fork) packs 236,991 bytes of Wasm code, 1,179,648 bytes of memory, 372 bytes of suspended stack and three mutable globals. The [virtual WASI Preview 1 host](FORMAT.md#host-contract) also saves the files, open descriptors, streams, clock and pseudorandom generator state.

For each answer, [the reader](forkfile.mjs#L701-L795) creates a fresh instance of that exact module. Asyncify rebuilds the call path from `_start` without repeating the solves. The reader [checks all four arguments](FORMAT.md#opening-a-branch) of the pending `fd_read` and restores the borrowed bytes before delivering the answer. A missed read fails the branch.

### What did skipping the warmup save?

I timed two other simulations over one Linux-to-Mac connection. Each delivery ended with eight checked results. Forkfile used four workers and paid for the initial capture. Direct replay shared a compiled, uninstrumented module across four or eight workers. Eight workers always beat four on replay.

These are median cumulative seconds for three completed sequences, with 12 deliveries per orbital survey and four per heater run.

| Session | Forkfile | Replay |
| --- | ---: | ---: |
| Survey, fresh | **31.250** | 41.386 |
| Survey, warm | 19.803 | 20.728 |
| Heater, fresh | 18.008 | **7.378** |
| Heater, warm | 9.565 | **3.123** |

With a fresh connection and process, Forkfile pulled ahead by the sixth survey delivery in all three trials. In warm sessions, the connection stayed open and replay kept its workers. Counting retries gave replay a median lead of 0.944 seconds in the warm survey.

The heater had a long output log. Shipping an 8.79 MB checkpoint each time lost to replay on every delivery.

[Method and retries](docs/timing.md) · [96 paired times](docs/times.csv)

## Quickstart

From a fresh checkout with Node.js 22 or newer, run the three pump settings offline. No npm install is needed. Checkpoints contain executable code, so only run files you trust.

```sh
node forkfile.mjs compare \
  examples/pump.fork -o plans
```

At 03:00, look for **105.84 ft** with `stop`, **127.99 ft** with `run` and **111.91 ft** with `auto`. The comparison ends with these lines.

```text
Files that differ  ·  tank.csv
Saved in plans
```

Open `plans/auto/files/tank.csv` for the full history. Use a fresh output directory each time.

<details>
<summary>Try a speed outside the presets</summary>

```sh
printf '%s\n' speed=0.953 \
  speed=1.025 speed=0.953 |
  node forkfile.mjs compare \
    examples/pump.fork \
    --stdin -o speeds
cmp speeds/1/files/tank.csv \
    speeds/3/files/tank.csv
```

Tank 2 ends at 125.84 ft, 129.10 ft and 125.84 ft. The last command is silent when the repeated logs match.

</details>

Run `node tests/check.mjs` for the [offline checks](AGENTS.md). Run `node docs/timing.mjs` to recompute the table from recorded data.

## Capture your own decision

Build a wasm32 command, flush a prompt and read stdin. The sender needs Binaryen’s `wasm-opt`. [Prepare a case and check each answer](GUIDE.md#capture-an-existing-program) against an uninterrupted run. For multiple decisions, [pass on the next question](GUIDE.md#pass-on-the-next-question) in a new file.

Only share data safe to distribute. Memory can retain earlier inputs and deleted data.

The [supported subset of WASI Preview 1](FORMAT.md#limits-and-checks) excludes guest threads, sockets and native processes. Capture allows up to 128 MiB of linear memory and 16 MiB of virtual files and streams combined.

## License

[MIT](LICENSE) for Forkfile. Keep the [EPANET, Physac and runtime notices](examples/README.md#notices-for-linked-code) with redistributed examples.
