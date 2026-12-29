import { useEffect, useMemo, useRef, useState } from 'react';
import type {
  ChangeEvent,
  FormEvent,
  KeyboardEvent as ReactKeyboardEvent,
  ReactNode,
} from 'react';
import { useNavigate } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertCircle,
  ArrowLeft,
  Camera,
  ImageUp,
  Loader2,
  PenLine,
  Plus,
  ScanBarcode,
  Search,
  X,
} from 'lucide-react';
import {
  ApiError,
  extractLabelImage,
  fetchFood,
  fetchGoals,
  lookupBarcode,
  searchFoods,
} from '../api/client';
import type {
  FoodDetail,
  FoodSummary,
  LabelExtractionDraft,
  UnitType,
  UserGoals,
} from '../api/types';
import { useAuth } from '../context/AuthContext';
import { decodeBarcodeFromImageFile } from '../utils/barcodeImage';
import { resizeImageForUpload } from '../utils/imageResize';
import {
  computeNetCarbs,
  computeScaledMacros,
  formatEntryUnitLabel,
  resolveBasisFactor,
  sourceBadgeMeta,
  unitOptionsForFood,
} from '../utils/units';
import { BarcodeCamera } from './BarcodeCamera';
import { CustomFoodModal } from './CustomFoodModal';
import { FoodThumbnail } from './FoodThumbnail';
import { FractionInput } from './FractionInput';
import { LabelCameraModal } from './LabelCameraModal';
import { LabelReviewForm } from './LabelReviewForm';

export interface FoodPickerSelection {
  food: FoodDetail;
  quantity: number;
  unit_type: UnitType;
  portion_id: number | null;
  resolved_grams: number | null;
  basis_factor: number;
  unit_label: string;
}

export interface FoodPickerModalProps {
  isOpen: boolean;
  onClose: () => void;
  title?: string;
  submitLabel?: string;
  onSelect: (selection: FoodPickerSelection) => void | Promise<void>;
}

type SourceGroupFilter = 'mine' | 'shared' | 'usda' | 'packaged' | null;

const PAGE_SIZE = 25;

const SOURCE_FILTERS: Array<{ value: SourceGroupFilter; label: string }> = [
  { value: null, label: 'All' },
  { value: 'mine', label: 'My Foods & Recipes' },
  { value: 'shared', label: 'Shared' },
  { value: 'usda', label: 'USDA' },
  { value: 'packaged', label: 'Packaged' },
];

const COOKED_RE = /\b(?:cooked|roasted|baked|grilled|broiled|boiled|steamed|braised|pan-fried)\b/i;
const RAW_RE = /\b(?:raw|uncooked)\b/i;

function formatMacro(val: number): string {
  return val >= 100 ? Math.round(val).toString() : val.toFixed(1).replace(/\.0$/, '');
}

