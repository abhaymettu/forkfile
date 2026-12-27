# Forkfile format and runtime

The portability boundary is a Wasm program and a small, deterministic implementation of the host calls it may use. A file belongs to the exact transformed module inside it. Never substitute a recompiled module, even from the same source. Compiler layout, type indices, globals and control flow can all change.

## Optional sender preparation

Each capture can opt into one of two kinds of private preparation file. Each has seven ASCII magic bytes, version byte 1, a 32-byte SHA-256 digest of the payload, then the payload. The payload starts with the 32-byte SHA-256 of the original command and the 32-byte SHA-256 of the JSON preparation recipe. The recipe records the preparation revision, tool name, optimizer arguments and worker count. New builds use up to four Binaryen workers, bounded by Node's available CPU count. A pinned result from any of those counts remains usable, including an earlier single-worker build. Changing the installed optimizer alone leaves the pin intact. Pick a fresh path to rebuild.

- `capture --reuse PATH` uses `FORKPRE`. After the two digests comes the transformed Wasm. The sender rechecks the profile and required exports and derives the mutable globals again. Each use starts a new simulation with the current case.
- `capture --warm PATH` uses `FORKRUN`. After the two digests comes a 32-byte SHA-256 of the initial inputs, then a full checkpoint immediately before the first positive-length stdin read. This file can contain sensitive state even if the final checkpoint no longer has it. The reader does not accept it as a handoff.

The initial-input digest covers UTF-8 JSON in the order `{host, input, args, seed, files}`. Host revision 1 identifies the virtual host contract. The default input mode omits `input`. Each file in the original case order contributes `[virtualName, lowercaseHexSHA256(base64Contents)]`. The sender rereads every initial file before reuse. Moving an unchanged local source file is fine. Renaming a virtual file, swapping the order or changing bytes invalidates the start. Bump the host revision for changes that can affect execution before the first read.

A warm miss captures with an empty prefix. A hit checks the source, recipe and initial inputs, verifies the embedded checkpoint and module, and requires zero consumed bytes and lines. Both use the current case's labels, choices and notices. An empty prefix yields the first question. Otherwise the host rewinds once, supplies the new prefix with the normal read boundaries and saves the next pending read. Only state from the requested question and the complete transformed program go in the outgoing checkpoint. No private preparation file or parent is needed at the recipient.

For either option, a miss stages the private file after successful capture and packing, then publishes it with a same-filesystem hard link. Concurrent first captures can do duplicate work. They can share a result only if the bytes match. An interrupted write may leave a private `.forkfile-*` staging directory. Future calls ignore it. A completed preparation can survive a subsequent checkpoint write failure. The checks detect accidental changes and do not authenticate the creator. Trust both the private directory and the executable inputs.

## Where execution stops

1. Check the command profile. Use Binaryen Asyncify with the `wasi_snapshot_preview1.fd_read` import and `-O1`. Export every mutable integer global by index. Asyncify instruments calls that may reach the import, including indirect calls.
2. Start once. Reads from files and reads of the optional stdin prefix finish normally. When a read on fd 0 requests nonzero capacity and the prefix has run out, save its arguments, all memory pages and all mutable globals **before** returning any input.
3. Ask Asyncify to unwind to the host. The generated code spills the active Wasm frames and locals. The runtime temporarily lends it guest memory starting at address 8 for an eight-byte header and address 16 for stack data. The original image is already safe. This avoids reserving extra guest pages or moving the heap. Reject a trap, stack overflow or any extra host call during unwind.
4. Store the generated stack separately from the original memory. Save the virtual world and remove the consumed host-side prefix. Guest buffers can still contain earlier input. Stop here, before any decision is taken.

## Opening a branch

Start with a new host, instance, file contents and descriptors for each branch. Instantiate the embedded module, grow memory to its saved length, restore mutable globals and copy back the saved bytes. Overlay the temporary stack data. Enter Asyncify rewind and invoke the exported `_start` to follow generated control flow back through the active calls. During rewind the generated code reconstructs the call path and locals. It skips the application work that led there.

