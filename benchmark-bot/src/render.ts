import type { Job } from "./database.js";
import {
  BENCHMARK_WARMUP,
  type BenchmarkTiming,
  type ExecutionProgress,
  type ExecutionTimings,
} from "./executor.js";
import { appendUsage, renderUsage } from "./usage.js";

const GITHUB_COMMENT_LIMIT = 65_536;
const TRUNCATION_NOTICE = "... earlier output truncated\n";

export function renderQueued(job: Job): string {
  return appendUsage(
    `${requestLink(job)}\n\nBenchmark job ${job.id} queued for ${formatDatasets(job.datasets)} on ${capacity(job)}. Baseline: ${baseLabel(job)}. Workload: ${workload(job)} for both revisions.${configSummary(job)}`,
  );
}

export function renderRunning(job: Job): string {
  return appendUsage(renderRunningSummary(job));
}

export function renderProgress(job: Job, progress: ExecutionProgress): string {
  return appendUsage(
    `${renderRunningSummary(job)}\n\n**Progress ${progress.step}/${progress.totalSteps}:** ${progress.message}.`,
  );
}

export function renderFailure(job: Job): string {
  return appendUsage(
    `${requestLink(job)}\n\nBenchmark job ${job.id} failed for ${formatDatasets(job.datasets)}. Full details are available in the controller journal.`,
  );
}

export function renderResult(
  job: Job,
  comparison: string,
  timings: ExecutionTimings,
): string {
  const baseBenchmarkMs = sumBenchmarks(timings.baseBenchmarks);
  const headBenchmarkMs = sumBenchmarks(timings.headBenchmarks);
  const benchmarkRows = job.datasets
    .map((dataset, index) => {
      const base = timings.baseBenchmarks[index];
      const head = timings.headBenchmarks[index];
      return `| Benchmark \`${dataset}\` | ${formatDuration(base?.durationMs ?? 0)} | ${formatDuration(head?.durationMs ?? 0)} |`;
    })
    .join("\n");
  const queueMs = Math.max(
    0,
    Date.parse(job.updatedAt) - Date.parse(job.createdAt),
  );

  const header = `${requestLink(job)}

## Benchmark results

**Compared:** ${revisionLink(job, baseLabel(job), job.baseSha)} → ${revisionLink(job, "PR head", job.headSha)} · [View exact source diff](${compareUrl(job)})

`;
  const details = `

<details>
<summary>Verification and run details</summary>

Job \`${job.id}\` captured both immutable revisions when the request was queued. The bot fetched and checked out each full commit SHA in detached HEAD, then built and deployed the \`datafusion-distributed-remote-worker --bin worker\` target from that checkout.

| Identity | ${baseLabel(job)} | PR head |
| --- | --- | --- |
| Source commit | ${fullRevisionLink(job, job.baseSha)} | ${fullRevisionLink(job, job.headSha)} |

| Phase | Base | PR head |
| --- | ---: | ---: |
| Build and deployment | ${formatDuration(timings.baseDeployMs)} | ${formatDuration(timings.headDeployMs)} |
| All benchmarks | ${formatDuration(baseBenchmarkMs)} | ${formatDuration(headBenchmarkMs)} |
${benchmarkRows}

**Workload:** ${formatDatasets(job.datasets)} · ${querySelection(job)} · ${workload(job)} for both revisions

**Capacity:** ${capacity(job)} for both revisions${configDetails(job)}

**Other timings:** Queue ${formatDuration(queueMs)} · Dataset validation ${formatDuration(timings.validationMs)} · Total ${formatDuration(timings.totalMs)}

</details>

${renderUsage()}`;
  const fixedLength = header.length + details.length;
  if (fixedLength >= GITHUB_COMMENT_LIMIT) {
    return truncate(`${header}${details}`, GITHUB_COMMENT_LIMIT);
  }
  const renderedComparison = renderComparison(
    comparison,
    GITHUB_COMMENT_LIMIT - fixedLength,
  );
  return `${header}${renderedComparison}${details}`;
}

function renderRunningSummary(job: Job): string {
  return `${requestLink(job)}\n\nRunning ${formatDatasets(job.datasets)} on ${capacity(job)}. Baseline: ${baseLabel(job)}. Workload: ${workload(job)} for both revisions.${configSummary(job)}`;
}

function workload(job: Job): string {
  return `${BENCHMARK_WARMUP ? "1 warmup + " : ""}${job.benchmarkIterations} measured iteration${job.benchmarkIterations === 1 ? "" : "s"} per query`;
}

function revisionLink(job: Job, label: string, sha: string): string {
  return `[${label} \`${sha.slice(0, 12)}\`](${commitUrl(job, sha)})`;
}

function baseLabel(job: Job): string {
  return job.baseKind === "main" ? "Main" : "PR base";
}

function fullRevisionLink(job: Job, sha: string): string {
  return `[\`${sha}\`](${commitUrl(job, sha)})`;
}

function commitUrl(job: Job, sha: string): string {
  return `https://github.com/${job.repository}/commit/${sha}`;
}

function compareUrl(job: Job): string {
  return `https://github.com/${job.repository}/compare/${job.baseSha}...${job.headSha}`;
}

