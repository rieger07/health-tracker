import { useEffect, useState } from 'react';
import { formatQuantity, isFractionSyntax, parseFraction } from '../utils/fractions';

export interface FractionInputProps {
  value: number;
  onChange: (val: number) => void;
  id?: string;
  className?: string;
  showPresets?: boolean;
  placeholder?: string;
  ariaLabel?: string;
}

const PRESETS: Array<{ label: string; value: number }> = [
  { label: '1/4', value: 0.25 },
  { label: '1/3', value: 1 / 3 },
  { label: '1/2', value: 0.5 },
  { label: '1', value: 1 },
  { label: '2', value: 2 },
];

export function FractionInput({
  value,
  onChange,
  id,
  className = '',
  showPresets = false,
  placeholder = 'e.g. 1/2 or 1.5',
  ariaLabel,
}: FractionInputProps) {
  const [raw, setRaw] = useState<string>(() => (value > 0 ? formatQuantity(value) : ''));
  const [isFocused, setIsFocused] = useState(false);

  useEffect(() => {
    if (isFocused) return;
    setRaw(value > 0 ? formatQuantity(value) : '');
  }, [value, isFocused]);

  const parsed = parseFraction(raw);
  const isInvalid = raw.trim().length > 0 && parsed === null;
  const showHint = !isInvalid && parsed !== null && isFractionSyntax(raw);

  const handleChange = (nextRaw: string) => {
    setRaw(nextRaw);
    const nextVal = parseFraction(nextRaw);
    if (nextVal !== null) {
      onChange(nextVal);
    }
  };

  const handleBlur = () => {
    setIsFocused(false);
    const nextVal = parseFraction(raw);
    if (nextVal !== null) {
      onChange(nextVal);
      if (!isFractionSyntax(raw)) {
        setRaw(formatQuantity(nextVal));
      }
    } else if (value > 0) {
      setRaw(formatQuantity(value));
    } else {
      setRaw('');
    }
  };

  const handlePreset = (preset: { label: string; value: number }) => {
    setRaw(preset.label);
    onChange(preset.value);
  };

  return (
    <div className="space-y-1.5">
      <div className="relative">
        <input
          id={id}
          type="text"
          inputMode="decimal"
          value={raw}
          onChange={(e) => handleChange(e.target.value)}
          onFocus={() => setIsFocused(true)}
          onBlur={handleBlur}
          placeholder={placeholder}
          aria-label={ariaLabel}
          aria-invalid={isInvalid}
          className={[
            'tabular-nums w-full rounded-md border bg-white px-3 py-2 text-sm text-zinc-900 placeholder:text-zinc-400 focus:ring-2 dark:bg-zinc-950 dark:text-zinc-100 dark:placeholder:text-zinc-600',
            isInvalid
              ? 'border-red-400 focus:border-red-500 focus:ring-red-500/20 dark:border-red-700 dark:focus:border-red-500'
              : 'border-zinc-300 focus:border-emerald-600 focus:ring-emerald-600/20 dark:border-zinc-700 dark:focus:border-emerald-500',
            showHint ? 'pr-16' : '',
            className,
          ]
            .filter(Boolean)
            .join(' ')}
        />
        {showHint && parsed !== null && (
          <span className="tabular-nums pointer-events-none absolute inset-y-0 right-2.5 flex items-center text-xs font-medium text-emerald-700 dark:text-emerald-400">
            = {formatQuantity(parsed)}
          </span>
        )}
      </div>

      {isInvalid && (
        <p className="text-xs text-red-600 dark:text-red-400">
          Enter a positive number or fraction (e.g. 1/2, 1 1/3).
        </p>
      )}

      {showPresets && (
        <div className="flex flex-wrap gap-1.5">
          {PRESETS.map((preset) => {
            const active = Math.abs(value - preset.value) < 0.005;
            return (
              <button
                key={preset.label}
                type="button"
                onClick={() => handlePreset(preset)}
                className={[
                  'tabular-nums rounded-md border px-2 py-0.5 text-xs font-medium transition-colors',
                  active
                    ? 'border-emerald-600 bg-emerald-50 text-emerald-800 dark:border-emerald-500 dark:bg-emerald-950/70 dark:text-emerald-300'
                    : 'border-zinc-200 bg-zinc-50 text-zinc-600 hover:bg-zinc-100 hover:text-zinc-900 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100',
                ].join(' ')}
              >
                {preset.label}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
