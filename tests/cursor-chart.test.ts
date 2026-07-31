// @vitest-environment jsdom

import { describe, expect, it } from "vitest";
import { parseCursorDailyUsage } from "../src/cursor-chart";

function chart(paths: string[], maxTick = "$100"): void {
  document.body.innerHTML = `
    <svg class="highcharts-root">
      <text>Cumulative Spend</text>
      <rect class="highcharts-plot-background" height="100"></rect>
      <g class="highcharts-yaxis-labels">
        <text>$0</text>
        <text>${maxTick}</text>
      </g>
      ${paths.map((path) => `
        <g class="highcharts-series">
          <path class="highcharts-graph" d="${path}"></path>
        </g>
      `).join("")}
    </svg>
  `;
}

describe("Cursor rendered daily chart parser", () => {
  it("converts the top cumulative stack edge into daily spend", () => {
    chart([
      "M 10 90 L 20 75 L 30 75",
      "M 10 95 L 20 80 L 30 80",
    ]);

    expect(parseCursorDailyUsage(
      document,
      "https://cursor.com/dashboard/usage?from=2026-07-01&to=2026-07-03",
    )).toEqual([
      { date: "2026-07-01", usedUsd: 10 },
      { date: "2026-07-02", usedUsd: 15 },
      { date: "2026-07-03", usedUsd: 0 },
    ]);
  });

  it("supports abbreviated dollar-axis labels", () => {
    chart(["M 10 90 L 20 80"], "$1K");

    expect(parseCursorDailyUsage(
      document,
      "https://cursor.com/dashboard/usage?from=2026-07-01&to=2026-07-02",
    )).toEqual([
      { date: "2026-07-01", usedUsd: 100 },
      { date: "2026-07-02", usedUsd: 100 },
    ]);
  });

  it("waits when the rendered series does not cover the requested range", () => {
    chart(["M 10 90 L 20 75"]);

    expect(parseCursorDailyUsage(
      document,
      "https://cursor.com/dashboard/usage?from=2026-07-01&to=2026-07-03",
    )).toBeUndefined();
  });

  it("rejects a decreasing cumulative series", () => {
    chart(["M 10 75 L 20 90"]);

    expect(parseCursorDailyUsage(
      document,
      "https://cursor.com/dashboard/usage?from=2026-07-01&to=2026-07-02",
    )).toBeUndefined();
  });
});
