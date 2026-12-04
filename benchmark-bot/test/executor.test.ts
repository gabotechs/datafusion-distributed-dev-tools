import assert from "node:assert/strict";
import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  readdirSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import type { Job } from "../src/database.js";
import {
  BenchmarkExecutor,
  safeDatasetPath,
  type ExecutorConfig,
} from "../src/executor.js";
import {
  LocalProcessRunner,
  type ProcessRunner,
  type RunOptions,
  type RunResult,
} from "../src/process.js";

const JOB: Job = {
  id: 7,
  statusCommentId: 99,
  commentId: 10,
  repository: "owner/repository",
  pullRequestNumber: 12,
  pullRequestUrl: "https://example.invalid/pull/12",
  requestedBy: "maintainer",
  datasets: ["tpch/sf1"],
  benchmarkInstanceType: "m5.2xlarge",
  benchmarkNodeCount: 12,
  benchmarkIterations: 5,
  baseKind: "pull-request",
  baseSha: "a".repeat(40),
  headSha: "b".repeat(40),
  status: "running",
  error: null,
  createdAt: "2026-08-10T00:00:00.000Z",
  updatedAt: "2026-08-10T00:00:00.000Z",
  attemptCount: 1,
};

const NOOP_PROCESSES: ProcessRunner = {
  async run(): Promise<RunResult> {
    return { exitCode: 0, stdout: "", stderr: "" };
  },
};

function fixture(): { root: string; config: ExecutorConfig } {
  const root = mkdtempSync(path.join(tmpdir(), "benchmark-executor-"));
  const outputs = path.join(root, "outputs.json");
  writeFileSync(
    outputs,
    JSON.stringify({
      clusterName: "cluster",
      datasetBucketName: "bucket",
      artifactBucketName: "artifacts",
    }),
  );
  return {
    root,
    config: {
      repositoryUrl: "https://example.invalid/repository.git",
      sourceRoot: path.join(root, "datafusion-distributed"),
      foundationOutputsFile: outputs,
      harnessRoot: path.join(
        root,
        "datafusion-distributed-dev-tools/benchmarks-remote",
      ),
      kubeconfig: path.join(root, "kubeconfig"),
      region: "us-east-1",
    },
  };
}

