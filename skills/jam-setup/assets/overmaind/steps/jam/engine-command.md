# The engine adapter provides a command

Checks whether the project's engine can run a given command.

The toolkit reports whether the engine adapter provides `command`, and takes `kind` when one is given: exit 0 when it does, 1 when it does not or no adapter is set. Any other status is an error to fix, not an answer.

```flow
icon: gear
iconColor: gray
check: [node, tools/jam/jam.mjs, engine, supports]
inputs:
  command: The adapter command, as `jam engine show` names it.
  kind: The kind the command must take, as `jam engine import --kind` names it, or null for any.
```
