# Pull-request benchmark bot

This service listens for trusted pull-request comments in the form:

```text
benchmarks run tpch_parquet/scale_factor=1/max_file_size=134217728/dictionary=pages/sorted=false
```

Each request may contain one or more datasets. The bot validates that every
dataset is available before building or deploying anything, creates an isolated
Kubernetes deployment with the requested capacity, runs every dataset against
the pull request's immutable base SHA, deploys the head SHA once, repeats the
same datasets in the same order, posts the combined comparison, and removes the
deployment. The optional `--instance-type` and `--nodes` arguments default to
`c5n.4xlarge` and 12 nodes. Node counts are limited to 60. Instance types come
from a supported catalog, and each catalog entry determines the node-filling
CPU and memory requests and limits used by its benchmark worker.

The bot creates one status comment for each accepted request and edits it in
place as the job moves from queued to running and then completed or failed. The
comment links back to the request and includes a compact metadata section with
queue, validation, compilation, Kubernetes provisioning, per-dataset benchmark,
and total timings. While a job runs, the same comment shows its current phase
and completed step count. Every bot response includes a collapsible usage
section documenting the available datasets, capacity controls, comparison and
configuration options, and operational limits.

In "Show full query output", failed queries include the first PR-head error on
the same line as their failure status. Error summaries collapse whitespace and
are limited to 300 characters, with an ellipsis for longer messages. Full errors
remain in the saved benchmark results. The complete comment is capped at 65,536
characters after HTML escaping; oversized query output is truncated with a notice
while retaining dataset summaries and run details.

```text
benchmarks run tpch_parquet/scale_factor=1/max_file_size=134217728/dictionary=pages/sorted=false tpch_parquet/scale_factor=10/max_file_size=134217728/dictionary=pages/sorted=false tpch_parquet/scale_factor=100/max_file_size=134217728/dictionary=pages/sorted=false --instance-type m5.2xlarge --nodes 6
```

By default, the bot compares against the pull request's configured base. Use
`--base main` to snapshot and compare against the current `main` commit instead:

```text
benchmarks run tpch_parquet/scale_factor=100/max_file_size=134217728/dictionary=pages/sorted=false --base main
```

Use `--iterations <count>` to set the number of measured iterations per query
for both the base and PR head. The count must be a positive safe integer and
defaults to 5. Each query also runs one warmup iteration, which is excluded
from the measured count. The count is saved with the job and retained across
controller restarts.

```text
benchmarks run clickbench_parquet/partition_start=0/partition_end=100 --base main --iterations 20
```

Use `-q <id>` (or `--query`/`--queries`) to run only some queries, on both the
base and PR head. Repeat it or comma-separate IDs; every requested dataset must
contain each query:

```text
benchmarks run tpch_parquet/scale_factor=1/max_file_size=134217728/dictionary=pages/sorted=false --base main -q q1 -q q8
```

Repeat `-c <key=value>` (or `--config <key=value>`) to apply DataFusion session settings to the PR
head only; the comparison base keeps its defaults:

```text
benchmarks run tpch_parquet/scale_factor=1/max_file_size=134217728/dictionary=pages/sorted=false --base main -c distributed.collect_dynamic_filters=false
```

Use `--shared-config <key=value>` to apply a setting to both the comparison base and PR head:

```text
benchmarks run tpch_parquet/scale_factor=100/max_file_size=134217728/dictionary=pages/sorted=false --shared-config datafusion.execution.target_partitions=128
```

## Architecture

- A persistent EC2 controller serializes jobs and keeps its Git mirror, Cargo
  registry, and Rust build artifacts on an EBS volume.
- Rust, Zig, and Cargo build tooling is installed directly on EC2. Untrusted
  compilation runs as a separate OS user in a systemd sandbox; the trusted
  controller uploads the resulting worker binary and performs Kubernetes
  operations.
- A human provisions a dedicated remote-benchmark foundation from the sibling
  [`benchmarks-remote/`](../benchmarks-remote/README.md) project. The bot
  consumes its cluster and dataset bucket but never creates, updates, or
  destroys them.
- SQLite on EBS stores seen comments and job state. GitHub remains the
  user-facing source of requests and results.
- Only trusted repository users can enqueue work.
- A dedicated private S3 bucket separates controller and worker artifacts from
  the human-managed dataset bucket.

The persistent machine may be stopped when idle without losing its EBS cache.
Benchmark worker nodes remain managed by EKS Auto Mode and scale independently.

See [docs/architecture.md](docs/architecture.md) for the execution and security
boundaries.

## Controller infrastructure

Provision a dedicated benchmark foundation from `benchmarks-remote/` before
deploying the controller. Copy these values from that foundation's Pulumi
outputs:

- `clusterName`
- `datasetBucketName`
- the ARN of the foundation's benchmark workload IAM role

