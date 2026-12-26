import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  computeSummaryStats,
  type EvalIntentResult,
  type EvalRunFile,
} from "./evaluate";

export const DEFAULT_RESULTS_PATH = path.resolve(
  process.cwd(),
  "evals/results/latest.json"
);

function formatUsd(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return "N/A";
  if (value === 0) return "$0.0000";
  if (value < 0.0001) return `$${value.toFixed(6)}`;
  return `$${value.toFixed(4)}`;
}

function formatLatency(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "0ms";
  if (ms >= 1000) return `${(ms / 1000).toFixed(2)}s`;
  return `${Math.round(ms)}ms`;
}

function padRight(value: string, width: number): string {
  return value.length >= width
    ? value
    : value + " ".repeat(width - value.length);
}

function padLeft(value: string, width: number): string {
  return value.length >= width
    ? value
    : " ".repeat(width - value.length) + value;
}

function truncate(value: string, maxLen: number): string {
  if (value.length <= maxLen) return value;
  return `${value.slice(0, Math.max(0, maxLen - 1))}…`;
}

function renderTable(headers: string[], rows: string[][], alignRight: Set<number>): string {
  const widths = headers.map((header, col) =>
    Math.max(header.length, ...rows.map((r) => (r[col] ?? "").length))
  );
  const sep = widths.map((w) => "-".repeat(w)).join("-+-");
  const formatRow = (cols: string[]) =>
    cols
      .map((cell, col) =>
        alignRight.has(col)
          ? padLeft(cell ?? "", widths[col]!)
          : padRight(cell ?? "", widths[col]!)
      )
      .join(" | ");

  return [formatRow(headers), sep, ...rows.map(formatRow)].join("\n");
}

function buildCategoryBreakdown(results: EvalIntentResult[]): string {
  const byCat = new Map<
    string,
    { total: number; passed: number; violations: number; toolCalls: number }
  >();
  for (const r of results) {
    const entry = byCat.get(r.category) ?? {
      total: 0,
      passed: 0,
      violations: 0,
      toolCalls: 0,
    };
    entry.total += 1;
    if (r.passed) entry.passed += 1;
    entry.violations += r.violations.length;
    entry.toolCalls += r.toolCalls;
    byCat.set(r.category, entry);
  }

  const rows = [...byCat.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([category, stats]) => [
      category,
      `${stats.passed}/${stats.total}`,
      `${((stats.passed / Math.max(1, stats.total)) * 100).toFixed(1)}%`,
      String(stats.violations),
      (stats.toolCalls / Math.max(1, stats.total)).toFixed(2),
    ]);

  return renderTable(
    ["Category", "Pass", "Rate", "Violations", "Avg Tools"],
    rows,
    new Set([1, 2, 3, 4])
  );
}

export function formatReportTable(run: EvalRunFile): string {
  const stats = computeSummaryStats(run);
  const violationBreakdown =
    Object.keys(stats.violationsByKind).length > 0
      ? Object.entries(stats.violationsByKind)
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([kind, count]) => `${kind}=${count}`)
          .join(", ")
      : "none";

  const summaryRows: string[][] = [
    ["Model", stats.model],
    ["Date", stats.runDate],
    ["Tasks", `${stats.passed}/${stats.total} passed (${stats.errors} error(s))`],
    ["Task Success Rate", `${(stats.successRate * 100).toFixed(1)}%`],
    [
      "Constraint Violations",
      `${stats.totalViolations} (${stats.intentsWithViolations} intent(s): ${violationBreakdown})`,
    ],
    ["Average Tool Calls", stats.avgToolCalls.toFixed(2)],
    ["Median Latency (p50)", formatLatency(stats.medianLatencyMs)],
    ["P95 Latency", formatLatency(stats.p95LatencyMs)],
    [
      "Tokens (in / out)",
      `${stats.totalInputTokens.toLocaleString()} / ${stats.totalOutputTokens.toLocaleString()}`,
    ],
    ["Cost per Task", formatUsd(stats.costPerTaskUsd)],
    ["Total Cost", formatUsd(stats.totalCostUsd)],
  ];

  const intentRows = run.results.map((r) => [
    String(r.intentId),
    r.category,
    r.status.toUpperCase(),
    String(r.turns),
    String(r.toolCalls),
    formatLatency(r.latencyMs),
    `${r.inputTokens}/${r.outputTokens}`,
    formatUsd(r.costUsd),
    String(r.violations.length),
    r.passed ? "" : truncate(r.reasons.join("; "), 64),
  ]);

  const sections = [
    "=== Twiggy Genie Eval Summary ===",
    renderTable(["Metric", "Value"], summaryRows, new Set()),
    "",
    "=== By Category ===",
    buildCategoryBreakdown(run.results),
    "",
    "=== Per-Intent Results ===",
    renderTable(
      [
        "ID",
        "Category",
        "Status",
        "Turns",
        "Tools",
        "Latency",
        "In/Out Tok",
        "Cost",
        "Viol",
        "Failure Reason",
      ],
      intentRows,
      new Set([0, 3, 4, 5, 6, 7, 8])
    ),
  ];

  return sections.join("\n");
}

function readArgValue(name: string): string | undefined {
  const prefix = `--${name}=`;
  const match = process.argv.find((arg) => arg.startsWith(prefix));
  return match ? match.slice(prefix.length) : undefined;
}

function main() {
  const filePath = path.resolve(
    process.cwd(),
    readArgValue("file") ?? DEFAULT_RESULTS_PATH
  );
  if (!fs.existsSync(filePath)) {
    console.error(`Eval results file not found: ${filePath}`);
    console.error("Run `npm run eval` first to generate results.");
    process.exitCode = 1;
    return;
  }

  const run = JSON.parse(fs.readFileSync(filePath, "utf8")) as EvalRunFile;
  console.log(formatReportTable(run));
}

const isDirectRun =
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectRun) {
  main();
}
