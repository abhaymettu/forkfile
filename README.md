# Forkfile

**Send someone a running simulation at the next decision. They can try their own answers offline, without replaying the warmup.**

[Quickstart](#quickstart) · [Bring your own model](GUIDE.md#capture-an-existing-program) · [How it works](FORMAT.md) · [Measurements](docs/timing.md)

<p>
  <picture>
    <source media="(max-width: 767px)" srcset="docs/hero-small.svg">
    <img src="docs/hero.svg" alt="One EPANET tank history branches at midnight. By 03:00 the tank reaches 127.99 ft with the pump running, 111.91 ft on automatic and 105.84 ft with it off.">
  </picture>
</p>

**Start at the question.** In this example EPANET has finished 4,059 hydraulic solves over 14 days. The file opens at midnight with pump 9 waiting for your call.

**Keep the history.** Each answer gets its own copy of the open tank log. The first 5,424 bytes are identical. The rest depends on what you choose.

**Pass it on.** [Make one decision and send the next](GUIDE.md#pass-on-the-next-question). The next person needs only the new file, the reader and Node.js.

## Quickstart

With **Node.js 22+** and Git, run the three pump settings in a fresh checkout. There are no npm dependencies. A checkpoint contains executable code, so only run files you trust.

```sh
git clone https://github.com/abhaymettu/forkfile.git
cd forkfile
node forkfile.mjs compare examples/pump.fork -o plans
```

Look for these lines in the output, in order for `stop`, `run` and `auto`.

```text
03:00 | tank 2 105.84 ft | 0 US gal pumped | 0.00 kWh
03:00 | tank 2 127.99 ft | 331951 US gal pumped | 288.33 kWh
03:00 | tank 2 111.91 ft | 90933 US gal pumped | 74.75 kWh
```

Try a speed of your own, change it, then go back. Use a new output directory each time you run a comparison.

```sh
printf 'speed=0.953\nspeed=1.025\nspeed=0.953\n' |
  node forkfile.mjs compare examples/pump.fork --stdin -o speeds
cmp speeds/1/files/tank.csv speeds/3/files/tank.csv
```

The tank ends at **125.84 ft**, then **129.10 ft**, then **125.84 ft**. The last command prints nothing when the two histories match.

## Make a checkpoint

Forkfile runs a [subset of WASI Preview 1](FORMAT.md#host-contract). Build your program for wasm32, print a question and read the answer from standard input. With Binaryen’s `wasm-opt` installed, [capture the unanswered read](GUIDE.md#capture-an-existing-program). The model needs no save or load code.

The file carries the program, suspended call stack, memory, random state and virtual files. Memory can include old inputs and deleted data. Only use data you can share. Native processes, sockets and threads are outside the [supported profile](FORMAT.md#limits-and-checks).

## Check the result

Run `node tests/check.mjs` for the offline suite. The [build tests](GUIDE.md#reproduce-and-measure) also compare continuations with uninterrupted runs. The [timing study](docs/timing.md) shows when parallel replay was faster.

## License

[MIT](LICENSE) for Forkfile. The examples include [EPANET, Physac and compiler runtime code under their own licenses](examples/README.md#notices-for-linked-code). Keep the notices with redistributed examples.
