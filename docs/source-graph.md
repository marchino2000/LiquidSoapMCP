# Reading a Liquidsoap source graph

This document explains the output of the `visualize_script_sources` MCP tool. Use it as a reference when interpreting the Mermaid diagrams the tool produces.

Under the hood the tool runs `liquidsoap --describe-sources` (an `EXPERIMENTAL` flag) inside the official `savonet/liquidsoap` Docker image, then parses the resulting tree into a Mermaid diagram. Every node and label below comes directly from that compiler-emitted graph — no MCP-side guessing.

## What the diagram represents

Liquidsoap composes audio sources into a **directed acyclic graph (DAG)** of operators that ends at one or more **outputs**. Each operator is a node. Each edge means "feeds audio to". `liquidsoap --describe-sources` resolves the script after type-checking and a brief (~0.1 s) runtime warm-up, then dumps the operator graph **per clock**.

### Clocks

A Liquidsoap script can run multiple **clocks** — independent timelines. The most common reason to have more than one is `buffer(...)`: it intentionally decouples an upstream timeline from the downstream one. The graph dump groups operators by the clock they belong to, but the diagram flattens those groupings because Mermaid does not have a native concept of clock subgraphs. Each clock typically has one or more outputs as roots; you can read clock membership back from the operator names (`*_buffer_*.consumer` belongs to its own inner clock, etc.).

### Roots

Every root in the Mermaid diagram is something that drives a clock — i.e. an `[output]`. A script with one icecast output and one file output yields two roots on the main clock; each `buffer(...)` adds an internal `*.consumer` root on its own clock.

## Node labels

Each node renders as:

```
name
kind
```

`name` is the operator's id (either the explicit `id=...` you passed, or an auto-generated one such as `crossfade`, `mksafe`, `safe_blank`). `kind` is the operator's **activation category** as classified by Liquidsoap.

### Activation categories

| Label | Meaning | Typical examples |
|---|---|---|
| `output` | Sink. Consumes audio and writes it to an external destination. Each output drives its clock. | `output.icecast`, `output.file`, `output.dummy`, the internal `*_buffer_*.consumer` writer ends |
| `active` | Self-driving producer. Reads from outside Liquidsoap (network socket, OS pipe, sound card) and pushes samples into the graph every tick. | `input.http`, `input.harbor`, `input.alsa` |
| `passive` | Pure transformer. Only produces samples when something downstream pulls. Most operators in a script are passive. | `crossfade`, `amplify`, `mksafe`, `switch`, `fallback`, `request.queue`, `source.dynamic`, `buffer` (the read end), playlists, single |
| `external activation` | Node whose activation is driven by another clock — typical for singletons shared between clocks (e.g. the inner `cross` operator of a buffered crossfade chain). | `cross` inside a buffered replacement chain |

The compiler may emit additional tags in edge cases or future versions (the flag is marked `EXPERIMENTAL`):

- `infallible` — appears in some builds where the source is guaranteed non-blank.
- `dynamic` — sometimes shown on `source.dynamic` wrappers; on 2.4.x they currently render as `passive`.
- `singleton` — used for shared-instance operators; the same nodes often show up as `external activation` in 2.4.x.
- Compound tags joined by `,` for nodes that match multiple categories.

The four load-bearing ones — `output`, `active`, `passive`, `external activation` — are what you will see on real scripts on 2.4.x. The rest are version-specific edge cases. If you ever see a tag you don't recognise, treat it as informational; the graph topology is the authoritative bit.

### What the labels do *not* tell you

These are orthogonal properties Liquidsoap tracks but does not put in the bracket. They show up elsewhere:

- **Fallible / infallible** — whether the source may momentarily produce no audio. Surfaced by `liquidsoap --check` and by `validate_script_syntax`. A fallible source feeding an output is a hard error; wrap it in `mksafe(...)` first.
- **Self-sync** — whether the source provides its own time reference (e.g. an Icecast input pacing the network). Shown by `--describe-clocks` (`self_sync: false/true`).
- **Clock membership** — which clock a node runs on. Shown by the `Clock X:` headers in the raw `--describe-sources` output; flattened in the Mermaid view.

