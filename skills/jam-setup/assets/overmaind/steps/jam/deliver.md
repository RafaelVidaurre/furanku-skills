# Deliver the accepted files

The toolkit copies everything the run stands on to the delivered folder and verifies each copy.

Run `jam run deliver <run>`. Done when it prints the delivery path. Report `{"delivered": "<path>"}`. After an interruption, read `jam run status <run>` before delivering again.

```flow
icon: package
iconColor: green
inputs:
  run: The exact Jam attempt as subject:attempt.
```