Configure the controller stack without storing credentials in the repository:

```bash
pulumi stack init controller
pulumi config set aws:region us-east-1
pulumi config set clusterName your-benchmark-cluster
pulumi config set datasetBucketName your-dataset-bucket
pulumi config set benchmarkWorkloadRoleArn arn:aws:iam::YOUR_ACCOUNT:role/YOUR_BENCHMARK_WORKLOAD_ROLE
pulumi config set githubRepository datafusion-contrib/datafusion-distributed
pulumi config set sourceRepositoryUrl https://github.com/datafusion-contrib/datafusion-distributed.git
npm run bot-deploy
```

The authorized GitHub users are committed in
[`../authorized-github-logins.txt`](../authorized-github-logins.txt), with one
lowercase login per non-empty line.

By default the controller uses a subnet from the account's default VPC. Set
`controllerSubnetId` when it should use another public subnet. The security
group has no inbound rules; administration uses AWS Systems Manager Session
Manager.

Bot lifecycle and access commands use Optique and default to the `controller`
Pulumi stack. Select another stack with `--stack <name>` on any command:

```bash
npm run bot-deploy -- --stack controller
npm run bot-outputs -- --stack controller
npm run bot-session -- --stack controller
npm run bot-destroy -- --stack controller
```

`bot-session` opens an interactive AWS Systems Manager session; it uses the
caller's AWS configuration unless `--region <region>` is supplied. Deploy and
destroy accept `--yes` to skip Pulumi's confirmation prompt. All four commands
accept `--pulumi-bin <path>` and provide command-specific `--help`.

The deployment outputs `controllerPublicIp`, `controllerRoleArn`, and
`artifactBucketName`. A human must add the public IP as a `/32` to the benchmark
foundation's `kubernetesApiAllowedCidrs` and grant the role access to the
existing `benchmark-datafusion` namespace:

```bash
aws eks create-access-entry \
  --cluster-name your-benchmark-cluster \
  --principal-arn arn:aws:iam::YOUR_ACCOUNT:role/YOUR_CONTROLLER_ROLE

aws eks associate-access-policy \
  --cluster-name your-benchmark-cluster \
  --principal-arn arn:aws:iam::YOUR_ACCOUNT:role/YOUR_CONTROLLER_ROLE \
  --policy-arn arn:aws:eks::aws:cluster-access-policy/AmazonEKSAdminPolicy \
  --access-scope type=namespace,namespaces=benchmark-datafusion
```

These are foundation operations and intentionally remain outside this
repository's Pulumi program. Destroying the controller leaves the EKS cluster,
namespaces, datasets, and benchmark nodes untouched.

## GitHub authentication

The controller calls the GitHub REST API directly with a manually provisioned
`GH_TOKEN`. This project does not create a GitHub App or store the token in
Pulumi or AWS Secrets Manager.

After connecting to the controller through Session Manager, edit the protected
service environment file without placing the token in shell history:

```bash
sudoedit /var/lib/datafusion-pr-bot/controller.env
sudo systemctl restart datafusion-pr-bot
sudo systemctl status datafusion-pr-bot
```

Add `GH_TOKEN=...` on its own line. Use a fine-grained personal access token
restricted to the configured repository, with read access to pull requests and
repository metadata and read/write access to issues. The environment file is
mode `0600`; the token is available only to the trusted controller process and
is never forwarded to pull-request builds or benchmark pods.

Only users listed in `authorized-github-logins.txt` can enqueue benchmark jobs.
Authorization does not require the controller token to have repository contents
write access.

Replacing the EC2 instance creates a fresh environment file, so the token must
be configured again after replacement.

The controller bundle is compiled before deployment and installed root-owned;
the service does not install development dependencies or transpile TypeScript at
runtime. It invokes the bundled `datafusion-deploy.cjs` and
`datafusion-destroy.cjs` from `benchmarks-remote/dist/` directly with Node.js,
passing the release name and connection settings as command-line arguments.
Deployment also passes the requested worker capacity, isolated build wrapper,
source and target directories, and the bot's worker artifact bucket and prefix.

## Development

```bash
npm install
npm run build
npm test
```

## Iceberg benchmarks

The bot builds `datafusion-distributed-remote-worker --bin worker`
from each selected revision, using `datafusion/distributed-remote-worker/Cargo.toml`
or falling back to `benchmarks/remote-worker/Cargo.toml`. Both revisions must
contain that target. It supports
Parquet datasets and immutable Iceberg datasets, for example
`tpch_iceberg/scale_factor=1/max_file_size=134217728/dictionary=pages/sorted=false/target_file_size=67108864`,
using the same dataset arguments. Generate datasets directly at their final S3
locations using the source project's `dfbench prepare-*` commands before
requesting a benchmark. The bot validates the existing dataset prefix and
leaves table discovery to the shared harness; it does not generate or upload
datasets.