test("checks out and deploys base then head through the shared harness", async () => {
  const { config } = fixture();
  const events: string[] = [];
  class RecordingExecutor extends BenchmarkExecutor {
    override async checkoutRevision(sha: string) {
      events.push(`checkout:${sha[0]}`);
    }
    override async prepareDatasetLayout(dataset: string): Promise<void> {
      events.push(`prepare-dataset:${dataset}`);
    }
    override async deploy(
      _outputs: Parameters<BenchmarkExecutor["deploy"]>[0],
      job: Job,
    ): Promise<void> {
      events.push(
        `deploy:${job.benchmarkInstanceType}:${job.benchmarkNodeCount}`,
      );
    }
    override async runBenchmark(
      dataset: string,
      resultName: string,
      iterations: number,
      configs: readonly string[] = [],
      queries: readonly string[] = [],
    ): Promise<void> {
      events.push(
        `run:${dataset}:${resultName}:${iterations}:${configs.join(",")}:${queries.join(",")}`,
      );
    }
    override async compareResults(dataset: string): Promise<string> {
      events.push(`compare:${dataset}`);
      return `comparison:${dataset}`;
    }
    override async cleanupDeployment(): Promise<void> {
      events.push("cleanup-deployment");
    }
  }

  const datasets = ["tpch/sf1", "tpch/sf10"];
  const progress: string[] = [];
  const result = await new RecordingExecutor(config, NOOP_PROCESSES).execute(
    {
      ...JOB,
      datasets,
      benchmarkIterations: 20,
      sharedConfigs: [
        "datafusion.execution.target_partitions=128",
        "datafusion.execution.batch_size=8192",
      ],
      headConfigs: [
        "distributed.collect_dynamic_filters=false",
        "distributed.max_tasks_per_stage=8",
      ],
      benchmarkQueries: ["q1", "q8"],
    },
    async ({ step, totalSteps, message }) => {
      progress.push(`${step}/${totalSteps}:${message}`);
    },
  );

  assert.equal(
    result.comparison,
    datasets.map((dataset) => `comparison:${dataset}`).join("\n\n"),
  );
  assert.deepEqual(
    result.timings.baseBenchmarks.map(({ dataset }) => dataset),
    datasets,
  );
  assert.deepEqual(
    result.timings.headBenchmarks.map(({ dataset }) => dataset),
    datasets,
  );
  assert.deepEqual(progress, [
    "1/10:Checking out the base revision",
    "2/10:Validating all requested datasets",
    "3/10:Deploying the base revision",
    "4/10:Benchmarking base: tpch/sf1",
    "5/10:Benchmarking base: tpch/sf10",
    "6/10:Checking out the PR-head revision",
    "7/10:Deploying the PR-head revision",
    "8/10:Benchmarking PR head: tpch/sf1",
    "9/10:Benchmarking PR head: tpch/sf10",
    "10/10:Destroying the benchmark deployment",
  ]);
  assert.deepEqual(events, [
    "checkout:a",
    "prepare-dataset:tpch/sf1",
    "prepare-dataset:tpch/sf10",
    "deploy:m5.2xlarge:12",
    "run:tpch/sf1:datafusion-benchmark-base:20:datafusion.execution.target_partitions=128,datafusion.execution.batch_size=8192:q1,q8",
    "run:tpch/sf10:datafusion-benchmark-base:20:datafusion.execution.target_partitions=128,datafusion.execution.batch_size=8192:q1,q8",
    "checkout:b",
    "deploy:m5.2xlarge:12",
    "run:tpch/sf1:datafusion-benchmark-head:20:datafusion.execution.target_partitions=128,datafusion.execution.batch_size=8192,distributed.collect_dynamic_filters=false,distributed.max_tasks_per_stage=8:q1,q8",
    "compare:tpch/sf1",
    "run:tpch/sf10:datafusion-benchmark-head:20:datafusion.execution.target_partitions=128,datafusion.execution.batch_size=8192,distributed.collect_dynamic_filters=false,distributed.max_tasks_per_stage=8:q1,q8",
    "compare:tpch/sf10",
    "cleanup-deployment",
  ]);
});

test("stops before deployment when dataset validation fails", async () => {
  const { config } = fixture();
  const events: string[] = [];
  class ValidationExecutor extends BenchmarkExecutor {
    override async checkoutRevision(): Promise<void> {
      events.push("checkout");
    }
    override async prepareDatasetLayout(dataset: string): Promise<void> {
      events.push(`validate:${dataset}`);
      if (dataset === "tpch/sf10") throw new Error("dataset unavailable");
    }
    override async deploy(): Promise<void> {
      events.push("deploy");
    }
    override async cleanupDeployment(): Promise<void> {
      events.push("cleanup");
    }
  }

  await assert.rejects(
    new ValidationExecutor(config, NOOP_PROCESSES).execute({
      ...JOB,
      datasets: ["tpch/sf1", "tpch/sf10", "tpch/sf100"],
    }),
    /dataset unavailable/,
  );
  assert.deepEqual(events, [
    "checkout",
    "validate:tpch/sf1",
    "validate:tpch/sf10",
    "cleanup",
  ]);
});

