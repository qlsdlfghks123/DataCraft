"use client";

import { useEffect, useRef, useState } from "react";

/**
 * Draws its child at a fixed design size and scales it to fit the box, so a
 * composition of app pieces keeps its proportions from 1440px down to a phone,
 * centred in the box both ways.
 */
export function Scaled({
  width,
  height,
  maxScale = 1.15,
  children,
}: {
  width: number;
  height: number;
  maxScale?: number;
  children: React.ReactNode;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [fit, setFit] = useState({ scale: 1, left: 0, top: 0 });

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const measure = () => {
      const scale = Math.min(el.clientWidth / width, el.clientHeight / height, maxScale);
      setFit({
        scale,
        left: Math.max(0, (el.clientWidth - width * scale) / 2),
        top: Math.max(0, (el.clientHeight - height * scale) / 2),
      });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [width, height, maxScale]);

  return (
    <div ref={box} className="relative h-full w-full overflow-hidden">
      <div
        className="absolute top-0 left-0 origin-top-left"
        style={{
          width,
          height,
          transform: `translate(${fit.left}px, ${fit.top}px) scale(${fit.scale})`,
        }}
      >
        {children}
      </div>
    </div>
  );
}
