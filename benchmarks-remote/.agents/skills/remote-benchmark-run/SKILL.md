---
name: remote-benchmark-run
description: Run and assess remote DataFusion Distributed benchmarks against an already deployed DataFusion, Trino, Spark, Ballista, or ClickHouse Kubernetes engine. Use when an agent needs to execute TPC-H, TPC-DS, ClickBench, selected queries, repeated iterations, debugging plans, result comparison, interruption recovery, or benchmark failure diagnosis.
---

# Remote Benchmark Run

Operate from `benchmarks-remote`. Benchmark execution is local and connects to the remote Kubernetes service through a temporary port-forward.

## Preconditions

1. Use the caller-selected `AWS_PROFILE`. Pass `--region <region>` to project commands when operating outside their `us-east-1` default; use `AWS_REGION` or `--region` for direct AWS CLI calls. Never hardcode an account, profile, or `aws-vault` wrapper.
2. Require an existing foundation, deployed engine, and completed dataset in S3. Do not deploy infrastructure, install an engine, or generate or upload data as part of a benchmark command.
3. Use literal dataset paths such as `tpch_parquet/scale_factor=10/max_file_size=134217728/dictionary=pages/sorted=false` or `clickbench_parquet/partition_start=0/partition_end=100`; never translate them to underscore aliases.

## Run

Select one supported engine:

```bash
npm run datafusion-bench -- tpch_parquet/scale_factor=10/max_file_size=134217728/dictionary=pages/sorted=false
npm run trino-bench -- tpch_parquet/scale_factor=10/max_file_size=134217728/dictionary=pages/sorted=false
npm run spark-bench -- tpch_parquet/scale_factor=10/max_file_size=134217728/dictionary=pages/sorted=false
npm run ballista-bench -- tpch_parquet/scale_factor=10/max_file_size=134217728/dictionary=pages/sorted=false
npm run clickhouse-bench -- tpch_parquet/scale_factor=10/max_file_size=134217728/dictionary=pages/sorted=false
```

Common options are:

```text
--iterations <number>
-q q1 -q q6 -q q21   # also --query/--queries, or comma-separated
--warmup true|false
-d                   # also --debug; 1 measured iteration unless --iterations is given
```

All progress, plans and comparisons go to stderr. With `-d`, each measured iteration (never the warmup) also prints its plan dump as one line on stdout, so it can be piped into `dfd plan` (see the `plan-dump` skill in DataFusion Distributed):

```bash
npm run datafusion-bench -- <dataset> -q q3 -d | dfd plan
```

Pass DataFusion config options only to `datafusion-bench`: they come from a local, gitignored `.df-bench.yaml` in the directory `npm run` is invoked from (or `--config-path <file>`), overridden by repeated `-c key=value` flags, e.g. `-c distributed.dynamic_task_count=true`. Inspect `npm run datafusion-bench -- --help` and `src/bin/datafusion-bench.ts` before changing defaults.

Config options are applied with `SET` on a worker session that lives as long as the worker, and are never reset between runs: an option set by an earlier run (yours or someone else's) stays in effect until it is set again or the deployment restarts. When comparing configurations, pass every option that differs explicitly on each run, including its default value on the baseline side, and confirm from the stored plans that the intended setting took effect.

The TypeScript engine CLI opens `localhost:9000`, runs the local client, and
cleans up the tunnel on exit. It does not upload results. Abrupt interruption
may leave the previous completed local results, which is acceptable.

## Assess results

Results are stored below the dataset's local `.results-remote/` directory and automatically compare with the previous completed run. Use `npm run compare` for an explicit local comparison.

For performance claims, prefer the full suite total. Treat a single run or isolated query as noisy; repeat a suspect query with enough iterations and compare the same workload and engine shape across revisions.

## Diagnose failures

- If the engine service is absent, use `$remote-engine-deployment`; do not add lazy deployment to the runner.
- If data is missing, use `$remote-datasets`; the runner discovers table formats from S3 listings before execution.
- If the port-forward fails, inspect the engine namespace, service, and pods with the generated kubeconfig.
- If a query fails, preserve the query error and inspect the relevant engine logs. Do not add a separate health-check system.

## Validate runner changes

Run:

```bash
npm run build
npm test
```

Then run at least one live query with one iteration and no warmup against each affected engine. Confirm the command exits successfully and leaves no listener on local port 9000.
