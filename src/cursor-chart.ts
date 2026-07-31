import type { PageDailyUsage } from "./types";

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_RANGE_DAYS = 32;

function parseIsoDate(value: string): Date | undefined {
  if (!ISO_DATE.test(value)) return undefined;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value
    ? undefined
    : date;
}

function rangeDates(url: string): string[] | undefined {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return undefined;
  }

  const from = parsed.searchParams.get("from");
  const to = parsed.searchParams.get("to");
  if (!from || !to) return undefined;

  const cursor = parseIsoDate(from);
  const last = parseIsoDate(to);
  if (!cursor || !last || cursor > last) return undefined;

  const dates: string[] = [];
  while (cursor <= last && dates.length <= MAX_RANGE_DAYS) {
    dates.push(cursor.toISOString().slice(0, 10));
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  return dates.length > MAX_RANGE_DAYS ? undefined : dates;
}

function dollarTick(text: string): number | undefined {
  const match = text.trim().match(/^\$\s*([\d,.]+)\s*([kKmM])?$/);
  if (!match?.[1]) return undefined;
  const value = Number(match[1].replaceAll(",", ""));
  if (!Number.isFinite(value)) return undefined;
  const suffix = match[2]?.toLowerCase();
  return value * (suffix === "k" ? 1_000 : suffix === "m" ? 1_000_000 : 1);
}

function pathPoints(path: string): Array<{ x: number; y: number }> {
  return [...path.matchAll(/[ML]\s*(-?(?:\d+\.?\d*|\.\d+))[\s,]+(-?(?:\d+\.?\d*|\.\d+))/g)]
    .flatMap((match) => {
      const x = Number(match[1]);
      const y = Number(match[2]);
      return Number.isFinite(x) && Number.isFinite(y) ? [{ x, y }] : [];
    });
}

/**
 * Reads Cursor's rendered Highcharts SVG. The chart is cumulative, so the
 * upper edge of the stacked areas is converted back to dollars and then
 * differenced into authoritative daily buckets.
 */
export function parseCursorDailyUsage(
  root: ParentNode,
  url: string,
): PageDailyUsage[] | undefined {
  const dates = rangeDates(url);
  if (!dates?.length) return undefined;

  const chart = [...root.querySelectorAll<SVGSVGElement>("svg.highcharts-root")]
    .find((svg) => (svg.textContent ?? "").includes("Cumulative Spend"));
  const plot = chart?.querySelector<SVGRectElement>("rect.highcharts-plot-background");
  const plotHeight = Number(plot?.getAttribute("height"));
  if (!chart || !Number.isFinite(plotHeight) || plotHeight <= 0) return undefined;

  const maxTick = Math.max(
    ...[...chart.querySelectorAll<SVGTextElement>(".highcharts-yaxis-labels text")]
      .flatMap((element) => {
        const value = dollarTick(element.textContent ?? "");
        return value === undefined ? [] : [value];
      }),
  );
  if (!Number.isFinite(maxTick) || maxTick <= 0) return undefined;

  const series = [...chart.querySelectorAll<SVGPathElement>(".highcharts-series .highcharts-graph")]
    .flatMap((element) => {
      const points = pathPoints(element.getAttribute("d") ?? "");
      return points.length === dates.length ? [points] : [];
    });
  if (!series.length) return undefined;

  const cumulativeCents = dates.map((_date, index) => {
    const topY = Math.min(...series.map((points) => points[index]!.y));
    const dollars = ((plotHeight - topY) / plotHeight) * maxTick;
    return Math.max(0, Math.round(dollars * 100));
  });

  const daily: PageDailyUsage[] = [];
  let previousCents = 0;
  for (const [index, cumulative] of cumulativeCents.entries()) {
    if (cumulative < previousCents) return undefined;
    daily.push({
      date: dates[index]!,
      usedUsd: (cumulative - previousCents) / 100,
    });
    previousCents = cumulative;
  }
  return daily;
}
