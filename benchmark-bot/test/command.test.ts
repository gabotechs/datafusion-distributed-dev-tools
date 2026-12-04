import assert from "node:assert/strict";
import test from "node:test";

import { parseComment } from "../src/command.js";

const TPCH_SF1 =
  "tpch_parquet/scale_factor=1/max_file_size=134217728/dictionary=pages/sorted=false";
const TPCH_SF10 =
  "tpch_parquet/scale_factor=10/max_file_size=134217728/dictionary=pages/sorted=false";
const TPCH_SF100 =
  "tpch_parquet/scale_factor=100/max_file_size=134217728/dictionary=pages/sorted=false";
const CLICKBENCH = "clickbench_parquet/partition_start=0/partition_end=100";

test("parses the requested dataset and capacity", () => {
  assert.deepEqual(parseComment(`benchmarks run ${TPCH_SF1}`), {
    kind: "request",
    request: {
      datasets: [TPCH_SF1],
      instanceType: "c5n.4xlarge",
      nodeCount: 12,
      iterations: 5,
    },
  });
  assert.deepEqual(
    parseComment(
      `benchmarks run ${TPCH_SF1} ${TPCH_SF10} ${TPCH_SF100} --nodes 6`,
    ),
    {
      kind: "request",
      request: {
        datasets: [TPCH_SF1, TPCH_SF10, TPCH_SF100],
        instanceType: "c5n.4xlarge",
        nodeCount: 6,
        iterations: 5,
      },
    },
  );
  assert.deepEqual(
    parseComment(
      `benchmarks run ${TPCH_SF1} --instance-type m5.2xlarge --nodes 12`,
    ),
    {
      kind: "request",
      request: {
        datasets: [TPCH_SF1],
        instanceType: "m5.2xlarge",
        nodeCount: 12,
        iterations: 5,
      },
    },
  );
  assert.deepEqual(
    parseComment(
      `benchmarks run ${TPCH_SF1} --nodes 12 --instance-type m5.2xlarge`,
    ),
    {
      kind: "request",
      request: {
        datasets: [TPCH_SF1],
        instanceType: "m5.2xlarge",
        nodeCount: 12,
        iterations: 5,
      },
    },
  );
  assert.deepEqual(parseComment(`benchmarks run ${TPCH_SF1} --nodes 4`), {
    kind: "request",
    request: {
      datasets: [TPCH_SF1],
      instanceType: "c5n.4xlarge",
      nodeCount: 4,
      iterations: 5,
    },
  });
  assert.deepEqual(
    parseComment(`benchmarks run ${TPCH_SF1} --instance-type m5.2xlarge`),
    {
      kind: "request",
      request: {
        datasets: [TPCH_SF1],
        instanceType: "m5.2xlarge",
        nodeCount: 12,
        iterations: 5,
      },
    },
  );
});

test("resolves pre-parameter-encoded dataset aliases", () => {
  assert.deepEqual(parseComment(`benchmarks run tpch/sf100 --nodes 6`), {
    kind: "request",
    request: {
      datasets: [TPCH_SF100],
      instanceType: "c5n.4xlarge",
      nodeCount: 6,
      iterations: 5,
    },
  });
  assert.deepEqual(parseComment(`benchmarks run clickbench/0-100 tpcds/sf1`), {
    kind: "request",
    request: {
      datasets: [
        CLICKBENCH,
        "tpcds_parquet/scale_factor=1/max_file_size=134217728/dictionary=pages/sorted=false",
      ],
      instanceType: "c5n.4xlarge",
      nodeCount: 12,
      iterations: 5,
    },
  });
  assert.deepEqual(parseComment(`benchmarks run tpch/sf1 ${TPCH_SF1}`), {
    kind: "invalid",
    message: "Each dataset may be requested only once.",
  });
});

test("accepts a well-formed dataset regardless of bucket availability", () => {
  // parseComment only checks syntax; the caller checks availability against the
  // dataset bucket (see dataset-availability.ts and poller.test.ts).
  assert.deepEqual(parseComment("benchmarks run tpch_parquet/scale_factor=5"), {
    kind: "request",
    request: {
      datasets: ["tpch_parquet/scale_factor=5"],
      instanceType: "c5n.4xlarge",
      nodeCount: 12,
      iterations: 5,
    },
  });
});