test("uses the shared named deployment command for deploy and cleanup", async () => {
  const { config } = fixture();
  const calls: Array<{
    program: string;
    arguments_: readonly string[];
    options: RunOptions | undefined;
  }> = [];
  const processes: ProcessRunner = {
    async run(program, arguments_, options): Promise<RunResult> {
      calls.push({ program, arguments_, options });
      return { exitCode: 0, stdout: "", stderr: "" };
    },
  };
  const executor = new BenchmarkExecutor(config, processes);
  const outputs = {
    clusterName: "cluster",
    datasetBucketName: "datasets",
    artifactBucketName: "artifacts",
  };

  await executor.deploy(outputs, JOB);
  await executor.cleanupDeployment(outputs);

  assert.equal(calls[0]?.program, "node");
  assert.equal(calls[1]?.program, "node");
  assert.equal(
    calls[0]?.arguments_[0],
    path.join(config.harnessRoot, "dist", "datafusion-deploy.cjs"),
  );
  assert.equal(
    calls[1]?.arguments_[0],
    path.join(config.harnessRoot, "dist", "datafusion-destroy.cjs"),
  );
  assert.equal(calls[0]?.options?.cwd, config.harnessRoot);
  const args = calls[0]!.arguments_;
  assert.ok(!args.includes("datafusion"));
  assert.ok(!calls[1]!.arguments_.includes("datafusion"));
  for (const [flag, expected] of [
    ["--deployment-name", "datafusion-benchmark-bot"],
    ["--nodes", "12"],
    ["--instance-type", "m5.2xlarge"],
    ["--worker-cpu", "7"],
    ["--worker-memory", "28Gi"],
    ["--artifact-bucket", "artifacts"],
    ["--build-wrapper", "/usr/local/sbin/datafusion-pr-build"],
    ["--source-root", config.sourceRoot],
    ["--outputs-file", config.foundationOutputsFile],
  ]) {
    assert.equal(args[args.indexOf(flag!) + 1], expected, flag);
  }
  assert.equal(calls[0]?.options?.env, undefined);
  assert.ok(calls[1]!.arguments_.includes("--deployment-name"));
  assert.ok(!calls[1]!.arguments_.includes("--build-wrapper"));
  assert.equal(calls[1]?.options?.allowFailure, true);
});

test("fetches and checks out each immutable revision in the adjacent clone", async () => {
  const { config } = fixture();
  const calls: Array<{ program: string; arguments_: readonly string[] }> = [];
  const processes: ProcessRunner = {
    async run(program, arguments_): Promise<RunResult> {
      calls.push({ program, arguments_ });
      return { exitCode: 0, stdout: "", stderr: "" };
    },
  };

  await new BenchmarkExecutor(config, processes).checkoutRevision(JOB.baseSha);

  assert.deepEqual(calls, [
    {
      program: "git",
      arguments_: [
        "-C",
        config.sourceRoot,
        "remote",
        "set-url",
        "origin",
        config.repositoryUrl,
      ],
    },
    {
      program: "git",
      arguments_: [
        "-C",
        config.sourceRoot,
        "fetch",
        "--force",
        "--no-tags",
        "origin",
        JOB.baseSha,
      ],
    },
    {
      program: "git",
      arguments_: [
        "-C",
        config.sourceRoot,
        "checkout",
        "--detach",
        "--force",
        JOB.baseSha,
      ],
    },
  ]);
});

test("runs benchmarks against the shared deployment and adjacent testdata", async () => {
  const { config } = fixture();
  let arguments_: readonly string[] = [];
  const processes: ProcessRunner = {
    async run(_program, runArguments): Promise<RunResult> {
      arguments_ = runArguments;
      return { exitCode: 0, stdout: "", stderr: "" };
    },
  };

  await new BenchmarkExecutor(config, processes).runBenchmark(
    "tpch/sf1",
    "datafusion-benchmark-head",
    20,
    ["distributed.collect_dynamic_filters=false"],
    ["q1", "q8"],
  );

  const argument = (name: string): string | undefined =>
    arguments_[arguments_.indexOf(name) + 1];
  assert.equal(argument("--k8s-service"), "datafusion-benchmark-bot");
  assert.equal(argument("--iterations"), "20");
  assert.equal(argument("--warmup"), "true");
  assert.equal(
    argument("--testdata-root"),
    path.join(config.sourceRoot, "testdata"),
  );
  assert.equal(argument("--result-name"), "datafusion-benchmark-head");
  assert.equal(
    argument("--config"),
    "distributed.collect_dynamic_filters=false",
  );
  assert.deepEqual(
    arguments_.flatMap((value, index) =>
      arguments_[index - 1] === "--query" ? [value] : [],
    ),
    ["q1", "q8"],
  );
});

