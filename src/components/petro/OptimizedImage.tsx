"use client";

import { useState, type ImgHTMLAttributes } from "react";

export interface OptimizedImageProps
  extends Omit<ImgHTMLAttributes<HTMLImageElement>, "onError"> {
  fallbackSrc: string;
}

/**
 * Lightweight client <img> wrapper that fails open to the original URL on error
 * while preserving exact SSR/client attributes (zero hydration mismatch).
 */
export function OptimizedImage({
  src,
  srcSet,
  sizes,
  fallbackSrc,
  alt = "",
  ...rest
}: OptimizedImageProps) {
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const currentSrc = typeof src === "string" ? src : "";
  const isFallback =
    failedSrc !== null && failedSrc === currentSrc && Boolean(fallbackSrc);

  return (
    <img
      {...rest}
      src={isFallback ? fallbackSrc : currentSrc || undefined}
      srcSet={isFallback ? undefined : srcSet}
      sizes={isFallback ? undefined : sizes}
      alt={alt}
      onError={() => {
        if (fallbackSrc && currentSrc && currentSrc !== fallbackSrc) {
          setFailedSrc(currentSrc);
        }
      }}
    />
  );
}
