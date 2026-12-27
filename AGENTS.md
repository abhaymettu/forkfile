# Working on Forkfile

A collaborator should be able to receive a running simulation as one file, go offline, and explore a different future from the moment that mattered. Prioritize the recipient on a second machine. The sender can prepare the simulation once. A developer introducing another simulation should not have to implement state serialization.

Each branch owns its writes, inputs, file cursors and random state. Opening the original again must reproduce the same starting point. Make unsupported state explicit before promising a snapshot. Never silently start the computation over. Show what the artifact contains and what the recipient still needs.

Build with original or properly licensed public inputs and private, disposable data. Use the smallest credible runtime boundary. Treat runnable files as programs. Use explicit execution, a minimal isolated environment and no ambient access to the host, network or credentials. Never collect unrelated machine state.

Compare continuations to uninterrupted executions at the same input points. Measure capture, storage, transfer requirements and startup separately from simulation cost. Preserve failures. Keep independent examples separate from engineering fixtures. Keep internal evidence outside the repo. No release or public action.
