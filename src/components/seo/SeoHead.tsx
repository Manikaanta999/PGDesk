import { useEffect } from 'react';

interface SeoHeadProps {
  title: string;
  description: string;
  canonicalPath?: string;
  robots?: string;
  ogType?: 'website' | 'article';
  jsonLdId?: string;
  jsonLd?: Record<string, unknown> | Array<Record<string, unknown>>;
}

function upsertMetaTag(attr: 'name' | 'property', key: string, content: string): void {
  if (typeof document === 'undefined' || !document.head) return;
  let meta = document.querySelector<HTMLMetaElement>(`meta[${attr}="${key}"]`);
  if (!meta) {
    meta = document.createElement('meta');
    meta.setAttribute(attr, key);
    document.head.appendChild(meta);
  }
  meta.setAttribute('content', content);
}

function upsertCanonical(href: string): void {
  if (typeof document === 'undefined' || !document.head) return;
  let link = document.querySelector<HTMLLinkElement>('link[rel="canonical"]');
  if (!link) {
    link = document.createElement('link');
    link.setAttribute('rel', 'canonical');
    document.head.appendChild(link);
  }
  link.setAttribute('href', href);
}

export function SeoHead({
  title,
  description,
  canonicalPath,
  robots = 'index,follow',
  ogType = 'website',
  jsonLdId,
  jsonLd,
}: SeoHeadProps) {
  const serializedJsonLd = jsonLd ? JSON.stringify(jsonLd) : null;

  useEffect(() => {
    if (typeof document === 'undefined') return;
    document.title = title;

    const origin =
      typeof window !== 'undefined' && window.location?.origin
        ? window.location.origin.replace(/\/$/, '')
        : '';
    const canonicalUrl =
      canonicalPath && origin
        ? `${origin}${canonicalPath.startsWith('/') ? canonicalPath : `/${canonicalPath}`}`
        : canonicalPath || (typeof window !== 'undefined' ? window.location.href : '');

    upsertMetaTag('name', 'description', description);
    upsertMetaTag('name', 'robots', robots);
    upsertMetaTag('property', 'og:title', title);
    upsertMetaTag('property', 'og:description', description);
    upsertMetaTag('property', 'og:type', ogType);
    if (canonicalUrl) {
      upsertMetaTag('property', 'og:url', canonicalUrl);
      upsertCanonical(canonicalUrl);
    }
    upsertMetaTag('name', 'twitter:card', 'summary_large_image');
    upsertMetaTag('name', 'twitter:title', title);
    upsertMetaTag('name', 'twitter:description', description);

    let injectedScriptId: string | null = null;
    if (jsonLdId && serializedJsonLd && document.head) {
      const existing = document.getElementById(jsonLdId);
      if (existing) existing.remove();
      const script = document.createElement('script');
      script.id = jsonLdId;
      script.type = 'application/ld+json';
      script.textContent = serializedJsonLd;
      document.head.appendChild(script);
      injectedScriptId = jsonLdId;
    }

    return () => {
      if (injectedScriptId && typeof document !== 'undefined') {
        document.getElementById(injectedScriptId)?.remove();
      }
    };
  }, [title, description, canonicalPath, robots, ogType, jsonLdId, serializedJsonLd]);

  return null;
}
