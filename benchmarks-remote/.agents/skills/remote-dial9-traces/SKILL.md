---
name: remote-dial9-traces
description: Discover, download, and analyze dial9 Tokio runtime traces uploaded to S3 by remote DataFusion Distributed benchmark workers (poll spans, scheduling delays, worker utilization, queue depth, on-CPU stacks, mimalloc heap allocations, and per-query markers). Use when asked to inspect runtime behavior, bottlenecks, long polls, or allocations from a remote benchmark run.
---

# Remote dial9 Traces

Operate from `benchmarks-remote`. Every remote DataFusion worker deployed with
`npm run datafusion-deploy` runs with `dial9` enabled and uploads symbolized,
gzip-compressed trace segments to the foundation's ephemeral traces bucket
(14-day S3 lifecycle expiration).

## Preconditions

1. Use the caller-selected `AWS_PROFILE`. Never hardcode an account, profile, or
   bucket name.
2. Run `aws sts get-caller-identity`. If SSO has expired and `AWS_PROFILE` is
   set, run `aws sso login --profile "$AWS_PROFILE"` once; stop if
   authentication still fails.
3. Require `pulumi/.pulumi-outputs.json` with `tracesBucketName`.

## Finding traces in S3

Read the traces bucket from Pulumi outputs:

```bash
TRACES_BUCKET="$(jq -r '.tracesBucketName' pulumi/.pulumi-outputs.json)"
```

Segments use `dial9`'s Hive-partitioned key layout:

```text
s3://$TRACES_BUCKET/dial9-traces/version=1/date=<YYYY-MM-DD>/service=<deployment-name>/time=<HHMM>/instance=<pod-name>/boot=<boot-id>/<epoch>-<index>.bin.gz
```

List segments for a deployment (for example `datafusion-$USER` or
`datafusion-benchmark-bot`) on a given UTC date:

```bash
DATE="$(date -u +%Y-%m-%d)"
SERVICE="datafusion-${USER//./-}"
aws s3 ls --recursive "s3://$TRACES_BUCKET/dial9-traces/version=1/date=$DATE/service=$SERVICE/"
```

- Each worker pod has its own `instance=<pod-name>` partition and rotates every
  30s (`DIAL9_ROTATION_SECS=30`) or on `SIGTERM`/`SIGINT`.
- Record `date -u +%s` before and after `npm run datafusion-bench` to match the
  exact `<epoch>-<index>.bin.gz` segments (a full 22-query suite spans multiple
  30s segments, and `npm run datafusion-deploy` replaces pods with new
  `instance=` names and reset segment indices).
- Active query segments are typically 1–5 MiB compressed; idle segments are
  ~60–110 KiB.
- Only the coordinator pod that served the HTTP `/` request emits `QueryStart`,
  `QueryPlanCompleted`, and `QueryCompleted` custom events (with `query_id` set
  by `datafusion-bench`). To align a coordinator query window onto any other
  worker pod's trace, convert its monotonic timestamps using `clockOffsetNs`:
  `workerNs = coordNs + (coordTrace.clockOffsetNs - workerTrace.clockOffsetNs)`.

Download and decompress one or more segments to a local directory:

```bash
OUT="$(mktemp -d)"
aws s3 cp "s3://$TRACES_BUCKET/<key>.bin.gz" "$OUT/trace.bin.gz"
gunzip -f "$OUT/trace.bin.gz"
```

## Analyzing traces

Use the JS analysis scripts shipped in the locked `dial9` crate from the sibling
`datafusion-distributed` checkout:

```bash
DFD_ROOT="${DATAFUSION_DISTRIBUTED_ROOT:-$(cd ../../datafusion-distributed && pwd)}"
SKILLS="$(dirname "$(cargo metadata --manifest-path "$DFD_ROOT/Cargo.toml" --format-version 1 | jq -r '.packages[] | select(.name=="dial9") | .manifest_path')")/skills"
```