test("accepts a measured iteration count with a main baseline", () => {
  for (const iterations of [1, 20, Number.MAX_SAFE_INTEGER]) {
    assert.deepEqual(
      parseComment(
        `benchmarks run ${CLICKBENCH} --base main --iterations ${iterations}`,
      ),
      {
        kind: "request",
        request: {
          datasets: [CLICKBENCH],
          instanceType: "c5n.4xlarge",
          nodeCount: 12,
          iterations,
          base: "main",
        },
      },
    );
  }
});

test("rejects invalid, missing, and duplicate iteration counts", () => {
  for (const value of [
    "0",
    "-1",
    "1.5",
    "NaN",
    "Infinity",
    "1e2",
    "0x10",
    "9007199254740992",
    "20;whoami",
  ]) {
    assert.deepEqual(
      parseComment(`benchmarks run ${TPCH_SF1} --iterations ${value}`),
      {
        kind: "invalid",
        message: `Invalid iteration count \`${value}\`; expected a positive safe integer.`,
      },
    );
  }
  for (const options of ["--iterations", "--iterations 5 --iterations 20"]) {
    assert.equal(
      parseComment(`benchmarks run ${TPCH_SF1} ${options}`).kind,
      "invalid",
    );
  }
});

test("accepts repeatable head-only configs", () => {
  assert.deepEqual(
    parseComment(
      `benchmarks run ${TPCH_SF1} --base main -c distributed.collect_dynamic_filters=false --config distributed.max_tasks_per_stage=8`,
    ),
    {
      kind: "request",
      request: {
        datasets: [TPCH_SF1],
        instanceType: "c5n.4xlarge",
        nodeCount: 12,
        iterations: 5,
        base: "main",
        configs: [
          "distributed.collect_dynamic_filters=false",
          "distributed.max_tasks_per_stage=8",
        ],
      },
    },
  );
});

test("accepts repeatable shared configs", () => {
  assert.deepEqual(
    parseComment(
      `benchmarks run ${TPCH_SF1} --shared-config datafusion.execution.target_partitions=128 --shared-config distributed.max_tasks_per_stage=4`,
    ),
    {
      kind: "request",
      request: {
        datasets: [TPCH_SF1],
        instanceType: "c5n.4xlarge",
        nodeCount: 12,
        iterations: 5,
        sharedConfigs: [
          "datafusion.execution.target_partitions=128",
          "distributed.max_tasks_per_stage=4",
        ],
      },
    },
  );
});

test("accepts mixed shared and head-only configs with benchmark options", () => {
  assert.deepEqual(
    parseComment(
      `benchmarks run ${TPCH_SF100} --nodes 4 --shared-config datafusion.execution.target_partitions=256 --iterations 15 -c distributed.collect_dynamic_filters=false --shared-config datafusion.execution.batch_size=8192 --config distributed.max_tasks_per_stage=8 --query q1,q8`,
    ),
    {
      kind: "request",
      request: {
        datasets: [TPCH_SF100],
        instanceType: "c5n.4xlarge",
        nodeCount: 4,
        iterations: 15,
        configs: [
          "distributed.collect_dynamic_filters=false",
          "distributed.max_tasks_per_stage=8",
        ],
        sharedConfigs: [
          "datafusion.execution.target_partitions=256",
          "datafusion.execution.batch_size=8192",
        ],
        queries: ["q1", "q8"],
      },
    },
  );
});

test("rejects unsafe or duplicate configs", () => {
  for (const option of ["--config", "--shared-config"]) {
    assert.deepEqual(
      parseComment(`benchmarks run ${TPCH_SF1} ${option} x=1;DROP`),
      {
        kind: "invalid",
        message:
          "Invalid config `x=1;DROP`; expected a safe `key=value` token.",
      },
    );
  }

  for (const options of [
    "-c x=1 --config x=2",
    "--shared-config x=1 --shared-config x=2",
    "--shared-config x=1 --config x=2",
    "--config x=1 --shared-config x=2",
    "-c x=1 --shared-config x=2",
  ]) {
    assert.deepEqual(parseComment(`benchmarks run ${TPCH_SF1} ${options}`), {
      kind: "invalid",
      message: "Config `x` may be specified only once.",
    });
  }
});

