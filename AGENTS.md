# Working on Forkfile

Read the [quickstart](README.md#quickstart) and [user guide](GUIDE.md). The single-file Node.js CLI and runtime live in [forkfile.mjs](forkfile.mjs). [FORMAT.md](FORMAT.md) describes the compatibility boundary, virtual host, limits and file versions.

## Run and verify

Use Node.js 22 or newer from the repository root. No package install, account or network is required after checkout. Use only trusted programs, cases and checkpoints in a private directory.

```sh
node forkfile.mjs inspect examples/pump.fork
node forkfile.mjs compare examples/pump.fork -o plans
node tests/check.mjs
```

Expect a pending read at midnight, then tank levels of 105.84, 127.99 and 111.91 ft in preset order. The last command ends with `Offline example, independent branches, repeatability and failure paths passed`. It runs the checked-in examples in temporary directories.

For runtime or format changes, also configure [WASI_CC and wasm-opt](examples/README.md) and run `node tests/check.mjs --build`. Check for `Nested locals, virtual host and rejected states passed`. Compare each resumed result with the original uninstrumented Wasm on the full input, including both streams and every output file. Timings may vary.

## Preserve the handoff

- A checkpoint must resume the pending read without replay. Keep branch memory, cursors, files and random state independent. Test a different answer, then repeat the first.
- Reject unsupported state explicitly. Preserve old readers' documented limits and test opening both file versions with this reader. Keep guest access limited to the virtual host.
- Use a fresh output path. A failed comparison may leave completed branches. Inspect the exit status and reports before using them. Leave the original checkpoint intact and retry into a new directory.
- Keep private preparation files, local input data and generated branch directories out of commits. Rebuild the three tracked examples only for intentional fixture changes using [the example instructions](examples/README.md). Check the source, license notices and captured data before distributing a checkpoint.
- Recompute the published timing table with `node docs/timing.mjs`. The command summarizes recorded data and does not time this checkout.
