# When is it quicker to send the running simulation?

On one Linux-to-Mac connection, preparing a survey once paid for itself by the sixth fresh delivery in all three trials. A returning recipient could keep a copy of the program running. For that person the result was close enough to change sign with retries. For a heater simulation with a long output log, replay won every time.

Run `node docs/timing.mjs` from the repository root to recompute these figures from [96 paired observations](times.csv). This summarizes recorded times. It does not repeat the transfers. The survey and heater are separate experiments from the three bundled checkpoints. The timed heater takes 32 substeps per second. The [source example](../examples/strip/main.c) takes one. Their executables and the two-machine test harness are outside this distribution.

## Time through the last delivery

Each delivery ends with eight checked results. Times are cumulative seconds, including the first preparation. In each sequence, subtract Forkfile time from the faster of four-worker and eight-worker replay at that delivery. Eight workers won at every measured point in the completed sequences. A lead starts when that difference becomes positive. Every first lead here lasted to the end. A dash means no lead by the last delivery.

| Model and session | Deliveries | Median Forkfile | Median replay | First lead in each sequence | Median seconds saved [range] |
|---|---:|---:|---:|---|---|
| Survey, fresh | 12 | 31.250 | 41.386 | 5, 5, 6 | 9.571 [8.033, 10.406] |
| Survey, returning | 12 | 19.803 | 20.728 | 11, —, 9 | 0.925 [−0.944, 1.729] |
| Heater, fresh | 4 | 18.008 | 7.378 | —, —, — | −10.645 [−10.838, −5.390] |
| Heater, returning | 4 | 9.565 | 3.123 | —, —, — | −6.442 [−16.888, −5.875] |

The last column takes the median of the three **paired differences**. Subtracting the two median times can give a different answer. Each CSV row gives the cumulative seconds through one delivery in one sequence. The first three times cover the completed sequence. The last three count active work through the first acknowledgement of that delivery, including earlier interrupted attempts. Never sum successive rows.

## What changed between deliveries

- **Survey.** A classroom model using REBOUND 4.4.10 simulates 6,561 probes for 72 hours. The sender changes two earlier velocity adjustments. The recipient chooses eight alternatives at hour 74. Each runs for another two simulated hours.
- **Heater.** A synthetic strip of 256 cells advances for 8,188 seconds at 32 steps per second before the first input. The sender changes seven settings and the recipient branches at second 15,356. Each answer extends a 15,724,544-byte log to 16,773,120 bytes.

Three sequences per model used distinct plans. Within a plan all methods and both session types received the same eight choices, drawn on the Mac after receipt and reused for matching trials. Method order rotated by sequence. All 2,304 results from the 288 completed deliveries matched 384 uninterrupted native controls by byte count and SHA-256 for both streams and every file. This tests continuation fidelity. It says nothing about the physical accuracy of either model.

## What the clock includes

Both sides started with prebuilt programs. Forkfile prepared a reusable copy at the first question on Linux and charged it to the first delivery. The sender applied each new plan and shipped a self-contained checkpoint. The Mac ran the CLI with four workers. Replay shared the compiled, uninstrumented Wasm module across four or eight workers. Each answer ran from the start in a fresh instance. Neither side used a simulator's own restart format.

A fresh delivery started a new SSH connection, empty directory and new process. Ordinary OS caches were left alone. A returning recipient kept the connection open. Replay retained its worker pool and module. Forkfile retained the reader, launched the CLI again and received the full checkpoint every time. Later survey deliveries took a median of five new input bytes for replay versus about 636 kB of checkpoint data. Heater checkpoints were about 8.79 MB.

Timing began before preparation and ended when the sender received confirmation of the eight closed, checked outputs. It includes setup, transfers, recipient admission and prior delivery teardown. It excludes installation, builds from source, human delays, sender scheduling before launch, final cleanup and independent native validation. The sender ran Node.js 26.13.1 and the Mac ran 26.13.0.

## What happens if the connection fails?

Six attempts stopped when the Mac refused a new job. Four involved fresh eight-worker replay. Two attempts produced no results. The other four produced 33 completed deliveries before a refusal. Every interrupted sequence restarted from zero with the same choices. The 264 extra results also matched their controls.

Counting active retries lifts the median fresh survey saving to 21.366 seconds and drops the returning saving to **−0.944 seconds**. This measures the restart policy as well as the simulation. Keeping the prepared state after a failed connection could change it. These are three sequences on shared machines. They do not establish a general threshold for sending a checkpoint.
