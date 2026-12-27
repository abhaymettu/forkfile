# Forkfile user guide

Send a running simulation at an unanswered question. Open the same file offline, try a decision and come back for another. Each answer continues the saved call stack with its own copy of the simulation and its files.

## It's midnight. Should pump 9 run?

A water network has just completed **4,059 hydraulic solves over 14 days**. Tank 2 is at **119.9320 ft**. Running the pump costs electricity. Leaving it off draws down the tank. What changes by 03:00?

You need **Node.js 22+**, [the reader](forkfile.mjs) and one trusted [pump.fork](examples/pump.fork). No npm install, compiler, source tree, remote service or sender connection. Run these commands from the checkout. If the two files are together, drop `examples/`.

```sh
node forkfile.mjs inspect examples/pump.fork
node forkfile.mjs compare examples/pump.fork -o plans
```

`inspect` shows the saved prompt, choices, memory, stack and open files without running the model. `compare` runs all three plans in separate instances of the same EPANET simulation.

| Pump 9 for three hours | Tank 2 at 03:00 | US gallons pumped | Energy used |
| --- | ---: | ---: | ---: |
| `stop` | 105.84 ft | 0 | 0.00 kWh |
| `auto` | 111.91 ft | 90,933 | 74.75 kWh |
| `run` | 127.99 ft | 331,951 | 288.33 kWh |

**Pick your own pump speed.** Set a fixed multiple of nominal speed from 0.900 to 1.100. The operator overrides the automatic triggers for three hours. Try several answers from the same midnight with one line per branch. Repeating an answer runs a fresh copy.

```sh
printf 'speed=0.953\nspeed=1.025\nspeed=0.953\n' | node forkfile.mjs compare examples/pump.fork --stdin -o speeds
cmp speeds/1/files/tank.csv speeds/3/files/tank.csv
```

At 95.3% speed the tank reaches **125.84 ft** on **251.15 kWh**. At 102.5% it reaches **129.10 ft** on **308.53 kWh**. The comparison after returning to 95.3% should be silent.

Custom branches are numbered from 1 in input order. The reader opens the checkpoint once and expands the history once for the group. It runs one branch at a time by default. For expensive simulations, put `--jobs 4` before `--stdin` to run up to four at once. This can use more memory and may cost more time for short simulations. The reader limits jobs to the number of inputs and Node’s estimate of available CPUs.

Use `resume` for one answer or one preset.

```sh
printf 'speed=0.953\n' | node forkfile.mjs resume examples/pump.fork --stdin -o slow
node forkfile.mjs resume examples/pump.fork stop -o again
cmp plans/stop/files/tank.csv again/files/tank.csv
```

The terminal shows just the continuation on `resume`. Open `plans/run/files/tank.csv` to see the history already written at midnight followed by the new trajectory. The first 5,424 bytes are the same in every branch.

Use a new output path inside an existing directory. A branch contains full `stdout` and `stderr`, the final virtual directory in `files/`, and `report.json` with source and file hashes, host counters and variable timings. Opening the checkpoint again ignores past branch directories.

**Another model** uses Physac to settle twelve marbles above a sliding gate. After 1,300 steps, choose the opening for the next 560. Hold, narrow and wide deliver **0, 2 and 9** marbles respectively. The trajectories are in `tray/*/files/positions.csv`.

```sh
node forkfile.mjs compare examples/hopper.fork -o tray
printf 'gate=22.5\n' | node forkfile.mjs resume examples/hopper.fork --stdin -o middle
```

A slide of **22.5 units** delivers **4 marbles**. Try any slide between 0 and 42. Both examples accept up to three decimal places, no spaces or signs, and an optional final newline. The model checks the whole answer. For example, `1.5` fails instead of silently selecting preset `1`.

Both examples are teaching models. [Build instructions, sources, changes and license notices](examples/README.md) accompany the snapshots.

## Pass on the next question

Twelve marbles have settled above a sliding gate. Three trays will pass underneath, one at a time. Can you put four marbles in each? The gate only slides further open. Each recipient chooses how far, from 0 to 14 units with up to three decimal places.

```sh
node forkfile.mjs inspect examples/trays.fork
printf 'slide=11.25\n' | node forkfile.mjs relay examples/trays.fork --stdin -o second.fork
```

The first tray collects two marbles. Forkfile stops at step 1,860 with the other ten still in play. Give a colleague **only `second.fork`** if they already have this reader and Node. They can choose their own increment or try a preset.

```sh
node forkfile.mjs inspect second.fork
printf 'slide=6.125\n' | node forkfile.mjs relay second.fork --stdin -o third.fork
node forkfile.mjs relay second.fork half -o alternate.fork
```

The next colleague can take either file and finish independently. On `third.fork`, the second tray collected three marbles. Adding 0, 7 or 14 units delivers **0, 1 or 4** to the third tray. Each directory has a complete trajectory from step 20 through step 2,980.

```sh
node forkfile.mjs compare third.fork -o last
printf 'slide=8.5\n' | node forkfile.mjs resume third.fork --stdin -o custom
```

