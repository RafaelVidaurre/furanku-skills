# The engine adapter provides a command

The toolkit reports whether the project's engine adapter provides a command for a kind of asset.

It exits 0 when the adapter provides `command` for `kind`, and 1 when it does not or no adapter is set. Any other exit status is an error to fix, not an answer.

```flow
icon: gear
iconColor: gray
check: [node, tools/jam/jam.mjs, engine, supports]
inputs:
  command: The adapter command, as `jam engine show` names it.
  kind: The kind the command must take, as `jam engine import --kind` names it, or null for any.
```