test("reads comparison output directly from the shared client", async () => {
  const { config } = fixture();
  let options: RunOptions | undefined;
  const processes: ProcessRunner = {
    async run(_program, _arguments, runOptions): Promise<RunResult> {
      options = runOptions;
      return {
        exitCode: 0,
        stdout: "comparison from stdout\n",
        stderr: "",
      };
    },
  };

  const comparison = await new BenchmarkExecutor(
    config,
    processes,
  ).compareResults("tpch/sf1", "base", "head");

  assert.equal(comparison, "comparison from stdout\n");
  assert.equal(options?.quiet, true);
});

test("rejects dataset paths that could escape testdata", () => {
  assert.equal(
    safeDatasetPath("/testdata", "tpch/sf1"),
    path.resolve("/testdata/tpch/sf1"),
  );
  const parameterized =
    "tpch_parquet/scale_factor=1/max_file_size=134217728/dictionary=pages/sorted=false";
  assert.equal(
    safeDatasetPath("/testdata", parameterized),
    path.resolve(`/testdata/${parameterized}`),
  );
  assert.throws(() => safeDatasetPath("/testdata", "../secret"));
  assert.throws(() => safeDatasetPath("/testdata", "tpch"));
});

test("validates remote tables and leaves discovery to the harness", async () => {
  const { config } = fixture();
  const datasetRoot = path.join(config.sourceRoot, "testdata/tpch/sf1");
  mkdirSync(path.join(datasetRoot, "stale"), { recursive: true });
  writeFileSync(path.join(datasetRoot, "stale/old.parquet"), "stale");
  const processes: ProcessRunner = {
    async run(): Promise<RunResult> {
      return {
        exitCode: 0,
        stdout: JSON.stringify(["tpch/sf1/customer/", "tpch/sf1/orders/"]),
        stderr: "",
      };
    },
  };

  await new BenchmarkExecutor(config, processes).prepareDatasetLayout(
    "tpch/sf1",
    "datasets",
  );

  assert.equal(existsSync(path.join(datasetRoot, "stale")), false);
  assert.deepEqual(readdirSync(datasetRoot), []);
});

test("rejects non-SHA Git revisions", async () => {
  const { config } = fixture();
  await assert.rejects(
    new BenchmarkExecutor(config, NOOP_PROCESSES).checkoutRevision("--help"),
    /Invalid Git commit SHA/,
  );
});

test("local process execution does not invoke a shell", async () => {
  const value = "$(printf shell-expanded)";
  const result = await new LocalProcessRunner().run(
    process.execPath,
    ["-e", "process.stdout.write(process.argv[1])", value],
    { quiet: true },
  );
  assert.equal(result.stdout, value);
});

test("local process execution retains only a bounded output tail", async () => {
  const result = await new LocalProcessRunner().run(
    process.execPath,
    ["-e", 'process.stdout.write("earlier-" + "x".repeat(10_000) + "-tail")'],
    { quiet: true, outputTailBytes: 32 },
  );

  assert.ok(Buffer.byteLength(result.stdout) <= 32);
  assert.match(result.stdout, /-tail$/);
  assert.doesNotMatch(result.stdout, /earlier/);
});

test("process failures report only the configured output tail", async () => {
  await assert.rejects(
    new LocalProcessRunner().run(
      process.execPath,
      [
        "-e",
        'process.stderr.write("earlier-" + "x".repeat(10_000) + "-failure-tail"); process.exit(2)',
      ],
      { quiet: true, outputTailBytes: 64 },
    ),
    (error: Error) => {
      assert.match(error.message, /-failure-tail$/);
      assert.doesNotMatch(error.message, /earlier/);
      return true;
    },
  );
});