test("sanitizes benchmark capacity", () => {
  assert.deepEqual(
    parseComment(
      `benchmarks run ${TPCH_SF1} --instance-type m5.2xlarge --nodes 60`,
    ),
    {
      kind: "request",
      request: {
        datasets: [TPCH_SF1],
        instanceType: "m5.2xlarge",
        nodeCount: 60,
        iterations: 5,
      },
    },
  );
  assert.deepEqual(
    parseComment(
      `benchmarks run ${TPCH_SF1} --instance-type m5.2xlarge --nodes 61`,
    ),
    {
      kind: "invalid",
      message: "Invalid node count `61`; expected an integer from 1 to 60.",
    },
  );
  assert.deepEqual(
    parseComment(
      `benchmarks run ${TPCH_SF1} --instance-type $(whoami) --nodes 12`,
    ),
    {
      kind: "invalid",
      message: "Invalid instance type `$(whoami)`.",
    },
  );
  assert.deepEqual(
    parseComment(`benchmarks run ${TPCH_SF1} --instance-type c7i.2xlarge`),
    {
      kind: "invalid",
      message:
        "Unsupported instance type `c7i.2xlarge`; expected one of `c5n.2xlarge`, `c5n.4xlarge`, `m5.2xlarge`, `m5.4xlarge`, `r5.2xlarge`, `r5.4xlarge`.",
    },
  );
  assert.deepEqual(
    parseComment(
      `benchmarks run ${TPCH_SF1} --instance-type m5.2xlarge --nodes 1.5`,
    ),
    {
      kind: "invalid",
      message: "Invalid node count `1.5`; expected an integer from 1 to 60.",
    },
  );
});

test("accepts only main as an explicit comparison base", () => {
  assert.deepEqual(parseComment(`benchmarks run ${TPCH_SF100} --base main`), {
    kind: "request",
    request: {
      datasets: [TPCH_SF100],
      instanceType: "c5n.4xlarge",
      nodeCount: 12,
      iterations: 5,
      base: "main",
    },
  });
  assert.deepEqual(
    parseComment(`benchmarks run ${TPCH_SF100} --base release-3`),
    {
      kind: "invalid",
      message: "Invalid base `release-3`; only `main` is supported.",
    },
  );
});

test("ignores unrelated comments", () => {
  assert.deepEqual(parseComment("looks good"), { kind: "none" });
});

test("rejects aliases and extra arguments", () => {
  assert.deepEqual(
    parseComment(
      "benchmarks run tpch_sf1 --instance-type m5.2xlarge --nodes 12",
    ),
    {
      kind: "invalid",
      message:
        "Invalid dataset `tpch_sf1`; expected a path such as `tpch_parquet/scale_factor=1/max_file_size=134217728/dictionary=pages/sorted=false`.",
    },
  );
  assert.deepEqual(
    parseComment(
      `benchmarks run ${TPCH_SF1} --instance-type m5.2xlarge --nodes 12 now`,
    ),
    {
      kind: "invalid",
      message:
        "Expected `benchmarks run <dataset>... [--instance-type <type>] [--nodes <count>] [--iterations <count>] [--base main] [-q/--query <id>]... [-c/--config <key=value>]... [--shared-config <key=value>]...`.",
    },
  );
  assert.deepEqual(parseComment(`benchmarks run ${TPCH_SF1} ${TPCH_SF1}`), {
    kind: "invalid",
    message: "Each dataset may be requested only once.",
  });
});

test("accepts repeatable and comma-separated query selections", () => {
  const parsed = parseComment(
    `benchmarks run ${TPCH_SF1} -q q1 --query q8 --queries q6,q21 -c distributed.broadcast_joins=true`,
  );
  assert.equal(parsed.kind, "request");
  assert.deepEqual(parsed.kind === "request" && parsed.request.queries, [
    "q1",
    "q8",
    "q6",
    "q21",
  ]);
  const all = parseComment(`benchmarks run ${TPCH_SF1}`);
  assert.equal(all.kind === "request" && all.request.queries, undefined);
});

test("rejects unsafe, empty or duplicate queries", () => {
  assert.deepEqual(parseComment(`benchmarks run ${TPCH_SF1} -q q1;ls`), {
    kind: "invalid",
    message: "Invalid query `q1;ls`; expected a query ID such as `q1`.",
  });
  assert.deepEqual(parseComment(`benchmarks run ${TPCH_SF1} -q q1,`), {
    kind: "invalid",
    message: "Invalid query ``; expected a query ID such as `q1`.",
  });
  assert.deepEqual(parseComment(`benchmarks run ${TPCH_SF1} -q q1 -q q1`), {
    kind: "invalid",
    message: "Query `q1` may be specified only once.",
  });
});