## Edges

The Mermaid diagram uses two edge styles:

- **Solid arrow** (`-->`) — a real parent-to-child relationship in the operator tree. The parent pulls audio from the child.
- **Dashed arrow with `ref` label** (`-.->|ref|`) — a back-reference. Liquidsoap's tree dump uses `(*)` to mean "this node is the same instance as one drawn earlier in the tree", which happens when an operator is shared between two parents (for example, `out_recording` and `out_icecast` both feeding from the same `radio_safe` subtree).

Back-reference targets always point at the **canonical** node (the first time that operator appeared). That keeps the diagram a DAG without duplicating large subtrees.

## A worked example: `buffer()`

`buffer(...)` is the operator that most often confuses readers because it appears in the diagram as **two nodes**:

- `live_buffer_1 [passive]` — the **read end**. Downstream operators (the switch, the icecast output) pull from this on the main clock.
- `live_buffer_1.consumer [output]` — the **write end**. An internal sink that runs on its own independent clock, pulls the upstream `input.http`, and pushes samples into the shared ring buffer.

They are the same physical buffer, but the producer and consumer sit on different clocks, so the compiler models them as two distinct nodes. This is exactly the cross-clock decoupling the buffer is for: the input keeps filling at network pace while the icecast output drains at audio-clock pace.

The same pattern applies to every `buffer(...)` in a script. If you see N buffers, expect N extra `*.consumer` outputs in the graph.

## A worked example: `mksafe(...)`

`mksafe(s)` is a thin user-facing wrapper, but the resolved graph expands it into three nodes:

- A `mksafe` (or user-named) `[passive]` node — the wrapper itself.
- An `insert_initial_track_mark [passive]` child — inserts a synthetic track boundary at startup.
- A `safe_blank [passive]` child — the silence fallback the wrapper falls through to when the inner source is unavailable.

The same `safe_blank` instance often appears under multiple parents inside the wrapper — that's where the dashed `ref` edges come from. This is the operator topology the audio clock actually walks; the `mksafe(...)` call site is just sugar.

## A worked example: `crossfade(...)` / `amplify(...)`

These too expand internally:

- `crossfade(...)` becomes a `cross [passive]` (or `[external activation]` when used cross-clock) plus `metadata_deduplicate` and `track_metadata_deduplicate` siblings.
- `amplify(...)` becomes a `track_audio_amplify [passive]` plus a `metadata_deduplicate` for its metadata override channel.

You will see the internal nodes appear as siblings of the user-written name in the diagram. They are intentional — they are how Liquidsoap implements metadata-correct dynamics.

## When the diagram is empty or missing parts

`--describe-sources` runs the script for ~0.1 s before dumping. That has two consequences:

1. **Type errors and parse errors abort the dump.** The tool falls back to a "could not produce graph" report and points you at `validate_script_syntax`.
2. **Fallible sources** (sources that can momentarily produce no audio) feeding outputs trigger `Error 7: That source is fallible.` Wrap them with `mksafe(...)` and re-run.
3. **Subtle late initialisation.** A source created by a `thread.run(delay=..., ...)` callback that fires after the 0.1 s window will not appear. Increase `dump_delay` (the tool's parameter) if you suspect this.

The tool's output report also surfaces the underlying Liquidsoap exit code and error blocks so you can debug from there.

## See also

- `liquidsoap --help | grep describe` — the upstream flags this tool depends on.
- `liquidsoap --describe-clocks` — a complementary dump that emphasises clock relationships instead of operator parentage. Not currently exposed by the MCP, but easy to add.
- [Liquidsoap sources documentation](https://www.liquidsoap.info/doc-2.4.3/sources.html) — upstream conceptual model of sources, clocks, and operators.
