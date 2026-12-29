import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertCircle, Check, Clock, Loader2, Pencil, Square, Timer } from 'lucide-react';
import {
  ApiError,
  endFast,
  fetchFastingSummary,
  startFast,
  toggleFastingDay,
  updateFast,
} from '../api/client';
import type { FastingSummary } from '../api/types';

export interface FastingBannerProps {
  date: string;
}

const TARGET_PRESETS = [16, 18, 20, 24, 36] as const;

function getErrorMessage(err: unknown, fallback: string): string {
  if (err instanceof ApiError) return err.detail;
  if (err instanceof Error) return err.message;
  return fallback;
}

function formatDurationMs(ms: number): string {
  const totalMinutes = Math.max(0, Math.floor(ms / 60_000));
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return `${hours}h ${minutes}m`;
}

function formatTargetEnd(startedAtIso: string, targetHours: number): string {
  const startMs = Date.parse(startedAtIso);
  if (!Number.isFinite(startMs)) return '';
  const end = new Date(startMs + targetHours * 3_600_000);
  const isSameDay = end.toDateString() === new Date().toDateString();
  const timeStr = end.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  if (isSameDay) return timeStr;
  const dayStr = end.toLocaleDateString(undefined, { weekday: 'short' });
  return `${dayStr} ${timeStr}`;
}

