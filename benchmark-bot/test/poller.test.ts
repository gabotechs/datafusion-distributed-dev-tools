import assert from "node:assert/strict";
import test from "node:test";

import { JobDatabase } from "../src/database.js";
import type { GitHubApi, IssueComment } from "../src/github.js";
import { CommentPoller, type ListAvailableDatasets } from "../src/poller.js";

const TPCH_SF1 =
  "tpch_parquet/scale_factor=1/max_file_size=134217728/dictionary=pages/sorted=false";
const CLICKBENCH = "clickbench_parquet/partition_start=0/partition_end=100";

const availableDatasets: ListAvailableDatasets = async () => [
  TPCH_SF1,
  CLICKBENCH,
];

function comment(id: number, login: string): IssueComment {
  return {
    id,
    body: `benchmarks run ${TPCH_SF1} --instance-type m5.2xlarge --nodes 12`,
    issue_url: `https://api.github.com/repos/owner/repository/issues/${id}`,
    html_url: `https://github.com/owner/repository/issues/${id}`,
    created_at: `2026-08-10T00:00:0${id}.000Z`,
    updated_at: `2026-08-10T00:00:0${id}.000Z`,
    user: { login },
  };
}

test("a failing comment does not prevent later comments from being queued", async () => {
  const database = new JobDatabase(":memory:");
  const comments = [comment(1, "deleted-user"), comment(2, "maintainer")];
  const github = {
    listIssueComments: async () => comments,
    getPullRequest: async (_repository: string, number: number) => {
      if (number === 1) throw new Error("temporary API failure");
      return {
        number,
        html_url: `https://github.com/owner/repository/pull/${number}`,
        base: { sha: "a".repeat(40), ref: "main" },
        head: { sha: "b".repeat(40), ref: "feature" },
      };
    },
    postComment: async () => 99,
    updateComment: async () => {},
  } as unknown as GitHubApi;
  try {
    await new CommentPoller(
      "owner/repository",
      new Set(["deleted-user", "maintainer"]),
      database,
      github,
      availableDatasets,
    ).poll(new Date("2026-08-10T00:10:00.000Z"));
    assert.equal(database.nextPending()?.commentId, 2);
    assert.equal(database.isCommentSeen(1), false);
    assert.equal(
      database.canAttemptComment(1, new Date("2026-08-10T00:10:00.000Z")),
      false,
    );
  } finally {
    database.close();
  }
});

test("drops a permanently failing comment after three attempts", async () => {
  const database = new JobDatabase(":memory:");
  const failing = comment(1, "deleted-user");
  const github = {
    getPullRequest: async () => {
      throw new Error("permanent API failure");
    },
  } as unknown as GitHubApi;
  const poller = new CommentPoller(
    "owner/repository",
    new Set(["deleted-user"]),
    database,
    github,
    availableDatasets,
  );
  try {
    for (let attempt = 0; attempt < 3; attempt++) {
      const minute = String(attempt * 10).padStart(2, "0");
      const terminal = await poller.processSafely(
        failing,
        new Date(`2026-08-10T00:${minute}:00.000Z`),
      );
      assert.equal(terminal, attempt === 2);
    }
    assert.equal(database.isCommentSeen(1), true);
  } finally {
    database.close();
  }
});

test("ignores benchmark commands from users outside the allowlist", async () => {
  const database = new JobDatabase(":memory:");
  const github = {
    getPullRequest: async () => {
      throw new Error("unauthorized comments must not load the pull request");
    },
  } as unknown as GitHubApi;
  try {
    const poller = new CommentPoller(
      "owner/repository",
      new Set(["maintainer"]),
      database,
      github,
      availableDatasets,
    );
    await poller.process(comment(1, "stranger"));
    assert.equal(database.isCommentSeen(1), true);
    assert.equal(database.nextPending(), null);
  } finally {
    database.close();
  }
});

