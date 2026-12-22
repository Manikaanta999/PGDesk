import { useRef } from 'react';

/**
 * Non-blocking progressive reveal hook.
 * Never hides text, headings, or CTA buttons at opacity: 0 on initial paint or scroll,
 * preventing faded UI captures and slow-viewport readability regressions.
 */
export function useRevealOnScroll<T extends HTMLElement = HTMLElement>(_threshold = 0.12) {
  const ref = useRef<T | null>(null);

  return {
    ref,
    visible: true,
    revealClassName: 'pg-reveal pg-reveal-in',
  };
}
