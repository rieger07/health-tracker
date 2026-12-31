import { useMemo, useState } from 'react';
import type { FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertCircle,
  Loader2,
  Plus,
  Scale,
  SlidersHorizontal,
  Timer,
  Trash2,
  X,
} from 'lucide-react';
import {
  CartesianGrid,
  ComposedChart,
  Line,
  ReferenceLine,
  ResponsiveContainer,
  Scatter,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  ApiError,
  createWeightEntry,
  deleteFast,
  deleteWeightEntry,
  fetchBodyProfile,
  fetchBodyTrends,
  fetchFastingSummary,
  fetchWeightHistory,
  updateBodyProfile,
} from '../api/client';
import type { BodyProfileOut } from '../api/types';
import { BodyCompositionTrendsCard } from '../components/BodyCompositionTrendsCard';
import { BodyMetricsPanel } from '../components/BodyMetricsPanel';
import { KpiTrendsPanel } from '../components/KpiTrendsPanel';
import { WeightPredictionCard } from '../components/WeightPredictionCard';
import { useAuth } from '../context/AuthContext';
import {
  KG_TO_LB,
  displayWeightValue,
  formatWeight,
  todayIsoDate,
} from '../utils/units';

type RangeDays = 7 | 14 | 30 | 90;
type ActiveTab = 'kpi' | 'weight';

const RANGE_OPTIONS: Array<{ value: RangeDays; label: string }> = [
  { value: 7, label: '7d' },
  { value: 14, label: '14d' },
  { value: 30, label: '30d' },
  { value: 90, label: '90d' },
];

const NUTRITION_KPI_TOGGLES: Array<{ key: string; label: string }> = [
  { key: 'calories', label: 'Calories' },
  { key: 'protein', label: 'Protein' },
  { key: 'carbs', label: 'Carbs / Net Carbs' },
  { key: 'fat', label: 'Fat' },
  { key: 'fiber', label: 'Fiber' },
  { key: 'sugar', label: 'Sugar' },
  { key: 'sodium', label: 'Sodium' },
];

const BODY_METRIC_TOGGLES: Array<{ key: string; label: string }> = [
  { key: 'bmi', label: 'BMI' },
  { key: 'bmr', label: 'BMR' },
  { key: 'tdee', label: 'TDEE' },
  { key: 'goal_weight', label: 'Goal Weight' },
  { key: 'whtr', label: 'Waist-to-Height' },
  { key: 'body_fat', label: 'Body Fat %' },
  { key: 'protein_per_weight', label: 'Protein / Weight' },
  { key: 'fasting', label: 'Fasting' },
];

interface WeightChartPoint {
  date: string;
  label: string;
  actual: number | null;
  avg7d: number | null;
  predicted: number | null;
  projectedActual: number | null;
  projectedPlanned: number | null;
}

function shortDateLabel(isoDate: string): string {
  const parts = isoDate.split('-');
  if (parts.length !== 3) return isoDate;
  return `${Number(parts[1])}/${Number(parts[2])}`;
}

function getErrorMessage(err: unknown, fallback: string): string {
  if (err instanceof ApiError) return err.detail;
  if (err instanceof Error) return err.message;
  return fallback;
}

const INPUT_CLASS =
  'w-full rounded-md border border-zinc-300 bg-white px-3 py-2 text-sm text-zinc-900 placeholder:text-zinc-400 focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/20 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100 dark:placeholder:text-zinc-600 dark:focus:border-emerald-500';
const LABEL_CLASS =
  'mb-1 block text-xs font-medium uppercase tracking-wide text-zinc-600 dark:text-zinc-400';