test("creates one persisted status comment for an accepted benchmark", async () => {
  const database = new JobDatabase(":memory:");
  const posted: string[] = [];
  const github = {
    getPullRequest: async () => ({
      number: 1,
      html_url: "https://github.com/owner/repository/pull/1",
      base: { sha: "a".repeat(40), ref: "main" },
      head: { sha: "b".repeat(40), ref: "feature" },
    }),
    postComment: async (_repository: string, _pr: number, body: string) => {
      posted.push(body);
      return 321;
    },
  } as unknown as GitHubApi;
  try {
    const poller = new CommentPoller(
      "owner/repository",
      new Set(["maintainer"]),
      database,
      github,
      availableDatasets,
    );
    await poller.process(comment(1, "maintainer"));
    await poller.process(comment(1, "maintainer"));

    const queued = database.getJobForComment(1);
    assert.equal(posted.length, 1);
    assert.match(posted[0]!, /queued/);
    assert.match(posted[0]!, /pull\/1#issuecomment-1/);
    assert.match(posted[0]!, /How to use the benchmark bot/);
    assert.match(posted[0]!, /integer from 1 to 60/);
    assert.match(
      posted[0]!,
      /tpch_parquet\/scale_factor=1\/max_file_size=134217728\/dictionary=pages\/sorted=false/,
    );
    assert.match(posted[0]!, /`c5n\.4xlarge` \| 16 vCPU, 42 GiB/);
    assert.match(posted[0]!, /15 vCPU, 38Gi/);
    assert.equal(queued?.statusCommentId, 321);
    assert.equal(queued?.baseKind, "pull-request");
    assert.equal(queued?.baseSha, "a".repeat(40));
    assert.equal(queued?.benchmarkIterations, 5);
    assert.match(
      posted[0]!,
      /Workload: 1 warmup \+ 5 measured iterations per query/,
    );
  } finally {
    database.close();
  }
});

test("rejects a dataset that has not finished generating in the bucket", async () => {
  const database = new JobDatabase(":memory:");
  const posted: string[] = [];
  const request = comment(1, "maintainer");
  request.body = `benchmarks run ${TPCH_SF1}`;
  const github = {
    getPullRequest: async () => {
      throw new Error("an unsupported dataset must not load the pull request");
    },
    postComment: async (_repository: string, _pr: number, body: string) => {
      posted.push(body);
      return 321;
    },
  } as unknown as GitHubApi;
  try {
    await new CommentPoller(
      "owner/repository",
      new Set(["maintainer"]),
      database,
      github,
      async () => [CLICKBENCH],
    ).process(request);

    assert.equal(posted.length, 1);
    assert.match(
      posted[0]!,
      /Unsupported dataset `tpch_parquet\/scale_factor=1\/max_file_size=134217728\/dictionary=pages\/sorted=false`; expected one of `clickbench_parquet\/partition_start=0\/partition_end=100`\./,
    );
    assert.match(posted[0]!, /How to use the benchmark bot/);
    assert.equal(database.nextPending(), null);
  } finally {
    database.close();
  }
});

test("reports no datasets available when the bucket has none generated", async () => {
  const database = new JobDatabase(":memory:");
  const posted: string[] = [];
  const request = comment(1, "maintainer");
  const github = {
    postComment: async (_repository: string, _pr: number, body: string) => {
      posted.push(body);
      return 321;
    },
  } as unknown as GitHubApi;
  try {
    await new CommentPoller(
      "owner/repository",
      new Set(["maintainer"]),
      database,
      github,
      async () => [],
    ).process(request);

    assert.equal(posted.length, 1);
    assert.match(
      posted[0]!,
      /expected none; no dataset has finished generating\./,
    );
  } finally {
    database.close();
  }
});

test("includes usage instructions when rejecting an invalid command", async () => {
  const database = new JobDatabase(":memory:");
  const posted: string[] = [];
  const request = comment(1, "maintainer");
  request.body = `benchmarks run ${TPCH_SF1} --nodes 61`;
  const github = {
    postComment: async (_repository: string, _pr: number, body: string) => {
      posted.push(body);
      return 321;
    },
  } as unknown as GitHubApi;
  try {
    await new CommentPoller(
      "owner/repository",
      new Set(["maintainer"]),
      database,
      github,
      availableDatasets,
    ).process(request);

    assert.equal(posted.length, 1);
    assert.match(posted[0]!, /Invalid node count `61`/);
    assert.match(posted[0]!, /How to use the benchmark bot/);
    assert.equal(database.nextPending(), null);
  } finally {
    database.close();
  }
});

test("snapshots main and saves the requested iteration count", async () => {
  const database = new JobDatabase(":memory:");
  const request = comment(1, "maintainer");
  request.body = `benchmarks run ${CLICKBENCH} --base main --iterations 20 --shared-config datafusion.execution.target_partitions=128 --config distributed.collect_dynamic_filters=false`;
  const branchRequests: [string, string][] = [];
  const posted: string[] = [];
  const github = {
    getPullRequest: async () => ({
      number: 1,
      html_url: "https://github.com/owner/repository/pull/1",
      base: { sha: "a".repeat(40), ref: "stacked-base" },
      head: { sha: "b".repeat(40), ref: "feature" },
    }),
    getBranchHeadSha: async (repository: string, branch: string) => {
      branchRequests.push([repository, branch]);
      return "c".repeat(40);
    },
    postComment: async (_repository: string, _pr: number, body: string) => {
      posted.push(body);
      return 321;
    },
  } as unknown as GitHubApi;
  try {
    await new CommentPoller(
      "owner/repository",
      new Set(["maintainer"]),
      database,
      github,
      availableDatasets,
    ).process(request);

    const queued = database.getJobForComment(1);
    assert.deepEqual(branchRequests, [["owner/repository", "main"]]);
    assert.equal(queued?.baseKind, "main");
    assert.equal(queued?.baseSha, "c".repeat(40));
    assert.equal(queued?.headSha, "b".repeat(40));
    assert.equal(queued?.benchmarkIterations, 20);
    assert.match(
      posted[0]!,
      /Workload: 1 warmup \+ 20 measured iterations per query/,
    );
    assert.match(posted[0]!, /`--iterations <count>`/);
    assert.deepEqual(queued?.headConfigs, [
      "distributed.collect_dynamic_filters=false",
    ]);
    assert.deepEqual(queued?.sharedConfigs, [
      "datafusion.execution.target_partitions=128",
    ]);
  } finally {
    database.close();
  }
});
