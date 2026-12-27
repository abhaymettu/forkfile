# Sending a simulation at the moment of choice

At midnight in a water network simulation, the tank is at 119.9320 feet. I want to know whether to leave the pump on for the next three hours. I can send you a chart of what happened when I tried it. What would I have to send for you to try a speed I never thought of?

I built Forkfile to put that moment in a file. In the [pump example](../examples/README.md), EPANET has already spent 14 simulated days on automatic control and solved the network 4,059 times. You can open the file on another machine, disconnect and take it from midnight.

## The open file matters

The program has a log called `tank.csv` open for writing. Its cursor is 5,424 bytes in. I want you to keep that history, add the next three hours and still be able to go back and do it again.

I compile the simulation to WebAssembly and have it ask for a decision through standard input. When it tries to read an answer I haven't supplied, Forkfile saves the suspended calls, memory, program and virtual files. That includes the position of the cursor. Each answer gets its own copy. I didn't have to teach EPANET how to save itself.

You can see the difference by 03:00. Keep the pump off and the tank drops to 105.84 feet. Run it and the tank rises to 127.99 feet at a cost of 288.33 kWh. Leave it on automatic and the pump starts at 02:12:44. The tank ends at 111.91 feet.

## When would I send the program and let you start over?

I tried the handoff with a different simulation, a classroom orbital survey built with REBOUND. It follows 6,561 probes for 72 simulated hours before the first decision. I changed two earlier maneuvers with every delivery. On the receiving end a Mac tried eight choices for the last maneuver.

Replay had a good case here. The Mac could share one compiled program across eight workers and start all eight flights at once. Forkfile used four workers, and I charged it for preparing the first checkpoint. I timed the whole exchange from a Linux machine through confirmation that all eight results were written and checked.

I ran three sequences with different plans for each kind of recipient. With a fresh connection and an empty directory each time, Forkfile pulled ahead on delivery five, five and six. By delivery twelve the median saving was 9.571 seconds. All three sequences favored sending the checkpoint.

Then I let the recipient keep the connection and the replay workers alive. The next set of instructions took a median of five bytes. I was sending about 636 kB to save the recipient the trouble of running those instructions.

One sequence never caught up. The other two pulled ahead on deliveries eleven and nine. The median saving after twelve was 0.925 seconds. When I counted the work lost to refused connections and restarted sequences, replay came out ahead by 0.944 seconds. I'd keep the workers running for that collaborator.

## How much history comes along?

I tried a simulated heater with a long temperature log. The checkpoint took about 8.79 MB per delivery. Even a returning recipient needed the whole thing each time. Replay won at every measured point through four deliveries.

The [timings and calculation](../docs/timing.md) cover both models, all three sequences and the interrupted attempts. These are measurements on one link. A simulator with its own restart facility gives you another option worth timing.

## Try a different pump speed

[Run the pump example](../README.md#quickstart) with Node.js 22 or newer. Give it a speed of 0.953, change it to 1.025 and go back to 0.953. The two runs at the same speed produce identical logs. If you have more than one question, you can [answer the first and pass the next along](../GUIDE.md#pass-on-the-next-question).

Forkfile handles a [subset of WASI](../FORMAT.md). A checkpoint contains executable code and can carry old inputs in memory. Use trusted programs and data you can share.