The first host call must be the recorded `fd_read`. Check its four arguments, the Asyncify state and the drained stack cursor. Stop rewind and restore the saved globals and borrowed bytes **before** satisfying the read. This also removes the temporary stack address Asyncify leaves in a mutable global. Then deliver the decision to the original I/O vectors, update the returned length and continue normally. A missing or different read fails the operation. There is no input replay engine.

C's stack in linear memory and the Wasm engine's active frames are different. Saving only the heap and linear memory loses the latter. Keeping a JavaScript promise alive can continue a single local execution but provides no portable copy of those frames.

## Another unanswered read

A case opts in with `spec.input = "lines"`. The reader must support this field. A missing field selects the original byte stream with EOF after the answer. Existing one-shot files keep that behavior and cannot be relayed. An old reader may treat a new file as a byte stream, so use the matching reader.

A line ends in LF or CRLF and has at least one content byte. NUL and interior CR are rejected. The host limits each positive-capacity stdin read to the end of the current line, including in an uninterrupted `run`. A single read can span multiple I/O vectors. Short reads may split a long line. Only the guest interprets and validates the contents. In particular the host cannot detect a parser silently discarding bytes it already buffered.

`relay` answers the suspended read, supplies the rest of that one line on demand and starts a **new unwind** at the next positive-capacity stdin read. A guest that finishes or exits with an error produces no new checkpoint. With `run` or `resume`, missing or unused lines are errors. A program may decide how many questions to ask. The runtime cannot infer that a read is an EOF probe, a retry or an unrelated prompt. Use this contract only for programs where that read represents an unanswered decision.

Each file has one suspended point. `state.offset` counts all stdin bytes delivered since the original start, including any prefix. `state.lines` counts complete lines delivered in line mode. The next line starts at that offset with no queued answers. A handoff stores the full current memory, frames, globals, pending read, virtual files, file cursors, streams, clock and RNG with the same module. No parent reference, input transcript or delta is needed to continue. A file may still reveal past decisions via those bytes. Keeping several generations duplicates code and history. The 16 MiB limit on files and streams applies to their cumulative contents at each moment.

## Host contract

| Resource | What a branch sees |
| --- | --- |
| stdin | Default byte stream with EOF, or complete lines on request. A read never combines prefix and decision. |
| stdout and stderr | Saved bytes followed by new bytes. The CLI prints a filtered text preview. Output files keep exact bytes. |
| Arguments and environment | `simulation` followed by explicit arguments, empty environment. |
| Files | One virtual preopen named `.` at fd 3. Explicit inputs, new files, lengths, open flags and offsets are private to each branch. Descriptors for the same name share file contents within that branch. |
| Time | Real-time clock starts at 2024-01-01 UTC. Monotonic starts at zero. Every time request advances one shared tick of 1 ms. No elapsed wall time passes during storage. File timestamps are zero. |
| Entropy | WASI `random_get` advances xorshift32 once per byte and returns its low byte. The seed and current state travel with the file. Use for deterministic simulation only. Library PRNG state such as libc `rand` lives in the guest. |

The host implements argument and environment getters, clock time and resolution, random bytes, exit, preopen discovery, descriptor status, file status, reads, writes, seek, tell, append, truncate, sync, close, open and unlink of closed files. The exact allowlist is `syscalls` in [the reader](forkfile.mjs). It implements the semantics needed here, including short reads. It is a subset of WASI Preview 1. For example, no real filesystem metadata, polling, signals, symlinks, directory enumeration or inherited descriptors are available.

### Growing histories

The allowance is 16,777,216 logical bytes across current virtual files, stdout and stderr. Initial input files count until removed or truncated. A seek alone consumes no space. Writing past the end counts the zero-filled gap. Overwriting bytes in place leaves the total unchanged. Truncation releases logical space and any later growth sees zeros in the discarded region.

The host grows backing buffers geometrically so repeated appends do not copy the whole history on every write. Only the logical bytes travel in the file. Spare capacity, base64 conversion, gzip buffers and the execution engine need additional host RAM. If a write would exceed the allowance, execution stops before accepting that write and reports the used, requested and remaining bytes. A relay never drops old rows to fit. Keeping every handoff duplicates the common history. Each recipient can continue with only the most recent file.

## Envelope

