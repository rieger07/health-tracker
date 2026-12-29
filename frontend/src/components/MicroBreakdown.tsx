import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { ChevronDown, ChevronUp, FlaskConical } from 'lucide-react';
import type { MicroSummaryItem } from '../api/types';

export interface MicroBreakdownProps {
  micronutrients: MicroSummaryItem[];
  totalEntries: number;
  defaultExpanded?: boolean;
  driBasis?: 'nih_dri' | 'fda_dv';
  driLabel?: string | null;
}

const CATEGORY_ORDER = ['vitamin', 'mineral', 'lipid', 'other'] as const;

const CATEGORY_LABELS: Record<string, string> = {
  vitamin: 'Vitamins',
  mineral: 'Minerals',
  lipid: 'Lipids & Fatty Acids',
  other: 'Other',
};

function formatAmount(amount: number): string {
  if (!Number.isFinite(amount) || amount === 0) return '0';
  if (amount >= 100) return Math.round(amount).toLocaleString();
  if (amount >= 10) return Number(amount.toFixed(1)).toString();
  return Number(amount.toFixed(2)).toString();
}

export function MicroBreakdown({
  micronutrients,
  totalEntries,
  defaultExpanded = false,
  driBasis,
  driLabel,
}: MicroBreakdownProps) {
  const [expanded, setExpanded] = useState(defaultExpanded);

  const grouped = useMemo(() => {
    const map = new Map<string, MicroSummaryItem[]>();
    for (const item of micronutrients) {
      const cat = CATEGORY_ORDER.includes(item.category as (typeof CATEGORY_ORDER)[number])
        ? item.category
        : 'other';
      const list = map.get(cat) ?? [];
      list.push(item);
      map.set(cat, list);
    }
    return CATEGORY_ORDER.map((cat) => ({
      category: cat,
      label: CATEGORY_LABELS[cat],
      items: (map.get(cat) ?? []).sort((a, b) => a.name.localeCompare(b.name)),
    })).filter((group) => group.items.length > 0);
  }, [micronutrients]);

  const maxCoveredEntries = useMemo(() => {
    if (micronutrients.length === 0) return 0;
    return Math.max(...micronutrients.map((m) => m.entry_count));
  }, [micronutrients]);

  const omegaBalance = useMemo(() => {
    const byKey = new Map<string, number>();
    for (const item of micronutrients) {
      byKey.set(item.key, item.total_amount);
    }
    const hasAny =
      byKey.has('omega_3_ala') ||
      byKey.has('omega_3_epa') ||
      byKey.has('omega_3_dha') ||
      byKey.has('omega_6');
    if (!hasAny) return null;

    const ala = byKey.get('omega_3_ala') ?? 0;
    const epa = byKey.get('omega_3_epa') ?? 0;
    const dha = byKey.get('omega_3_dha') ?? 0;
    const epaDha = epa + dha;
    const totalOmega3 = ala + epaDha;
    const omega6 = byKey.get('omega_6') ?? 0;
    const ratio = totalOmega3 > 0 && omega6 > 0 ? omega6 / totalOmega3 : null;
    const epaDhaMet = epaDha >= 0.25;

    return { epaDha, totalOmega3, ratio, epaDhaMet };
  }, [micronutrients]);

  return (
    <section className="rounded-lg border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-900">
      <button
        type="button"
        onClick={() => setExpanded((prev) => !prev)}
        aria-expanded={expanded}
        className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left transition-colors hover:bg-zinc-50 dark:hover:bg-zinc-800/50"
      >
        <div className="flex min-w-0 items-center gap-2.5">
          <FlaskConical className="h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
          <div className="min-w-0">
            <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
              Micronutrients
            </h2>
            <p className="text-xs text-zinc-500 dark:text-zinc-400">
              {micronutrients.length === 0
                ? 'No micronutrient data logged yet'
                : `${micronutrients.length} nutrients reported`}
              {driLabel ? ` · ${driLabel}` : ''}
            </p>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          {totalEntries > 0 && (
            <span className="tabular-nums rounded-md border border-zinc-200 bg-zinc-50 px-2 py-0.5 text-[11px] font-medium text-zinc-600 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-400">
              {maxCoveredEntries} / {totalEntries} items reported
            </span>
          )}
          {expanded ? (
            <ChevronUp className="h-4 w-4 text-zinc-500 dark:text-zinc-400" />
          ) : (
            <ChevronDown className="h-4 w-4 text-zinc-500 dark:text-zinc-400" />
          )}
        </div>
      </button>

      {expanded && (
        <div className="border-t border-zinc-200 px-4 py-4 dark:border-zinc-800">
          {driBasis === 'fda_dv' && (
            <p className="mb-3 rounded-md border border-zinc-200 bg-zinc-50 px-3 py-1.5 text-xs text-zinc-600 dark:border-zinc-800 dark:bg-zinc-950/60 dark:text-zinc-400">
              Using generic FDA Daily Values.{' '}
              <Link
                to="/settings#body-profile"
                className="font-medium text-emerald-700 underline-offset-2 hover:underline dark:text-emerald-400"
              >
                Set sex and birth year
              </Link>{' '}
              for personalized NIH DRI targets.
            </p>
          )}
          {grouped.length === 0 ? (
            <p className="text-sm text-zinc-500 dark:text-zinc-400">
              Log foods with USDA or label micronutrient data to view daily %DV coverage.
            </p>
          ) : (
            <div className="space-y-5">
              {grouped.map((group) => (
                <div key={group.category} className="space-y-2.5">
                  <h3 className="text-xs font-semibold uppercase tracking-wide text-zinc-500 dark:text-zinc-400">
                    {group.label}
                  </h3>
                  {group.category === 'lipid' && omegaBalance && (
                    <div className="space-y-2 rounded-md border border-zinc-200 bg-zinc-50/70 p-3 dark:border-zinc-800 dark:bg-zinc-950/60">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-zinc-800 dark:text-zinc-200">
                          Omega Balance
                        </span>
                        {omegaBalance.ratio !== null && (
                          <span
                            className={[
                              'rounded border px-1.5 py-0.5 text-[10px] font-medium',
                              omegaBalance.ratio <= 4
                                ? 'border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-800/70 dark:bg-emerald-950/60 dark:text-emerald-300'
                                : omegaBalance.ratio <= 10
                                  ? 'border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-900/60 dark:bg-amber-950/50 dark:text-amber-300'
                                  : 'border-red-200 bg-red-50 text-red-700 dark:border-red-900/60 dark:bg-red-950/50 dark:text-red-300',
                            ].join(' ')}
                          >
                            {omegaBalance.ratio <= 4
                              ? '≤ 4:1 Optimal'
                              : omegaBalance.ratio <= 10
                                ? '4–10:1 Moderate'
                                : '> 10:1 High'}
                          </span>
                        )}
                      </div>

                      <div className="grid grid-cols-1 gap-2 text-xs sm:grid-cols-3">
                        <div className="rounded border border-zinc-200 bg-white px-2.5 py-1.5 dark:border-zinc-800 dark:bg-zinc-900">
                          <div className="flex items-center justify-between gap-1">
                            <span className="text-[11px] text-zinc-500 dark:text-zinc-400">
                              EPA + DHA
                            </span>
                            {omegaBalance.epaDhaMet && (
                              <span className="rounded border border-emerald-200 bg-emerald-50 px-1 py-px text-[9px] font-medium text-emerald-700 dark:border-emerald-800/70 dark:bg-emerald-950/60 dark:text-emerald-300">
                                Target Met
                              </span>
                            )}
                          </div>
                          <p className="tabular-nums font-semibold text-zinc-900 dark:text-zinc-100">
                            {formatAmount(omegaBalance.epaDha)} g{' '}
                            <span className="text-[10px] font-normal text-zinc-400 dark:text-zinc-500">
                              / 0.25–0.5 g
                            </span>
                          </p>
                        </div>

                        <div className="rounded border border-zinc-200 bg-white px-2.5 py-1.5 dark:border-zinc-800 dark:bg-zinc-900">
                          <span className="text-[11px] text-zinc-500 dark:text-zinc-400">
                            Total Omega-3
                          </span>
                          <p className="tabular-nums font-semibold text-zinc-900 dark:text-zinc-100">
                            {formatAmount(omegaBalance.totalOmega3)} g{' '}
                            <span className="text-[10px] font-normal text-zinc-400 dark:text-zinc-500">
                              ALA + EPA + DHA
                            </span>
                          </p>
                        </div>

                        {omegaBalance.ratio !== null && (
                          <div className="rounded border border-zinc-200 bg-white px-2.5 py-1.5 dark:border-zinc-800 dark:bg-zinc-900">
                            <span className="text-[11px] text-zinc-500 dark:text-zinc-400">
                              ω-6 : ω-3 Ratio
                            </span>
                            <p className="tabular-nums font-semibold text-zinc-900 dark:text-zinc-100">
                              {omegaBalance.ratio.toFixed(1)} : 1
                            </p>
                          </div>
                        )}
                      </div>

                      <p className="text-[11px] leading-snug text-zinc-500 dark:text-zinc-400">
                        EPA+DHA are active marine omega-3s (0.25–0.5 g/day); ALA converts
                        inefficiently, and ≤ 4:1 is a favorable ω-6 : ω-3 ratio.
                      </p>
                    </div>
                  )}
                  <div className="grid grid-cols-1 gap-x-6 gap-y-3 sm:grid-cols-2">
                    {group.items.map((item) => {
                      const pct = item.percent_dv;
                      const barWidth = pct !== null ? Math.min(Math.max(pct, 0), 100) : 0;
                      const barColor =
                        pct === null
                          ? 'bg-zinc-300 dark:bg-zinc-700'
                          : pct >= 100
                            ? 'bg-emerald-500 dark:bg-emerald-400'
                            : pct >= 50
                              ? 'bg-emerald-600 dark:bg-emerald-500'
                              : 'bg-sky-500 dark:bg-sky-400';

                      return (
                        <div key={item.key} className="space-y-1">
                          <div className="flex items-center justify-between gap-2 text-xs">
                            <div className="flex min-w-0 items-center gap-1.5">
                              <span className="truncate font-medium text-zinc-800 dark:text-zinc-200">
                                {item.name}
                              </span>
                              <span
                                className="tabular-nums shrink-0 rounded border border-zinc-200 bg-zinc-50 px-1 py-px text-[10px] text-zinc-500 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-400"
                                title={`${item.entry_count} of ${item.total_entries} logged items reported this nutrient`}
                              >
                                {item.entry_count}/{item.total_entries}
                              </span>
                            </div>
                            <div className="tabular-nums shrink-0 text-right text-zinc-500 dark:text-zinc-400">
                              <span className="font-medium text-zinc-900 dark:text-zinc-100">
                                {formatAmount(item.total_amount)} {item.unit}
                              </span>
                              {pct !== null && (
                                <span className="ml-1.5 text-[11px] font-medium text-emerald-700 dark:text-emerald-400">
                                  {Math.round(pct)}% DV
                                </span>
                              )}
                              {item.key === 'omega_3_ala' && omegaBalance?.epaDhaMet && (
                                <span className="ml-1.5 rounded border border-emerald-200 bg-emerald-50 px-1 py-px text-[10px] font-medium text-emerald-700 dark:border-emerald-800/70 dark:bg-emerald-950/60 dark:text-emerald-300">
                                  EPA+DHA met
                                </span>
                              )}
                            </div>
                          </div>
                          {pct !== null && (
                            <div className="h-1.5 overflow-hidden rounded-full bg-zinc-200/80 dark:bg-zinc-800">
                              <div
                                className={`h-full rounded-full transition-[width] duration-300 ${barColor}`}
                                style={{ width: `${barWidth}%` }}
                              />
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
