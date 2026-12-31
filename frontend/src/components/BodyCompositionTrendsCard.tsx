import { useMemo, useState } from 'react';
import type { FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { useMutation } from '@tanstack/react-query';
import { AlertCircle, Loader2, Plus, Ruler, Trash2, X } from 'lucide-react';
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
import { ApiError, createBodyMeasurement, deleteBodyMeasurement } from '../api/client';
import type {
  BodyMeasurementEntry,
  BodyProfileOut,
  BodyTrendsOut,
} from '../api/types';
import { displayWeightValue, todayIsoDate } from '../utils/units';

const CM_PER_IN = 2.54;

export interface BodyCompositionTrendsCardProps {
  trends: BodyTrendsOut | undefined;
  isLoading: boolean;
  days: number;
  profile: BodyProfileOut | undefined;
  unitSystem: 'imperial' | 'metric';
  showBmi: boolean;
  showBodyFat: boolean;
  showGoalWeight: boolean;
  onMeasurementChanged: () => void;
}

interface BmiChartPoint {
  date: string;
  label: string;
  bmi: number;
  avg7dBmi: number;
  category: string;
}

interface BodyFatChartPoint {
  date: string;
  label: string;
  bodyFatPct: number;
  source: string;
  waistCm: number | null;
  leanMassKg: number | null;
}

function shortDateLabel(isoDate: string): string {
  const parts = isoDate.split('-');
  if (parts.length !== 3) return isoDate;
  return `${Number(parts[1])}/${Number(parts[2])}`;
}

function cmToDisplay(cm: number | null | undefined, unitSystem: 'imperial' | 'metric'): string {
  if (cm === null || cm === undefined || !Number.isFinite(cm)) return '';
  const val = unitSystem === 'imperial' ? cm / CM_PER_IN : cm;
  return val.toFixed(1);
}

function formatLength(cm: number, unitSystem: 'imperial' | 'metric'): string {
  const val = unitSystem === 'imperial' ? cm / CM_PER_IN : cm;
  return `${val.toFixed(1)} ${unitSystem === 'imperial' ? 'in' : 'cm'}`;
}

function formatMass(kg: number, unitSystem: 'imperial' | 'metric'): string {
  const val = displayWeightValue(kg, unitSystem);
  return `${val.toFixed(1)} ${unitSystem === 'imperial' ? 'lb' : 'kg'}`;
}

function bmiCategoryFor(bmi: number): string {
  if (bmi < 18.5) return 'Underweight';
  if (bmi < 25.0) return 'Normal';
  if (bmi < 30.0) return 'Overweight';
  return 'Obese';
}

function computeUsNavyPreview(
  sex: string | undefined,
  heightCm: number | null | undefined,
  waistCm: number | null,
  neckCm: number | null,
  hipCm: number | null,
): number | null {
  if (!heightCm || heightCm <= 0 || waistCm === null || neckCm === null) return null;
  let raw: number | null = null;
  if (sex === 'male') {
    const diff = waistCm - neckCm;
    if (diff > 0) {
      const denom = 1.0324 - 0.19077 * Math.log10(diff) + 0.15456 * Math.log10(heightCm);
      if (denom > 0) raw = 495.0 / denom - 450.0;
    }
  } else if (sex === 'female' && hipCm !== null) {
    const diff = waistCm + hipCm - neckCm;
    if (diff > 0) {
      const denom = 1.29579 - 0.35004 * Math.log10(diff) + 0.221 * Math.log10(heightCm);
      if (denom > 0) raw = 495.0 / denom - 450.0;
    }
  }
  if (raw === null || !Number.isFinite(raw)) return null;
  return Math.round(Math.max(3.0, Math.min(65.0, raw)) * 10) / 10;
}

function parseOptionalLengthCm(
  raw: string,
  label: string,
  unitSystem: 'imperial' | 'metric',
  minCm: number,
  maxCm: number,
): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const num = Number(trimmed);
  if (!Number.isFinite(num) || num <= 0) {
    throw new Error(`Enter a valid ${label.toLowerCase()} measurement.`);
  }
  const cm = unitSystem === 'imperial' ? num * CM_PER_IN : num;
  if (cm < minCm || cm > maxCm) {
    throw new Error(`${label} must be between ${minCm} cm and ${maxCm} cm.`);
  }
  return Number(cm.toFixed(2));
}

