"use client";

import { useEffect } from "react";

/**
 * Lightweight page motion: scroll reveals for [data-reveal] and a pointer tilt
 * for the hero passport card. Content stays visible when JS is off.
 */
export default function MotionBoot() {
  useEffect(() => {
    const root = document.documentElement;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    root.classList.add("motion-ready");

    const targets = Array.from(document.querySelectorAll<HTMLElement>("[data-reveal]"));
    let observer: IntersectionObserver | null = null;

    if (reduce || !("IntersectionObserver" in window)) {
      for (const el of targets) el.classList.add("in-view");
    } else {
      observer = new IntersectionObserver(
        (entries) => {
          for (const entry of entries) {
            if (entry.isIntersecting) {
              entry.target.classList.add("in-view");
              observer?.unobserve(entry.target);
            }
          }
        },
        { rootMargin: "0px 0px -8% 0px", threshold: 0.08 },
      );
      for (const el of targets) observer.observe(el);
    }

    const card = document.querySelector<HTMLElement>(".passport-card");
    const finePointer = window.matchMedia("(hover: hover) and (pointer: fine)").matches;
    let onMove: ((event: PointerEvent) => void) | null = null;
    let onLeave: (() => void) | null = null;

    if (card && finePointer && !reduce) {
      onMove = (event: PointerEvent) => {
        const rect = card.getBoundingClientRect();
        const px = Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width));
        const py = Math.min(1, Math.max(0, (event.clientY - rect.top) / rect.height));
        card.style.setProperty("--ry", `${(px - 0.5) * 10}deg`);
        card.style.setProperty("--rx", `${(0.5 - py) * 8}deg`);
        card.style.setProperty("--mx", `${px * 100}%`);
        card.style.setProperty("--my", `${py * 100}%`);
      };
      onLeave = () => {
        card.style.setProperty("--ry", "0deg");
        card.style.setProperty("--rx", "0deg");
      };
      card.addEventListener("pointermove", onMove);
      card.addEventListener("pointerleave", onLeave);
    }

    return () => {
      observer?.disconnect();
      if (card && onMove && onLeave) {
        card.removeEventListener("pointermove", onMove);
        card.removeEventListener("pointerleave", onLeave);
      }
    };
  }, []);

  return null;
}
