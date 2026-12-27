# Building the examples

The three trusted snapshots one directory below the project root run with Node.js alone. Rebuild only if you want to inspect, change or check the sender side. Commands below start at the root of the repository and use fresh output names.

Use a C compiler targeting wasm32-wasi Preview 1 with wasi-libc. The examples were built with Clang 18.1.3, LLD 18, compiler-rt for wasm32, wasi-libc revision 4362b18 and Binaryen 108 on Ubuntu 24.04. An equivalent WASI SDK compiler can produce different bytes. Use the same original module for the uninterrupted control. With WASI SDK, set `WASI_CC` to the absolute path of its `bin/wasm32-wasi-clang` or use its `bin/clang` with the WASI sysroot configured. The sender also needs `wasm-opt` on PATH.

## Day 15 at midnight

[OpenWaterAnalytics EPANET 2.3.5](https://github.com/OpenWaterAnalytics/EPANET/tree/v2.3.5) solves the hydraulics of its Example Network 1. [Our driver](pump/main.c) asks for a pump command after 14 simulated days on automatic controls. The operator can hold pump 9 off, run it for three hours or leave its level triggers in control. A custom `speed=` answer sets the toolkit’s `EN_SETTING` for pump 9 and disables the two automatic controls. The speed multiplier is a scenario parameter bounded to 0.900–1.100. Compare the water left in tank 2 with the electricity consumed. This is a teaching network.

The program calls the toolkit's regular hydraulic step functions. It keeps a CSV open and flushes it at the decision. EPANET's report still has buffered data at that point. Neither file is a restart input. The example disables results saving with `EN_NOSAVE`. EPANET hydraulic result files are useful for reusing a past flow history in a water quality analysis. They do not resume this live solver and caller at an unanswered input.

Place a reviewed copy of the [pinned source archive](https://codeload.github.com/OpenWaterAnalytics/EPANET/tar.gz/refs/tags/v2.3.5) at `epanet-2.3.5.tar.gz`. The build verifies its digest and the supplied network, authors and license. It uses Node, tar, patch, a POSIX shell and the compiler. The [portability patch](pump/wasi.patch) avoids unused temporary names and fixes report timestamps to the Unix epoch. It only fits this in-memory scenario. No solver equation or checkpoint logic changes.

```sh
examples/pump/build.sh epanet-2.3.5.tar.gz pump.wasm
node forkfile.mjs capture pump.wasm examples/pump/case.json -o midnight.fork
node forkfile.mjs run pump.wasm examples/pump/case.json auto -o from-zero
node forkfile.mjs resume midnight.fork auto -o from-midnight
diff -r from-zero/files from-midnight/files
cmp from-zero/stdout from-midnight/stdout
cmp from-zero/stderr from-midnight/stderr
```

All three comparisons should be silent. Automatic control turns the pump on at 02:12:44 in this build. Compare identical Wasm builds for byte equality. A native build can round individual samples differently.

For a value chosen after capture, run both paths with exactly the same answer.

```sh
printf 'speed=0.953\n' | node forkfile.mjs run pump.wasm examples/pump/case.json --stdin -o full-speed-test
printf 'speed=0.953\n' | node forkfile.mjs resume midnight.fork --stdin -o resumed-speed-test
diff -r full-speed-test/files resumed-speed-test/files
cmp full-speed-test/stdout resumed-speed-test/stdout
cmp full-speed-test/stderr resumed-speed-test/stderr
```

The original [network](pump/Net1.inp), [authors](pump/AUTHORS) and [MIT license](pump/LICENSE) travel with the saved model. Preserve the authors and license with any redistributed copies.

## A gate above a passing tray

[Physac 1.1](https://github.com/victorfisac/Physac/tree/587b63926010593eedf29ef74e3aa22c1a507925) is Victor Fisac's C rigid-body engine. The [unmodified header](hopper/physac.h) includes its zlib/libpng notice. The [example](hopper/main.c) drives the internal fixed step directly, without the wall-clock wrapper, graphics or threads. A seeded random stream perturbs the starting positions. After 1,300 steps a tray passes under the hopper. Choose a gate displacement of 0, 14 or 42 simulation units, or supply a custom distance with `gate=` between 0 and 42. Count centers below the outlet at step 1,860. This is an illustration of contact dynamics.

```sh
"$WASI_CC" -O2 -ffp-contract=off -Wl,--strip-all -Wl,--max-memory=134217728 examples/hopper/main.c -o hopper.wasm
node forkfile.mjs capture hopper.wasm examples/hopper/case.json -o gate.fork
node forkfile.mjs compare gate.fork -o tray
printf 'gate=22.5\n' | node forkfile.mjs run hopper.wasm examples/hopper/case.json --stdin -o full-slide
printf 'gate=22.5\n' | node forkfile.mjs resume gate.fork --stdin -o resumed-slide
diff -r full-slide/files resumed-slide/files
cmp full-slide/stdout resumed-slide/stdout
cmp full-slide/stderr resumed-slide/stderr
```

The bundled build delivers 0, 2 or 9 of the 12 marbles for hold, narrow or wide. Each `positions.csv` contains the same settling history and the subsequent motion for that choice.

Both drivers share [a single-answer parser](decision.h). It accepts one named preset’s exact bytes or the appropriate `key=value` syntax. Use at most three decimal places, an optional LF or CRLF terminator and EOF. Signs, leading zeros, overlong answers, extra lines, embedded NUL bytes and out-of-range values fail. The runtime only transports bytes.

### Reuse the solver with another seed

Once you have `hopper.wasm`, create a second case with a different initial arrangement. The build contains the transformed command and checksums. Both snapshots include the full program, each with its own history.

```sh
node -e 'const c = require("./examples/hopper/case.json"); c.seed = 1973; require("node:fs").writeFileSync("other.json", JSON.stringify(c), {flag:"wx"})'
node forkfile.mjs capture hopper.wasm examples/hopper/case.json --reuse hopper.prep -o first.fork
node forkfile.mjs capture hopper.wasm other.json --reuse hopper.prep -o second.fork
node forkfile.mjs capture hopper.wasm other.json -o cold.fork
cmp second.fork cold.fork
node forkfile.mjs resume second.fork wide -o second-wide
node forkfile.mjs run hopper.wasm other.json wide -o full-wide
diff -r second-wide/files full-wide/files
cmp second-wide/stdout full-wide/stdout
cmp second-wide/stderr full-wide/stderr
```

The second capture says `Reused`. The comparisons should be silent with the same toolchain. Try the same choice on `first.fork` and compare the saved positions in `files/positions.csv`.

## Three successive trays

[This driver](trays/main.c) uses the same Physac code. It reads a [load](trays/load.csv), applies seeded jitter and unlinks the input inside the virtual directory. The first question comes after 1,300 settling steps. At each question enter `slide=` and an additional distance from 0 to 14, with up to three decimal places. Each answer draws a new small lateral acceleration from the saved random stream and advances 560 steps. The next tray receives the marbles that cross the counting threshold during that window. One CSV stays open throughout. Its prior rows remain in the next file.

```sh
"$WASI_CC" -O2 -ffp-contract=off -Wl,--strip-all -Wl,--max-memory=134217728 examples/trays/main.c -o trays.wasm
node forkfile.mjs capture trays.wasm examples/trays/case.json -o first.fork
printf 'slide=11.25\n' | node forkfile.mjs relay first.fork --stdin -o second.fork
printf 'slide=6.125\n' | node forkfile.mjs relay second.fork --stdin -o third.fork
node forkfile.mjs resume third.fork full -o after-two
printf 'slide=11.25\nslide=6.125\nslide=14\n' | node forkfile.mjs run trays.wasm examples/trays/case.json --stdin -o continuous
diff -r after-two/files continuous/files
cmp after-two/stdout continuous/stdout
cmp after-two/stderr continuous/stderr
```

All three comparisons should be silent. The bundled build gives 2, 3 and 4 marbles in the trays with 3 left. The same procedure works with other adjustments made after capture. Use fresh output paths. The `hold`, `half` and `full` presets add 0, 7 and 14 units at the current question. Each line needs a terminator, including the last answer.

### Skip settling when changing the earlier slides

With `trays.wasm` and `continuous` from the example above, save the 1,300 settling steps before choosing any slide. Keep the starting load alongside each case, even though the model unlinks it in the virtual filesystem.

```sh
node forkfile.mjs capture trays.wasm examples/trays/case.json --warm settled.warm -o settled.fork
mkdir slides
cp examples/trays/load.csv slides/
node -e 'const c = require("./examples/trays/case.json"); c.prefix = "slide=11.25\nslide=6.125\n"; require("node:fs").writeFileSync("slides/two.json", JSON.stringify(c), {flag:"wx"})'
node forkfile.mjs capture trays.wasm slides/two.json --warm settled.warm -o last.fork
node forkfile.mjs resume last.fork full -o after-settling
diff -r after-settling/files continuous/files
cmp after-settling/stdout continuous/stdout
cmp after-settling/stderr continuous/stderr
```

Expect `Reused settled.warm`, decision 3 and three silent comparisons. Change either slide in `slides/two.json`, capture to another output name and choose a new last slide. The collaborator needs only the resulting checkpoint and reader.

## Eight heater decisions with a long history

The [strip driver](strip/main.c) is a synthetic heat-diffusion exercise. This example builds from source so the multi-megabyte checkpoint stays out of the repository. At the first question the model has warmed for 8,188 seconds at 50% duty. Independent fluctuations perturb 256 cells every second. Choose a heater duty from 0 to 100 percent for each of eight intervals of 1,024 seconds. Try to maximize time between 18 and 22 °C while minimizing the sum of percentage points applied each second. The counters include warmup.

```sh
"$WASI_CC" -O2 -ffp-contract=off -Wl,--strip-all -Wl,--max-memory=134217728 examples/strip/main.c -o strip.wasm
node forkfile.mjs capture strip.wasm examples/strip/case.json -o strip-1.fork
n=1
for duty in 38 62 53 45 61 37 51; do
  printf '%s\n' "$duty" | node forkfile.mjs relay "strip-$n.fork" --stdin -o "strip-$((n+1)).fork" || break
  n=$((n+1))
done
node forkfile.mjs compare strip-8.fork -o heater
```

Each interval can be handed to a different person. Give them the latest checkpoint and the reader. They can pipe any whole percentage as a single line, without leading zeros, a sign or units. The loop above is one possible route. For that route the final `off`, `half` and `full` choices give mean temperatures of 15.89, 19.83 and 23.77 °C, respectively. Check a fourth intervention against the original command.

```sh
printf '67\n' | node forkfile.mjs resume strip-8.fork --stdin -o final-heat
printf '38\n62\n53\n45\n61\n37\n51\n67\n' | node forkfile.mjs run strip.wasm examples/strip/case.json --stdin -o all-heat
cmp final-heat/stdout all-heat/stdout
cmp final-heat/stderr all-heat/stderr
cmp final-heat/files/strip.f32 all-heat/files/strip.f32
```

An optional ordinary C control runs on a little-endian machine with IEEE 754 floats. It implements the same seeded random stream locally. Use an empty directory since the program creates `strip.f32` in its working directory and refuses to replace it.

```sh
cc -O3 -std=c11 -ffp-contract=off examples/strip/main.c -o strip-native
mkdir native-heat
(cd native-heat && printf '38\n62\n53\n45\n61\n37\n51\n67\n' | ../strip-native > stdout 2> stderr)
cmp native-heat/strip.f32 final-heat/files/strip.f32
cmp native-heat/stdout final-heat/stdout
cmp native-heat/stderr final-heat/stderr
```

**What is saved.** The explicit one-second update for each cell adds one eighth of the second spatial difference, one 2,048th of the difference from the local bath temperature, duty divided by 10,240 and an independent zero-mean kick. The strip has insulated ends. Bath temperature rises from 8 °C by 1/64 °C per cell. These coefficients describe an illustrative system. The driver writes four successive profiles at a time to a single open file. The headerless little-endian float32 log holds the temperatures at seconds 1 through 16,380 in time order, 256 values per profile. It is a measurement record. Continuing execution requires the running state in the checkpoint.

**Where the time goes.** The first checkpoint contains 31 full 256 KiB blocks and one short block of temperatures. The first relay keeps the 31 full blocks, finishes the short one and adds more readings. It reads and verifies the entire incoming file and writes all blocks into the next one. Every recipient needs the current reader for this v2 example. Finishing includes decoding the old data for export. Time each whole command when comparing against a fresh capture or a rerun.

**What fits.** The final file uses 16,773,120 bytes. This leaves 4,096 bytes for stdout, stderr and other files under the 16 MiB limit. The example fits with its prompts and summaries. As a deliberate failure test, add `"args": ["extra"]` to a copy of the case. This adds four seconds of warmup. The log alone would fill the entire allowance. The final write fails because the prompts have already used part of it. The previous checkpoint remains usable. A failed branch cannot provide a complete trajectory.

## Notices for linked code

Keep these compiler and C library notices with the example binaries. The [wasi-libc notices](licenses/wasi-libc.txt) include musl and cloudlibc. See also [compiler-rt and the LLVM exceptions](licenses/compiler-rt.txt) and the [Apache 2.0 license](licenses/Apache-2.0.txt). Forkfile uses Binaryen as an external build tool.