function renderComparison(comparison: string, maxLength: number): string {
  const blocks = comparison
    .trim()
    .split(/(?=^=== Comparing )/m)
    .map((block) => block.trim())
    .filter(Boolean);

  if (blocks.length === 0) return "";
  const separatorsLength = Math.max(0, blocks.length - 1) * 2;
  const blockLimit = Math.floor(
    Math.max(0, maxLength - separatorsLength) / blocks.length,
  );
  return blocks
    .map((block) => renderComparisonBlock(block, blockLimit))
    .join("\n\n");
}

function renderComparisonBlock(block: string, blockLimit: number): string {
  if (blockLimit <= 0) return "";
  const lines = block.split("\n");
  let totalIndex = -1;
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    if (lines[index]!.trimStart().startsWith("TOTAL:")) {
      totalIndex = index;
      break;
    }
  }
  if (!lines[0]?.startsWith("=== Comparing ") || totalIndex <= 0) {
    return renderPreformatted(block, blockLimit);
  }

  const summaryIndexes = new Set([0, totalIndex]);
  for (const [index, line] of lines.entries()) {
    if (line.trimStart().startsWith("TASKS:")) {
      summaryIndexes.add(index);
    }
  }
  const summary = lines
    .filter((_line, index) => summaryIndexes.has(index))
    .map((line) => line.trimStart())
    .join("\n");
  const details = lines
    .filter((_line, index) => !summaryIndexes.has(index))
    .join("\n");
  const summaryPrefix = "<pre>";
  const summarySuffix = "</pre>\n\n";
  const detailsPrefix = `<details>
<summary>Show full query output</summary>

<pre>`;
  const detailsSuffix = `</pre>

</details>`;
  const framingLength =
    summaryPrefix.length +
    summarySuffix.length +
    detailsPrefix.length +
    detailsSuffix.length;
  if (framingLength >= blockLimit) return renderPreformatted(block, blockLimit);

  const contentLimit = blockLimit - framingLength;
  const escapedSummary = htmlEscape(summary);
  const summaryLimit = Math.min(escapedSummary.length, contentLimit);
  const renderedSummary = truncate(escapedSummary, summaryLimit);
  const detailsLimit = contentLimit - renderedSummary.length;
  const renderedDetails = truncate(htmlEscape(details), detailsLimit);
  return `${summaryPrefix}${renderedSummary}${summarySuffix}${detailsPrefix}${renderedDetails}${detailsSuffix}`;
}

function renderPreformatted(value: string, maxLength: number): string {
  const prefix = "<pre>";
  const suffix = "</pre>";
  if (prefix.length + suffix.length >= maxLength) {
    return truncate(htmlEscape(value), maxLength);
  }
  return `${prefix}${truncate(
    htmlEscape(value),
    maxLength - prefix.length - suffix.length,
  )}${suffix}`;
}

function requestLink(job: Job): string {
  return `Requested by [this comment](${job.pullRequestUrl}#issuecomment-${job.commentId}).`;
}

function sumBenchmarks(benchmarks: readonly BenchmarkTiming[]): number {
  return benchmarks.reduce(
    (total, benchmark) => total + benchmark.durationMs,
    0,
  );
}

function formatDuration(durationMs: number): string {
  const seconds = Math.max(0, Math.round(durationMs / 1_000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  const remainingSeconds = seconds % 60;
  if (minutes < 60) return `${minutes}m ${remainingSeconds}s`;
  const hours = Math.floor(minutes / 60);
  return `${hours}h ${minutes % 60}m ${remainingSeconds}s`;
}

function capacity(job: Job): string {
  return `${job.benchmarkNodeCount} \`${job.benchmarkInstanceType}\` nodes`;
}

function querySelection(job: Job): string {
  return job.benchmarkQueries?.length
    ? `queries ${formatConfigs(job.benchmarkQueries)}`
    : "all queries";
}

function configSummary(job: Job): string {
  return (
    (job.benchmarkQueries?.length
      ? ` Queries: ${formatConfigs(job.benchmarkQueries)}.`
      : "") +
    (job.sharedConfigs?.length
      ? ` Shared configs: ${formatConfigs(job.sharedConfigs)}.`
      : "") +
    (job.headConfigs?.length
      ? ` PR-head configs: ${formatConfigs(job.headConfigs)}.`
      : "")
  );
}

function configDetails(job: Job): string {
  return (
    (job.sharedConfigs?.length
      ? `\n\n**Shared configs:** ${formatConfigs(job.sharedConfigs)}`
      : "") +
    (job.headConfigs?.length
      ? `\n\n**PR-head configs:** ${formatConfigs(job.headConfigs)}`
      : "")
  );
}

function formatConfigs(configs: readonly string[]): string {
  return configs.map((config) => `\`${config}\``).join(", ");
}

function formatDatasets(datasets: readonly string[]): string {
  return datasets.map((dataset) => `\`${dataset}\``).join(", ");
}

function truncate(value: string, maxLength: number): string {
  if (value.length <= maxLength) return value;
  if (maxLength <= TRUNCATION_NOTICE.length) {
    return TRUNCATION_NOTICE.slice(0, Math.max(0, maxLength));
  }
  const retainedLength = Math.max(0, maxLength - TRUNCATION_NOTICE.length);
  return `${TRUNCATION_NOTICE}${value.slice(-retainedLength)}`;
}

function htmlEscape(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}