export function ProgressPage() {
  const { user } = useAuth();
  const queryClient = useQueryClient();

  const unitSystem: 'metric' | 'imperial' = user?.unit_system ?? 'imperial';
  const weightUnitLabel = unitSystem === 'imperial' ? 'lb' : 'kg';

  const [activeTab, setActiveTab] = useState<ActiveTab>('kpi');
  const [days, setDays] = useState<RangeDays>(30);
  const [customizeOpen, setCustomizeOpen] = useState(false);
  const [showForecast, setShowForecast] = useState(true);
  const [toggleError, setToggleError] = useState<string | null>(null);

  const [logDate, setLogDate] = useState<string>(() => todayIsoDate());
  const [weightInput, setWeightInput] = useState('');
  const [note, setNote] = useState('');
  const [formError, setFormError] = useState<string | null>(null);

  const bodyProfileQuery = useQuery<BodyProfileOut>({
    queryKey: ['body-profile'],
    queryFn: fetchBodyProfile,
  });
  const bodyProfile = bodyProfileQuery.data;
  const visibleMetrics = bodyProfile?.visible_metrics;

  const toggleMetricMutation = useMutation({
    mutationFn: ({ key, enabled }: { key: string; enabled: boolean }) =>
      updateBodyProfile({ visible_metrics: { [key]: enabled } }),
    onMutate: async ({ key, enabled }) => {
      setToggleError(null);
      await queryClient.cancelQueries({ queryKey: ['body-profile'] });
      const previous = queryClient.getQueryData<BodyProfileOut>(['body-profile']);
      if (previous) {
        queryClient.setQueryData<BodyProfileOut>(['body-profile'], {
          ...previous,
          visible_metrics: {
            ...previous.visible_metrics,
            [key]: enabled,
          },
        });
      }
      return { previous };
    },
    onSuccess: (updated) => {
      queryClient.setQueryData(['body-profile'], updated);
    },
    onError: (err, _vars, context) => {
      if (context?.previous) {
        queryClient.setQueryData(['body-profile'], context.previous);
      }
      setToggleError(getErrorMessage(err, 'Failed to update metric visibility.'));
    },
  });

  const weightQuery = useQuery({
    queryKey: ['weight-history', days],
    queryFn: () => fetchWeightHistory(days),
    enabled: activeTab === 'weight',
  });

  const bodyTrendsQuery = useQuery({
    queryKey: ['body-trends', days],
    queryFn: () => fetchBodyTrends(days),
    enabled: activeTab === 'weight',
  });

  const fastingEnabled = visibleMetrics?.fasting !== false;
  const fastingQuery = useQuery({
    queryKey: ['fasting', days],
    queryFn: () => fetchFastingSummary(days),
    enabled: fastingEnabled,
  });

  const deleteFastMutation = useMutation({
    mutationFn: deleteFast,
    onSuccess: () => {
      void Promise.all([
        queryClient.invalidateQueries({ queryKey: ['fasting'] }),
        queryClient.invalidateQueries({ queryKey: ['nutrition-stats'] }),
      ]);
    },
  });

  const invalidateAfterWeightChange = () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: ['weight-history'] }),
      queryClient.invalidateQueries({ queryKey: ['body-trends'] }),
      queryClient.invalidateQueries({ queryKey: ['body-profile'] }),
      queryClient.invalidateQueries({ queryKey: ['goals'] }),
      queryClient.invalidateQueries({ queryKey: ['diary'] }),
      queryClient.invalidateQueries({ queryKey: ['logs-summary'] }),
      queryClient.invalidateQueries({ queryKey: ['nutrition-stats'] }),
    ]);

  const addWeightMutation = useMutation({
    mutationFn: createWeightEntry,
    onSuccess: () => {
      setWeightInput('');
      setNote('');
      setFormError(null);
      void invalidateAfterWeightChange();
    },
    onError: (err) => {
      setFormError(getErrorMessage(err, 'Failed to save weight entry.'));
    },
  });

  const deleteWeightMutation = useMutation({
    mutationFn: deleteWeightEntry,
    onSuccess: () => {
      void invalidateAfterWeightChange();
    },
  });

  const handleAddWeight = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setFormError(null);

    const parsed = Number(weightInput.trim());
    if (!Number.isFinite(parsed) || parsed <= 0) {
      setFormError(`Enter a valid weight in ${weightUnitLabel}.`);
      return;
    }

    const weightKg = unitSystem === 'imperial' ? parsed / KG_TO_LB : parsed;
    addWeightMutation.mutate({
      log_date: logDate,
      weight_kg: Number(weightKg.toFixed(4)),
      note: note.trim() || null,
    });
  };

  const weightChartData: WeightChartPoint[] = useMemo(() => {
    const history = weightQuery.data;
    if (!history) return [];

    const map = new Map<string, WeightChartPoint>();
    const ensurePoint = (date: string): WeightChartPoint => {
      let existing = map.get(date);
      if (!existing) {
        existing = {
          date,
          label: shortDateLabel(date),
          actual: null,
          avg7d: null,
          predicted: null,
          projectedActual: null,
          projectedPlanned: null,
        };
        map.set(date, existing);
      }
      return existing;
    };

    for (const entry of history.entries) {
      ensurePoint(entry.log_date).actual = Number(
        displayWeightValue(entry.weight_kg, unitSystem).toFixed(1),
      );
    }
    for (const avg of history.moving_avg_7d) {
      ensurePoint(avg.log_date).avg7d = Number(
        displayWeightValue(avg.avg_weight_kg, unitSystem).toFixed(1),
      );
    }

    const trajectory = history.prediction?.trajectory ?? [];
    for (const point of trajectory) {
      const target = ensurePoint(point.log_date);
      if (point.predicted_weight_kg !== null) {
        target.predicted = Number(
          displayWeightValue(point.predicted_weight_kg, unitSystem).toFixed(1),
        );
      }
      if (showForecast) {
        if (point.projected_actual_kg !== null) {
          target.projectedActual = Number(
            displayWeightValue(point.projected_actual_kg, unitSystem).toFixed(1),
          );
        }
        if (point.projected_planned_kg !== null) {
          target.projectedPlanned = Number(
            displayWeightValue(point.projected_planned_kg, unitSystem).toFixed(1),
          );
        }
      }
    }

    // Anchor forecast projection lines to the last 7d moving average point so lines connect smoothly.
    if (showForecast && trajectory.some((p) => p.projected_actual_kg !== null || p.projected_planned_kg !== null)) {
      const sortedAvg = [...history.moving_avg_7d].sort((a, b) =>
        a.log_date.localeCompare(b.log_date),
      );
      const lastAvg = sortedAvg[sortedAvg.length - 1];
      if (lastAvg) {
        const anchor = ensurePoint(lastAvg.log_date);
        const anchorVal = Number(displayWeightValue(lastAvg.avg_weight_kg, unitSystem).toFixed(1));
        if (anchor.projectedActual === null && trajectory.some((p) => p.projected_actual_kg !== null)) {
          anchor.projectedActual = anchorVal;
        }
        if (anchor.projectedPlanned === null && trajectory.some((p) => p.projected_planned_kg !== null)) {
          anchor.projectedPlanned = anchorVal;
        }
      }
    }

    return Array.from(map.values()).sort((a, b) => a.date.localeCompare(b.date));
  }, [weightQuery.data, unitSystem, showForecast]);

  const sortedEntries = useMemo(() => {
    const list = weightQuery.data?.entries ?? [];
    return [...list].sort((a, b) => b.log_date.localeCompare(a.log_date));
  }, [weightQuery.data]);

  const goalWeightDisplay = useMemo(() => {
    if (
      bodyProfile?.goal_weight_kg === null ||
      bodyProfile?.goal_weight_kg === undefined ||
      visibleMetrics?.goal_weight === false
    ) {
      return null;
    }
    return displayWeightValue(bodyProfile.goal_weight_kg, unitSystem);
  }, [bodyProfile?.goal_weight_kg, visibleMetrics?.goal_weight, unitSystem]);

  return (
    <div className="space-y-6">
      {/* Header & Controls */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-zinc-900 dark:text-zinc-100">
            Stats
          </h1>
          <p className="text-sm text-zinc-500 dark:text-zinc-400">
            KPI adherence, macro &amp; limit trends, and body weight.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* Segmented View Tabs */}
          <div
            role="tablist"
            aria-label="Stats view"
            className="inline-flex rounded-md border border-zinc-200 bg-white p-1 dark:border-zinc-800 dark:bg-zinc-900"
          >
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'kpi'}
              onClick={() => setActiveTab('kpi')}
              className={[
                'rounded-sm px-3 py-1 text-xs font-medium transition-colors',
                activeTab === 'kpi'
                  ? 'bg-emerald-600 text-white'
                  : 'text-zinc-600 hover:bg-zinc-100 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100',
              ].join(' ')}
            >
              KPI Trends
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'weight'}
              onClick={() => setActiveTab('weight')}
              className={[
                'rounded-sm px-3 py-1 text-xs font-medium transition-colors',
                activeTab === 'weight'
                  ? 'bg-emerald-600 text-white'
                  : 'text-zinc-600 hover:bg-zinc-100 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100',
              ].join(' ')}
            >
              Weight
            </button>
          </div>

          {/* Time Range Selector */}
          <div
            role="group"
            aria-label="Time range"
            className="inline-flex rounded-md border border-zinc-200 bg-white p-1 dark:border-zinc-800 dark:bg-zinc-900"
          >
            {RANGE_OPTIONS.map((option) => (
              <button
                key={option.value}
                type="button"
                onClick={() => setDays(option.value)}
                className={[
                  'rounded-sm px-2.5 py-1 text-xs font-medium transition-colors',
                  days === option.value
                    ? 'bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900'
                    : 'text-zinc-600 hover:bg-zinc-100 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100',
                ].join(' ')}
              >
                {option.label}
              </button>
            ))}
          </div>

          {/* Customize Button */}
          <button
            type="button"
            onClick={() => setCustomizeOpen((prev) => !prev)}
            aria-expanded={customizeOpen}
            className={[
              'inline-flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-xs font-medium transition-colors',
              customizeOpen
                ? 'border-emerald-600 bg-emerald-50 text-emerald-800 dark:border-emerald-500 dark:bg-emerald-950/60 dark:text-emerald-300'
                : 'border-zinc-200 bg-white text-zinc-700 hover:bg-zinc-50 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800',
            ].join(' ')}
          >
            <SlidersHorizontal className="h-3.5 w-3.5" />
            <span>Customize</span>
          </button>
        </div>
      </div>

      {/* Metric Visibility Drawer */}
      {customizeOpen && (
        <div className="space-y-4 rounded-lg border border-zinc-200 bg-white p-4 shadow-xs dark:border-zinc-800 dark:bg-zinc-900">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-200 pb-2.5 dark:border-zinc-800">
            <div>
              <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                Visible Metrics
              </h2>
              <p className="text-xs text-zinc-500 dark:text-zinc-400">
                Changes save automatically to your account.{' '}
                <Link
                  to="/settings#body-profile"
                  className="font-medium text-emerald-700 hover:underline dark:text-emerald-400"
                >
                  Edit measurements
                </Link>
              </p>
            </div>
            <button
              type="button"
              onClick={() => setCustomizeOpen(false)}
              aria-label="Close customize panel"
              className="rounded-md p-1 text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          {toggleError && (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800 dark:border-red-900/60 dark:bg-red-950/50 dark:text-red-300"
            >
              <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span>{toggleError}</span>
            </div>
          )}

          <div className="grid gap-4 md:grid-cols-2">
            <div>
              <p className="mb-2 text-[11px] font-semibold uppercase tracking-wide text-zinc-500 dark:text-zinc-400">
                Nutrition KPIs
              </p>
              <div className="grid grid-cols-2 gap-2">
                {NUTRITION_KPI_TOGGLES.map((item) => {
                  const checked = visibleMetrics?.[item.key] !== false;
                  return (
                    <label
                      key={item.key}
                      className="flex cursor-pointer items-center gap-2 text-xs text-zinc-800 dark:text-zinc-200"
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={(e) =>
                          toggleMetricMutation.mutate({
                            key: item.key,
                            enabled: e.target.checked,
                          })
                        }
                        className="h-4 w-4 rounded-sm border-zinc-300 text-emerald-600 accent-emerald-600"
                      />
                      <span>{item.label}</span>
                    </label>
                  );
                })}
              </div>
            </div>

            <div>
              <p className="mb-2 text-[11px] font-semibold uppercase tracking-wide text-zinc-500 dark:text-zinc-400">
                Body Metrics
              </p>
              <div className="grid grid-cols-2 gap-2">
                {BODY_METRIC_TOGGLES.map((item) => {
                  const checked = visibleMetrics?.[item.key] !== false;
                  return (
                    <label
                      key={item.key}
                      className="flex cursor-pointer items-center gap-2 text-xs text-zinc-800 dark:text-zinc-200"
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={(e) =>
                          toggleMetricMutation.mutate({
                            key: item.key,
                            enabled: e.target.checked,
                          })
                        }
                        className="h-4 w-4 rounded-sm border-zinc-300 text-emerald-600 accent-emerald-600"
                      />
                      <span>{item.label}</span>
                    </label>
                  );
                })}
              </div>
            </div>
          </div>
        </div>
      )}

      {activeTab === 'kpi' ? (
        <div className="space-y-6">
          <KpiTrendsPanel days={days} visibleMetrics={visibleMetrics} />

          {fastingEnabled &&
            fastingQuery.data &&
            (Boolean(fastingQuery.data.active_fast) ||
              fastingQuery.data.completed_count > 0 ||
              fastingQuery.data.fasting_days_count > 0) && (
              <div className="space-y-4 rounded-lg border border-zinc-200 bg-white p-4 shadow-xs dark:border-zinc-800 dark:bg-zinc-900">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-200 pb-3 dark:border-zinc-800">
                  <div className="flex items-center gap-2">
                    <Timer className="h-4 w-4 text-sky-600 dark:text-sky-400" />
                    <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                      Fasting Summary — Last {days} Days
                    </h2>
                  </div>
                  {fastingQuery.data.active_fast && (
                    <span className="rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[11px] font-medium tabular-nums text-emerald-700 dark:border-emerald-800/70 dark:bg-emerald-950/60 dark:text-emerald-300">
                      Active fast: {fastingQuery.data.active_fast.elapsed_hours.toFixed(1)}h /{' '}
                      {fastingQuery.data.active_fast.target_hours}h
                    </span>
                  )}
                </div>

                <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
                  <div className="rounded-md border border-zinc-200 bg-zinc-50 p-3 dark:border-zinc-800 dark:bg-zinc-950">
                    <p className="text-[10px] font-medium uppercase tracking-wide text-zinc-500 dark:text-zinc-400">
                      Completed
                    </p>
                    <p className="mt-0.5 text-lg font-semibold tabular-nums text-zinc-900 dark:text-zinc-100">
                      {fastingQuery.data.completed_count}
                    </p>
                  </div>
                  <div className="rounded-md border border-zinc-200 bg-zinc-50 p-3 dark:border-zinc-800 dark:bg-zinc-950">
                    <p className="text-[10px] font-medium uppercase tracking-wide text-zinc-500 dark:text-zinc-400">
                      Target Met
                    </p>
                    <p className="mt-0.5 text-lg font-semibold tabular-nums text-zinc-900 dark:text-zinc-100">
                      {fastingQuery.data.completed_count > 0
                        ? `${Math.round(
                            (fastingQuery.data.target_met_count /
                              fastingQuery.data.completed_count) *
                              100,
                          )}%`
                        : '—'}
                    </p>
                  </div>
                  <div className="rounded-md border border-zinc-200 bg-zinc-50 p-3 dark:border-zinc-800 dark:bg-zinc-950">
                    <p className="text-[10px] font-medium uppercase tracking-wide text-zinc-500 dark:text-zinc-400">
                      Avg Duration
                    </p>
                    <p className="mt-0.5 text-lg font-semibold tabular-nums text-zinc-900 dark:text-zinc-100">
                      {fastingQuery.data.avg_duration_hours.toFixed(1)}h
                    </p>
                  </div>
                  <div className="rounded-md border border-zinc-200 bg-zinc-50 p-3 dark:border-zinc-800 dark:bg-zinc-950">
                    <p className="text-[10px] font-medium uppercase tracking-wide text-zinc-500 dark:text-zinc-400">
                      Longest
                    </p>
                    <p className="mt-0.5 text-lg font-semibold tabular-nums text-zinc-900 dark:text-zinc-100">
                      {fastingQuery.data.longest_duration_hours.toFixed(1)}h
                    </p>
                  </div>
                  <div className="rounded-md border border-zinc-200 bg-zinc-50 p-3 dark:border-zinc-800 dark:bg-zinc-950">
                    <p className="text-[10px] font-medium uppercase tracking-wide text-zinc-500 dark:text-zinc-400">
                      Fasting Days
                    </p>
                    <p className="mt-0.5 text-lg font-semibold tabular-nums text-zinc-900 dark:text-zinc-100">
                      {fastingQuery.data.fasting_days_count}
                    </p>
                  </div>
                </div>

                {fastingQuery.data.recent_fasts.length > 0 && (
                  <ul className="divide-y divide-zinc-200 rounded-md border border-zinc-200 dark:divide-zinc-800 dark:border-zinc-800">
                    {fastingQuery.data.recent_fasts.slice(0, 10).map((session) => {
                      const isDeletingFast =
                        deleteFastMutation.isPending &&
                        deleteFastMutation.variables === session.id;
                      const startLabel = new Date(session.started_at).toLocaleDateString(
                        undefined,
                        { month: 'short', day: 'numeric' },
                      );
                      return (
                        <li
                          key={session.id}
                          className="flex items-center justify-between gap-3 px-3.5 py-2.5 text-xs"
                        >
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="font-medium tabular-nums text-zinc-900 dark:text-zinc-100">
                                {session.fast_date ?? startLabel}
                              </span>
                              <span className="tabular-nums text-zinc-600 dark:text-zinc-300">
                                {session.elapsed_hours.toFixed(1)}h / {session.target_hours}h
                              </span>
                              {session.is_active ? (
                                <span className="rounded-sm border border-emerald-200 bg-emerald-50 px-1.5 py-px text-[10px] font-medium text-emerald-700 dark:border-emerald-800/70 dark:bg-emerald-950/60 dark:text-emerald-300">
                                  Active
                                </span>
                              ) : session.met_target ? (
                                <span className="rounded-sm border border-emerald-200 bg-emerald-50 px-1.5 py-px text-[10px] font-medium text-emerald-700 dark:border-emerald-800/70 dark:bg-emerald-950/60 dark:text-emerald-300">
                                  Target met
                                </span>
                              ) : null}
                              {session.is_fasting_day && (
                                <span className="rounded-sm border border-sky-200 bg-sky-50 px-1.5 py-px text-[10px] font-medium text-sky-700 dark:border-sky-800/70 dark:bg-sky-950/60 dark:text-sky-300">
                                  Fasting day
                                </span>
                              )}
                            </div>
                            {session.note && (
                              <p className="mt-0.5 truncate text-zinc-500 dark:text-zinc-400">
                                {session.note}
                              </p>
                            )}
                          </div>

                          <button
                            type="button"
                            onClick={() => deleteFastMutation.mutate(session.id)}
                            disabled={isDeletingFast}
                            aria-label={`Delete fasting session on ${session.fast_date ?? startLabel}`}
                            className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-zinc-200 text-zinc-500 transition-colors hover:border-red-300 hover:bg-red-50 hover:text-red-700 disabled:opacity-50 dark:border-zinc-700 dark:text-zinc-400 dark:hover:border-red-900/60 dark:hover:bg-red-950/50 dark:hover:text-red-300"
                          >
                            {isDeletingFast ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                              <Trash2 className="h-3.5 w-3.5" />
                            )}
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>
            )}
        </div>
      ) : (
        <div className="space-y-6">
          {/* Log Weight Form */}
          <form
            onSubmit={handleAddWeight}
            className="rounded-lg border border-zinc-200 bg-white p-4 shadow-xs dark:border-zinc-800 dark:bg-zinc-900"
          >
            <div className="mb-3 flex items-center gap-2">
              <Scale className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
              <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">Log Weight</h2>
            </div>

            <div className="grid gap-3 sm:grid-cols-[10rem_9rem_1fr_auto] sm:items-end">
              <div>
                <label htmlFor="weight-date" className={LABEL_CLASS}>
                  Date
                </label>
                <input
                  id="weight-date"
                  type="date"
                  required
                  value={logDate}
                  onChange={(e) => setLogDate(e.target.value)}
                  className={`${INPUT_CLASS} tabular-nums`}
                />
              </div>

              <div>
                <label htmlFor="weight-value" className={LABEL_CLASS}>
                  Weight ({weightUnitLabel})
                </label>
                <input
                  id="weight-value"
                  type="number"
                  step="0.1"
                  min="0"
                  required
                  value={weightInput}
                  onChange={(e) => setWeightInput(e.target.value)}
                  placeholder={unitSystem === 'imperial' ? 'e.g., 175.4' : 'e.g., 79.5'}
                  className={`${INPUT_CLASS} tabular-nums`}
                />
              </div>

              <div>
                <label htmlFor="weight-note" className={LABEL_CLASS}>
                  Note (optional)
                </label>
                <input
                  id="weight-note"
                  type="text"
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                  placeholder="e.g., Morning weigh-in"
                  className={INPUT_CLASS}
                />
              </div>

              <button
                type="submit"
                disabled={addWeightMutation.isPending}
                className="inline-flex h-[38px] items-center justify-center gap-1.5 rounded-md bg-emerald-600 px-4 text-sm font-medium text-white transition-colors hover:bg-emerald-700 disabled:opacity-60"
              >
                {addWeightMutation.isPending ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Plus className="h-4 w-4" />
                )}
                <span>Save</span>
              </button>
            </div>

            {formError && (
              <div
                role="alert"
                className="mt-3 flex items-start gap-2 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800 dark:border-red-900/60 dark:bg-red-950/50 dark:text-red-300"
              >
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                <span>{formError}</span>
              </div>
            )}
          </form>

          {/* Body Metrics Panel */}
          <BodyMetricsPanel
            profile={bodyProfile}
            unitSystem={unitSystem}
            onCustomize={() => setCustomizeOpen(true)}
          />

          {/* Actual vs. Predicted Weight Trend */}
          <WeightPredictionCard
            prediction={weightQuery.data?.prediction}
            unitSystem={unitSystem}
          />

          {/* Weight Chart */}
          <div className="rounded-lg border border-zinc-200 bg-white p-4 shadow-xs dark:border-zinc-800 dark:bg-zinc-900">
            <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
              <div>
                <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                  Weight ({weightUnitLabel}) — Last {days} Days
                </h2>
                <div className="mt-1.5 flex flex-wrap items-center gap-3 text-xs text-zinc-500 dark:text-zinc-400">
                  <span className="flex items-center gap-1.5">
                    <span className="h-2 w-2 rounded-full bg-zinc-500 dark:bg-zinc-400" />
                    Entry
                  </span>
                  <span className="flex items-center gap-1.5">
                    <span className="h-0.5 w-4 bg-emerald-500" />
                    7d Avg
                  </span>
                  <span className="flex items-center gap-1.5">
                    <span className="h-0.5 w-4 border-t-2 border-dashed border-sky-400" />
                    Predicted
                  </span>
                  {showForecast && (
                    <>
                      <span className="flex items-center gap-1.5">
                        <span className="h-0.5 w-4 border-t-2 border-dotted border-emerald-500" />
                        +30d Actual Pace
                      </span>
                      <span className="flex items-center gap-1.5">
                        <span className="h-0.5 w-4 border-t-2 border-dotted border-sky-400" />
                        +30d Planned
                      </span>
                    </>
                  )}
                  {goalWeightDisplay !== null && (
                    <span className="flex items-center gap-1.5 tabular-nums">
                      <span className="h-0.5 w-4 border-t-2 border-dashed border-amber-500" />
                      Goal ({goalWeightDisplay.toFixed(1)} {weightUnitLabel})
                    </span>
                  )}
                </div>
              </div>

              <label className="inline-flex cursor-pointer items-center gap-2 rounded-md border border-zinc-200 bg-zinc-50 px-2.5 py-1.5 text-xs font-medium text-zinc-700 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-300">
                <input
                  type="checkbox"
                  checked={showForecast}
                  onChange={(e) => setShowForecast(e.target.checked)}
                  className="h-3.5 w-3.5 rounded-sm border-zinc-300 text-emerald-600 accent-emerald-600"
                />
                <span>Show +30d Forecast</span>
              </label>
            </div>

            {weightQuery.isPending ? (
              <div className="flex h-[280px] items-center justify-center text-sm text-zinc-500">
                <Loader2 className="mr-2 h-4 w-4 animate-spin text-emerald-600" />
                <span>Loading weight history…</span>
              </div>
            ) : weightChartData.length === 0 ? (
              <div className="flex h-[280px] items-center justify-center text-sm text-zinc-500 dark:text-zinc-400">
                No weight entries recorded in this period.
              </div>
            ) : (
              <ResponsiveContainer width="100%" height={280}>
                <ComposedChart
                  data={weightChartData}
                  margin={{ top: 8, right: 16, bottom: 8, left: 0 }}
                >
                  <CartesianGrid strokeDasharray="3 3" stroke="rgba(113,113,122,0.22)" />
                  <XAxis
                    dataKey="label"
                    tick={{ fontSize: 11, fill: '#71717a' }}
                    axisLine={{ stroke: 'rgba(113,113,122,0.3)' }}
                    tickLine={false}
                  />
                  <YAxis
                    domain={['auto', 'auto']}
                    tick={{ fontSize: 11, fill: '#71717a' }}
                    axisLine={{ stroke: 'rgba(113,113,122,0.3)' }}
                    tickLine={false}
                    width={46}
                  />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: '#18181b',
                      borderColor: '#3f3f46',
                      borderRadius: '0.5rem',
                      color: '#f4f4f5',
                      fontSize: '12px',
                    }}
                    formatter={(value, name) => {
                      const num = typeof value === 'number' ? value : Number(value);
                      const display = Number.isFinite(num)
                        ? `${num.toFixed(1)} ${weightUnitLabel}`
                        : String(value ?? '');
                      const label =
                        name === 'avg7d'
                          ? '7d Moving Avg'
                          : name === 'predicted'
                            ? 'Predicted (Calories/Plan)'
                            : name === 'projectedActual'
                              ? '+30d Forecast (Actual Pace)'
                              : name === 'projectedPlanned'
                                ? '+30d Forecast (Planned)'
                                : 'Weight';
                      return [display, label];
                    }}
                  />
                  {goalWeightDisplay !== null && (
                    <ReferenceLine
                      y={goalWeightDisplay}
                      stroke="#f59e0b"
                      strokeDasharray="4 4"
                      strokeWidth={1.5}
                    />
                  )}
                  <Line
                    type="linear"
                    dataKey="predicted"
                    stroke="#38bdf8"
                    strokeWidth={2}
                    strokeDasharray="6 4"
                    dot={false}
                    connectNulls
                    isAnimationActive={false}
                  />
                  {showForecast && (
                    <Line
                      type="linear"
                      dataKey="projectedActual"
                      stroke="#10b981"
                      strokeWidth={2}
                      strokeDasharray="2 4"
                      dot={false}
                      connectNulls
                      isAnimationActive={false}
                    />
                  )}
                  {showForecast && (
                    <Line
                      type="linear"
                      dataKey="projectedPlanned"
                      stroke="#38bdf8"
                      strokeWidth={2}
                      strokeDasharray="2 4"
                      dot={false}
                      connectNulls
                      isAnimationActive={false}
                    />
                  )}
                  <Line
                    type="linear"
                    dataKey="avg7d"
                    stroke="#10b981"
                    strokeWidth={2.5}
                    dot={false}
                    connectNulls
                    isAnimationActive={false}
                  />
                  <Scatter dataKey="actual" fill="#71717a" isAnimationActive={false} />
                </ComposedChart>
              </ResponsiveContainer>
            )}
          </div>

          {/* Body Composition Trends (BMI & Body Fat %) */}
          <BodyCompositionTrendsCard
            trends={bodyTrendsQuery.data}
            isLoading={bodyTrendsQuery.isPending}
            days={days}
            profile={bodyProfile}
            unitSystem={unitSystem}
            showBmi={visibleMetrics?.bmi !== false}
            showBodyFat={visibleMetrics?.body_fat !== false}
            showGoalWeight={visibleMetrics?.goal_weight !== false}
            onMeasurementChanged={() => {
              void Promise.all([
                queryClient.invalidateQueries({ queryKey: ['body-trends'] }),
                queryClient.invalidateQueries({ queryKey: ['body-profile'] }),
                queryClient.invalidateQueries({ queryKey: ['weight-history'] }),
              ]);
            }}
          />

          {/* Recent Weight Entries */}
          <div className="rounded-lg border border-zinc-200 bg-white shadow-xs dark:border-zinc-800 dark:bg-zinc-900">
            <div className="border-b border-zinc-200 px-4 py-3 dark:border-zinc-800">
              <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                Recent Weight Entries
              </h2>
            </div>

            {sortedEntries.length === 0 ? (
              <p className="p-4 text-sm text-zinc-500 dark:text-zinc-400">No entries yet.</p>
            ) : (
              <ul className="divide-y divide-zinc-200 dark:divide-zinc-800">
                {sortedEntries.map((entry) => {
                  const isDeleting =
                    deleteWeightMutation.isPending && deleteWeightMutation.variables === entry.id;
                  return (
                    <li
                      key={entry.id}
                      className="flex items-center justify-between gap-3 px-4 py-3 text-sm"
                    >
                      <div className="min-w-0">
                        <p className="font-medium tabular-nums text-zinc-900 dark:text-zinc-100">
                          {formatWeight(entry.weight_kg, unitSystem)}
                          <span className="ml-2 text-xs font-normal text-zinc-500 dark:text-zinc-400">
                            {entry.log_date}
                          </span>
                        </p>
                        {entry.note && (
                          <p className="truncate text-xs text-zinc-500 dark:text-zinc-400">
                            {entry.note}
                          </p>
                        )}
                      </div>

                      <button
                        type="button"
                        onClick={() => deleteWeightMutation.mutate(entry.id)}
                        disabled={isDeleting}
                        aria-label={`Delete weight entry on ${entry.log_date}`}
                        className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-zinc-200 text-zinc-500 transition-colors hover:border-red-300 hover:bg-red-50 hover:text-red-700 disabled:opacity-50 dark:border-zinc-700 dark:text-zinc-400 dark:hover:border-red-900/60 dark:hover:bg-red-950/50 dark:hover:text-red-300"
                      >
                        {isDeleting ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Trash2 className="h-3.5 w-3.5" />
                        )}
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