function formatDeltaPill(delta: number, suffix = ''): { text: string; className: string } {
  if (Math.abs(delta) < 0.05) {
    return {
      text: `0.0${suffix}`,
      className:
        'border-zinc-200 bg-zinc-100 text-zinc-700 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-300',
    };
  }
  if (delta < 0) {
    return {
      text: `−${Math.abs(delta).toFixed(1)}${suffix}`,
      className:
        'border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-800/70 dark:bg-emerald-950/60 dark:text-emerald-300',
    };
  }
  return {
    text: `+${delta.toFixed(1)}${suffix}`,
    className:
      'border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-800/70 dark:bg-amber-950/50 dark:text-amber-300',
  };
}

function getErrorMessage(err: unknown, fallback: string): string {
  if (err instanceof ApiError) return err.detail;
  if (err instanceof Error) return err.message;
  return fallback;
}

const INPUT_CLASS =
  'w-full rounded-md border border-zinc-300 bg-white px-2.5 py-1.5 text-xs text-zinc-900 placeholder:text-zinc-400 focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/20 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100 dark:placeholder:text-zinc-600 dark:focus:border-emerald-500';
const LABEL_CLASS =
  'mb-1 block text-[10px] font-medium uppercase tracking-wide text-zinc-600 dark:text-zinc-400';