function toLocalDateTimeInput(iso: string): string {
  const dt = new Date(iso);
  if (!Number.isFinite(dt.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${dt.getFullYear()}-${pad(dt.getMonth() + 1)}-${pad(dt.getDate())}T${pad(dt.getHours())}:${pad(dt.getMinutes())}`;
}

function localDateTimeToIso(localValue: string): string | null {
  if (!localValue) return null;
  const dt = new Date(localValue);
  if (!Number.isFinite(dt.getTime())) return null;
  return dt.toISOString();
}

export function FastingBanner({ date }: FastingBannerProps) {
  const queryClient = useQueryClient();
  const [targetHours, setTargetHours] = useState<number>(16);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [editStartOpen, setEditStartOpen] = useState(false);
  const [editStartValue, setEditStartValue] = useState('');
  const [error, setError] = useState<string | null>(null);

  const fastingQuery = useQuery<FastingSummary>({
    queryKey: ['fasting'],
    queryFn: () => fetchFastingSummary(30),
    staleTime: 30_000,
  });

  const activeFast = fastingQuery.data?.active_fast ?? null;
  const isFastingDay = Boolean(fastingQuery.data?.fasting_day_dates.includes(date));

  useEffect(() => {
    if (!activeFast) return;
    setNowMs(Date.now());
    const timer = window.setInterval(() => {
      setNowMs(Date.now());
    }, 30_000);
    return () => window.clearInterval(timer);
  }, [activeFast]);

  useEffect(() => {
    if (!activeFast) {
      setEditStartOpen(false);
      setEditStartValue('');
    }
  }, [activeFast]);

  const invalidateFasting = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['fasting'] }),
      queryClient.invalidateQueries({ queryKey: ['nutrition-stats'] }),
    ]);
  };

  const startMutation = useMutation({
    mutationFn: () => startFast({ target_hours: targetHours }),
    onSuccess: async () => {
      setError(null);
      setNowMs(Date.now());
      await invalidateFasting();
    },
    onError: (err) => setError(getErrorMessage(err, 'Could not start fast.')),
  });

  const endMutation = useMutation({
    mutationFn: (sessionId: number) => endFast(sessionId),
    onSuccess: async () => {
      setError(null);
      setEditStartOpen(false);
      await invalidateFasting();
    },
    onError: (err) => setError(getErrorMessage(err, 'Could not end fast.')),
  });

  const updateStartMutation = useMutation({
    mutationFn: ({ sessionId, startedAtIso }: { sessionId: number; startedAtIso: string }) =>
      updateFast(sessionId, { started_at: startedAtIso }),
    onSuccess: async () => {
      setError(null);
      setEditStartOpen(false);
      setNowMs(Date.now());
      await invalidateFasting();
    },
    onError: (err) => setError(getErrorMessage(err, 'Could not update fast start time.')),
  });

  const toggleDayMutation = useMutation({
    mutationFn: () => toggleFastingDay({ fast_date: date, enabled: !isFastingDay }),
    onSuccess: async () => {
      setError(null);
      await invalidateFasting();
    },
    onError: (err) => setError(getErrorMessage(err, 'Could not update fasting day.')),
  });

  if (fastingQuery.isPending) {
    return null;
  }

  const handleOpenEditStart = () => {
    if (!activeFast) return;
    if (!editStartOpen) {
      setEditStartValue(toLocalDateTimeInput(activeFast.started_at));
    }
    setEditStartOpen((prev) => !prev);
  };

  const handleSaveEditStart = () => {
    if (!activeFast) return;
    const iso = localDateTimeToIso(editStartValue);
    if (!iso) {
      setError('Enter a valid start date and time.');
      return;
    }
    updateStartMutation.mutate({ sessionId: activeFast.id, startedAtIso: iso });
  };

  const fastingDayButton = (
    <button
      type="button"
      disabled={toggleDayMutation.isPending}
      onClick={() => toggleDayMutation.mutate()}
      aria-pressed={isFastingDay}
      className={[
        'inline-flex shrink-0 items-center gap-1 rounded-full border px-2.5 py-1 text-xs font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-60',
        isFastingDay
          ? 'border-sky-600 bg-sky-50 text-sky-800 hover:bg-sky-100 dark:border-sky-500/60 dark:bg-sky-950/60 dark:text-sky-300'
          : 'border-zinc-200 bg-zinc-50 text-zinc-600 hover:bg-zinc-100 hover:text-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100',
      ].join(' ')}
    >
      {toggleDayMutation.isPending ? (
        <Loader2 className="h-3 w-3 animate-spin" />
      ) : isFastingDay ? (
        <Check className="h-3 w-3" />
      ) : null}
      <span>Fasting Day</span>
    </button>
  );

  if (!activeFast) {
    return (
      <section className="rounded-lg border border-zinc-200 bg-white px-4 py-2.5 dark:border-zinc-800 dark:bg-zinc-900">
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex items-center gap-2 text-xs font-medium text-zinc-700 dark:text-zinc-300">
            <Timer className="h-4 w-4 shrink-0 text-zinc-500 dark:text-zinc-400" />
            <span>Fasting</span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <select
              value={targetHours}
              onChange={(e) => setTargetHours(Number(e.target.value))}
              aria-label="Fasting target duration"
              className="tabular-nums rounded-md border border-zinc-300 bg-white px-2 py-1 text-xs font-medium text-zinc-800 focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/20 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-200 dark:focus:border-emerald-500"
            >
              {TARGET_PRESETS.map((hrs) => (
                <option key={hrs} value={hrs}>
                  {hrs}h target
                </option>
              ))}
            </select>

            <button
              type="button"
              disabled={startMutation.isPending}
              onClick={() => startMutation.mutate()}
              className="inline-flex shrink-0 items-center gap-1 rounded-md border border-emerald-600/30 bg-emerald-50 px-2.5 py-1 text-xs font-medium text-emerald-800 transition-colors hover:bg-emerald-100 disabled:cursor-not-allowed disabled:opacity-60 dark:border-emerald-500/30 dark:bg-emerald-950/60 dark:text-emerald-300 dark:hover:bg-emerald-950"
            >
              {startMutation.isPending ? (
                <Loader2 className="h-3 w-3 animate-spin" />
              ) : (
                <Timer className="h-3 w-3" />
              )}
              <span>Start Fast</span>
            </button>

            {fastingDayButton}
          </div>
        </div>

        {error && (
          <div
            role="alert"
            className="mt-2 flex items-start gap-1.5 rounded-md border border-red-200 bg-red-50 px-2.5 py-1.5 text-xs text-red-800 dark:border-red-900/60 dark:bg-red-950/50 dark:text-red-300"
          >
            <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span>{error}</span>
          </div>
        )}
      </section>
    );
  }

  const startMs = Date.parse(activeFast.started_at);
  const elapsedMs = Number.isFinite(startMs)
    ? Math.max(0, nowMs - startMs)
    : activeFast.elapsed_hours * 3_600_000;
  const targetMs = Math.max(activeFast.target_hours, 0.1) * 3_600_000;
  const progressPct = Math.min(100, Math.max(0, (elapsedMs / targetMs) * 100));
  const metTarget = elapsedMs >= targetMs;
  const targetEndLabel = formatTargetEnd(activeFast.started_at, activeFast.target_hours);

  return (
    <section className="rounded-lg border border-sky-200 bg-sky-50/40 px-4 py-3 dark:border-sky-900/60 dark:bg-sky-950/20">
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex min-w-0 items-center gap-2.5">
          <div
            className={[
              'flex h-8 w-8 shrink-0 items-center justify-center rounded-md border',
              metTarget
                ? 'border-emerald-300 bg-emerald-50 text-emerald-700 dark:border-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300'
                : 'border-sky-300 bg-white text-sky-700 dark:border-sky-800 dark:bg-zinc-900 dark:text-sky-300',
            ].join(' ')}
          >
            <Timer className="h-4 w-4" />
          </div>
          <div className="min-w-0">
            <p className="tabular-nums text-sm font-semibold text-zinc-900 dark:text-zinc-100">
              {formatDurationMs(elapsedMs)}{' '}
              <span className="text-xs font-normal text-zinc-500 dark:text-zinc-400">
                / {activeFast.target_hours}h
              </span>
              {metTarget && (
                <span className="ml-2 rounded border border-emerald-200 bg-emerald-50 px-1.5 py-px text-[10px] font-medium text-emerald-700 dark:border-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300">
                  Target met
                </span>
              )}
            </p>
            {targetEndLabel && (
              <p className="flex items-center gap-1 text-[11px] text-zinc-500 dark:text-zinc-400">
                <Clock className="h-3 w-3" />
                <span>Goal ends {targetEndLabel}</span>
              </p>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={handleOpenEditStart}
            aria-expanded={editStartOpen}
            className="inline-flex shrink-0 items-center gap-1 rounded-md border border-zinc-300 bg-white px-2.5 py-1 text-xs font-medium text-zinc-700 transition-colors hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800"
          >
            <Pencil className="h-3 w-3" />
            <span>Edit Start</span>
          </button>

          <button
            type="button"
            disabled={endMutation.isPending}
            onClick={() => endMutation.mutate(activeFast.id)}
            className="inline-flex shrink-0 items-center gap-1 rounded-md bg-emerald-600 px-2.5 py-1 text-xs font-medium text-white transition-colors hover:bg-emerald-700 disabled:cursor-not-allowed disabled:opacity-60"
          >
            {endMutation.isPending ? (
              <Loader2 className="h-3 w-3 animate-spin" />
            ) : (
              <Square className="h-3 w-3 fill-current" />
            )}
            <span>End Fast</span>
          </button>

          {fastingDayButton}
        </div>
      </div>

      {/* Thin progress bar */}
      <div className="mt-2.5 h-1.5 overflow-hidden rounded-full bg-zinc-200/80 dark:bg-zinc-800">
        <div
          className={[
            'h-full rounded-full transition-[width] duration-300',
            metTarget ? 'bg-emerald-500 dark:bg-emerald-400' : 'bg-sky-500 dark:bg-sky-400',
          ].join(' ')}
          style={{ width: `${progressPct}%` }}
        />
      </div>

      {/* Collapsible Edit Start Form */}
      {editStartOpen && (
        <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-sky-200/70 pt-2.5 dark:border-sky-900/50">
          <label className="flex items-center gap-1.5 text-xs text-zinc-600 dark:text-zinc-400">
            <span>Started:</span>
            <input
              type="datetime-local"
              value={editStartValue}
              onChange={(e) => setEditStartValue(e.target.value)}
              className="tabular-nums rounded-md border border-zinc-300 bg-white px-2 py-1 text-xs text-zinc-900 focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/20 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
            />
          </label>
          <button
            type="button"
            disabled={updateStartMutation.isPending || !editStartValue}
            onClick={handleSaveEditStart}
            className="inline-flex items-center gap-1 rounded-md bg-emerald-600 px-2.5 py-1 text-xs font-medium text-white hover:bg-emerald-700 disabled:opacity-60"
          >
            {updateStartMutation.isPending && <Loader2 className="h-3 w-3 animate-spin" />}
            <span>Save</span>
          </button>
          <button
            type="button"
            onClick={() => setEditStartOpen(false)}
            className="rounded-md border border-zinc-300 bg-white px-2.5 py-1 text-xs font-medium text-zinc-600 hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300"
          >
            Cancel
          </button>
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="mt-2 flex items-start gap-1.5 rounded-md border border-red-200 bg-red-50 px-2.5 py-1.5 text-xs text-red-800 dark:border-red-900/60 dark:bg-red-950/50 dark:text-red-300"
        >
          <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span>{error}</span>
        </div>
      )}
    </section>
  );
}
