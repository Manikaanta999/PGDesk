const env = (
  import.meta as ImportMeta & {
    env?: { VITE_SUPPORT_EMAIL?: string; VITE_SUPPORT_PHONE?: string };
  }
).env;

export const SUPPORT_CONTACT_CONFIG = {
  email: (env?.VITE_SUPPORT_EMAIL || '').trim(),
  phone: (env?.VITE_SUPPORT_PHONE || '').trim(),
} as const;