The current reader opens v1 and v2. A v1-only reader cannot open v2. Use the accompanying reader for a new handoff. A sender or relay writes v2 if **any individual file, stdout or stderr is at least 256 KiB**. Smaller items stay inline. When every item is smaller, the writer uses v1 again. File sizes here refer to logical bytes, before compression.

| Offset | Bytes | Contents |
| ---: | ---: | --- |
| 0 | 8 | ASCII `FORKFILE` |
| 8 | 1 | Version 1 or 2 |
| 9 | 32 | SHA-256 of every byte from offset 41 to the end |
| 41 in v1 | remainder | gzip of a UTF-8 JSON object |
| 41 in v2 | 4 | Unsigned little-endian byte count M of the compressed metadata |
| 45 in v2 | M | gzip of a UTF-8 JSON object |
| 45 + M in v2 | remainder | The complete sequence of stored history blocks |

`code` is the instrumented module. `spec` contains the case metadata with an empty prefix. `entries` pairs virtual names with contents. `state` holds open descriptors, stream bytes, consumed input count, random state and tick count. `saved` holds memory, stack, read arguments and mutable globals as decimal strings in module order. All inline binary fields use base64. No native machine code or sender-side file handles are needed.

### History blocks in v2

A large item's contents become an object with `length` in logical bytes and a `blocks` array. Each pair `[mode, storedBytes]` consumes the next `storedBytes` bytes of the binary tail. Visit `entries` in array order, then `state.out`, then `state.err`. Skip inline items. Every block expands to 262,144 bytes except the last of each item, which fills its exact remaining length. No padding, filenames, external references or gaps occur in the tail.

| Mode | Stored representation |
| ---: | --- |
| 0 | Original bytes |
| 1 | Brotli of original bytes |
| 2 | Brotli of bytes grouped by position in consecutive four-byte words |

For mode 2, let N be the number of complete words in the block. The first N bytes are the first byte of each word in order, the next N are the second bytes, and so on. Copy the last zero to three leftover bytes unchanged. This lossless permutation makes repeated high bytes in numeric data easier to compress. It never interprets a float or assumes a byte order. The writer tries both Brotli encodings at quality 1 and keeps the shortest of those and the original. Readers use the exact expected block size as the decompression bound.

Every open checks the whole transfer digest, the directory of block lengths and the end of the payload. Decoding of a compressed block and its expanded length check happen on first use. `inspect` reads the prompt tail without expanding the entire log. The JavaScript `unpack(bytes)` helper eagerly expands all blocks and returns the same base64 fields for both versions. Hashes detect transfer errors, and do not authenticate the sender. Different compressors can produce different bytes for the same state. Compare fully decoded records and all branch outputs across platforms.

A branch has its own writable storage and block index. A read expands the touched blocks once. Writes discard their compressed versions, even if another descriptor previously read them. A length change inside a block invalidates that block too. Shrinking drops every block beyond the new end. Regrowth sees zero bytes. A relay compresses changed and new blocks, copies every untouched block into the new file and hashes and writes the complete package. Earlier checkpoints can be discarded. A completed branch expands every remaining block for full export. No extra history file or persistent cache is involved. The transfer and hashing work still grow with the stored size.

### Completing a branch

The guest and its file operations stay synchronous. After the guest exits successfully, the CLI can ask Node to decompress up to four independent blocks at a time across all remaining files and streams. Batches of fewer than eight compressed blocks run inline. Larger batches also run inline when Node’s `os.availableParallelism()` reports one available CPU. This is a scheduling estimate. A host can limit CPU time without changing the count. A single libuv worker can still overlap with JavaScript on another CPU. Each result goes into its original byte range after its length is checked. The CLI finishes expansion before creating the branch directory. The exported JavaScript `execute` function stays synchronous.

For files of at least 1 MiB, the CLI hashes the final bytes while writing them. It waits for each file to close, writes both streams and then writes the report. A failed write can leave a partial directory. The command reports failure and you should use a fresh destination on retry. `compare` uses those same hashes to identify files that differ. Every branch completes its own export. Presets and single-branch commands need no worker permission.

### Comparing custom inputs

