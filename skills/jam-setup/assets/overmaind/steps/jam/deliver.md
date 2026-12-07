# Deliver the accepted files

Copies the run's accepted files to the delivered folder and checks every copy.

Run `jam run deliver <run>`; it copies everything the run stands on to the delivered root and verifies each copy.

Done when it prints the delivery path. Report `{"delivered": "<path>"}`. After an interruption, read `jam run status <run>` before delivering again.

```flow
icon: package
iconColor: green
inputs:
  run: The exact Jam attempt as subject:attempt.
```
