import { useMemo, useState } from 'react';
import type { FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertCircle,
  Loader2,
  Plus,
  Scale,
  Trash2,
} from 'lucide-react';
import {
  Bar,
  BarChart,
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
  deleteWeightEntry,
  fetchGoals,
  fetchLogsSummary,
  fetchWeightHistory,
} from '../api/client';
import { useAuth } from '../context/AuthContext';
import {
  KG_TO_LB,
  displayWeightValue,
  formatWeight,
  todayIsoDate,
} from '../utils/units';

type RangeDays = 7 | 30 | 90;

const RANGE_OPTIONS: Array<{ value: RangeDays; label: string }> = [
  { value: 7, label: '7d' },
  { value: 30, label: '30d' },
  { value: 90, label: '90d' },
];

interface WeightChartPoint {
  date: string;
  label: string;
  actual: number | null;
  avg7d: number | null;
}

interface CalorieChartPoint {
  date: string;
  label: string;
  calories: number;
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

  const [days, setDays] = useState<RangeDays>(30);
  const [logDate, setLogDate] = useState<string>(() => todayIsoDate());
  const [weightInput, setWeightInput] = useState('');
  const [note, setNote] = useState('');
  const [formError, setFormError] = useState<string | null>(null);

  const weightQuery = useQuery({
    queryKey: ['weight-history', days],
    queryFn: () => fetchWeightHistory(days),
  });

  const logsSummaryQuery = useQuery({
    queryKey: ['logs-summary', days],
    queryFn: () => fetchLogsSummary(days),
  });

  const goalsQuery = useQuery({
    queryKey: ['goals'],
    queryFn: fetchGoals,
  });

  const addWeightMutation = useMutation({
    mutationFn: createWeightEntry,
    onSuccess: () => {
      setWeightInput('');
      setNote('');
      setFormError(null);
      void queryClient.invalidateQueries({ queryKey: ['weight-history'] });
    },
    onError: (err) => {
      setFormError(getErrorMessage(err, 'Failed to save weight entry.'));
    },
  });

  const deleteWeightMutation = useMutation({
    mutationFn: deleteWeightEntry,
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['weight-history'] });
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
    for (const entry of history.entries) {
      map.set(entry.log_date, {
        date: entry.log_date,
        label: shortDateLabel(entry.log_date),
        actual: Number(displayWeightValue(entry.weight_kg, unitSystem).toFixed(1)),
        avg7d: null,
      });
    }
    for (const avg of history.moving_avg_7d) {
      const existing = map.get(avg.log_date);
      const val = Number(displayWeightValue(avg.avg_weight_kg, unitSystem).toFixed(1));
      if (existing) {
        existing.avg7d = val;
      } else {
        map.set(avg.log_date, {
          date: avg.log_date,
          label: shortDateLabel(avg.log_date),
          actual: null,
          avg7d: val,
        });
      }
    }

    return Array.from(map.values()).sort((a, b) => a.date.localeCompare(b.date));
  }, [weightQuery.data, unitSystem]);

  const calorieChartData: CalorieChartPoint[] = useMemo(() => {
    return (logsSummaryQuery.data ?? []).map((point) => ({
      date: point.date,
      label: shortDateLabel(point.date),
      calories: Math.round(point.calories_kcal),
    }));
  }, [logsSummaryQuery.data]);

  const sortedEntries = useMemo(() => {
    const list = weightQuery.data?.entries ?? [];
    return [...list].sort((a, b) => b.log_date.localeCompare(a.log_date));
  }, [weightQuery.data]);

  const calorieGoal = goalsQuery.data?.calories_kcal ?? 0;

  return (
    <div className="space-y-6">
      {/* Header & Range Selector */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-zinc-900 dark:text-zinc-100">
            Progress
          </h1>
          <p className="text-sm text-zinc-500 dark:text-zinc-400">
            Weight trend, 7-day moving average, and daily calorie intake.
          </p>
        </div>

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
                'rounded-sm px-3 py-1 text-xs font-medium transition-colors',
                days === option.value
                  ? 'bg-emerald-600 text-white'
                  : 'text-zinc-600 hover:bg-zinc-100 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100',
              ].join(' ')}
            >
              {option.label}
            </button>
          ))}
        </div>
      </div>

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

      {/* Weight Chart */}
      <div className="rounded-lg border border-zinc-200 bg-white p-4 shadow-xs dark:border-zinc-800 dark:bg-zinc-900">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
            Weight ({weightUnitLabel}) — Last {days} Days
          </h2>
          <div className="flex items-center gap-4 text-xs text-zinc-500 dark:text-zinc-400">
            <span className="flex items-center gap-1.5">
              <span className="h-2 w-2 rounded-full bg-zinc-500 dark:bg-zinc-400" />
              Entry
            </span>
            <span className="flex items-center gap-1.5">
              <span className="h-0.5 w-4 bg-emerald-500" />
              7d Avg
            </span>
          </div>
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
            <ComposedChart data={weightChartData} margin={{ top: 8, right: 16, bottom: 8, left: 0 }}>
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
                  const label = name === 'avg7d' ? '7d Moving Avg' : 'Weight';
                  return [display, label];
                }}
              />
              <Line
                type="monotone"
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

      {/* Calorie Intake Chart */}
      <div className="rounded-lg border border-zinc-200 bg-white p-4 shadow-xs dark:border-zinc-800 dark:bg-zinc-900">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
            Daily Calories — Last {days} Days
          </h2>
          {calorieGoal > 0 && (
            <span className="text-xs tabular-nums text-zinc-500 dark:text-zinc-400">
              Goal: {Math.round(calorieGoal)} kcal
            </span>
          )}
        </div>

        {logsSummaryQuery.isPending ? (
          <div className="flex h-[280px] items-center justify-center text-sm text-zinc-500">
            <Loader2 className="mr-2 h-4 w-4 animate-spin text-emerald-600" />
            <span>Loading calorie history…</span>
          </div>
        ) : calorieChartData.length === 0 ? (
          <div className="flex h-[280px] items-center justify-center text-sm text-zinc-500 dark:text-zinc-400">
            No logged meals in this period.
          </div>
        ) : (
          <ResponsiveContainer width="100%" height={280}>
            <BarChart data={calorieChartData} margin={{ top: 8, right: 16, bottom: 8, left: 0 }}>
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
                width={48}
              />
              <Tooltip
                contentStyle={{
                  backgroundColor: '#18181b',
                  borderColor: '#3f3f46',
                  borderRadius: '0.5rem',
                  color: '#f4f4f5',
                  fontSize: '12px',
                }}
                formatter={(value) => {
                  const num = typeof value === 'number' ? value : Number(value);
                  return [
                    Number.isFinite(num) ? `${Math.round(num)} kcal` : String(value ?? ''),
                    'Intake',
                  ];
                }}
              />
              {calorieGoal > 0 && (
                <ReferenceLine
                  y={calorieGoal}
                  stroke="#f59e0b"
                  strokeDasharray="4 4"
                  strokeWidth={1.5}
                />
              )}
              <Bar
                dataKey="calories"
                fill="#10b981"
                radius={[4, 4, 0, 0]}
                isAnimationActive={false}
              />
            </BarChart>
          </ResponsiveContainer>
        )}
      </div>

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
  );
}
