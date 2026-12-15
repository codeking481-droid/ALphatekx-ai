import React, { useEffect, useRef, useState } from "react";
import { bizAvatarMotionPreference } from "./biz-avatar-motion";

// Persistent Biz presence, like Muse's avatar: the same fixed box stays
// mounted before, during, and after an answer. Idle is the still poster
// with gentle breathing; while Biz works the typing loop fades in over
// the exact same place; when the answer lands it fades back to idle.
// Nothing unmounts, disappears, or shifts layout. The typing loop
// fades in only after real frames are playing, so the poster never
// vanishes into a blank box while video loads on mobile. A rejected
// play() retries on canplay / next ask, never permanently.
const ASSET_VERSION = "v3";
const ASSETS = {
  typing: {
    mp4: `/images/biz-typing.mp4?${ASSET_VERSION}`,
    webm: `/images/biz-typing.webm?${ASSET_VERSION}`,
    poster: `/images/biz-typing-poster.jpg?${ASSET_VERSION}`,
    width: 360,
    height: 360,
  },
  hero: {
    mp4: `/images/biz-hero.mp4?${ASSET_VERSION}`,
    webm: `/images/biz-hero.webm?${ASSET_VERSION}`,
    poster: `/images/biz-hero-poster.jpg?${ASSET_VERSION}`,
    width: 720,
    height: 480,
  },
};

export default function BizAnimatedAvatar({ variant = "typing", className = "", active = false }) {
  const asset = ASSETS[variant] || ASSETS.typing;
  const videoRef = useRef(null);
  const [animate, setAnimate] = useState(false);
  const [playing, setPlaying] = useState(false);
  const wantVideo = Boolean(active && animate);
  const showVideo = Boolean(wantVideo && playing);

  useEffect(() => {
    const update = () => setAnimate(bizAvatarMotionPreference());
    update();
    const media = typeof window.matchMedia === "function"
      ? window.matchMedia("(prefers-reduced-motion: reduce)") : null;
    media?.addEventListener?.("change", update);
    const connection = typeof navigator !== "undefined" ? /** @type {any} */ (navigator).connection : undefined;
    connection?.addEventListener?.("change", update);
    return () => {
      media?.removeEventListener?.("change", update);
      connection?.removeEventListener?.("change", update);
    };
  }, []);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return undefined;
    // React muted prop does not always set DOM property mobile
    // autoplay checks; set imperatively + inline attrs.
    video.muted = true;
    video.defaultMuted = true;
    video.setAttribute("muted", "");
    video.setAttribute("playsinline", "");
    video.setAttribute("webkit-playsinline", "");
    if (!wantVideo) {
      video.pause();
      setPlaying(false);
      return undefined;
    }
    let cancelled = false;
    let retries = 0;
    const tryPlay = () => {
      if (cancelled || document.visibilityState !== "visible") return;
      if (video.readyState === 0) video.load();
      const promise = video.play();
      if (promise?.catch) promise.catch(() => {
        if (!cancelled && retries < 4) {
          retries += 1;
          video.addEventListener("canplay", tryPlay, { once: true });
        }
      });
    };
    const onPlaying = () => { if (!cancelled) setPlaying(true); };
    const onPause = () => { if (!cancelled) setPlaying(false); };
    const onVisibility = () => {
      if (document.visibilityState === "hidden") video.pause();
      else tryPlay();
    };
    video.addEventListener("playing", onPlaying);
    video.addEventListener("pause", onPause);
    document.addEventListener("visibilitychange", onVisibility);
    let observer;
    if (typeof IntersectionObserver === "function") {
      observer = new IntersectionObserver((entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) tryPlay();
          else video.pause();
        }
      }, { threshold: 0.05 });
      observer.observe(video);
    } else tryPlay();
    return () => {
      cancelled = true;
      video.removeEventListener("playing", onPlaying);
      video.removeEventListener("pause", onPause);
      document.removeEventListener("visibilitychange", onVisibility);
      observer?.disconnect();
      video.pause();
      setPlaying(false);
    };
  }, [wantVideo]);

  return (
    <span
      className={`biz-avatar-presence ${className}`.trim()}
      data-biz-avatar-state={showVideo ? "typing" : "idle"}
      aria-hidden="true"
    >
      <img
        src={asset.poster}
        alt=""
        width={asset.width}
        height={asset.height}
        className={`biz-avatar-presence__layer biz-avatar-idle ${showVideo ? "opacity-0" : "opacity-100"}`}
        draggable="false"
      />
      <video
        ref={videoRef}
        className={`biz-avatar-presence__layer ${showVideo ? "opacity-100" : "opacity-0"}`}
        width={asset.width}
        height={asset.height}
        poster={asset.poster}
        muted
        loop
        playsInline
        autoPlay={wantVideo}
        preload={animate ? "metadata" : "none"}
        disablePictureInPicture
        aria-hidden="true"
        tabIndex={-1}
      >
        <source src={asset.mp4} type="video/mp4" />
        <source src={asset.webm} type="video/webm" />
      </video>
    </span>
  );
}