function foodBasisSummary(food: FoodSummary): string {
  if (food.basis_unit === 'g') {
    return `${Math.round(food.basis_amount)} g`;
  }
  if (food.serving_description && food.serving_description.trim()) {
    return food.serving_description.trim();
  }
  if (food.serving_size_g && food.serving_size_g > 0) {
    return `${Math.round(food.serving_size_g)} g serving`;
  }
  return food.basis_amount === 1 ? '1 serving' : `${food.basis_amount} servings`;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function highlightQueryTokens(text: string, rawQuery: string): ReactNode {
  const tokens = Array.from(
    new Set(rawQuery.toLowerCase().match(/[a-z0-9]+/g) ?? []),
  ).sort((a, b) => b.length - a.length);

  if (tokens.length === 0) {
    return text;
  }

  const effectiveTokens =
    tokens.length > 1 ? tokens.filter((token) => token.length >= 2) : tokens;
  if (effectiveTokens.length === 0) {
    return text;
  }

  const pattern = new RegExp(`(${effectiveTokens.map(escapeRegExp).join('|')})`, 'gi');
  const parts = text.split(pattern);

  return parts.map((part, idx) => {
    if (idx % 2 === 1) {
      return (
        <mark
          key={idx}
          className="rounded-xs bg-emerald-100 px-0.5 text-emerald-950 dark:bg-emerald-900/60 dark:text-emerald-200"
        >
          {part}
        </mark>
      );
    }
    return part;
  });
}

function prepChipsForName(name: string): Array<{ label: string; className: string }> {
  const chips: Array<{ label: string; className: string }> = [];
  if (COOKED_RE.test(name)) {
    chips.push({
      label: 'Cooked',
      className:
        'border-emerald-200 bg-emerald-50/80 text-emerald-700 dark:border-emerald-800/60 dark:bg-emerald-950/50 dark:text-emerald-300',
    });
  }
  if (RAW_RE.test(name)) {
    chips.push({
      label: 'Raw',
      className:
        'border-amber-200 bg-amber-50/80 text-amber-700 dark:border-amber-800/60 dark:bg-amber-950/50 dark:text-amber-300',
    });
  }
  return chips;
}

interface SearchState {
  q: string;
  sourceGroup: SourceGroupFilter;
  offset: number;
}

interface AccumulatedResults {
  key: string;
  items: FoodSummary[];
  hasMore: boolean;
  lastOffset: number;
}

const INITIAL_SEARCH: SearchState = { q: '', sourceGroup: null, offset: 0 };
const EMPTY_RESULTS: AccumulatedResults = {
  key: '|all',
  items: [],
  hasMore: false,
  lastOffset: -1,
};

export function FoodPickerModal({
  isOpen,
  onClose,
  title = 'Add Food',
  submitLabel = 'Add to Diary',
  onSelect,
}: FoodPickerModalProps) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const { user, config } = useAuth();
  const geminiEnabled = config?.gemini_enabled === true;
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const labelUploadInputRef = useRef<HTMLInputElement | null>(null);
  const barcodeUploadInputRef = useRef<HTMLInputElement | null>(null);
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const [query, setQuery] = useState('');
  const [searchState, setSearchState] = useState<SearchState>(INITIAL_SEARCH);
  const [results, setResults] = useState<AccumulatedResults>(EMPTY_RESULTS);
  const [activeIndex, setActiveIndex] = useState(0);

  const [selectedFoodId, setSelectedFoodId] = useState<number | null>(null);
  const [selectedFoodDetail, setSelectedFoodDetail] = useState<FoodDetail | null>(null);
  const [quantity, setQuantity] = useState<number>(1);
  const [unitKey, setUnitKey] = useState<string>('');
  const [customModalOpen, setCustomModalOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [extractingLabel, setExtractingLabel] = useState(false);
  const [labelError, setLabelError] = useState<string | null>(null);
  const [labelDraft, setLabelDraft] = useState<LabelExtractionDraft | null>(null);
  const [labelReviewKey, setLabelReviewKey] = useState(0);
  const [labelCameraOpen, setLabelCameraOpen] = useState(false);

  const [barcodeMode, setBarcodeMode] = useState(false);
  const [barcodeInput, setBarcodeInput] = useState('');
  const [lookingUpBarcode, setLookingUpBarcode] = useState(false);
  const [decodingBarcodeImage, setDecodingBarcodeImage] = useState(false);
  const [barcodeError, setBarcodeError] = useState<string | null>(null);
  const [notFoundBarcode, setNotFoundBarcode] = useState<string | null>(null);
  const [pendingLabelBarcode, setPendingLabelBarcode] = useState<string | null>(null);

  const debouncedQuery = searchState.q;
  const sourceGroup = searchState.sourceGroup;
  const filterKey = `${searchState.q}|${searchState.sourceGroup ?? 'all'}`;

  useEffect(() => {
    if (!isOpen) return;
    const trimmed = query.trim();
    if (trimmed === searchState.q) return;
    const timer = window.setTimeout(() => {
      setSearchState((prev) => {
        if (prev.q === trimmed) return prev;
        return { q: trimmed, sourceGroup: prev.sourceGroup, offset: 0 };
      });
      setActiveIndex(0);
    }, 250);
    return () => window.clearTimeout(timer);
  }, [isOpen, query, searchState.q]);

  useEffect(() => {
    if (!isOpen) return;
    setQuery('');
    setSearchState(INITIAL_SEARCH);
    setResults(EMPTY_RESULTS);
    setActiveIndex(0);
    setSelectedFoodId(null);
    setSelectedFoodDetail(null);
    setQuantity(1);
    setUnitKey('');
    setCustomModalOpen(false);
    setSubmitting(false);
    setSubmitError(null);
    setExtractingLabel(false);
    setLabelError(null);
    setLabelDraft(null);
    setLabelCameraOpen(false);
    setBarcodeMode(false);
    setBarcodeInput('');
    setLookingUpBarcode(false);
    setDecodingBarcodeImage(false);
    setBarcodeError(null);
    setNotFoundBarcode(null);
    setPendingLabelBarcode(null);

    const timer = window.setTimeout(() => {
      searchInputRef.current?.focus();
    }, 20);
    return () => window.clearTimeout(timer);
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen || customModalOpen || labelCameraOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (labelDraft !== null) {
          setLabelDraft(null);
          setLabelError(null);
          setPendingLabelBarcode(null);
          return;
        }
        if (barcodeMode) {
          setBarcodeMode(false);
          setBarcodeError(null);
          setNotFoundBarcode(null);
          return;
        }
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, customModalOpen, labelCameraOpen, labelDraft, barcodeMode, onClose]);

  const searchQuery = useQuery<FoodSummary[]>({
    queryKey: ['food-search', searchState.q, searchState.sourceGroup ?? 'all', searchState.offset],
    queryFn: () =>
      searchFoods({
        q: searchState.q || undefined,
        source_group: searchState.sourceGroup ?? undefined,
        limit: PAGE_SIZE,
        offset: searchState.offset,
      }),
    enabled: isOpen && selectedFoodId === null && labelDraft === null && !barcodeMode,
    staleTime: 15_000,
  });

  useEffect(() => {
    const page = searchQuery.data;
    if (!page || !isOpen || selectedFoodId !== null) return;

    setResults((prev) => {
      if (searchState.offset === 0) {
        return {
          key: filterKey,
          items: page,
          hasMore: page.length === PAGE_SIZE,
          lastOffset: 0,
        };
      }
      if (prev.key !== filterKey || prev.lastOffset === searchState.offset) {
        return prev;
      }
      const seen = new Set(prev.items.map((item) => item.id));
      const appended = page.filter((item) => !seen.has(item.id));
      return {
        key: filterKey,
        items: [...prev.items, ...appended],
        hasMore: page.length === PAGE_SIZE,
        lastOffset: searchState.offset,
      };
    });
  }, [searchQuery.data, isOpen, selectedFoodId, filterKey, searchState.offset]);

  const visibleItems = results.key === filterKey ? results.items : [];
  const hasMore = results.key === filterKey ? results.hasMore : false;
  const isInitialLoading = results.key !== filterKey && searchQuery.isPending;
  const isLoadingMore =
    results.key === filterKey && searchState.offset > 0 && searchQuery.isFetching;

  useEffect(() => {
    if (visibleItems.length === 0) {
      if (activeIndex !== 0) setActiveIndex(0);
      return;
    }
    if (activeIndex >= visibleItems.length) {
      setActiveIndex(visibleItems.length - 1);
    }
  }, [visibleItems.length, activeIndex]);

  useEffect(() => {
    if (!isOpen || selectedFoodId !== null || visibleItems.length === 0) return;
    itemRefs.current[activeIndex]?.scrollIntoView({ block: 'nearest' });
  }, [activeIndex, isOpen, selectedFoodId, visibleItems.length]);

  const goalsQuery = useQuery<UserGoals>({
    queryKey: ['goals'],
    queryFn: fetchGoals,
    enabled: isOpen,
    staleTime: 60_000,
  });

  const goals = goalsQuery.data;
  const isNetCarbs = goals?.carb_mode === 'net';

  const detailQuery = useQuery<FoodDetail>({
    queryKey: ['food-detail', selectedFoodId],
    queryFn: () => fetchFood(selectedFoodId!),
    enabled: isOpen && selectedFoodId !== null && selectedFoodDetail === null,
    staleTime: 60_000,
  });

  const activeFood =
    selectedFoodDetail ?? (selectedFoodId !== null ? detailQuery.data ?? null : null);

  const unitOptions = useMemo(() => {
    return activeFood ? unitOptionsForFood(activeFood) : [];
  }, [activeFood]);

  useEffect(() => {
    if (unitOptions.length === 0) {
      setUnitKey('');
      return;
    }
    if (!unitOptions.some((opt) => opt.key === unitKey)) {
      setUnitKey(unitOptions[0].key);
    }
  }, [unitOptions, unitKey]);

  const activeUnit = useMemo(() => {
    return unitOptions.find((opt) => opt.key === unitKey) ?? unitOptions[0] ?? null;
  }, [unitOptions, unitKey]);

  const resolved = useMemo(() => {
    if (!activeFood || !activeUnit) {
      return { basis_factor: 0, resolved_grams: null };
    }
    return resolveBasisFactor(activeFood, quantity, activeUnit);
  }, [activeFood, quantity, activeUnit]);

  const previewMacros = useMemo(() => {
    if (!activeFood) return null;
    return computeScaledMacros(activeFood, resolved.basis_factor);
  }, [activeFood, resolved.basis_factor]);

  if (!isOpen) {
    return null;
  }

  const handleSourceGroupChange = (nextGroup: SourceGroupFilter) => {
    setSearchState((prev) => {
      if (prev.sourceGroup === nextGroup) return prev;
      return { q: prev.q, sourceGroup: nextGroup, offset: 0 };
    });
    setActiveIndex(0);
    searchInputRef.current?.focus();
  };

  const handleLoadMore = () => {
    if (isLoadingMore || !hasMore) return;
    setSearchState((prev) => ({
      ...prev,
      offset: prev.offset + PAGE_SIZE,
    }));
  };

  const handleSelectSummary = (summary: FoodSummary) => {
    setSelectedFoodDetail(null);
    setSelectedFoodId(summary.id);
    setQuantity(1);
    setUnitKey('');
    setSubmitError(null);
  };

  const handleSearchKeyDown = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    if (visibleItems.length === 0) return;

    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveIndex((prev) => (prev + 1 < visibleItems.length ? prev + 1 : 0));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveIndex((prev) => (prev - 1 >= 0 ? prev - 1 : visibleItems.length - 1));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const target = visibleItems[activeIndex] ?? visibleItems[0];
      if (target) {
        handleSelectSummary(target);
      }
    }
  };

  const handleBackToSearch = () => {
    if (labelDraft !== null && selectedFoodId === null) {
      setLabelDraft(null);
      setLabelError(null);
      setPendingLabelBarcode(null);
      window.setTimeout(() => {
        searchInputRef.current?.focus();
      }, 20);
      return;
    }
    if (barcodeMode && selectedFoodId === null) {
      setBarcodeMode(false);
      setBarcodeError(null);
      setNotFoundBarcode(null);
      window.setTimeout(() => {
        searchInputRef.current?.focus();
      }, 20);
      return;
    }
    setSelectedFoodId(null);
    setSelectedFoodDetail(null);
    setSubmitError(null);
    window.setTimeout(() => {
      searchInputRef.current?.focus();
    }, 20);
  };

  const openBarcodeMode = () => {
    setBarcodeError(null);
    setNotFoundBarcode(null);
    setBarcodeInput('');
    setBarcodeMode(true);
  };

  const performBarcodeLookup = async (rawCode: string) => {
    const code = rawCode.trim();
    if (!code || lookingUpBarcode) return;

    setLookingUpBarcode(true);
    setBarcodeError(null);
    setNotFoundBarcode(null);
    setBarcodeInput(code);
    try {
      const result = await lookupBarcode(code);
      if (result.found && result.food) {
        const foundFood = result.food;
        setBarcodeMode(false);
        setNotFoundBarcode(null);
        setBarcodeError(null);
        setPendingLabelBarcode(null);
        queryClient.setQueryData(['food-detail', foundFood.id], foundFood);
        void queryClient.invalidateQueries({ queryKey: ['food-search'] });
        setSelectedFoodId(foundFood.id);
        setSelectedFoodDetail(foundFood);
        setQuantity(1);
        setUnitKey('');
        setSubmitError(null);
      } else {
        setNotFoundBarcode(result.barcode || code);
      }
    } catch (err) {
      if (err instanceof ApiError) {
        setBarcodeError(err.detail);
      } else if (err instanceof Error) {
        setBarcodeError(err.message);
      } else {
        setBarcodeError('Barcode lookup failed. Please try again.');
      }
    } finally {
      setLookingUpBarcode(false);
    }
  };

  const handleBarcodeFormSubmit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    void performBarcodeLookup(barcodeInput);
  };

  const handleBarcodeImageChange = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setDecodingBarcodeImage(true);
    setBarcodeError(null);
    setNotFoundBarcode(null);
    try {
      const decoded = await decodeBarcodeFromImageFile(file);
      if (!decoded) {
        setBarcodeError('No barcode detected in that image. Try a clearer photo or enter it manually.');
        return;
      }
      await performBarcodeLookup(decoded);
    } catch (err) {
      if (err instanceof Error) {
        setBarcodeError(err.message);
      } else {
        setBarcodeError('Could not decode barcode from image.');
      }
    } finally {
      setDecodingBarcodeImage(false);
    }
  };

  const extractLabelFromBlob = async (blob: Blob) => {
    const barcode = pendingLabelBarcode ?? undefined;
    setExtractingLabel(true);
    setLabelError(null);
    try {
      const draft = await extractLabelImage(blob, 'label.jpg', barcode);
      const patchedDraft: LabelExtractionDraft = {
        ...draft,
        name: draft.name || (debouncedQuery ? debouncedQuery : null),
        barcode: draft.barcode ?? barcode ?? null,
      };
      setLabelDraft(patchedDraft);
      setPendingLabelBarcode(null);
      setLabelReviewKey((prev) => prev + 1);
    } catch (err) {
      if (err instanceof ApiError) {
        setLabelError(err.detail);
      } else if (err instanceof Error) {
        setLabelError(err.message);
      } else {
        setLabelError('Failed to extract nutrition label.');
      }
    } finally {
      setExtractingLabel(false);
    }
  };

  const handleLabelFileChange = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    const resized = await resizeImageForUpload(file, 1600, 0.85);
    await extractLabelFromBlob(resized);
  };

  const handleLabelFoodCreated = (food: FoodDetail) => {
    setLabelDraft(null);
    setLabelError(null);
    void queryClient.invalidateQueries({ queryKey: ['food-search'] });
    void queryClient.invalidateQueries({ queryKey: ['foods'] });
    queryClient.setQueryData(['food-detail', food.id], food);
    setSelectedFoodId(food.id);
    setSelectedFoodDetail(food);
    setQuantity(1);
    setUnitKey('');
    setSubmitError(null);
  };

  const handleCustomFoodCreated = (food: FoodDetail) => {
    setCustomModalOpen(false);
    void queryClient.invalidateQueries({ queryKey: ['food-search'] });
    queryClient.setQueryData(['food-detail', food.id], food);
    setSelectedFoodId(food.id);
    setSelectedFoodDetail(food);
    setQuantity(1);
    setUnitKey('');
    setSubmitError(null);
  };

  const handleConfirm = async () => {
    if (!activeFood || !activeUnit || quantity <= 0 || submitting) return;
    setSubmitting(true);
    setSubmitError(null);
    try {
      await onSelect({
        food: activeFood,
        quantity,
        unit_type: activeUnit.unit_type,
        portion_id: activeUnit.portion_id,
        resolved_grams: resolved.resolved_grams,
        basis_factor: resolved.basis_factor,
        unit_label: formatEntryUnitLabel(quantity, activeUnit, activeFood),
      });
    } catch (err) {
      if (err instanceof ApiError) {
        setSubmitError(err.detail);
      } else if (err instanceof Error) {
        setSubmitError(err.message);
      } else {
        setSubmitError('Failed to save food selection.');
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleQuantityKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Enter' && e.target instanceof HTMLInputElement) {
      e.preventDefault();
      void handleConfirm();
    }
  };

  const activeSourceLabel = SOURCE_FILTERS.find((f) => f.value === sourceGroup)?.label;

  return (
    <>
      <div
        className="fixed inset-0 z-40 flex items-end justify-center bg-zinc-950/60 p-0 backdrop-blur-xs sm:items-center sm:p-4"
        role="dialog"
        aria-modal="true"
        aria-labelledby="food-picker-title"
        onClick={(e) => {
          if (e.target === e.currentTarget) onClose();
        }}
      >
        <div className="flex max-h-[90vh] w-full flex-col overflow-hidden rounded-t-xl border border-zinc-200 bg-white shadow-xl dark:border-zinc-800 dark:bg-zinc-900 sm:max-w-2xl sm:rounded-lg">
          {/* Header */}
          <div className="flex items-center justify-between gap-2 border-b border-zinc-200 px-4 py-3.5 dark:border-zinc-800">
            <div className="flex min-w-0 items-center gap-2">
              {(selectedFoodId !== null || labelDraft !== null || barcodeMode) && (
                <button
                  type="button"
                  onClick={handleBackToSearch}
                  aria-label="Back to search results"
                  className="rounded-md p-1 text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
                >
                  <ArrowLeft className="h-4 w-4" />
                </button>
              )}
              <h2
                id="food-picker-title"
                className="line-clamp-2 break-words text-base font-semibold leading-snug text-zinc-900 dark:text-zinc-100"
              >
                {selectedFoodId !== null && activeFood
                  ? activeFood.name
                  : labelDraft !== null
                    ? 'Review Scanned Label'
                    : barcodeMode
                      ? 'Scan Barcode'
                      : title}
              </h2>
            </div>

            <button
              type="button"
              onClick={onClose}
              aria-label="Close food picker"
              className="shrink-0 rounded-md p-1 text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
            >
              <X className="h-5 w-5" />
            </button>
          </div>

          <input
            ref={barcodeUploadInputRef}
            type="file"
            accept="image/*"
            className="hidden"
            onChange={(e) => void handleBarcodeImageChange(e)}
          />

          {geminiEnabled && (
            <input
              ref={labelUploadInputRef}
              type="file"
              accept="image/*"
              className="hidden"
              onChange={(e) => void handleLabelFileChange(e)}
            />
          )}

          {/* Label Review View */}
          {selectedFoodId === null && labelDraft !== null ? (
            <div className="flex-1 overflow-y-auto p-4">
              <LabelReviewForm
                key={labelReviewKey}
                draft={labelDraft}
                onSaved={handleLabelFoodCreated}
                onCancel={() => {
                  setLabelDraft(null);
                  setLabelError(null);
                  setPendingLabelBarcode(null);
                }}
              />
            </div>
          ) : selectedFoodId === null && barcodeMode ? (
            /* Inline Barcode Scan View */
            <div className="flex-1 space-y-4 overflow-y-auto p-4">
              <BarcodeCamera
                active={barcodeMode && !lookingUpBarcode}
                onDetected={(code) => void performBarcodeLookup(code)}
              />

              <form onSubmit={handleBarcodeFormSubmit} className="flex flex-col gap-2 sm:flex-row">
                <input
                  type="text"
                  inputMode="numeric"
                  value={barcodeInput}
                  onChange={(e) => setBarcodeInput(e.target.value)}
                  placeholder="Enter UPC / EAN barcode…"
                  aria-label="Barcode number"
                  className="tabular-nums flex-1 rounded-md border border-zinc-300 bg-white px-3 py-2 text-sm text-zinc-900 placeholder:text-zinc-400 focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/20 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100 dark:placeholder:text-zinc-600 dark:focus:border-emerald-500"
                />
                <div className="flex items-center gap-2">
                  <button
                    type="submit"
                    disabled={lookingUpBarcode || !barcodeInput.trim()}
                    className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-md bg-emerald-600 px-3.5 py-2 text-sm font-medium text-white transition-colors hover:bg-emerald-700 disabled:cursor-not-allowed disabled:opacity-60 sm:flex-none"
                  >
                    {lookingUpBarcode && <Loader2 className="h-4 w-4 animate-spin" />}
                    <span>Look Up</span>
                  </button>
                  <button
                    type="button"
                    disabled={decodingBarcodeImage || lookingUpBarcode}
                    onClick={() => barcodeUploadInputRef.current?.click()}
                    className="inline-flex shrink-0 items-center gap-1.5 rounded-md border border-zinc-300 bg-white px-3 py-2 text-sm font-medium text-zinc-700 transition-colors hover:bg-zinc-50 disabled:cursor-not-allowed disabled:opacity-60 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-300 dark:hover:bg-zinc-800"
                  >
                    {decodingBarcodeImage ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <ImageUp className="h-4 w-4" />
                    )}
                    <span>Upload Barcode Photo</span>
                  </button>
                </div>
              </form>

              {lookingUpBarcode && (
                <div className="flex items-center gap-2 rounded-md border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-medium text-emerald-800 dark:border-emerald-800/70 dark:bg-emerald-950/50 dark:text-emerald-300">
                  <Loader2 className="h-3.5 w-3.5 animate-spin shrink-0" />
                  <span>Looking up barcode {barcodeInput}…</span>
                </div>
              )}

              {barcodeError && (
                <div
                  role="alert"
                  className="flex items-start gap-2 rounded-md border border-red-200 bg-red-50 px-3 py-2.5 text-xs text-red-800 dark:border-red-900/60 dark:bg-red-950/50 dark:text-red-300"
                >
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                  <span>{barcodeError}</span>
                </div>
              )}

              {notFoundBarcode && (
                <div className="space-y-3 rounded-lg border border-amber-200 bg-amber-50/70 p-3.5 dark:border-amber-900/60 dark:bg-amber-950/30">
                  <p className="text-sm font-medium text-amber-900 dark:text-amber-200">
                    No food found for barcode{' '}
                    <span className="tabular-nums font-semibold">{notFoundBarcode}</span>
                  </p>
                  <div className="flex flex-wrap items-center gap-2">
                    {geminiEnabled && (
                      <>
                        <button
                          type="button"
                          onClick={() => {
                            setPendingLabelBarcode(notFoundBarcode);
                            setBarcodeMode(false);
                            setNotFoundBarcode(null);
                            setLabelCameraOpen(true);
                          }}
                          className="inline-flex items-center gap-1.5 rounded-md bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-emerald-700"
                        >
                          <Camera className="h-3.5 w-3.5" />
                          <span>Scan Nutrition Label</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setPendingLabelBarcode(notFoundBarcode);
                            setBarcodeMode(false);
                            setNotFoundBarcode(null);
                            labelUploadInputRef.current?.click();
                          }}
                          className="inline-flex items-center gap-1.5 rounded-md border border-zinc-300 bg-white px-3 py-1.5 text-xs font-medium text-zinc-700 transition-colors hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800"
                        >
                          <ImageUp className="h-3.5 w-3.5" />
                          <span>Upload Label Image</span>
                        </button>
                      </>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        setPendingLabelBarcode(notFoundBarcode);
                        setBarcodeMode(false);
                        setNotFoundBarcode(null);
                        setCustomModalOpen(true);
                      }}
                      className="inline-flex items-center gap-1.5 rounded-md border border-emerald-600/30 bg-emerald-50 px-3 py-1.5 text-xs font-medium text-emerald-800 transition-colors hover:bg-emerald-100 dark:border-emerald-500/30 dark:bg-emerald-950/60 dark:text-emerald-300 dark:hover:bg-emerald-950"
                    >
                      <Plus className="h-3.5 w-3.5" />
                      <span>Create Custom Food</span>
                    </button>
                  </div>
                </div>
              )}
            </div>
          ) : selectedFoodId === null ? (
            <>
              <div className="space-y-2.5 border-b border-zinc-200 px-4 py-3 dark:border-zinc-800">
                <div className="relative">
                  <Search className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-zinc-400" />
                  <input
                    ref={searchInputRef}
                    type="search"
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    onKeyDown={handleSearchKeyDown}
                    placeholder="Search foods, brands, or recipes…"
                    aria-label="Search foods"
                    className="w-full rounded-md border border-zinc-300 bg-white py-2 pr-3 pl-9 text-sm text-zinc-900 placeholder:text-zinc-400 focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/20 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100 dark:placeholder:text-zinc-600 dark:focus:border-emerald-500"
                  />
                </div>

                {/* Source Group Filter Pills */}
                <div
                  className="flex flex-wrap items-center gap-1.5"
                  role="group"
                  aria-label="Filter foods by source"
                >
                  {SOURCE_FILTERS.map((filter) => {
                    const isActive = sourceGroup === filter.value;
                    return (
                      <button
                        key={filter.label}
                        type="button"
                        aria-pressed={isActive}
                        onClick={() => handleSourceGroupChange(filter.value)}
                        className={[
                          'rounded-full border px-2.5 py-1 text-xs font-medium transition-colors',
                          isActive
                            ? 'border-emerald-600 bg-emerald-600 text-white dark:border-emerald-500 dark:bg-emerald-600'
                            : 'border-zinc-200 bg-zinc-50 text-zinc-600 hover:bg-zinc-100 hover:text-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100',
                        ].join(' ')}
                      >
                        {filter.label}
                      </button>
                    );
                  })}
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-medium text-zinc-500 dark:text-zinc-400">
                    {debouncedQuery
                      ? `Results for "${debouncedQuery}"`
                      : sourceGroup
                        ? `${activeSourceLabel} foods`
                        : 'Recent foods'}
                    {visibleItems.length > 0 && (
                      <span className="tabular-nums ml-1.5 text-zinc-400 dark:text-zinc-500">
                        ({visibleItems.length}
                        {hasMore ? '+' : ''})
                      </span>
                    )}
                  </span>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      onClick={openBarcodeMode}
                      className="inline-flex shrink-0 items-center gap-1 rounded-md border border-zinc-300 bg-white px-2.5 py-1 text-xs font-medium text-zinc-700 transition-colors hover:bg-zinc-50 hover:text-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-300 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
                    >
                      <ScanBarcode className="h-3.5 w-3.5" />
                      <span>Scan Barcode</span>
                    </button>
                    {geminiEnabled && (
                      <>
                        <button
                          type="button"
                          disabled={extractingLabel}
                          onClick={() => setLabelCameraOpen(true)}
                          className="inline-flex shrink-0 items-center gap-1 rounded-md border border-emerald-600/30 bg-emerald-50 px-2.5 py-1 text-xs font-medium text-emerald-800 transition-colors hover:bg-emerald-100 disabled:cursor-not-allowed disabled:opacity-60 dark:border-emerald-500/30 dark:bg-emerald-950/60 dark:text-emerald-300 dark:hover:bg-emerald-950"
                        >
                          {extractingLabel ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <Camera className="h-3.5 w-3.5" />
                          )}
                          <span>{extractingLabel ? 'Scanning…' : 'Scan Label'}</span>
                        </button>
                        <button
                          type="button"
                          disabled={extractingLabel}
                          onClick={() => labelUploadInputRef.current?.click()}
                          aria-label="Upload nutrition label image"
                          title="Upload label image"
                          className="inline-flex shrink-0 items-center justify-center rounded-md border border-zinc-300 bg-white p-1 text-zinc-600 transition-colors hover:bg-zinc-50 hover:text-zinc-900 disabled:cursor-not-allowed disabled:opacity-60 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
                        >
                          <ImageUp className="h-3.5 w-3.5" />
                        </button>
                      </>
                    )}
                    <button
                      type="button"
                      onClick={() => setCustomModalOpen(true)}
                      className="inline-flex shrink-0 items-center gap-1 rounded-md border border-emerald-600/30 bg-emerald-50 px-2.5 py-1 text-xs font-medium text-emerald-800 transition-colors hover:bg-emerald-100 dark:border-emerald-500/30 dark:bg-emerald-950/60 dark:text-emerald-300 dark:hover:bg-emerald-950"
                    >
                      <Plus className="h-3.5 w-3.5" />
                      <span>Create Custom Food</span>
                    </button>
                  </div>
                </div>

                {extractingLabel && (
                  <div className="flex items-center gap-2 rounded-md border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-medium text-emerald-800 dark:border-emerald-800/70 dark:bg-emerald-950/50 dark:text-emerald-300">
                    <Loader2 className="h-3.5 w-3.5 animate-spin shrink-0" />
                    <span>Extracting nutrition label with Gemini…</span>
                  </div>
                )}

                {labelError && (
                  <div
                    role="alert"
                    className="flex items-start gap-2 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800 dark:border-red-900/60 dark:bg-red-950/50 dark:text-red-300"
                  >
                    <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                    <span>{labelError}</span>
                  </div>
                )}
              </div>

              <div className="min-h-[280px] flex-1 overflow-y-auto">
                {isInitialLoading ? (
                  <div className="flex items-center justify-center gap-2 py-12 text-sm text-zinc-500 dark:text-zinc-400">
                    <Loader2 className="h-4 w-4 animate-spin text-emerald-600" />
                    <span>Searching foods…</span>
                  </div>
                ) : searchQuery.isError && visibleItems.length === 0 ? (
                  <div className="m-4 flex items-start gap-2 rounded-md border border-red-200 bg-red-50 px-3 py-2.5 text-xs text-red-800 dark:border-red-900/60 dark:bg-red-950/50 dark:text-red-300">
                    <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                    <span>Could not load foods. Please try again.</span>
                  </div>
                ) : visibleItems.length === 0 ? (
                  <div className="flex flex-col items-center gap-3 px-4 py-12 text-center">
                    <p className="text-sm text-zinc-600 dark:text-zinc-300">
                      {debouncedQuery
                        ? `No matching foods found for "${debouncedQuery}".`
                        : sourceGroup
                          ? `No foods found in ${activeSourceLabel}.`
                          : 'No recent foods yet. Search above or create a custom food.'}
                    </p>
                    <div className="flex flex-wrap items-center justify-center gap-2">
                      <button
                        type="button"
                        onClick={openBarcodeMode}
                        className="inline-flex items-center gap-1.5 rounded-md border border-zinc-300 bg-white px-3.5 py-2 text-sm font-medium text-zinc-700 transition-colors hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-300 dark:hover:bg-zinc-800"
                      >
                        <ScanBarcode className="h-4 w-4" />
                        <span>Scan Barcode</span>
                      </button>
                      {geminiEnabled && (
                        <button
                          type="button"
                          disabled={extractingLabel}
                          onClick={() => setLabelCameraOpen(true)}
                          className="inline-flex items-center gap-1.5 rounded-md border border-emerald-600/30 bg-emerald-50 px-3.5 py-2 text-sm font-medium text-emerald-800 transition-colors hover:bg-emerald-100 disabled:cursor-not-allowed disabled:opacity-60 dark:border-emerald-500/30 dark:bg-emerald-950/60 dark:text-emerald-300 dark:hover:bg-emerald-950"
                        >
                          {extractingLabel ? (
                            <Loader2 className="h-4 w-4 animate-spin" />
                          ) : (
                            <Camera className="h-4 w-4" />
                          )}
                          <span>{extractingLabel ? 'Scanning…' : 'Scan Label'}</span>
                        </button>
                      )}
                      {debouncedQuery && (
                        <button
                          type="button"
                          onClick={() => setCustomModalOpen(true)}
                          className="inline-flex items-center gap-1.5 rounded-md bg-emerald-600 px-3.5 py-2 text-sm font-medium text-white transition-colors hover:bg-emerald-700"
                        >
                          <Plus className="h-4 w-4" />
                          <span>Create &quot;{debouncedQuery}&quot; as Custom Food</span>
                        </button>
                      )}
                    </div>
                  </div>
                ) : (
                  <>
                    <ul
                      className="divide-y divide-zinc-200 dark:divide-zinc-800"
                      role="listbox"
                      aria-label="Food search results"
                    >
                      {visibleItems.map((food, index) => {
                        const badge = sourceBadgeMeta(food.source);
                        const prepChips = prepChipsForName(food.name);
                        const isHighlighted = index === activeIndex;
                        const metaParts = [food.brand, food.category, foodBasisSummary(food)].filter(
                          Boolean,
                        );

                        return (
                          <li key={food.id} role="option" aria-selected={isHighlighted}>
                            <button
                              ref={(el) => {
                                itemRefs.current[index] = el;
                              }}
                              type="button"
                              onMouseEnter={() => setActiveIndex(index)}
                              onClick={() => handleSelectSummary(food)}
                              className={[
                                'flex w-full items-start justify-between gap-3 px-4 py-3 text-left transition-colors',
                                isHighlighted
                                  ? 'bg-emerald-50/70 dark:bg-emerald-950/30'
                                  : 'hover:bg-zinc-50 dark:hover:bg-zinc-800/60',
                              ].join(' ')}
                            >
                              {food.image_url && (
                                <FoodThumbnail
                                  imageUrl={food.image_url}
                                  alt={food.name}
                                  size="sm"
                                  kind={food.source === 'recipe' ? 'recipe' : 'food'}
                                  className="mt-0.5"
                                />
                              )}
                              <div className="min-w-0 flex-1 space-y-1">
                                <p className="line-clamp-2 break-words text-sm font-medium leading-snug text-zinc-900 dark:text-zinc-100">
                                  {highlightQueryTokens(food.name, debouncedQuery)}
                                </p>
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <span
                                    className={`shrink-0 rounded border px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide ${badge.className}`}
                                  >
                                    {badge.label}
                                  </span>
                                  {food.owner_name && food.owner_user_id !== user?.id && (
                                    <span className="shrink-0 rounded border border-indigo-200 bg-indigo-50 px-1.5 py-0.5 text-[10px] font-medium text-indigo-700 dark:border-indigo-800/70 dark:bg-indigo-950/60 dark:text-indigo-300">
                                      Shared · {food.owner_name}
                                    </span>
                                  )}
                                  {prepChips.map((chip) => (
                                    <span
                                      key={chip.label}
                                      className={`shrink-0 rounded border px-1.5 py-0.5 text-[10px] font-medium ${chip.className}`}
                                    >
                                      {chip.label}
                                    </span>
                                  ))}
                                  <span className="truncate text-xs text-zinc-500 dark:text-zinc-400">
                                    {metaParts.join(' · ')}
                                  </span>
                                </div>
                              </div>

                              <div className="tabular-nums shrink-0 text-right">
                                <p className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                                  {Math.round(food.calories_kcal)} kcal
                                </p>
                                <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
                                  P {formatMacro(food.protein_g)} · C {formatMacro(food.carbs_g)} ·
                                  F {formatMacro(food.fat_g)}
                                </p>
                              </div>
                            </button>
                          </li>
                        );
                      })}
                    </ul>

                    {searchQuery.isError && visibleItems.length > 0 && (
                      <div className="mx-4 my-2 flex items-start gap-2 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800 dark:border-red-900/60 dark:bg-red-950/50 dark:text-red-300">
                        <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                        <span>Could not load more results. Please try again.</span>
                      </div>
                    )}

                    {hasMore && (
                      <div className="border-t border-zinc-200 px-4 py-3 dark:border-zinc-800">
                        <button
                          type="button"
                          onClick={handleLoadMore}
                          disabled={isLoadingMore}
                          className="flex w-full items-center justify-center gap-2 rounded-md border border-zinc-300 bg-white px-3 py-2 text-xs font-medium text-zinc-700 transition-colors hover:bg-zinc-50 disabled:cursor-not-allowed disabled:opacity-60 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-300 dark:hover:bg-zinc-800"
                        >
                          {isLoadingMore && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                          <span>{isLoadingMore ? 'Loading…' : 'Load more results'}</span>
                        </button>
                      </div>
                    )}
                  </>
                )}
              </div>
            </>
          ) : (
            /* Configure Quantity & Unit View */
            <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
              <div className="flex-1 space-y-4 overflow-y-auto px-4 py-4">
                {detailQuery.isPending && !activeFood ? (
                  <div className="flex items-center justify-center gap-2 py-12 text-sm text-zinc-500 dark:text-zinc-400">
                    <Loader2 className="h-4 w-4 animate-spin text-emerald-600" />
                    <span>Loading nutrition details…</span>
                  </div>
                ) : detailQuery.isError && !activeFood ? (
                  <div className="flex items-start gap-2 rounded-md border border-red-200 bg-red-50 px-3 py-2.5 text-xs text-red-800 dark:border-red-900/60 dark:bg-red-950/50 dark:text-red-300">
                    <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                    <span>Could not load food details.</span>
                  </div>
                ) : activeFood ? (
                  <>
                    <div className="flex items-start gap-3">
                      {activeFood.image_url && (
                        <FoodThumbnail
                          imageUrl={activeFood.image_url}
                          alt={activeFood.name}
                          size="md"
                          kind={activeFood.source === 'recipe' ? 'recipe' : 'food'}
                        />
                      )}
                      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
                        {(() => {
                          const badge = sourceBadgeMeta(activeFood.source);
                          return (
                            <span
                              className={`rounded border px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide ${badge.className}`}
                            >
                              {badge.label}
                            </span>
                          );
                        })()}
                        {activeFood.owner_name && activeFood.owner_user_id !== user?.id && (
                          <span className="rounded border border-indigo-200 bg-indigo-50 px-1.5 py-0.5 text-[10px] font-medium text-indigo-700 dark:border-indigo-800/70 dark:bg-indigo-950/60 dark:text-indigo-300">
                            Shared · {activeFood.owner_name}
                          </span>
                        )}
                        {prepChipsForName(activeFood.name).map((chip) => (
                          <span
                            key={chip.label}
                            className={`rounded border px-1.5 py-0.5 text-[10px] font-medium ${chip.className}`}
                          >
                            {chip.label}
                          </span>
                        ))}
                        {activeFood.brand && (
                          <span className="text-xs text-zinc-500 dark:text-zinc-400">
                            {activeFood.brand}
                          </span>
                        )}
                        {activeFood.category && (
                          <span className="text-xs text-zinc-500 dark:text-zinc-400">
                            {activeFood.category}
                          </span>
                        )}
                        <span className="text-xs text-zinc-400 dark:text-zinc-500">
                          Basis: {foodBasisSummary(activeFood)}
                        </span>
                      </div>
                    </div>

                    {submitError && (
                      <div
                        role="alert"
                        className="flex items-start gap-2 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800 dark:border-red-900/60 dark:bg-red-950/50 dark:text-red-300"
                      >
                        <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                        <span>{submitError}</span>
                      </div>
                    )}

                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <div onKeyDown={handleQuantityKeyDown}>
                        <label
                          htmlFor="picker-quantity"
                          className="mb-1 block text-xs font-medium uppercase tracking-wide text-zinc-600 dark:text-zinc-400"
                        >
                          Quantity
                        </label>
                        <FractionInput
                          id="picker-quantity"
                          value={quantity}
                          onChange={setQuantity}
                          showPresets
                          ariaLabel="Quantity"
                        />
                      </div>

                      <div>
                        <label
                          htmlFor="picker-unit"
                          className="mb-1 block text-xs font-medium uppercase tracking-wide text-zinc-600 dark:text-zinc-400"
                        >
                          Unit
                        </label>
                        <select
                          id="picker-unit"
                          value={activeUnit?.key ?? ''}
                          onChange={(e) => setUnitKey(e.target.value)}
                          className="w-full rounded-md border border-zinc-300 bg-white px-3 py-2 text-sm text-zinc-900 focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/20 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100 dark:focus:border-emerald-500"
                        >
                          {unitOptions.map((opt) => (
                            <option key={opt.key} value={opt.key}>
                              {opt.label}
                            </option>
                          ))}
                        </select>
                        {resolved.resolved_grams !== null && (
                          <p className="tabular-nums mt-1.5 text-xs text-zinc-500 dark:text-zinc-400">
                            ≈ {Math.round(resolved.resolved_grams)} g total
                          </p>
                        )}
                      </div>
                    </div>

                    {/* Live Scaled Macro Preview */}
                    {previewMacros && (
                      <div className="rounded-lg border border-zinc-200 bg-zinc-50 p-3.5 dark:border-zinc-800 dark:bg-zinc-950/70">
                        <div className="mb-2.5 flex items-baseline justify-between">
                          <span className="text-xs font-medium uppercase tracking-wide text-zinc-500 dark:text-zinc-400">
                            Nutrition Preview
                          </span>
                          <span className="tabular-nums text-lg font-bold text-zinc-900 dark:text-zinc-100">
                            {Math.round(previewMacros.calories_kcal).toLocaleString()} kcal
                          </span>
                        </div>
                        <div className="grid grid-cols-3 gap-2 text-center">
                          <div className="rounded-md border border-zinc-200 bg-white px-2 py-2 dark:border-zinc-800 dark:bg-zinc-900">
                            <p className="text-[11px] text-zinc-500 dark:text-zinc-400">Protein</p>
                            <p className="tabular-nums text-sm font-semibold text-emerald-700 dark:text-emerald-400">
                              {formatMacro(previewMacros.protein_g)} g
                            </p>
                          </div>
                          <div className="rounded-md border border-zinc-200 bg-white px-2 py-2 dark:border-zinc-800 dark:bg-zinc-900">
                            <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
                              {isNetCarbs ? 'Net Carbs' : 'Carbs'}
                            </p>
                            <p className="tabular-nums text-sm font-semibold text-sky-700 dark:text-sky-400">
                              {formatMacro(
                                isNetCarbs
                                  ? computeNetCarbs(previewMacros.carbs_g, previewMacros, goals)
                                  : previewMacros.carbs_g,
                              )}{' '}
                              g
                            </p>
                            {isNetCarbs && (
                              <p className="tabular-nums text-[10px] text-zinc-400 dark:text-zinc-500">
                                Total: {formatMacro(previewMacros.carbs_g)} g
                              </p>
                            )}
                          </div>
                          <div className="rounded-md border border-zinc-200 bg-white px-2 py-2 dark:border-zinc-800 dark:bg-zinc-900">
                            <p className="text-[11px] text-zinc-500 dark:text-zinc-400">Fat</p>
                            <p className="tabular-nums text-sm font-semibold text-amber-600 dark:text-amber-400">
                              {formatMacro(previewMacros.fat_g)} g
                            </p>
                          </div>
                        </div>
                        <div className="tabular-nums mt-2.5 flex flex-wrap items-center justify-between gap-2 text-xs text-zinc-500 dark:text-zinc-400">
                          <span>Fiber: {formatMacro(previewMacros.fiber_g)} g</span>
                          <span>Sugar: {formatMacro(previewMacros.sugar_g)} g</span>
                          <span>Sodium: {Math.round(previewMacros.sodium_mg)} mg</span>
                        </div>
                      </div>
                    )}
                  </>
                ) : null}
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-zinc-200 bg-zinc-50 px-4 py-3 dark:border-zinc-800 dark:bg-zinc-950/60">
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={handleBackToSearch}
                    className="rounded-md border border-zinc-300 bg-white px-3 py-2 text-sm font-medium text-zinc-700 hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800"
                  >
                    Back
                  </button>
                  {activeFood && (
                    <button
                      type="button"
                      onClick={() => {
                        const foodId = activeFood.id;
                        onClose();
                        navigate(`/scan?foodId=${foodId}`);
                      }}
                      className="inline-flex items-center gap-1.5 rounded-md border border-zinc-300 bg-white px-3 py-2 text-sm font-medium text-zinc-700 transition-colors hover:bg-zinc-50 hover:text-zinc-900 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
                    >
                      <PenLine className="h-3.5 w-3.5" />
                      <span>Edit / Scan Label</span>
                    </button>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => void handleConfirm()}
                  disabled={!activeFood || !activeUnit || quantity <= 0 || submitting}
                  className="flex items-center gap-2 rounded-md bg-emerald-600 px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-emerald-700 disabled:cursor-not-allowed disabled:opacity-60"
                >
                  {submitting && <Loader2 className="h-4 w-4 animate-spin" />}
                  <span>{submitLabel}</span>
                </button>
              </div>
            </div>
          )}
        </div>
      </div>

      <CustomFoodModal
        isOpen={customModalOpen}
        onClose={() => {
          setCustomModalOpen(false);
          setPendingLabelBarcode(null);
        }}
        onCreated={handleCustomFoodCreated}
        initialName={debouncedQuery}
        initialBarcode={pendingLabelBarcode ?? ''}
      />

      <LabelCameraModal
        isOpen={labelCameraOpen}
        onClose={() => setLabelCameraOpen(false)}
        onCapture={(blob) => {
          setLabelCameraOpen(false);
          void extractLabelFromBlob(blob);
        }}
        onUploadFallback={() => {
          setLabelCameraOpen(false);
          labelUploadInputRef.current?.click();
        }}
      />
    </>
  );
}
