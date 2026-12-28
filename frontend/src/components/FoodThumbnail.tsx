import { useEffect, useState } from 'react';
import { ChefHat, Utensils } from 'lucide-react';

export interface FoodThumbnailProps {
  imageUrl?: string | null;
  alt: string;
  size?: 'sm' | 'md' | 'lg' | 'banner';
  kind?: 'food' | 'recipe';
  className?: string;
}

const SIZE_CLASSES: Record<NonNullable<FoodThumbnailProps['size']>, string> = {
  sm: 'h-8 w-8 rounded-md',
  md: 'h-11 w-11 rounded-md',
  lg: 'h-16 w-16 rounded-lg',
  banner: 'h-36 w-full rounded-t-lg',
};

const ICON_CLASSES: Record<NonNullable<FoodThumbnailProps['size']>, string> = {
  sm: 'h-4 w-4',
  md: 'h-5 w-5',
  lg: 'h-6 w-6',
  banner: 'h-8 w-8',
};

export function FoodThumbnail({
  imageUrl,
  alt,
  size = 'md',
  kind = 'food',
  className = '',
}: FoodThumbnailProps) {
  const [hasError, setHasError] = useState(false);

  useEffect(() => {
    setHasError(false);
  }, [imageUrl]);

  const showImage = Boolean(imageUrl) && !hasError;
  const FallbackIcon = kind === 'recipe' ? ChefHat : Utensils;

  return (
    <div
      className={[
        'shrink-0 overflow-hidden bg-zinc-100 text-zinc-400 dark:bg-zinc-800 dark:text-zinc-500',
        SIZE_CLASSES[size],
        showImage ? '' : 'flex items-center justify-center border border-zinc-200 dark:border-zinc-700/70',
        className,
      ]
        .filter(Boolean)
        .join(' ')}
    >
      {showImage ? (
        <img
          src={imageUrl ?? undefined}
          alt={alt}
          loading="lazy"
          onError={() => setHasError(true)}
          className="h-full w-full object-cover"
        />
      ) : (
        <FallbackIcon className={ICON_CLASSES[size]} aria-hidden="true" />
      )}
    </div>
  );
}