Use `compare FILE.fork --stdin -o NEW_DIRECTORY` for one answer per branch. Each nonempty line must end in LF or CRLF, including the last one. The terminator travels with the input. NUL and bare CR are invalid. With `--inputs FILE...`, each regular file supplies the exact remaining stdin for one branch. The reader rejects symlinks. A byte-stream program can receive binary data or an unterminated answer this way. For a case with `input: "lines"`, each file must contain one or more complete lines. Either form accepts 1 to 256 inputs, at most 1 MiB each and 16 MiB combined. The reader loads and checks the whole list before creating the output directory. The guest decides whether an answer makes sense.

For two or more custom inputs, the host expands the starting history once, even blocks that a branch may later discard. It shares the compiled module and treats the starting bytes as read-only. Each branch gets a new Wasm instance, a private copy of writable memory, its own host state and its own writable files and streams. No shared memory enters the guest. Every branch writes a full independent output, even for identical inputs. The checkpoint format is unchanged.

Place `--jobs N` before `--stdin` or `--inputs` to request 1 to 4 simultaneous branches. The default is 1. The count includes the main thread and is capped by the input count and `os.availableParallelism()`. Additional jobs use Node worker threads. If the Node permission model blocks workers, omit the option or use `--jobs 1`. More jobs can increase peak memory substantially. The host distributes inputs round-robin and shows results in input order, with up to two lines from the last 1,200 characters of each continuation.

Outputs use 1-based directories. The last file written in each is `report.json`, with `choice` set to `--stdin`, a 1-based `inputIndex` and the original checkpoint digest in `source`. Keep the input list to match the numbers. If a guest or a write fails, the reader identifies the input and continues the other branches. A worker failure can leave its whole group unconfirmed. A failed batch exits nonzero and omits the final comparison. Check partial outputs and always retry in a new directory.

## Limits and checks

- Single-threaded command with one non-shared wasm32 memory. Limit initial and captured memory to 128 MiB. If declared, the maximum must fit too. Link with `-Wl,--max-memory=134217728` to cap growth at runtime. An omitted maximum offers no such hard cap.
- Scalar profile with static tables, simple constant global initializers, mutable i32/i64 globals, and support for `memory.copy` and `memory.fill`. Reject implicit start sections, import kinds other than allowed functions, mutable table operations, passive segment operations, SIMD, atomic operations and unsupported opcodes. Raw and transformed code each need to fit in 16 MiB.
- At most 256 flat files and 16 MiB total current file and stream bytes. Use case-distinct ASCII filenames up to 120 characters beginning with a letter, digit or underscore. Avoid device names, trailing dots and leading dots. Case metadata and piped input each have a 1 MiB limit.
- Only one saved decision per file. A read must reach the host. Libc may already have buffered an earlier line. Verify the prompt and consumed byte count with `inspect`.
- Check new programs against uninterrupted execution, including any dynamic paths reached only by new choices. A changed compiler, undefined behavior or reliance on NaN payload bits can affect reproducibility. Crossing CPU architectures with the same Wasm is a different test from comparing a separately compiled native executable.
- The reader and sender assume trusted inputs and a private output parent. Gzip and JSON can require substantially more host memory than the guest. There is no execution time quota or malicious-input security claim. Never include credentials, private datasets, debug paths or sensitive prior inputs in a shareable checkpoint.

## Timing

Relay reports rewind, execution to the next question, state extraction, then packing and writing. Opening and validating the incoming file takes additional time. Capture reports preparation (input loading and transformation), guest warmup, pause through state extraction, and compression plus writing. These intervals omit some setup and display work. In a branch, `guestMs` covers guest execution including synchronous host calls, with rewind counted separately in `rewindMs`. `historyMs` is wall time from guest exit through materializing the remaining output bytes. It can overlap hashing the input checkpoint during `resume`. A single-branch `elapsedMs` runs from input loading through that materialization, before writing the branch. Under `compare` it starts after shared decoding and compilation. Custom batches also exclude any shared history expansion from per-branch times. With multiple jobs, branch times can overlap. To include Node startup, file writes, final compilation work and process shutdown, use an external timer or [the paired measurement](tests/measure.mjs). For peak resident memory, run each command under `/usr/bin/time -v` on Linux or `/usr/bin/time -l` on macOS.
