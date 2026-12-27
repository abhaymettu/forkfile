# Forkfile v1

The portability boundary is a Wasm program and a small, deterministic implementation of the host calls it may use. A file belongs to the exact transformed module inside it. Never substitute a recompiled module, even from the same source. Compiler layout, type indices, globals and control flow can all change.

## Where execution stops

1. Check the command profile. Use Binaryen Asyncify with the `wasi_snapshot_preview1.fd_read` import and `-O1`. Export every mutable integer global by index. Asyncify instruments calls that may reach the import, including indirect calls.
2. Start once. Reads from files and reads of the optional stdin prefix finish normally. When a read on fd 0 requests nonzero capacity and the prefix has run out, save its arguments, all memory pages and all mutable globals **before** returning any input.
3. Ask Asyncify to unwind to the host. The generated code spills the active Wasm frames and locals. The runtime temporarily lends it guest memory starting at address 8 for an eight-byte header and address 16 for stack data. The original image is already safe. This avoids reserving extra guest pages or moving the heap. Reject a trap, stack overflow or any extra host call during unwind.
4. Store the generated stack separately from the original memory. Save the virtual world and remove the consumed host-side prefix. Guest buffers can still contain earlier input. Stop here, before any decision is taken.

## Opening a branch

Start with a new host, instance, file contents and descriptors for each branch. Instantiate the embedded module, grow memory to its saved length, restore mutable globals and copy back the saved bytes. Overlay the temporary stack data. Enter Asyncify rewind and invoke the exported `_start` to follow generated control flow back through the active calls. During rewind the generated code reconstructs the call path and locals. It skips the application work that led there.

The first host call must be the recorded `fd_read`. Check its four arguments, the Asyncify state and the drained stack cursor. Stop rewind and put back the original borrowed bytes **before** satisfying the read. Then deliver the decision to the original I/O vectors, update the returned length and continue normally. A missing or different read fails the operation. There is no input replay engine.

C's stack in linear memory and the Wasm engine's active frames are different. Saving only the heap and linear memory loses the latter. Keeping a JavaScript promise alive can continue a single local execution but provides no portable copy of those frames.

## Host contract

| Resource | What a branch sees |
| --- | --- |
| stdin | Optional prefix, independent decision bytes, EOF. A read never combines prefix and decision. |
| stdout and stderr | Saved bytes followed by new bytes. The CLI prints a filtered text preview. Output files keep exact bytes. |
| Arguments and environment | `simulation` followed by explicit arguments, empty environment. |
| Files | One virtual preopen named `.` at fd 3. Explicit inputs, new files, lengths, open flags and offsets are private to each branch. Descriptors for the same name share file contents within that branch. |
| Time | Real-time clock starts at 2024-01-01 UTC. Monotonic starts at zero. Every time request advances one shared tick of 1 ms. No elapsed wall time passes during storage. File timestamps are zero. |
| Entropy | WASI `random_get` advances xorshift32 once per byte and returns its low byte. The seed and current state travel with the file. Use for deterministic simulation only. Library PRNG state such as libc `rand` lives in the guest. |

The host implements argument and environment getters, clock time and resolution, random bytes, exit, preopen discovery, descriptor status, file status, reads, writes, seek, tell, append, truncate, sync, close, open and unlink of closed files. The exact allowlist is `syscalls` in [the reader](forkfile.mjs). It implements the semantics needed here, including short reads. It is a subset of WASI Preview 1. For example, no real filesystem metadata, polling, signals, symlinks, directory enumeration or inherited descriptors are available.

## Envelope

| Offset | Bytes | Contents |
| ---: | ---: | --- |
| 0 | 8 | ASCII `FORKFILE` |
| 8 | 1 | Version 1 |
| 9 | 32 | SHA-256 of the compressed payload |
| 41 | remainder | gzip of a UTF-8 JSON object |

Binary fields use base64. `code` is the instrumented module. `spec` contains the case metadata with an empty prefix. `entries` pairs virtual names with bytes. `state` holds open descriptors, stream bytes, consumed input count, random state and tick count. `saved` holds memory, stack, read arguments and mutable globals as decimal strings in module order. No native machine code or sender-side file handles are needed.

## Limits and checks

- Single-threaded command with one non-shared wasm32 memory. Limit initial and captured memory to 128 MiB. If declared, the maximum must fit too. Link with `-Wl,--max-memory=134217728` to cap growth at runtime. An omitted maximum offers no such hard cap.
- Scalar profile with static tables, simple constant global initializers, mutable i32/i64 globals, and support for `memory.copy` and `memory.fill`. Reject implicit start sections, import kinds other than allowed functions, mutable table operations, passive segment operations, SIMD, atomic operations and unsupported opcodes. Raw and transformed code each need to fit in 16 MiB.
- At most 256 flat files and 16 MiB total current file and stream bytes. Use case-distinct ASCII filenames up to 120 characters beginning with a letter, digit or underscore. Avoid device names, trailing dots and leading dots. Case metadata and piped input each have a 1 MiB limit.
- Only one saved decision per file. A read must reach the host. Libc may already have buffered an earlier line. Verify the prompt and consumed byte count with `inspect`.
- Check new programs against uninterrupted execution, including any dynamic paths reached only by new choices. A changed compiler, undefined behavior or reliance on NaN payload bits can affect reproducibility. Crossing CPU architectures with the same Wasm is a different test from comparing a separately compiled native executable.
- The reader and sender assume trusted inputs and a private output parent. Gzip and JSON can require substantially more host memory than the guest. There is no execution time quota or malicious-input security claim. Never include credentials, private datasets, debug paths or sensitive prior inputs in a shareable checkpoint.

## Timing

Capture reports preparation (input loading and transformation), guest warmup, pause through state extraction, and compression plus writing. These intervals omit some setup and display work. In a branch, `guestMs` covers guest execution including synchronous host calls, with rewind counted separately in `rewindMs`. A single-branch `elapsedMs` runs from input loading through execution, before writing the branch. Under `compare` it starts after shared decoding and compilation. To include Node startup, file writes, final compilation work and process shutdown, use an external timer or [the paired measurement](tests/measure.mjs). For peak resident memory, run each command under `/usr/bin/time -v` on Linux or `/usr/bin/time -l` on macOS.
