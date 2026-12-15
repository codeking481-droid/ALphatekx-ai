import React, { useEffect, useRef, useState } from "react";
import { bizAvatarMotionPreference } from "./biz-avatar-motion";

// Persistent Biz presence, like Muse's avatar: the same fixed box stays
// mounted before, during, and after an answer. Idle is the still poster
// with gentle breathing; while Biz works the typing loop fades in over
// the exact same place; when the answer lands it fades back to idle.
// Nothing unmounts, disappears, or shifts layout. The video is
// preload="none" and only plays while active + visible + on-screen;
// reduced-motion/data-saver/slow links keep the still poster.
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
  const showVideo = Boolean(active && animate && !failed);

  useEffect(() => {
    setAnimate(bizAvatarMotionPreference());
  }, []);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return undefined;
    if (!showVideo) {
      video.pause();
      return undefined;
    }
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
  }, [showVideo]);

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
        preload="none"
        disablePictureInPicture
        aria-hidden="true"
        tabIndex={-1}
        onError={() => setFailed(true)}
      >
        <source src={asset.mp4} type="video/mp4" />
        <source src={asset.webm} type="video/webm" />
      </video>
    </span>
  );
}
