# Remote benchmarks

This directory contains the local benchmark clients and the infrastructure used
to run distributed benchmarks on Kubernetes.

- `src/bin/` contains the local TypeScript commands, including each engine's
  deploy, destroy, and benchmark entry points.
- `src/lib/` contains shared deployment mechanics, publishing, and benchmark
  support.
- `pulumi/` provisions the AWS and EKS foundation.
- `k8s/` contains the engine charts and measured worker resource settings.
- `engines/` contains runtime sources for engines that do not own their benchmark
  worker upstream.

## Source checkout

Use the [repository checkout layout](../README.md#checkout-layout). Benchmark
queries are read from the DataFusion Distributed checkout's `testdata/` directory,
and dataset tables are discovered in S3. No local dataset copy is required.

DataFusion deployments build the `worker` binary from that checkout's
`datafusion/distributed-remote-worker` crate (`datafusion-distributed-remote-worker`),
falling back to `benchmarks/remote-worker` when the first path is absent.
Iceberg is enabled by the worker itself. This keeps the
worker on the same DataFusion and DataFusion Distributed APIs as the revision
being benchmarked.

Engine deployment builds and publishes the worker through `src/lib/publishing.ts`.
The bot runs the build in its isolated service after fetching dependencies.

For a source worktree elsewhere, pass `--source-root` when deploying and
`--testdata-root` when benchmarking:

```bash
npm run datafusion-deploy -- --source-root ../datafusion-distributed-pr
npm run datafusion-bench -- tpch_parquet/scale_factor=1/max_file_size=134217728/dictionary=pages/sorted=false --testdata-root ../datafusion-distributed-pr/testdata
```

The foundation, engine workloads, datasets, and benchmark runs have independent
lifecycles. Benchmark commands never provision infrastructure, install engines,
upload datasets, or remove workloads.

## AWS authentication

The commands use the caller's AWS CLI credentials. For an AWS SSO profile,
authenticate and select it before running any npm or kubectl command:

```bash
export AWS_PROFILE=<your-sso-profile>
export AWS_REGION=us-east-1
aws sso login
aws sts get-caller-identity
```

Add the two `export` lines to `~/.zshrc` to make that profile and region the
defaults for AWS CLI calls in new zsh sessions. Project commands default to
`us-east-1`; pass `--region <region>` when operating in another region.
SSO sessions still expire, so rerun
`aws sso login` when AWS reports missing or expired credentials.

## Foundation lifecycle

Install dependencies and create the EKS cluster, buckets, registries, IAM
resources, and Kubernetes tenancy:

```bash
npm install
npm run foundation-deploy
```

The foundation remains deployed until it is explicitly destroyed:

```bash
npm run foundation-destroy
```

Foundation destruction removes all stack-owned resources, including datasets,
results, and published engine artifacts.

## Dataset lifecycle

Generate datasets directly at their final S3 locations using the DataFusion
Distributed checkout's `dfbench prepare-*` commands, with `--root` set to the
foundation's `datasetBucketName` output as `s3://<dataset-bucket>`. From that
source checkout:

```bash
cargo run -p datafusion-distributed-benchmarks --release -- \
  prepare-tpch --scale-factor 1 --root "s3://<dataset-bucket>"
```

`prepare-tpch`, `prepare-tpcds`, and `prepare-clickbench` write to a path under
`--root` that encodes every generation parameter and print it to stdout, e.g.
`s3://<dataset-bucket>/tpch_parquet/scale_factor=1/max_file_size=134217728/dictionary=pages/sorted=false`.
This repository's commands take the suffix after the bucket as the dataset
name, e.g. `tpch_parquet/scale_factor=1/max_file_size=134217728/dictionary=pages/sorted=false`.

To create an Iceberg dataset from an existing Parquet dataset:

```bash
cargo run -p datafusion-distributed-iceberg-benchmarks --release -- prepare \
  --input "testdata/tpch_parquet/scale_factor=1/max_file_size=134217728/dictionary=pages/sorted=false" \
  --output "s3://<dataset-bucket>/tpch_iceberg/scale_factor=1/max_file_size=134217728/dictionary=pages/sorted=false/target_file_size=67108864"
```

Regenerating an existing, complete dataset path is a no-op; any other non-empty
destination is rejected. The upstream generator writes Iceberg metadata and
manifests with their final S3 paths. This repository consumes those files
without parsing or rewriting them.

Dataset names are literal S3 prefixes such as
`tpch_parquet/scale_factor=10/max_file_size=134217728/dictionary=pages/sorted=false`
or `clickbench_parquet/partition_start=0/partition_end=100`. Table formats are
detected automatically from S3 directory listings. The DataFusion client
registers Iceberg tables through each table's `metadata.json`; other engine
clients currently support only Parquet datasets. SQL queries remain in the
source checkout's suite `queries/` directory (e.g. `testdata/tpch/queries`).
Results are saved locally under the selected dataset path, which is created as
needed.

Benchmark commands also accept short names predating this layout (e.g.
`tpch/sf10`, `tpcds/sf1`, `clickbench/0-100`) and resolve them to their current
equivalent; see `resolveDatasetAlias` in `src/lib/paths.ts`.

List the dataset paths that have finished generating in the bucket (their
`_SUCCESS` marker) with:

```bash
npm run list-datasets
```

From this development-tools checkout:

```bash
npm run datafusion-bench -- tpch_iceberg/scale_factor=1/max_file_size=134217728/dictionary=pages/sorted=false/target_file_size=67108864 -q q6 --iterations 1
```

This repository does not manage dataset lifecycle beyond listing and consuming
what already exists; generate or remove datasets from the source checkout or
directly in S3.

## Engine lifecycle

Each `<engine>-deploy` and `<engine>-destroy` npm command invokes its own
`src/bin/<engine>-deploy.ts` or `src/bin/<engine>-destroy.ts`. Options are parsed
with Optique; the engine is fixed by the command and takes no positional
argument. Shared lifecycle mechanics live in `src/lib/deployment.ts`.

Deploy only the engines needed for a benchmark session:

```bash
npm run datafusion-deploy
npm run trino-deploy
npm run spark-deploy
npm run ballista-deploy
npm run clickhouse-deploy
```

Pass `--deployment-name` to operate a separate named DataFusion release with the
same commands:

```bash
npm run datafusion-deploy -- --deployment-name my-datafusion
npm run datafusion-destroy -- --deployment-name my-datafusion
```

Each deploy command publishes any required engine artifacts and installs or
updates that engine's Helm release. The release and its EKS capacity remain
running across benchmark invocations until explicitly destroyed:

```bash
npm run datafusion-destroy
npm run trino-destroy
npm run spark-destroy
npm run ballista-destroy
npm run clickhouse-destroy
```

Helm upgrades are atomic and clean up failed revisions. Content-addressed
artifacts allow an interrupted deploy to be rerun safely. Engine and foundation
destroy commands are idempotent and can likewise be rerun after interruption.

## Running benchmarks

An engine and the requested dataset must already be deployed. Benchmark commands
only open a local Kubernetes port-forward and execute the local client.
DataFusion benchmarks default to `datafusion-<USER>` with dots replaced by hyphens,
matching the default deployment name.
Pass `--k8s-service` to override that selection.

```bash
npm run datafusion-bench -- tpch_parquet/scale_factor=1/max_file_size=134217728/dictionary=pages/sorted=false --iterations 1
npm run datafusion-bench -- tpch_parquet/scale_factor=1/max_file_size=134217728/dictionary=pages/sorted=false -c distributed.collect_dynamic_filters=false
npm run trino-bench -- tpch_parquet/scale_factor=1/max_file_size=134217728/dictionary=pages/sorted=false --iterations 1
npm run spark-bench -- tpch_parquet/scale_factor=1/max_file_size=134217728/dictionary=pages/sorted=false --iterations 1
npm run ballista-bench -- tpch_parquet/scale_factor=1/max_file_size=134217728/dictionary=pages/sorted=false --iterations 1
npm run clickhouse-bench -- tpch_parquet/scale_factor=1/max_file_size=134217728/dictionary=pages/sorted=false --iterations 1
```

DataFusion config options (`datafusion.*`, `distributed.*`) are read from the
`.df-bench.yaml` file in the directory `npm run` is invoked from when present,
or from the file given with `--config-path`. It holds flat `key: value` pairs,
applied in file order, and repeated `-c key=value` flags are applied last:

```yaml
datafusion.execution.target_partitions: 8
distributed.broadcast_joins: true
```

`distributed.dynamic_plan_remainder_replanning` only takes effect together with
`distributed.dynamic_task_count: true`. Metrics are collected by default; set
`distributed.collect_metrics: false` to turn them off. Unknown keys fail the
run.

Config options are applied with `SET` statements on the worker's session, which
is shared for the worker's whole lifetime, and nothing resets them between runs.
An option set by one run stays in effect for every later run on that worker
until another run sets it again or the deployment restarts. When comparing
configurations, pass every option that differs between runs explicitly to each
run (e.g. `-c some.option=default-value` for the baseline), never by omission.

Progress, plans and comparisons go to stderr. `-d`/`--debug` runs the warmup
and then a single measured iteration (unless `--iterations` is given), printing
each measured iteration's plan dump as one line on stdout for `dfd plan`:

```bash
npm run datafusion-bench -- tpch_parquet/scale_factor=1/max_file_size=134217728/dictionary=pages/sorted=false -q q3 -d | dfd plan
```

The repository `.npmrc` sets `loglevel=silent`, as npm otherwise prints its
`> script` banners to stdout. Pass `--loglevel=warn` to see npm's own warnings
and errors.

`--bucket` and `--k8s-cluster` default to the values in
`pulumi/.pulumi-outputs.json`. If that file is absent, run
`npm run foundation-deploy` to generate it or pass both options explicitly.

`--iterations` and `--time-secs` are both minimums. For example,
`--iterations 5 --time-secs 10` runs each query until it has completed at least
five measured iterations and at least ten seconds of measured wall-clock time.
Warmup is excluded from both minimums. Comparisons use the min latency for each
query and sum those per-query min values for `TOTAL`.

`npm run command -- <engine> -- <command> [arguments...]` runs a diagnostic
command in a worker pod. `npm run compare` compares locally stored result sets.

### Interrupting a run

Benchmark runs can be stopped with `Ctrl-C` or by terminating the local
command. The runner stops its port-forward before exiting. Results from the
previous completed run remain available when a benchmark is interrupted before
it writes new results.

Benchmark results remain under the dataset's local `.results-remote/` directory
and are not uploaded to S3.

## Kubectl access

The lifecycle scripts keep their kubeconfig at `k8s/.kubeconfig`. From this
directory, use it with normal kubectl commands:

```bash
export KUBECONFIG="$PWD/k8s/.kubeconfig"
kubectl get nodes
```

To add the cluster to the default user-wide kubeconfig instead, run:

```bash
aws eks update-kubeconfig --region us-east-1 --name datafusion-bench-eks
```

See [`pulumi/README.md`](./pulumi/README.md) for foundation details and
[`k8s/README.md`](./k8s/README.md) for Kubernetes workload details.

Sum task counts across successful iterations in a result directory with:

```bash
npm run sum-tasks -- /path/to/results
```

All lifecycle commands accept command-line options. Run a command with
`--help` to inspect its options, for example:

```bash
npm run datafusion-deploy -- --help
npm run datafusion-destroy -- --help
npm run foundation-deploy -- --help
```