export function BodyCompositionTrendsCard({
  trends,
  isLoading,
  days,
  profile,
  unitSystem,
  showBmi,
  showBodyFat,
  showGoalWeight,
  onMeasurementChanged,
}: BodyCompositionTrendsCardProps) {
  const lengthUnit = unitSystem === 'imperial' ? 'in' : 'cm';

  const [formOpen, setFormOpen] = useState(false);
  const [measureDate, setMeasureDate] = useState<string>(() => todayIsoDate());
  const [waistInput, setWaistInput] = useState('');
  const [neckInput, setNeckInput] = useState('');
  const [hipInput, setHipInput] = useState('');
  const [manualBfInput, setManualBfInput] = useState('');
  const [noteInput, setNoteInput] = useState('');
  const [formError, setFormError] = useState<string | null>(null);

  const openMeasurementForm = () => {
    setFormError(null);
    setMeasureDate(todayIsoDate());
    setWaistInput(cmToDisplay(profile?.waist_cm, unitSystem));
    setNeckInput(cmToDisplay(profile?.neck_cm, unitSystem));
    setHipInput(cmToDisplay(profile?.hip_cm, unitSystem));
    setManualBfInput('');
    setNoteInput('');
    setFormOpen(true);
  };

  const saveMeasurementMutation = useMutation({
    mutationFn: createBodyMeasurement,
    onSuccess: () => {
      setFormError(null);
      setFormOpen(false);
      setManualBfInput('');
      setNoteInput('');
      onMeasurementChanged();
    },
    onError: (err) => {
      setFormError(getErrorMessage(err, 'Failed to save measurements.'));
    },
  });

  const deleteMeasurementMutation = useMutation({
    mutationFn: deleteBodyMeasurement,
    onSuccess: () => {
      onMeasurementChanged();
    },
  });

  const previewBf = useMemo(() => {
    if (manualBfInput.trim()) return null;
    try {
      const w = waistInput.trim()
        ? unitSystem === 'imperial'
          ? Number(waistInput) * CM_PER_IN
          : Number(waistInput)
        : null;
      const n = neckInput.trim()
        ? unitSystem === 'imperial'
          ? Number(neckInput) * CM_PER_IN
          : Number(neckInput)
        : null;
      const h = hipInput.trim()
        ? unitSystem === 'imperial'
          ? Number(hipInput) * CM_PER_IN
          : Number(hipInput)
        : null;
      if (
        (w !== null && (!Number.isFinite(w) || w <= 0)) ||
        (n !== null && (!Number.isFinite(n) || n <= 0)) ||
        (h !== null && (!Number.isFinite(h) || h <= 0))
      ) {
        return null;
      }
      return computeUsNavyPreview(profile?.sex, profile?.height_cm, w, n, h);
    } catch {
      return null;
    }
  }, [waistInput, neckInput, hipInput, manualBfInput, unitSystem, profile?.sex, profile?.height_cm]);

  const handleSaveMeasurement = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setFormError(null);

    let waistCm: number | null;
    let neckCm: number | null;
    let hipCm: number | null;
    try {
      waistCm = parseOptionalLengthCm(waistInput, 'Waist', unitSystem, 30, 300);
      neckCm = parseOptionalLengthCm(neckInput, 'Neck', unitSystem, 15, 100);
      hipCm =
        profile?.sex === 'female'
          ? parseOptionalLengthCm(hipInput, 'Hip', unitSystem, 40, 300)
          : null;
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Invalid measurement.');
      return;
    }

    let bodyFatPct: number | null = null;
    if (manualBfInput.trim()) {
      const parsed = Number(manualBfInput.trim());
      if (!Number.isFinite(parsed) || parsed < 3 || parsed > 65) {
        setFormError('Body fat % must be between 3 and 65.');
        return;
      }
      bodyFatPct = Number(parsed.toFixed(1));
    }

    if (waistCm === null && neckCm === null && hipCm === null && bodyFatPct === null) {
      setFormError('Enter at least one tape measurement or a manual body fat %.');
      return;
    }

    saveMeasurementMutation.mutate({
      log_date: measureDate,
      waist_cm: waistCm,
      neck_cm: neckCm,
      hip_cm: hipCm,
      body_fat_pct: bodyFatPct,
      note: noteInput.trim() || null,
    });
  };

  const bmiChartData: BmiChartPoint[] = useMemo(() => {
    return (trends?.bmi_points ?? []).map((p) => ({
      date: p.log_date,
      label: shortDateLabel(p.log_date),
      bmi: p.bmi,
      avg7dBmi: p.avg_7d_bmi,
      category: p.bmi_category,
    }));
  }, [trends?.bmi_points]);

  const bodyFatChartData: BodyFatChartPoint[] = useMemo(() => {
    return (trends?.body_fat_points ?? [])
      .filter((p) => p.body_fat_pct !== null)
      .map((p) => ({
        date: p.log_date,
        label: shortDateLabel(p.log_date),
        bodyFatPct: p.body_fat_pct as number,
        source: p.body_fat_source === 'manual' ? 'Manual' : 'US Navy',
        waistCm: p.waist_cm,
        leanMassKg: p.lean_mass_kg,
      }));
  }, [trends?.body_fat_points]);

  const recentMeasurements: BodyMeasurementEntry[] = useMemo(() => {
    const list = trends?.body_fat_points ?? [];
    return [...list].reverse().slice(0, 5);
  }, [trends?.body_fat_points]);

  if (!showBmi && !showBodyFat) {
    return null;
  }

  const bmiCurrent = trends?.bmi_summary.current;
  const bmiDelta = trends?.bmi_summary.delta;
  const bmiDeltaPill =
    bmiDelta !== null && bmiDelta !== undefined ? formatDeltaPill(bmiDelta) : null;

  const bfCurrent = trends?.body_fat_summary.current;
  const bfDelta = trends?.body_fat_summary.delta;
  const bfDeltaPill =
    bfDelta !== null && bfDelta !== undefined ? formatDeltaPill(bfDelta, '%') : null;

  const goalBmi =
    showGoalWeight && trends?.goal_bmi !== null && trends?.goal_bmi !== undefined
      ? trends.goal_bmi
      : null;

  return (
    <div className={`grid gap-6 ${showBmi && showBodyFat ? 'lg:grid-cols-2' : ''}`}>
      {/* BMI Trend Card */}
      {showBmi && (
        <div className="space-y-3 rounded-lg border border-zinc-200 bg-white p-4 shadow-xs dark:border-zinc-800 dark:bg-zinc-900">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                BMI Trend — Last {days} Days
              </h2>
              <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-zinc-500 dark:text-zinc-400">
                <span className="flex items-center gap-1.5">
                  <span className="h-2 w-2 rounded-full bg-zinc-500 dark:bg-zinc-400" />
                  Entry
                </span>
                <span className="flex items-center gap-1.5">
                  <span className="h-0.5 w-3.5 bg-emerald-500" />
                  7d Avg
                </span>
                {goalBmi !== null && (
                  <span className="flex items-center gap-1.5 tabular-nums">
                    <span className="h-0.5 w-3.5 border-t-2 border-dashed border-amber-500" />
                    Goal ({goalBmi.toFixed(1)})
                  </span>
                )}
              </div>
            </div>

            {bmiCurrent !== null && bmiCurrent !== undefined && (
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-sm font-semibold tabular-nums text-zinc-900 dark:text-zinc-100">
                  {bmiCurrent.toFixed(1)}
                </span>
                <span className="rounded-sm border border-zinc-200 bg-zinc-50 px-1.5 py-0.5 text-[10px] font-medium text-zinc-700 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-300">
                  {bmiCategoryFor(bmiCurrent)}
                </span>
                {bmiDeltaPill && (
                  <span
                    className={`rounded-sm border px-1.5 py-0.5 text-[10px] font-medium tabular-nums ${bmiDeltaPill.className}`}
                  >
                    {bmiDeltaPill.text}
                  </span>
                )}
              </div>
            )}
          </div>

          {isLoading ? (
            <div className="flex h-[220px] items-center justify-center text-xs text-zinc-500">
              <Loader2 className="mr-2 h-4 w-4 animate-spin text-emerald-600" />
              <span>Loading BMI trend…</span>
            </div>
          ) : !trends?.height_cm ? (
            <div className="flex h-[220px] flex-col items-center justify-center rounded-md border border-dashed border-zinc-300 bg-zinc-50 p-4 text-center dark:border-zinc-700 dark:bg-zinc-950">
              <p className="text-xs font-medium text-zinc-700 dark:text-zinc-300">
                Add height in Body Profile to track BMI trend.
              </p>
              <Link
                to="/settings#body-profile"
                className="mt-2 text-xs font-medium text-emerald-700 hover:underline dark:text-emerald-400"
              >
                Open Body Profile →
              </Link>
            </div>
          ) : bmiChartData.length === 0 ? (
            <div className="flex h-[220px] items-center justify-center text-xs text-zinc-500 dark:text-zinc-400">
              No weight entries recorded in this period.
            </div>
          ) : (
            <ResponsiveContainer width="100%" height={220}>
              <ComposedChart
                data={bmiChartData}
                margin={{ top: 8, right: 14, bottom: 8, left: 0 }}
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
                  width={40}
                />
                <Tooltip
                  contentStyle={{
                    backgroundColor: '#18181b',
                    borderColor: '#3f3f46',
                    borderRadius: '0.5rem',
                    color: '#f4f4f5',
                    fontSize: '12px',
                  }}
                  formatter={(value, name, item) => {
                    const num = typeof value === 'number' ? value : Number(value);
                    const formatted = Number.isFinite(num) ? num.toFixed(1) : String(value ?? '');
                    if (name === 'avg7dBmi') {
                      return [formatted, '7d Avg BMI'];
                    }
                    const cat = (item?.payload as BmiChartPoint | undefined)?.category;
                    return [cat ? `${formatted} (${cat})` : formatted, 'Entry BMI'];
                  }}
                />
                <ReferenceLine
                  y={18.5}
                  stroke="#38bdf8"
                  strokeDasharray="3 3"
                  strokeOpacity={0.5}
                  ifOverflow="discard"
                />
                <ReferenceLine
                  y={25}
                  stroke="#10b981"
                  strokeDasharray="3 3"
                  strokeOpacity={0.5}
                  ifOverflow="discard"
                />
                <ReferenceLine
                  y={30}
                  stroke="#f43f5e"
                  strokeDasharray="3 3"
                  strokeOpacity={0.5}
                  ifOverflow="discard"
                />
                {goalBmi !== null && (
                  <ReferenceLine
                    y={goalBmi}
                    stroke="#f59e0b"
                    strokeDasharray="4 4"
                    strokeWidth={1.5}
                    ifOverflow="discard"
                  />
                )}
                <Line
                  type="linear"
                  dataKey="avg7dBmi"
                  stroke="#10b981"
                  strokeWidth={2.5}
                  dot={false}
                  connectNulls
                  isAnimationActive={false}
                />
                <Scatter dataKey="bmi" fill="#71717a" isAnimationActive={false} />
              </ComposedChart>
            </ResponsiveContainer>
          )}
        </div>
      )}

      {/* Est. Body Fat % Trend Card */}
      {showBodyFat && (
        <div className="space-y-3 rounded-lg border border-zinc-200 bg-white p-4 shadow-xs dark:border-zinc-800 dark:bg-zinc-900">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                Est. Body Fat % — Last {days} Days
              </h2>
              <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-zinc-500 dark:text-zinc-400">
                <span className="flex items-center gap-1.5">
                  <span className="h-0.5 w-3.5 bg-violet-500" />
                  Body Fat %
                </span>
                {bfCurrent !== null && bfCurrent !== undefined && (
                  <span className="font-semibold tabular-nums text-zinc-900 dark:text-zinc-100">
                    {bfCurrent.toFixed(1)}%
                  </span>
                )}
                {bfDeltaPill && (
                  <span
                    className={`rounded-sm border px-1.5 py-0.5 text-[10px] font-medium tabular-nums ${bfDeltaPill.className}`}
                  >
                    {bfDeltaPill.text}
                  </span>
                )}
              </div>
            </div>

            <button
              type="button"
              onClick={() => (formOpen ? setFormOpen(false) : openMeasurementForm())}
              className="inline-flex items-center gap-1 rounded-md border border-zinc-200 bg-zinc-50 px-2.5 py-1.5 text-xs font-medium text-zinc-700 transition-colors hover:bg-zinc-100 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-200 dark:hover:bg-zinc-700"
            >
              {formOpen ? <X className="h-3.5 w-3.5" /> : <Plus className="h-3.5 w-3.5" />}
              <span>{formOpen ? 'Cancel' : 'Log Measurements'}</span>
            </button>
          </div>

          {formOpen && (
            <form
              onSubmit={handleSaveMeasurement}
              className="space-y-3 rounded-md border border-zinc-200 bg-zinc-50 p-3 dark:border-zinc-800 dark:bg-zinc-950"
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 text-xs font-medium text-zinc-800 dark:text-zinc-200">
                  <Ruler className="h-3.5 w-3.5 text-violet-600 dark:text-violet-400" />
                  <span>Tape Measurements or Manual %</span>
                </div>
                {previewBf !== null && (
                  <span className="text-[11px] font-medium tabular-nums text-violet-700 dark:text-violet-300">
                    Est. {previewBf.toFixed(1)}% (US Navy)
                  </span>
                )}
              </div>

              <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
                <div>
                  <label htmlFor="measure-date" className={LABEL_CLASS}>
                    Date
                  </label>
                  <input
                    id="measure-date"
                    type="date"
                    required
                    value={measureDate}
                    onChange={(e) => setMeasureDate(e.target.value)}
                    className={`${INPUT_CLASS} tabular-nums`}
                  />
                </div>
                <div>
                  <label htmlFor="measure-waist" className={LABEL_CLASS}>
                    Waist ({lengthUnit})
                  </label>
                  <input
                    id="measure-waist"
                    type="number"
                    step="0.1"
                    min="0"
                    value={waistInput}
                    onChange={(e) => setWaistInput(e.target.value)}
                    placeholder={unitSystem === 'imperial' ? '34.5' : '88'}
                    className={`${INPUT_CLASS} tabular-nums`}
                  />
                </div>
                <div>
                  <label htmlFor="measure-neck" className={LABEL_CLASS}>
                    Neck ({lengthUnit})
                  </label>
                  <input
                    id="measure-neck"
                    type="number"
                    step="0.1"
                    min="0"
                    value={neckInput}
                    onChange={(e) => setNeckInput(e.target.value)}
                    placeholder={unitSystem === 'imperial' ? '15.5' : '39'}
                    className={`${INPUT_CLASS} tabular-nums`}
                  />
                </div>
                {profile?.sex === 'female' && (
                  <div>
                    <label htmlFor="measure-hip" className={LABEL_CLASS}>
                      Hip ({lengthUnit})
                    </label>
                    <input
                      id="measure-hip"
                      type="number"
                      step="0.1"
                      min="0"
                      value={hipInput}
                      onChange={(e) => setHipInput(e.target.value)}
                      placeholder={unitSystem === 'imperial' ? '38.5' : '98'}
                      className={`${INPUT_CLASS} tabular-nums`}
                    />
                  </div>
                )}
                <div>
                  <label htmlFor="measure-manual-bf" className={LABEL_CLASS}>
                    Manual BF% (opt)
                  </label>
                  <input
                    id="measure-manual-bf"
                    type="number"
                    step="0.1"
                    min="3"
                    max="65"
                    value={manualBfInput}
                    onChange={(e) => setManualBfInput(e.target.value)}
                    placeholder="e.g., 22.5"
                    className={`${INPUT_CLASS} tabular-nums`}
                  />
                </div>
                <div className={profile?.sex === 'female' ? '' : 'col-span-2 sm:col-span-1'}>
                  <label htmlFor="measure-note" className={LABEL_CLASS}>
                    Note (opt)
                  </label>
                  <input
                    id="measure-note"
                    type="text"
                    value={noteInput}
                    onChange={(e) => setNoteInput(e.target.value)}
                    placeholder="e.g., Smart scale"
                    className={INPUT_CLASS}
                  />
                </div>
              </div>

              {formError && (
                <div
                  role="alert"
                  className="flex items-start gap-2 rounded-md border border-red-200 bg-red-50 px-2.5 py-1.5 text-xs text-red-800 dark:border-red-900/60 dark:bg-red-950/50 dark:text-red-300"
                >
                  <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  <span>{formError}</span>
                </div>
              )}

              <div className="flex justify-end gap-2">
                <button
                  type="submit"
                  disabled={saveMeasurementMutation.isPending}
                  className="inline-flex items-center gap-1.5 rounded-md bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-700 disabled:opacity-60"
                >
                  {saveMeasurementMutation.isPending ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Plus className="h-3.5 w-3.5" />
                  )}
                  <span>Save Entry</span>
                </button>
              </div>
            </form>
          )}

          {isLoading ? (
            <div className="flex h-[220px] items-center justify-center text-xs text-zinc-500">
              <Loader2 className="mr-2 h-4 w-4 animate-spin text-violet-600" />
              <span>Loading body fat trend…</span>
            </div>
          ) : bodyFatChartData.length === 0 ? (
            <div className="flex h-[220px] flex-col items-center justify-center rounded-md border border-dashed border-zinc-300 bg-zinc-50 p-4 text-center dark:border-zinc-700 dark:bg-zinc-950">
              <p className="text-xs font-medium text-zinc-700 dark:text-zinc-300">
                No body fat entries in the last {days} days.
              </p>
              {trends?.latest_measurement?.body_fat_pct !== null &&
              trends?.latest_measurement?.body_fat_pct !== undefined ? (
                <p className="mt-1 text-[11px] tabular-nums text-zinc-500 dark:text-zinc-400">
                  Latest recorded: {trends.latest_measurement.body_fat_pct.toFixed(1)}% on{' '}
                  {trends.latest_measurement.log_date}.
                </p>
              ) : (
                <p className="mt-1 text-[11px] text-zinc-500 dark:text-zinc-400">
                  Log tape measurements or a manual body fat % to track composition over time.
                </p>
              )}
              <div className="mt-2 flex flex-wrap items-center justify-center gap-3">
                <button
                  type="button"
                  onClick={openMeasurementForm}
                  className="text-xs font-medium text-emerald-700 hover:underline dark:text-emerald-400"
                >
                  Log measurements →
                </button>
                <Link
                  to="/settings#body-profile"
                  className="text-xs font-medium text-zinc-600 hover:underline dark:text-zinc-400"
                >
                  Body Profile
                </Link>
              </div>
            </div>
          ) : (
            <>
              <ResponsiveContainer width="100%" height={220}>
                <ComposedChart
                  data={bodyFatChartData}
                  margin={{ top: 8, right: 14, bottom: 8, left: 0 }}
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
                    width={40}
                    tickFormatter={(v) => `${v}%`}
                  />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: '#18181b',
                      borderColor: '#3f3f46',
                      borderRadius: '0.5rem',
                      color: '#f4f4f5',
                      fontSize: '12px',
                    }}
                    formatter={(value, _name, item) => {
                      const num = typeof value === 'number' ? value : Number(value);
                      const payload = item?.payload as BodyFatChartPoint | undefined;
                      const parts = [
                        Number.isFinite(num) ? `${num.toFixed(1)}%` : String(value ?? ''),
                      ];
                      if (payload?.source) parts.push(`(${payload.source})`);
                      if (payload?.waistCm !== null && payload?.waistCm !== undefined) {
                        parts.push(`· Waist ${formatLength(payload.waistCm, unitSystem)}`);
                      }
                      if (payload?.leanMassKg !== null && payload?.leanMassKg !== undefined) {
                        parts.push(`· Lean ${formatMass(payload.leanMassKg, unitSystem)}`);
                      }
                      return [parts.join(' '), 'Body Fat'];
                    }}
                  />
                  <Line
                    type="linear"
                    dataKey="bodyFatPct"
                    stroke="#8b5cf6"
                    strokeWidth={2.5}
                    dot={{ r: 4, fill: '#8b5cf6' }}
                    connectNulls
                    isAnimationActive={false}
                  />
                </ComposedChart>
              </ResponsiveContainer>

              {bodyFatChartData.length === 1 && (
                <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
                  Log tape measurements or a manual body fat % over time to build your trend.
                </p>
              )}
            </>
          )}

          {recentMeasurements.length > 0 && (
            <ul className="divide-y divide-zinc-200 rounded-md border border-zinc-200 dark:divide-zinc-800 dark:border-zinc-800">
              {recentMeasurements.map((entry) => {
                const isDeleting =
                  entry.id !== null &&
                  deleteMeasurementMutation.isPending &&
                  deleteMeasurementMutation.variables === entry.id;
                const key = entry.id !== null ? `m-${entry.id}` : `baseline-${entry.log_date}`;
                const details: string[] = [];
                if (entry.waist_cm !== null) {
                  details.push(`Waist ${formatLength(entry.waist_cm, unitSystem)}`);
                }
                if (entry.lean_mass_kg !== null) {
                  details.push(`Lean ${formatMass(entry.lean_mass_kg, unitSystem)}`);
                }
                return (
                  <li
                    key={key}
                    className="flex items-center justify-between gap-2 px-3 py-2 text-xs"
                  >
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="font-medium tabular-nums text-zinc-900 dark:text-zinc-100">
                          {entry.body_fat_pct !== null
                            ? `${entry.body_fat_pct.toFixed(1)}%`
                            : 'Tape only'}
                        </span>
                        {entry.body_fat_source && (
                          <span className="rounded-sm border border-zinc-200 bg-zinc-50 px-1.5 py-px text-[10px] font-medium text-zinc-600 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-300">
                            {entry.body_fat_source === 'manual' ? 'Manual' : 'US Navy'}
                          </span>
                        )}
                        <span className="tabular-nums text-zinc-500 dark:text-zinc-400">
                          {entry.log_date}
                        </span>
                      </div>
                      {(details.length > 0 || entry.note) && (
                        <p className="mt-0.5 truncate text-[11px] text-zinc-500 dark:text-zinc-400">
                          {details.join(' · ')}
                          {details.length > 0 && entry.note ? ' · ' : ''}
                          {entry.note ?? ''}
                        </p>
                      )}
                    </div>

                    {entry.id !== null && (
                      <button
                        type="button"
                        onClick={() => deleteMeasurementMutation.mutate(entry.id as number)}
                        disabled={isDeleting}
                        aria-label={`Delete measurement on ${entry.log_date}`}
                        className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-zinc-200 text-zinc-500 transition-colors hover:border-red-300 hover:bg-red-50 hover:text-red-700 disabled:opacity-50 dark:border-zinc-700 dark:text-zinc-400 dark:hover:border-red-900/60 dark:hover:bg-red-950/50 dark:hover:text-red-300"
                      >
                        {isDeleting ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Trash2 className="h-3.5 w-3.5" />
                        )}
                      </button>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
