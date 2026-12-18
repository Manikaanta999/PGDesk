import { useEffect, useRef, useState } from 'react';

/**
 * GPU-friendly scroll reveal helper (viewport once: true).
 * Falls back to immediately visible in environments without IntersectionObserver (SSR / tests)
 * or when prefers-reduced-motion is active.
 */
export function useRevealOnScroll<T extends HTMLElement = HTMLElement>(threshold = 0.12) {
  const ref = useRef<T | null>(null);
  const [visible, setVisible] = useState<boolean>(() => {
    if (typeof window === 'undefined' || typeof IntersectionObserver === 'undefined') {
      return true;
    }
    if (typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      return true;
    }
    return false;
  });

  useEffect(() => {
    if (visible) return;
    const node = ref.current;
    if (!node || typeof IntersectionObserver === 'undefined') {
      setVisible(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setVisible(true);
          observer.disconnect();
        }
      },
      { threshold, rootMargin: '0px 0px -32px 0px' }
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [threshold, visible]);

  return {
    ref,
    visible,
    revealClassName: `pg-reveal ${visible ? 'pg-reveal-in' : ''}`,
  };
}
