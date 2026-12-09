# Rampart Lab

A standalone test bench for `@nationaldesignstudio/rampart` - not wired
into the demo's request chain (no gateway, no backend). Everything runs
in your browser tab.

## Run it

Already running as part of the main stack (`docker compose up` from the
repo root) - open **http://localhost:8089**, or click "Open Rampart Lab"
from the demo page itself.

To run it standalone instead:

```bash
cd rampart-lab
npm install
npm run dev
```

Then open the printed URL (default `http://localhost:5174`).

## What it shows

Type (or pick a preset) in the Input panel. The middle panel shows
Rampart's detection pipeline at every stage:

- **Heuristic spans** - regex/validator-backed, always confidence 1.0
- **NER spans** - the model's output, before Rampart's own span-merging
- **Merged spans** - after merging, annotated KEEP or REDACT based on
  Rampart's default keep-list

The right panel shows the actual, live `guard.protect()` output -
exactly what a real integration would send over the wire.

Check "Show raw token tags" to see the model's literal per-token
`B-`/`I-` tags before any aggregation - this is what's most useful when
a merged span looks suspiciously wide: compare it against the raw tags
to see whether the model itself predicted that whole span, or whether
Rampart's merge logic bridged a gap the model never tagged.

## Why it's separate from the demo

`protect()` mutates Rampart's session table on every call (that's how it
keeps the same placeholder stable across turns). The main demo calls it
exactly once per submission to avoid burning through placeholder numbers
while you type; this lab calls it on every keystroke on purpose, because
seeing that mutation happen live is the point. Use "Reset session" to
start a fresh guard when the counters get noisy.

## Preset cases

The preset buttons marked in red reproduce two confirmed Rampart bugs -
see the main project's [README.md](../README.md#honest-limits) for the
full writeup and repro details.