Use `relay` for **one** answer followed by another question. Use `resume` to finish, or `compare` when every named answer finishes. For a series of remaining decisions, pipe all the lines to `resume FILE.fork --stdin -o NEW_DIRECTORY`. Each handoff contains the complete running state, including earlier history. It works offline without any previous file. Keep an earlier file to change an earlier answer.

**Compare whole sequences.** Give `--inputs` one file per branch, each with all remaining answers. The third branch here repeats the first.

```sh
printf 'slide=11.25\nslide=6.125\nslide=8.5\n' > a.txt
printf 'slide=14\nslide=0\nslide=14\n' > b.txt
node forkfile.mjs compare examples/trays.fork --jobs 2 --inputs a.txt b.txt a.txt -o routes
cmp routes/1/files/positions.csv routes/3/files/positions.csv
```

`compare --stdin` needs a final newline on every answer. `--inputs` sends each file exactly as written, including binary data for byte-stream programs. A rejected answer is identified by number. Other branches can still finish. A failed comparison exits with an error, so check the [reports and limits](FORMAT.md#comparing-custom-inputs) before using partial output.

**How much history fits?** The [eight-interval heat model](examples/README.md#eight-heater-decisions-with-a-long-history) records 256 temperatures per second in one open file. Every handoff keeps every reading. The final log leaves just 4,096 bytes for all other files and both output streams under the 16 MiB limit. Compression does not raise the limit. For inexpensive models with long logs, sending the inputs and rerunning can be faster and smaller.

When a file or stream reaches 256 KiB, the reader can pass on blocks that have not changed without decompressing them. It still checks the whole file and writes a complete new one. Finishing expands and exports the entire history. The reader can decode several blocks together once the simulation has stopped. It waits for every file and both streams before reporting success. **Use this reader for large checkpoints.** It opens [both formats](FORMAT.md#envelope). Older readers only open v1.

## Capture an existing program

Start with a trusted, single-threaded **wasm32-wasi Preview 1 command** that exports `_start` and `memory`. The sender needs Binaryen's `wasm-opt` on PATH to prepare the command. We used Binaryen 108. If your program already asks for input at the decision, you may need no code changes. For a simulation library, write a small driver that advances the model and asks the question. A typical decision looks like this.

```c
printf("Hour %d. Open gate 1 or 2?\n", hour);
fflush(stdout);
int answer = getchar();
/* Continue using the existing solver, locals and open files. */
```

The safe point is **the next positive-length WASI read on stdin after the supplied prefix runs out**. Capture stops inside that read before returning an answer. Put the question before the read and flush it so the recipient sees it. The read can be inside a nested call. No application checkpoint functions are needed.

Put a case file alongside any explicit inputs. For instance, a command that uses `demand.csv` could have this `case.json`.

```json
{
  "title": "Crossing",
  "moment": "Hour 8. Choose a gate.",
  "choices": {"east": "1\n", "west": "2\n"},
  "files": {"demand.csv": "demand.csv"},
  "args": [],
  "seed": 42,
  "prefix": ""
}
```

- Supply a title, moment and at least two distinct UTF-8 answer strings. Include newlines if needed. Choice names become directory names. Use short, distinct, portable names.
- `files` maps virtual names to regular files beside the case. Omit it for an empty directory. Use flat names, without absolute paths, parent paths or symlinks.
- Optional `args` follows the fixed program name `simulation`. `seed` is a nonzero unsigned 32-bit integer, default 1. `notices` is optional text shown during inspection.
- Optional `prefix` is text for earlier prompts. The host returns prefix and answer in separate reads, even in a full run. Allow for libc buffering. In the default one-shot mode, further reads see EOF after the answer. Use `--stdin` in place of a choice to pipe up to 1 MiB of exact answer bytes.

```sh
node forkfile.mjs capture sim.wasm case.json -o crossing.fork
node forkfile.mjs inspect crossing.fork
node forkfile.mjs resume crossing.fork east -o from-hour-eight
node forkfile.mjs run sim.wasm case.json east -o from-zero
diff -r from-hour-eight/files from-zero/files
cmp from-hour-eight/stdout from-zero/stdout
cmp from-hour-eight/stderr from-zero/stderr
```

Check **each** choice against `run`, which executes the original Wasm without instrumentation in the same virtual environment. Then send the one `.fork` to someone with the reader. Keep the applicable licenses with your software. If a model never reaches an unanswered read, capture fails. A trap, failed rewind or nonzero guest exit stops the branch. There is no fallback that runs the warmup again.

### Programs with more than one decision

Set `"input": "lines"` in the case. Use one nonempty line per decision, including the final LF or CRLF. The same rule applies to each named answer and each line of an optional prefix. Use reusable presets and print the current question, units and valid range before each read. Flush stdout. Read and validate a whole line, for example with `fgets`. Reject invalid values with a nonzero exit. See [the three-tray driver](examples/trays/main.c) and [its case](examples/trays/case.json).

The runtime stops at the next positive-length stdin read. It cannot tell a question from a request to check for EOF. Programs that read until EOF need the default one-shot mode. The line protocol prevents read-ahead into another answer. A line may still take several reads. `relay` rejects extra lines or a program that finishes. `resume` and uninterrupted `run` expect enough lines to finish and reject surplus lines. See [a full comparison](examples/README.md#three-successive-trays).

### Same solver, different inputs

Add **`--reuse solver.prep`** to pay for the Binaryen transformation once. The first capture creates a private build file. Later captures can run in separate processes without Binaryen. Each one reads the current case and its files, starts the solver from zero and advances to its own question.

```sh
node forkfile.mjs capture sim.wasm monday.json --reuse solver.prep -o monday.fork
node forkfile.mjs capture sim.wasm tuesday.json --reuse solver.prep -o tuesday.fork
```

Use a new build name when the executable or preparation settings change. Reuse pins the original transformation even if you install a different optimizer. Omit the option for a clean build. Forkfile refuses damaged or mismatched builds and never replaces an existing file. Keep the build in a trusted private directory on a filesystem that supports hard links.

Send only the resulting `.fork` to a collaborator with the reader. You can discard the build without affecting any checkpoint. [Try two different seeds](examples/README.md#reuse-the-solver-with-another-seed) with the hopper.

### Same start, different earlier decisions

If most of the work happens before the first answer, add **`--warm start.warm`**. The first capture builds the program and saves the simulation just before its first positive-length stdin read. Later captures rewind there and apply the current case's entire `prefix` in one run. Each stops at the next unanswered read.

For a three-question simulation, start with an empty prefix. Then set `"prefix": "20\n10\n"` in a second case and capture the third question. You can change either earlier answer and make another third question without repeating the work before question one.

```sh
node forkfile.mjs capture sim.wasm first.json --warm start.warm -o first.fork
node forkfile.mjs capture sim.wasm later.json --warm start.warm -o third.fork
```

You can also begin with a nonempty prefix. That first invocation pays for both saving the start and reaching the requested question. The CLI includes the first run in `Prepare start` and shows the subsequent simulation time as `Advance`. If you only need one capture, plain `capture` skips the extra save. If you already have the exact question, send its `.fork` directly.

Forkfile checks the original program, preparation settings, virtual host revision, arguments, seed, input mode and every starting virtual filename and byte, even for files the guest deleted. It reads the current description, presets and notices each time. A mismatch stops capture. Use a fresh path for a different start or `--reuse` to share just the code across different inputs.

**Keep the start private.** It includes the program, memory, open files and output from the first question. Use a trusted directory with hard links. Only the resulting `.fork` goes to the reader. [Try the three trays](examples/README.md#skip-settling-when-changing-the-earlier-slides) and compare with an uninterrupted run.

## What travels

Forkfile uses Binaryen Asyncify to put the suspended Wasm frames, including live locals, into bytes. The file holds the transformed program, stack, linear memory, mutable globals, pending read, deterministic host state and virtual files. A new instance reconstructs the stack before answering the read. The sender's OS processes, native addresses and installed libraries stay behind.

The supported profile has one unshared wasm32 memory, scalar instructions, static function tables and a small virtual WASI host. The host provides a logical clock, seeded random stream, empty environment and private in-memory files. Native executables, implicit Wasm start functions, mutable tables, threads, sockets, devices, directory trees and real-time services are outside this profile. The reader checks the module before execution. [Runtime and format details](FORMAT.md) explain limits and portability.

**Treat every checkpoint as executable and potentially sensitive.** Only run trusted programs and files. The guest has no imports for ambient host resources. The runtime does not defend against malicious programs, resource exhaustion or engine flaws. A digest checks transfer integrity. It cannot identify the sender. The whole memory image can include stale bytes, prior inputs and data removed from files. Use only information you can share.

## Reproduce and measure

```sh
node tests/check.mjs
# Also compile and capture a fixture, with WASI_CC and wasm-opt configured
node tests/check.mjs --build
# After building the pump example
node tests/measure.mjs pump.wasm examples/pump/case.json examples/pump.fork speed=0.953
```

The default suite checks all three saved simulations, multiple handoffs, custom comparisons, divergence and return, output isolation, malformed inputs, symlinks and worker failure. The build test holds distinct values in nested calls, consumes and unlinks an input before capture, then tests decisions chosen after capture. It checks the three-tray handoff against freshly built uninterrupted runs. A separate fixture creates nested questions dynamically and exercises memory growth, open file offsets, buffered writes, guest and host random state, logical time and failure cases.

The build suite also checks binary inputs, failed writes, all seven handoffs of the heat model, an exact 16 MiB output and an extra byte on each output channel. A [journal fixture](tests/revise.c) corrects old records across block boundaries, truncates and regrows the file, appends through another descriptor and carries both output streams through repeated handoffs.

The one-shot measurement tests every named decision plus each optional answer after the checkpoint path. It alternates full runs and resumptions in fresh processes, comparing both streams and every file. Use whole-process `wall` for recipient latency. Internal times omit launch, output writes and shutdown. Resuming saves simulation work but adds decoding, instantiation and stack restoration. A compressed model and its inputs may be smaller, and a short native rerun may be faster. The main benefit is arriving at the same running decision with the warmup already complete.
