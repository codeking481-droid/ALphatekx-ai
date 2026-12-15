import React, { useEffect, useRef, useState } from "react";
import { bizAvatarMotionPreference } from "./biz-avatar-motion";

// Biz's living avatar: the owner-supplied robot-typing loop, muted and
// cropped for the web (square for the typing badge, wide for the home
// hero). The typing video exists ONLY while `active` — after the owner
// sends a question and Biz's job is running. Idle surfaces (home/guest
// hero on entry, finished work) render the still poster with a subtle
// CSS breathing motion and never mount or preload the video, so Biz
// never appears to type before being asked. While active it pauses when
// the tab is hidden or it scrolls off-screen, and falls back to the
// still poster for reduced-motion / data-saver / slow connections or if
// the browser refuses autoplay. Fixed box from the caller's classes, so
// it can never shift layout or break screen-fit.
const ASSETS = {
  typing: {
    mp4: "/images/biz-typing.mp4",
    webm: "/images/biz-typing.webm",
    poster: "/images/biz-typing-poster.jpg",
    width: 360,
    height: 360,
  },
  hero: {
    mp4: "/images/biz-hero.mp4",
    webm: "/images/biz-hero.webm",
    poster: "/images/biz-hero-poster.jpg",
    width: 720,
    height: 480,
  },
};

export default function BizAnimatedAvatar({ variant = "typing", className = "", active = false }) {
  const asset = ASSETS[variant] || ASSETS.typing;
  const videoRef = useRef(null);
  const [animate, setAnimate] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setAnimate(bizAvatarMotionPreference());
  }, []);

  useEffect(() => {
    const video = videoRef.current;
    if (!video || !active || !animate || failed) return undefined;

    const play = () => {
      if (document.visibilityState === "visible") {
        video.play().catch(() => setFailed(true));
      }
    };
    const onVisibility = () => {
      if (document.visibilityState === "hidden") video.pause();
      else play();
    };
    document.addEventListener("visibilitychange", onVisibility);

    let observer;
    if (typeof IntersectionObserver === "function") {
      observer = new IntersectionObserver(
        (entries) => {
          for (const entry of entries) {
            if (entry.isIntersecting) play();
            else video.pause();
          }
        },
        { threshold: 0.05 }
      );
      observer.observe(video);
    } else {
      play();
    }

    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      observer?.disconnect();
      video.pause();
    };
  }, [active, animate, failed]);

  // Idle (not asked yet / work finished): still poster only. No <video>
  // element is mounted, so nothing autoplays and no video bytes preload.
  // The idle class adds a gentle CSS breathing scale — alive, not typing.
  if (!active || !animate || failed) {
    return (
      <img
        src={asset.poster}
        alt=""
        width={asset.width}
        height={asset.height}
        className={`${className} biz-avatar-idle`.trim()}
        draggable="false"
      />
    );
  }

  return (
    <video
      ref={videoRef}
      className={className}
      width={asset.width}
      height={asset.height}
      poster={asset.poster}
      autoPlay
      muted
      loop
      playsInline
      preload="metadata"
      disablePictureInPicture
      aria-hidden="true"
      tabIndex={-1}
      onError={() => setFailed(true)}
    >
      <source src={asset.mp4} type="video/mp4" />
      <source src={asset.webm} type="video/webm" />
    </video>
  );
}
