"use client";

import { useEffect, useRef, useState } from "react";
import { getOptimizedImageProps } from "@/lib/image-optimizer";
import { OptimizedImage } from "./OptimizedImage";

interface VideoLoopPreviewProps {
  videoUrl?: string | null;
  posterImage?: string | null;
  durationSeconds?: number;
  className?: string;
}

export function VideoLoopPreview({
  videoUrl,
  posterImage,
  durationSeconds = 5,
  className = "",
}: VideoLoopPreviewProps) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [shouldLoadVideo, setShouldLoadVideo] = useState(false);
  const [isPlaying, setIsPlaying] = useState(false);
  const [videoFailed, setVideoFailed] = useState(false);

  const posterProps = posterImage
    ? getOptimizedImageProps(posterImage, {
        widths: [480, 800, 1024],
        sizes: "(max-width: 767px) 100vw, 790px",
      })
    : null;

  // Defer attaching <video src> until near the viewport and after initial load
  // so below-the-fold video streaming never competes with hero LCP.
  useEffect(() => {
    const el = videoRef.current;
    if (!el || !videoUrl || videoFailed) return;

    let observer: IntersectionObserver | null = null;
    let cancelled = false;

    const activate = () => {
      if (!cancelled) setShouldLoadVideo(true);
    };

    const startObserving = () => {
      if (cancelled) return;
      if (typeof IntersectionObserver === "undefined") {
        activate();
        return;
      }
      observer = new IntersectionObserver(
        (entries) => {
          if (entries.some((entry) => entry.isIntersecting)) {
            activate();
            observer?.disconnect();
          }
        },
        { rootMargin: "60px 0px" }
      );
      observer.observe(el);
    };

    if (document.readyState === "complete") {
      startObserving();
    } else {
      window.addEventListener("load", startObserving, { once: true });
    }

    return () => {
      cancelled = true;
      window.removeEventListener("load", startObserving);
      observer?.disconnect();
    };
  }, [videoUrl, videoFailed]);

  useEffect(() => {
    const video = videoRef.current;
    if (!video || !videoUrl || !shouldLoadVideo || videoFailed) return;

    video.muted = true;
    video.defaultMuted = true;

    const playPromise = video.play();
    if (playPromise !== undefined) {
      playPromise.catch(() => {
        // Autoplay may be restricted by browser until user gesture
      });
    }

    const onTimeUpdate = () => {
      if (video.currentTime >= durationSeconds) {
        video.currentTime = 0;
        video.play().catch(() => {});
      }
    };

    video.addEventListener("timeupdate", onTimeUpdate);
    return () => {
      video.removeEventListener("timeupdate", onTimeUpdate);
    };
  }, [videoUrl, durationSeconds, shouldLoadVideo, videoFailed]);

  const posterNode = posterProps ? (
    <OptimizedImage
      className="pt-bg-cover"
      src={posterProps.src}
      srcSet={posterProps.srcSet}
      sizes={posterProps.sizes}
      fallbackSrc={posterProps.fallbackSrc}
      alt=""
      aria-hidden="true"
      loading="lazy"
      decoding="async"
    />
  ) : null;

  if (!videoUrl || videoFailed) {
    return posterNode;
  }

  return (
    <>
      {posterNode}
      {/* Omit `poster` attribute on <video> so the browser never double-fetches
          the poster image alongside <OptimizedImage className="pt-bg-cover" />. */}
      <video
        ref={videoRef}
        src={shouldLoadVideo ? videoUrl : undefined}
        muted
        playsInline
        autoPlay={shouldLoadVideo}
        preload={shouldLoadVideo ? "metadata" : "none"}
        onPlaying={() => setIsPlaying(true)}
        onError={() => {
          setIsPlaying(false);
          setVideoFailed(true);
        }}
        className={`pt-video-loop-element ${className}`}
        style={{
          position: "absolute",
          top: 0,
          right: 0,
          width: "100%",
          height: "100%",
          objectFit: "cover",
          zIndex: 1,
          opacity: isPlaying ? 1 : 0,
          transition: "opacity 0.2s ease",
        }}
      />
    </>
  );
}
