const env = (
  import.meta as ImportMeta & {
    env?: { VITE_SUPPORT_EMAIL?: string; VITE_SUPPORT_PHONE?: string };
  }
).env;

export const SUPPORT_CONTACT_CONFIG = {
  email: (env?.VITE_SUPPORT_EMAIL || '').trim(),
  phone: (env?.VITE_SUPPORT_PHONE || '').trim(),
} as const;

export const DEMO_VIDEO_SOURCE_CONFIG = {
  videoUrl: '/media/pgmantra-demo-te.mp4',
  posterUrl: '/images/showcase/telugu-video-poster.webp',
  captionsUrl: '/media/pgmantra-demo-te.vtt',
  heading: 'See How PGMantra Works (Telugu + Tenglish Walkthrough)',
} as const;
