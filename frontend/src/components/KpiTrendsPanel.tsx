import { useEffect, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  AlertCircle,
  ArrowDownRight,
  ArrowUpRight,
  Flame,
  Loader2,
  Minus,
  Target,
} from 'lucide-react';
import {
  Bar,
  CartesianGrid,
  Cell,
  ComposedChart,
  Line,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { ApiError, fetchNutritionStats } from '../api/client';
import type {
  DailyKpiPoint,
  KpiDirection,
  KpiKey,
  KpiMetricSummary,
  NutritionStatsOut,
  VisibleMetricsMap,
} from '../api/types';

export interface KpiTrendsPanelProps {
  days: number;
  visibleMetrics?: VisibleMetricsMap;
}

interface KpiChartDatum {
  date: string;
  label: string;
  value: number;
  goal: number;
  avg7d: number;
  met: boolean;
  status: 'Met' | 'Over Limit' | 'Under Target' | 'Out of Range';
  barColor: string;
  unit: KpiMetricSummary['unit'];
}

function getErrorMessage(err: unknown, fallback: string): string {
  if (err instanceof ApiError) return err.detail;
  if (err instanceof Error) return err.message;
  return fallback;
}

function shortDateLabel(isoDate: string): string {
  const parts = isoDate.split('-');
  if (parts.length !== 3) return isoDate;
  return `${Number(parts[1])}/${Number(parts[2])}`;
}

function formatKpiValue(value: number, unit: KpiMetricSummary['unit']): string {
  if (!Number.isFinite(value)) return `0 ${unit}`;
  if (unit === 'kcal' || unit === 'mg') {
    return `${Math.round(value).toLocaleString()} ${unit}`;
  }
  return `${value.toFixed(1).replace(/\.0$/, '')} g`;
}

function formatCompactValue(value: number, unit: KpiMetricSummary['unit']): string {
  if (!Number.isFinite(value)) return '0';
  if (unit === 'kcal' || unit === 'mg') return Math.round(value).toLocaleString();
  return value.toFixed(1).replace(/\.0$/, '');
}

function getDailyMetric(
  point: DailyKpiPoint,
  key: KpiKey,
  carbMode: NutritionStatsOut['carb_mode'],
): { value: number; goal: number; met: boolean } {
  switch (key) {
    case 'calories':
      return {
        value: point.calories_kcal,
        goal: point.goal_calories_kcal,
        met: point.met_calories,
      };
    case 'protein':
      return {
        value: point.protein_g,
        goal: point.goal_protein_g,
        met: point.met_protein,
      };
    case 'carbs':
      return {
        value: carbMode === 'net' ? point.net_carbs_g : point.carbs_g,
        goal: point.goal_carbs_g,
        met: point.met_carbs,
      };
    case 'fat':
      return {
        value: point.fat_g,
        goal: point.goal_fat_g,
        met: point.met_fat,
      };
    case 'fiber':
      return {
        value: point.fiber_g,
        goal: point.goal_fiber_g,
        met: point.met_fiber,
      };
    case 'sugar':
      return {
        value: point.sugar_g,
        goal: point.goal_sugar_g,
        met: point.met_sugar,
      };
    case 'sodium':
      return {
        value: point.sodium_mg,
        goal: point.goal_sodium_mg,
        met: point.met_sodium,
      };
  }
}

function directionBadgeLabel(key: KpiKey, direction: KpiDirection): string {
  if (direction === 'range') return '85–105%';
  if (direction === 'minimum') return '≥90% goal';
  return key === 'sugar' || key === 'sodium' ? '≤100% limit' : '≤105% limit';
}

function trendPillClasses(direction: KpiDirection, trendPct: number): string {
  if (trendPct === 0) {
    return 'border-zinc-200 bg-zinc-100 text-zinc-600 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-300';
  }
  if (direction === 'limit') {
    return trendPct < 0
      ? 'border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-800/70 dark:bg-emerald-950/60 dark:text-emerald-300'
      : 'border-red-200 bg-red-50 text-red-700 dark:border-red-900/60 dark:bg-red-950/50 dark:text-red-300';
  }
  if (direction === 'minimum') {
    return trendPct > 0
      ? 'border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-800/70 dark:bg-emerald-950/60 dark:text-emerald-300'
      : 'border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-800/70 dark:bg-amber-950/50 dark:text-amber-300';
  }
  return 'border-zinc-200 bg-zinc-100 text-zinc-700 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-300';
}

function adherenceBarColor(pct: number): string {
  if (pct >= 80) return 'bg-emerald-500';
  if (pct >= 50) return 'bg-amber-500';
  return 'bg-red-500';
}

function dotColorClass(met: boolean, direction: KpiDirection): string {
  if (met) return 'bg-emerald-500';
  return direction === 'limit' ? 'bg-red-500' : 'bg-amber-500';
}

interface CustomTooltipProps {
  active?: boolean;
  payload?: Array<{ payload?: KpiChartDatum }>;
  kpiLabel: string;
}

function KpiChartTooltip({ active, payload, kpiLabel }: CustomTooltipProps) {
  const datum = payload?.[0]?.payload;
  if (!active || !datum) return null;

  const statusClass = datum.met
    ? 'text-emerald-400'
    : datum.status === 'Over Limit'
      ? 'text-red-400'
      : 'text-amber-400';

  return (
    <div className="rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-2 text-xs text-zinc-100 shadow-lg">
      <div className="mb-1 flex items-center justify-between gap-4 border-b border-zinc-800 pb-1">
        <span className="font-semibold tabular-nums">{datum.date}</span>
        <span className={`font-medium ${statusClass}`}>{datum.status}</span>
      </div>
      <div className="space-y-0.5 tabular-nums">
        <div className="flex justify-between gap-4">
          <span className="text-zinc-400">{kpiLabel}:</span>
          <span className="font-medium">{formatKpiValue(datum.value, datum.unit)}</span>
        </div>
        <div className="flex justify-between gap-4">
          <span className="text-zinc-400">Target / Limit:</span>
          <span>{formatKpiValue(datum.goal, datum.unit)}</span>
        </div>
        <div className="flex justify-between gap-4">
          <span className="text-sky-400">7d Avg:</span>
          <span>{formatKpiValue(datum.avg7d, datum.unit)}</span>
        </div>
      </div>
    </div>
  );
}

interface KpiCardProps {
  kpi: KpiMetricSummary;
  selected: boolean;
  onSelect: () => void;
}

function KpiCard({ kpi, selected, onSelect }: KpiCardProps) {
  const hasTrend = kpi.trend_pct !== null && Number.isFinite(kpi.trend_pct);
  const clampedPct = Math.max(0, Math.min(100, kpi.adherence_pct));

  return (
    <button
      type="button"
      onClick={onSelect}
      aria-pressed={selected}
      className={[
        'w-full rounded-lg border p-3.5 text-left transition-all',
        selected
          ? 'border-emerald-600 bg-emerald-50/40 ring-1 ring-emerald-600/30 dark:border-emerald-500 dark:bg-emerald-950/20'
          : 'border-zinc-200 bg-white hover:border-zinc-300 dark:border-zinc-800 dark:bg-zinc-900 dark:hover:border-zinc-700',
      ].join(' ')}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="truncate text-sm font-semibold text-zinc-900 dark:text-zinc-100">
            {kpi.label}
          </p>
          <p className="text-[10px] font-medium uppercase tracking-wide text-zinc-500 dark:text-zinc-400">
            {directionBadgeLabel(kpi.key, kpi.direction)}
          </p>
        </div>

        {hasTrend && (
          <span
            className={[
              'inline-flex shrink-0 items-center gap-0.5 rounded-full border px-1.5 py-0.5 text-[10px] font-medium tabular-nums',
              trendPillClasses(kpi.direction, kpi.trend_pct!),
            ].join(' ')}
          >
            {kpi.trend_pct! > 0 ? (
              <ArrowUpRight className="h-3 w-3" />
            ) : kpi.trend_pct! < 0 ? (
              <ArrowDownRight className="h-3 w-3" />
            ) : (
              <Minus className="h-3 w-3" />
            )}
            <span>{Math.abs(kpi.trend_pct!).toFixed(1)}%</span>
          </span>
        )}
      </div>

      <div className="mt-2.5 flex items-baseline justify-between gap-2 tabular-nums">
        <span className="text-lg font-semibold text-zinc-900 dark:text-zinc-100">
          {formatCompactValue(kpi.daily_average, kpi.unit)}
          <span className="ml-1 text-xs font-normal text-zinc-500 dark:text-zinc-400">
            / {formatCompactValue(kpi.goal, kpi.unit)} {kpi.unit}
          </span>
        </span>
      </div>

      <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-zinc-200 dark:bg-zinc-800">
        <div
          className={`h-full rounded-full transition-all ${adherenceBarColor(clampedPct)}`}
          style={{ width: `${clampedPct}%` }}
        />
      </div>

      <div className="mt-2 flex items-center justify-between gap-2 text-[11px] tabular-nums text-zinc-500 dark:text-zinc-400">
        <span>
          <span className="font-semibold text-zinc-800 dark:text-zinc-200">
            {Math.round(kpi.adherence_pct)}%
          </span>{' '}
          ({kpi.days_met}/{kpi.logged_days}d)
        </span>

        {kpi.current_streak >= 2 && (
          <span className="inline-flex items-center gap-0.5 rounded-sm border border-emerald-200 bg-emerald-50 px-1.5 py-px text-[10px] font-medium text-emerald-700 dark:border-emerald-800/70 dark:bg-emerald-950/60 dark:text-emerald-300">
            <Flame className="h-2.5 w-2.5" />
            {kpi.current_streak}d streak
          </span>
        )}
      </div>
    </button>
  );
}

export function KpiTrendsPanel({ days, visibleMetrics }: KpiTrendsPanelProps) {
  const [selectedKey, setSelectedKey] = useState<KpiKey>('calories');
  const [showAllDays, setShowAllDays] = useState(false);
  const [showAllMicros, setShowAllMicros] = useState(false);

  const statsQuery = useQuery<NutritionStatsOut>({
    queryKey: ['nutrition-stats', days],
    queryFn: () => fetchNutritionStats(days),
  });

  const stats = statsQuery.data;

  const visibleKpis = useMemo(
    () => (stats?.kpis ?? []).filter((kpi) => visibleMetrics?.[kpi.key] !== false),
    [stats?.kpis, visibleMetrics],
  );

  const targetKpis = useMemo(
    () => visibleKpis.filter((kpi) => kpi.direction === 'range' || kpi.direction === 'minimum'),
    [visibleKpis],
  );

  const limitKpis = useMemo(
    () => visibleKpis.filter((kpi) => kpi.direction === 'limit'),
    [visibleKpis],
  );

  useEffect(() => {
    if (visibleKpis.length > 0 && !visibleKpis.some((kpi) => kpi.key === selectedKey)) {
      setSelectedKey(visibleKpis[0].key);
    }
  }, [visibleKpis, selectedKey]);

  const selectedKpi = useMemo(
    () => visibleKpis.find((kpi) => kpi.key === selectedKey) ?? visibleKpis[0] ?? null,
    [visibleKpis, selectedKey],
  );

  const chartData: KpiChartDatum[] = useMemo(() => {
    if (!stats || !selectedKpi) return [];

    const chronological = [...stats.daily].sort((a, b) => a.date.localeCompare(b.date));
    const values = chronological.map(
      (point) => getDailyMetric(point, selectedKpi.key, stats.carb_mode).value,
    );

    return chronological.map((point, idx) => {
      const metric = getDailyMetric(point, selectedKpi.key, stats.carb_mode);
      const windowStart = Math.max(0, idx - 6);
      const windowValues = values.slice(windowStart, idx + 1);
      const avg7d = windowValues.reduce((sum, v) => sum + v, 0) / windowValues.length;

      let status: KpiChartDatum['status'] = 'Met';
      let barColor = '#10b981';
      if (!metric.met) {
        if (selectedKpi.direction === 'limit') {
          status = 'Over Limit';
          barColor = '#ef4444';
        } else if (selectedKpi.direction === 'range') {
          status = metric.value > metric.goal * 1.05 ? 'Over Limit' : 'Out of Range';
          barColor = '#f59e0b';
        } else {
          status = 'Under Target';
          barColor = '#f59e0b';
        }
      }

      return {
        date: point.date,
        label: shortDateLabel(point.date),
        value: Number(metric.value.toFixed(1)),
        goal: Number(metric.goal.toFixed(1)),
        avg7d: Number(avg7d.toFixed(1)),
        met: metric.met,
        status,
        barColor,
        unit: selectedKpi.unit,
      };
    });
  }, [stats, selectedKpi]);

  const matrixRows = useMemo(() => {
    if (!stats) return [];
    const reversed = [...stats.daily].sort((a, b) => b.date.localeCompare(a.date));
    return showAllDays ? reversed : reversed.slice(0, 14);
  }, [stats, showAllDays]);

  const visibleMicros = useMemo(() => {
    if (!stats) return [];
    return showAllMicros
      ? stats.micronutrient_averages
      : stats.micronutrient_averages.slice(0, 10);
  }, [stats, showAllMicros]);

  if (statsQuery.isPending) {
    return (
      <div className="flex items-center justify-center rounded-lg border border-zinc-200 bg-white p-12 text-sm text-zinc-500 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-400">
        <Loader2 className="mr-2 h-4 w-4 animate-spin text-emerald-600" />
        <span>Loading KPI trends…</span>
      </div>
    );
  }

  if (statsQuery.isError) {
    return (
      <div
        role="alert"
        className="flex items-start gap-2 rounded-md border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800 dark:border-red-900/60 dark:bg-red-950/50 dark:text-red-300"
      >
        <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
        <span>{getErrorMessage(statsQuery.error, 'Failed to load nutrition stats.')}</span>
      </div>
    );
  }

  if (!stats || stats.logged_days === 0) {
    return (
      <div className="rounded-lg border border-dashed border-zinc-300 bg-white p-10 text-center dark:border-zinc-700 dark:bg-zinc-900">
        <Target className="mx-auto mb-2 h-8 w-8 text-zinc-400" />
        <p className="text-sm font-medium text-zinc-900 dark:text-zinc-100">
          No meals logged in the last {days} days yet
        </p>
        <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
          Log meals in your Diary to see KPI adherence, streaks, and micronutrient trends.
        </p>
      </div>
    );
  }

  const overallPct = Math.max(0, Math.min(100, stats.overall_adherence_pct));
  const carbColHeader = stats.carb_mode === 'net' ? 'NC' : 'Carb';

  return (
    <div className="space-y-6">
      {/* Hero Summary Strip */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <div className="rounded-lg border border-zinc-200 bg-white p-4 shadow-xs dark:border-zinc-800 dark:bg-zinc-900">
          <p className="text-[11px] font-medium uppercase tracking-wide text-zinc-500 dark:text-zinc-400">
            Overall Adherence
          </p>
          <p className="mt-1 text-2xl font-semibold tabular-nums text-zinc-900 dark:text-zinc-100">
            {Math.round(stats.overall_adherence_pct)}%
          </p>
          <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-zinc-200 dark:bg-zinc-800">
            <div
              className={`h-full rounded-full ${adherenceBarColor(overallPct)}`}
              style={{ width: `${overallPct}%` }}
            />
          </div>
        </div>

        <div className="rounded-lg border border-zinc-200 bg-white p-4 shadow-xs dark:border-zinc-800 dark:bg-zinc-900">
          <p className="text-[11px] font-medium uppercase tracking-wide text-zinc-500 dark:text-zinc-400">
            Logging Streak
          </p>
          <p className="mt-1 text-2xl font-semibold tabular-nums text-zinc-900 dark:text-zinc-100">
            {stats.logging_streak_days}{' '}
            <span className="text-sm font-normal text-zinc-500 dark:text-zinc-400">
              {stats.logging_streak_days === 1 ? 'day' : 'days'}
            </span>
          </p>
          <p className="mt-1.5 text-xs tabular-nums text-zinc-500 dark:text-zinc-400">
            Best: {stats.longest_streak_days}d
          </p>
        </div>

        <div className="rounded-lg border border-zinc-200 bg-white p-4 shadow-xs dark:border-zinc-800 dark:bg-zinc-900">
          <p className="text-[11px] font-medium uppercase tracking-wide text-zinc-500 dark:text-zinc-400">
            Days Logged
          </p>
          <p className="mt-1 text-2xl font-semibold tabular-nums text-zinc-900 dark:text-zinc-100">
            {stats.logged_days}{' '}
            <span className="text-sm font-normal text-zinc-500 dark:text-zinc-400">
              / {stats.days}
            </span>
          </p>
          <p className="mt-1.5 text-xs tabular-nums text-zinc-500 dark:text-zinc-400">
            {Math.round((stats.logged_days / Math.max(1, stats.days)) * 100)}% coverage
          </p>
        </div>

        <div className="rounded-lg border border-zinc-200 bg-white p-4 shadow-xs dark:border-zinc-800 dark:bg-zinc-900">
          <p className="text-[11px] font-medium uppercase tracking-wide text-zinc-500 dark:text-zinc-400">
            Carb Mode
          </p>
          <p className="mt-1 text-2xl font-semibold text-zinc-900 dark:text-zinc-100">
            {stats.carb_mode === 'net' ? 'Net Carbs' : 'Total Carbs'}
          </p>
          <p className="mt-1.5 text-xs text-zinc-500 dark:text-zinc-400">
            Click a KPI below to inspect
          </p>
        </div>
      </div>

      {/* KPI Adherence Grid */}
      {visibleKpis.length === 0 ? (
        <div className="rounded-lg border border-dashed border-zinc-300 bg-white p-6 text-center dark:border-zinc-700 dark:bg-zinc-900">
          <p className="text-sm font-medium text-zinc-900 dark:text-zinc-100">
            All nutrition KPIs are hidden
          </p>
          <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
            Open Customize above to turn KPI cards and trend charts back on.
          </p>
        </div>
      ) : (
        <div className="space-y-4">
          {targetKpis.length > 0 && (
            <div className="space-y-2.5">
              <h2 className="text-xs font-semibold uppercase tracking-wide text-zinc-600 dark:text-zinc-400">
                Targets to Hit
              </h2>
              <div className="grid gap-3 sm:grid-cols-3">
                {targetKpis.map((kpi) => (
                  <KpiCard
                    key={kpi.key}
                    kpi={kpi}
                    selected={selectedKpi?.key === kpi.key}
                    onSelect={() => setSelectedKey(kpi.key)}
                  />
                ))}
              </div>
            </div>
          )}

          {limitKpis.length > 0 && (
            <div className="space-y-2.5">
              <h2 className="text-xs font-semibold uppercase tracking-wide text-zinc-600 dark:text-zinc-400">
                Limits to Stay Under
              </h2>
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                {limitKpis.map((kpi) => (
                  <KpiCard
                    key={kpi.key}
                    kpi={kpi}
                    selected={selectedKpi?.key === kpi.key}
                    onSelect={() => setSelectedKey(kpi.key)}
                  />
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Interactive Daily KPI Trend Chart */}
      {selectedKpi && (
        <div className="rounded-lg border border-zinc-200 bg-white p-4 shadow-xs dark:border-zinc-800 dark:bg-zinc-900">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                {selectedKpi.label} ({selectedKpi.unit}) — Daily Trend
              </h2>
              <p className="text-xs tabular-nums text-zinc-500 dark:text-zinc-400">
                Avg: {formatKpiValue(selectedKpi.daily_average, selectedKpi.unit)} · Current goal:{' '}
                {formatKpiValue(selectedKpi.goal, selectedKpi.unit)}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-3 text-xs text-zinc-500 dark:text-zinc-400">
              <span className="flex items-center gap-1.5">
                <span className="h-2.5 w-2.5 rounded-xs bg-emerald-500" />
                Met
              </span>
              <span className="flex items-center gap-1.5">
                <span
                  className={`h-2.5 w-2.5 rounded-xs ${
                    selectedKpi.direction === 'limit' ? 'bg-red-500' : 'bg-amber-500'
                  }`}
                />
                {selectedKpi.direction === 'limit' ? 'Over Limit' : 'Missed'}
              </span>
              <span className="flex items-center gap-1.5">
                <span className="h-0.5 w-4 bg-sky-400" />
                7d Avg
              </span>
            </div>
          </div>

          <ResponsiveContainer width="100%" height={280}>
            <ComposedChart data={chartData} margin={{ top: 8, right: 16, bottom: 8, left: 0 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="rgba(113,113,122,0.22)" />
              <XAxis
                dataKey="label"
                tick={{ fontSize: 11, fill: '#71717a' }}
                axisLine={{ stroke: 'rgba(113,113,122,0.3)' }}
                tickLine={false}
              />
              <YAxis
                tick={{ fontSize: 11, fill: '#71717a' }}
                axisLine={{ stroke: 'rgba(113,113,122,0.3)' }}
                tickLine={false}
                width={50}
              />
              <Tooltip content={<KpiChartTooltip kpiLabel={selectedKpi.label} />} />
              {selectedKpi.goal > 0 && (
                <ReferenceLine
                  y={selectedKpi.goal}
                  stroke="#71717a"
                  strokeDasharray="4 4"
                  strokeWidth={1.5}
                />
              )}
              <Bar dataKey="value" radius={[3, 3, 0, 0]} isAnimationActive={false}>
                {chartData.map((entry) => (
                  <Cell key={entry.date} fill={entry.barColor} />
                ))}
              </Bar>
              <Line
                type="monotone"
                dataKey="avg7d"
                stroke="#38bdf8"
                strokeWidth={2}
                dot={false}
                connectNulls
                isAnimationActive={false}
              />
            </ComposedChart>
          </ResponsiveContainer>
        </div>
      )}

      {/* Daily Consistency Matrix */}
      {visibleKpis.length > 0 && (
        <div className="rounded-lg border border-zinc-200 bg-white shadow-xs dark:border-zinc-800 dark:bg-zinc-900">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-200 px-4 py-3 dark:border-zinc-800">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                Daily Consistency Matrix
              </h2>
              {(stats.fasting_days_count ?? 0) > 0 && (
                <span className="rounded-full border border-sky-200 bg-sky-50 px-2 py-0.5 text-[11px] font-medium text-sky-700 dark:border-sky-800/70 dark:bg-sky-950/60 dark:text-sky-300">
                  {stats.fasting_days_count} fasting{' '}
                  {stats.fasting_days_count === 1 ? 'day' : 'days'} excluded from goal penalties
                </span>
              )}
            </div>
            {stats.daily.length > 14 && (
              <button
                type="button"
                onClick={() => setShowAllDays((prev) => !prev)}
                className="text-xs font-medium text-emerald-700 hover:underline dark:text-emerald-400"
              >
                {showAllDays ? 'Show recent 14' : `Show all ${stats.daily.length} days`}
              </button>
            )}
          </div>

          <div className="overflow-x-auto">
            <table className="w-full min-w-[420px] text-left text-xs">
              <thead className="bg-zinc-50 text-[10px] uppercase tracking-wide text-zinc-500 dark:bg-zinc-950 dark:text-zinc-400">
                <tr>
                  <th className="px-4 py-2.5 font-medium">Date</th>
                  {visibleMetrics?.calories !== false && (
                    <th className="px-2 py-2.5 text-center font-medium">Cal</th>
                  )}
                  {visibleMetrics?.protein !== false && (
                    <th className="px-2 py-2.5 text-center font-medium">Pro</th>
                  )}
                  {visibleMetrics?.carbs !== false && (
                    <th className="px-2 py-2.5 text-center font-medium">{carbColHeader}</th>
                  )}
                  {visibleMetrics?.fat !== false && (
                    <th className="px-2 py-2.5 text-center font-medium">Fat</th>
                  )}
                  {visibleMetrics?.fiber !== false && (
                    <th className="px-2 py-2.5 text-center font-medium">Fib</th>
                  )}
                  {visibleMetrics?.sugar !== false && (
                    <th className="px-2 py-2.5 text-center font-medium">Sug</th>
                  )}
                  {visibleMetrics?.sodium !== false && (
                    <th className="px-2 py-2.5 text-center font-medium">Sod</th>
                  )}
                  <th className="px-4 py-2.5 text-right font-medium">Score</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-200 dark:divide-zinc-800">
                {matrixRows.map((row) => {
                  const carbsVal = stats.carb_mode === 'net' ? row.net_carbs_g : row.carbs_g;
                  const allCells: Array<{
                    key: KpiKey;
                    met: boolean;
                    direction: KpiDirection;
                    title: string;
                  }> = [
                    {
                      key: 'calories',
                      met: row.met_calories,
                      direction: 'range',
                      title: `Calories: ${Math.round(row.calories_kcal)} / ${Math.round(row.goal_calories_kcal)} kcal`,
                    },
                    {
                      key: 'protein',
                      met: row.met_protein,
                      direction: 'minimum',
                      title: `Protein: ${row.protein_g.toFixed(1)} / ${row.goal_protein_g.toFixed(1)} g`,
                    },
                    {
                      key: 'carbs',
                      met: row.met_carbs,
                      direction: 'limit',
                      title: `${stats.carb_mode === 'net' ? 'Net Carbs' : 'Carbs'}: ${carbsVal.toFixed(1)} / ${row.goal_carbs_g.toFixed(1)} g`,
                    },
                    {
                      key: 'fat',
                      met: row.met_fat,
                      direction: 'limit',
                      title: `Fat: ${row.fat_g.toFixed(1)} / ${row.goal_fat_g.toFixed(1)} g`,
                    },
                    {
                      key: 'fiber',
                      met: row.met_fiber,
                      direction: 'minimum',
                      title: `Fiber: ${row.fiber_g.toFixed(1)} / ${row.goal_fiber_g.toFixed(1)} g`,
                    },
                    {
                      key: 'sugar',
                      met: row.met_sugar,
                      direction: 'limit',
                      title: `Sugar: ${row.sugar_g.toFixed(1)} / ${row.goal_sugar_g.toFixed(1)} g`,
                    },
                    {
                      key: 'sodium',
                      met: row.met_sodium,
                      direction: 'limit',
                      title: `Sodium: ${Math.round(row.sodium_mg)} / ${Math.round(row.goal_sodium_mg)} mg`,
                    },
                  ];
                  const cells = allCells.filter((cell) => visibleMetrics?.[cell.key] !== false);

                  const isFastingDay = row.is_fasting_day === true;

                  return (
                    <tr
                      key={row.date}
                      className={
                        isFastingDay
                          ? 'bg-sky-50/40 dark:bg-sky-950/20'
                          : 'hover:bg-zinc-50 dark:hover:bg-zinc-800/40'
                      }
                    >
                      <td className="px-4 py-2 font-medium tabular-nums text-zinc-900 dark:text-zinc-100">
                        <span className="inline-flex items-center gap-1.5">
                          <span>{row.date}</span>
                          {isFastingDay && (
                            <span className="rounded-sm border border-sky-200 bg-sky-50 px-1.5 py-px text-[10px] font-medium text-sky-700 dark:border-sky-800/70 dark:bg-sky-950/60 dark:text-sky-300">
                              Fast
                            </span>
                          )}
                        </span>
                      </td>
                      {cells.map((cell) => (
                        <td key={cell.key} className="px-2 py-2 text-center">
                          {isFastingDay ? (
                            <span
                              title="Fasting day (excluded from goal penalties)"
                              className="text-zinc-400 dark:text-zinc-500"
                            >
                              —
                            </span>
                          ) : (
                            <span
                              title={cell.title}
                              aria-label={cell.title}
                              className={`inline-block h-3 w-3 rounded-full ${dotColorClass(cell.met, cell.direction)}`}
                            />
                          )}
                        </td>
                      ))}
                      <td className="px-4 py-2 text-right font-semibold tabular-nums text-zinc-900 dark:text-zinc-100">
                        {isFastingDay ? (
                          <span className="text-xs font-medium text-sky-700 dark:text-sky-300">
                            Protected
                          </span>
                        ) : (
                          <>
                            {row.goals_met_count}/7
                            <span className="ml-1.5 font-normal text-zinc-500 dark:text-zinc-400">
                              ({Math.round(row.overall_score_pct)}%)
                            </span>
                          </>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Micronutrient Averages */}
      {stats.micronutrient_averages.length > 0 && (
        <div className="rounded-lg border border-zinc-200 bg-white shadow-xs dark:border-zinc-800 dark:bg-zinc-900">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-200 px-4 py-3 dark:border-zinc-800">
            <div>
              <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                Micronutrient Averages
              </h2>
              <p className="text-xs text-zinc-500 dark:text-zinc-400">
                Sorted by biggest gap first (% Daily Value ·{' '}
                {stats.dri_label ?? 'FDA Daily Values'}).
              </p>
            </div>
            {stats.micronutrient_averages.length > 10 && (
              <button
                type="button"
                onClick={() => setShowAllMicros((prev) => !prev)}
                className="text-xs font-medium text-emerald-700 hover:underline dark:text-emerald-400"
              >
                {showAllMicros
                  ? 'Show top 10'
                  : `Show all (${stats.micronutrient_averages.length})`}
              </button>
            )}
          </div>

          <div className="grid gap-3 p-4 sm:grid-cols-2">
            {visibleMicros.map((micro) => {
              const pct = micro.avg_percent_dv ?? 0;
              const isLow = pct < 50;
              const barPct = Math.max(0, Math.min(100, pct));

              return (
                <div
                  key={micro.key}
                  className={[
                    'rounded-md border p-3',
                    isLow
                      ? 'border-amber-200 bg-amber-50/40 dark:border-amber-900/50 dark:bg-amber-950/20'
                      : 'border-zinc-200 bg-zinc-50 dark:border-zinc-800 dark:bg-zinc-950',
                  ].join(' ')}
                >
                  <div className="flex items-baseline justify-between gap-2 text-xs">
                    <span className="font-medium text-zinc-800 dark:text-zinc-200">
                      {micro.name}
                    </span>
                    <span className="tabular-nums text-zinc-600 dark:text-zinc-400">
                      {micro.avg_daily_amount.toFixed(1).replace(/\.0$/, '')} {micro.unit} ·{' '}
                      <span
                        className={
                          isLow
                            ? 'font-semibold text-amber-700 dark:text-amber-300'
                            : 'font-semibold text-zinc-900 dark:text-zinc-100'
                        }
                      >
                        {Math.round(pct)}% DV
                      </span>
                    </span>
                  </div>
                  <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-zinc-200 dark:bg-zinc-800">
                    <div
                      className={`h-full rounded-full ${isLow ? 'bg-amber-500' : 'bg-emerald-500'}`}
                      style={{ width: `${barPct}%` }}
                    />
                  </div>
                  <p className="mt-1 text-[11px] tabular-nums text-zinc-500 dark:text-zinc-400">
                    Hit ≥80% DV: {micro.days_hit_80pct}/{micro.logged_days} logged days
                  </p>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
