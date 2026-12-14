"use client";

import { useEffect, useState } from "react";

export const PLACEHOLDER_IMAGES = {
  cardLight: "/images/placeholders/card-missing.webp",
  cardDark: "/images/placeholders/card-missing-dark.webp",
  setCoverLight: "/images/placeholders/set-cover-missing.webp",
  setCoverDark: "/images/placeholders/set-cover-missing-dark.webp",
} as const;

export function CardPlaceholderArtwork({
  cardNumber,
  setCode,
  compact = false,
  className = "",
}: {
  cardNumber?: string | null;
  setCode?: string | null;
  compact?: boolean;
  className?: string;
}) {
  const cleanSet = setCode?.trim() || "";
  const cleanNumber = cardNumber?.trim() || "";

  return (
    <div
      data-artfct-placeholder="card"
      aria-label="暂无卡图默认占位"
      className={`relative flex h-full w-full select-none flex-col items-center justify-between overflow-hidden bg-[#F2F4F8] dark:bg-[#121824] ${className}`}
    >
      <img
        src={PLACEHOLDER_IMAGES.cardLight}
        alt=""
        aria-hidden="true"
        draggable={false}
        className="pointer-events-none absolute inset-0 h-full w-full object-cover dark:hidden"
      />
      <img
        src={PLACEHOLDER_IMAGES.cardDark}
        alt=""
        aria-hidden="true"
        draggable={false}
        className="pointer-events-none absolute inset-0 hidden h-full w-full object-cover dark:block"
      />

      {!compact && (
        <div className="relative z-10 flex w-full justify-center px-2 pt-[10%]">
          {cleanSet ? (
            <span className="max-w-[82%] truncate rounded bg-white/75 px-1.5 py-0.5 font-mono text-[8px] font-semibold uppercase tracking-[0.12em] text-[#475467] backdrop-blur-[2px] dark:bg-[#0D1119]/75 dark:text-[#C5CDD9]">
              {cleanSet}
            </span>
          ) : (
            <span className="h-3" />
          )}
        </div>
      )}

      {!compact && (
        <div className="relative z-10 flex w-full justify-center px-2 pb-[9%]">
          {cleanNumber ? (
            <span className="max-w-[84%] truncate rounded bg-white/80 px-1.5 py-0.5 font-mono text-[9px] font-semibold tabular-nums text-[#344054] backdrop-blur-[2px] dark:bg-[#0D1119]/80 dark:text-[#E2E8F0]">
              {cleanNumber}
            </span>
          ) : (
            <span className="rounded bg-white/75 px-1.5 py-0.5 text-[8px] font-medium tracking-[0.08em] text-[#667085] backdrop-blur-[2px] dark:bg-[#0D1119]/75 dark:text-[#94A3B8]">
              待补卡图
            </span>
          )}
        </div>
      )}
    </div>
  );
}

export function SetCoverPlaceholderArtwork({
  setCode,
  gameCode,
  langCode,
  year,
  compact = false,
  className = "",
}: {
  setCode?: string | null;
  gameCode?: string | null;
  langCode?: string | null;
  year?: string | number | null;
  compact?: boolean;
  className?: string;
}) {
  const cleanCode = setCode?.trim() || "";
  const cleanMeta = [gameCode?.trim(), langCode?.trim()].filter(Boolean).join(" · ");
  const cleanYear = year != null && String(year).trim() ? String(year).trim() : "";

  return (
    <div
      data-artfct-placeholder="set-cover"
      aria-label="暂无系列封面默认占位"
      className={`relative flex h-full w-full select-none flex-col items-center justify-between overflow-hidden bg-[#F0F2F7] dark:bg-[#131926] ${className}`}
    >
      <img
        src={PLACEHOLDER_IMAGES.setCoverLight}
        alt=""
        aria-hidden="true"
        draggable={false}
        className="pointer-events-none absolute inset-0 h-full w-full object-cover dark:hidden"
      />
      <img
        src={PLACEHOLDER_IMAGES.setCoverDark}
        alt=""
        aria-hidden="true"
        draggable={false}
        className="pointer-events-none absolute inset-0 hidden h-full w-full object-cover dark:block"
      />

      {!compact && (
        <div className="relative z-10 flex w-full items-center justify-between px-1.5 pt-1">
          {cleanMeta ? (
            <span className="rounded bg-white/80 px-1 py-0.5 font-mono text-[8px] font-semibold uppercase tracking-[0.08em] text-[#475467] backdrop-blur-[2px] dark:bg-[#0D1119]/80 dark:text-[#B4BED0]">
              {cleanMeta}
            </span>
          ) : (
            <span />
          )}
          {cleanYear && (
            <span className="rounded bg-white/80 px-1 py-0.5 font-mono text-[8px] tabular-nums text-[#667085] backdrop-blur-[2px] dark:bg-[#0D1119]/80 dark:text-[#94A3B8]">
              {cleanYear}
            </span>
          )}
        </div>
      )}

      {!compact && cleanCode && (
        <div className="relative z-10 flex w-full justify-center px-1.5 pb-1">
          <span className="max-w-[90%] truncate rounded bg-[#101828]/80 px-1.5 py-0.5 font-mono text-[9px] font-semibold tracking-wide text-white backdrop-blur-[2px] dark:bg-[#D9A94B]/90 dark:text-[#0D1119]">
            {cleanCode}
          </span>
        </div>
      )}
    </div>
  );
}

export function CardArtwork({
  src,
  alt,
  cardNumber,
  setCode,
  compact = false,
  className = "",
  imgClassName = "h-full w-full object-contain",
}: {
  src?: string | null;
  alt: string;
  cardNumber?: string | null;
  setCode?: string | null;
  compact?: boolean;
  className?: string;
  imgClassName?: string;
}) {
  const [failed, setFailed] = useState(false);
  const [retryCount, setRetryCount] = useState(0);

  useEffect(() => {
    setFailed(false);
    setRetryCount(0);
  }, [src]);

  if (!src || failed) {
    return (
      <CardPlaceholderArtwork
        cardNumber={cardNumber}
        setCode={setCode}
        compact={compact}
        className={className}
      />
    );
  }

  const effectiveSrc =
    retryCount > 0
      ? `${src}${src.includes("?") ? "&" : "?"}_r=${retryCount}`
      : src;

  return (
    <img
      src={effectiveSrc}
      alt={alt}
      loading="lazy"
      decoding="async"
      onError={() => {
        if (retryCount < 1) {
          setTimeout(() => setRetryCount((c) => c + 1), 800);
        } else {
          setFailed(true);
        }
      }}
      className={`${imgClassName} ${className}`.trim()}
    />
  );
}

export function SetCoverArtwork({
  src,
  alt,
  coverType,
  setCode,
  gameCode,
  langCode,
  year,
  compact = false,
  className = "",
}: {
  src?: string | null;
  alt: string;
  coverType?: string | null;
  setCode?: string | null;
  gameCode?: string | null;
  langCode?: string | null;
  year?: string | number | null;
  compact?: boolean;
  className?: string;
}) {
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
  }, [src]);

  if (!src || failed) {
    return (
      <SetCoverPlaceholderArtwork
        setCode={setCode}
        gameCode={gameCode}
        langCode={langCode}
        year={year}
        compact={compact}
        className={className}
      />
    );
  }

  return (
    <img
      src={src}
      alt={alt}
      loading="lazy"
      decoding="async"
      onError={() => setFailed(true)}
      className={`h-full w-full ${coverType === "pack" ? "object-contain p-1" : "object-cover"} ${className}`.trim()}
    />
  );
}