- `node "$SKILLS/dial9-toolkit/scripts/analyze.js" "$OUT/trace.bin"` — start
  here; runs setup diagnostics and prints worker utilization, long polls with
  symbolized on-CPU stacks, queue depth, kernel scheduling wait, and `mimalloc`
  heap allocation hotspots.
- `node "$SKILLS/dial9-red-flags/scripts/red_flag_scan.js" "$OUT/trace.bin"` —
  automated health checks (`long-poll`, `sched-delay`, `worker-imbalance`,
  `queue-depth`, `task-leak`, `blocking-calls`).
- `node "$SKILLS/dial9-diagnose-long-poll/scripts/diagnose_long_poll.js" "$OUT/trace.bin" --top 5` —
  calibrates long polls against `3× p99` and breaks down on-CPU stacks.
- `node "$SKILLS/dial9-zoom-window/scripts/zoom.js" "$OUT/trace.bin" <centerMs> [halfMs]` —
  cross-worker poll timeline and per-worker busy %.
- `parseTrace(filePath)` in `$SKILLS/dial9-toolkit/scripts/trace_parser.js` —
  async (returns a `Promise`) and takes a file path string (not a `Buffer`).
  Custom events live in `trace.customEvents` (`QueryStart`,
  `QueryPlanCompleted`, `QueryCompleted` with `fields.query_id`,
  `fields.plan_us`, `fields.elapsed_us`, `fields.row_count`). Runtime events
  live in `trace.events` and use `ev.eventType` (`0 = PollStart`,
  `1 = PollEnd`, `2 = WorkerPark`, `3 = WorkerUnpark`, exported as
  `EVENT_TYPES`). CPU samples live in `trace.cpuSamples` (`callchain` of hex
  addresses), and `trace.callframeSymbols.get(addr)` returns either
  `{ symbol, location }` or an array of `{ symbol, location }` for inlined
  frames.
- When `dial9` shows multi-hundred-ms or multi-second 0% CPU gaps across
  workers, pair it with `npm run datafusion-bench -- <dataset> -q <id> -d` to
  inspect per-stage S3 scan metrics (`time_elapsed_opening`,
  `time_elapsed_scanning_until_data`, `output_rows_skew`) and see what blocked
  execution.

## Interactive viewer

`dial9 serve` reads the S3 bucket directly with a date/service/time/pod picker
and optional on-demand flamegraph aggregation across pods:

```bash
dial9 serve --local --bucket "$TRACES_BUCKET" --prefix dial9-traces --agg
```

## Showing findings to the user

- **Hand off the viewer first** with one copyable `bash` block for
  `dial9 serve --local --bucket <bucket> --prefix dial9-traces --agg` using the
  resolved bucket name.
- **One command per fenced `bash` block** with real paths/keys (never
  `<trace>` placeholders).
- **Paste the raw output, not a description of it.** Show the exact lines from
  `analyze.js`, `red_flag_scan.js`, `diagnose_long_poll.js`, or `zoom.js` that
  carry the finding, trimmed with `...` where lines are skipped.

## Things worth knowing

- On EKS Auto Mode, on-CPU perf sampling (`99` Hz), `Dial9Allocator<MiMalloc>`
  heap sampling (`512` KiB rate, `DIAL9_MEMORY_TRACK_LIVESET=false`), Tokio
  poll/wake/queue-depth events, and custom query events are captured. Off-CPU
  kernel scheduling samples (`[no-scheduling-events]`) are unavailable unless
  `perf_event_paranoid <= 1` on the host node.
- DataFusion's `SpawnedTask`/`JoinSet` tasks get wake tracking through a
  `JoinSetTracer`, but appear under the viewer's `uninstrumented` issue filter;
  ignore that filter for them.
- `datafusion-deploy` waits for pods to start, then segments appear in S3 after
  the first 30s rotation window.
