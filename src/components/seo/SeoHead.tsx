import { useEffect } from 'react';

export interface SeoAlternateLink {
  hrefLang: string;
  href: string;
}

interface SeoHeadProps {
  title: string;
  description: string;
  canonicalPath?: string;
  robots?: string;
  ogType?: 'website' | 'article';
  lang?: 'en' | 'te';
  alternates?: readonly SeoAlternateLink[];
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

function safeRemoveElement(el: Element | null | undefined): void {
  if (!el) return;
  if (typeof el.remove === 'function') {
    el.remove();
  } else if (el.parentNode) {
    el.parentNode.removeChild(el);
  }
}

function resolveCanonicalUrl(canonicalPath?: string): string {
  const fallbackOrigin = 'https://pgmantra.in';
  const origin =
    typeof window !== 'undefined' && window.location?.origin
      ? window.location.origin.replace(/\/$/, '')
      : fallbackOrigin;

  if (!canonicalPath) {
    return typeof window !== 'undefined' && window.location?.href
      ? window.location.href
      : `${origin}/`;
  }
  if (/^https?:\/\//i.test(canonicalPath)) {
    return canonicalPath;
  }
  return `${origin}${canonicalPath.startsWith('/') ? canonicalPath : `/${canonicalPath}`}`;
}

export function SeoHead({
  title,
  description,
  canonicalPath,
  robots = 'index,follow',
  ogType = 'website',
  lang = 'en',
  alternates,
  jsonLdId,
  jsonLd,
}: SeoHeadProps) {
  const serializedJsonLd = jsonLd ? JSON.stringify(jsonLd) : null;
  const serializedAlternates = alternates ? JSON.stringify(alternates) : '';

  useEffect(() => {
    if (typeof document === 'undefined') return;
    document.title = title;
    const prevLang = document.documentElement?.getAttribute('lang');
    if (document.documentElement) {
      document.documentElement.setAttribute('lang', lang);
    }

    const canonicalUrl = resolveCanonicalUrl(canonicalPath);
    const origin =
      typeof window !== 'undefined' && window.location?.origin
        ? window.location.origin.replace(/\/$/, '')
        : 'https://pgmantra.in';

    const ogImageUrl = `${origin}/og-pgmantra.png`;
    upsertMetaTag('name', 'description', description);
    upsertMetaTag('name', 'robots', robots);
    upsertMetaTag('property', 'og:site_name', 'PGMantra');
    upsertMetaTag('property', 'og:locale', lang === 'te' ? 'te_IN' : 'en_IN');
    upsertMetaTag('property', 'og:title', title);
    upsertMetaTag('property', 'og:description', description);
    upsertMetaTag('property', 'og:type', ogType);
    upsertMetaTag('property', 'og:image', ogImageUrl);
    if (canonicalUrl) {
      upsertMetaTag('property', 'og:url', canonicalUrl);
      upsertCanonical(canonicalUrl);
    }
    upsertMetaTag('name', 'twitter:card', 'summary_large_image');
    upsertMetaTag('name', 'twitter:title', title);
    upsertMetaTag('name', 'twitter:description', description);
    upsertMetaTag('name', 'twitter:image', ogImageUrl);

    const addedAlternates: HTMLLinkElement[] = [];
    if (document.head && serializedAlternates) {
      Array.from(document.head.getElementsByTagName('link'))
        .filter((el) => el.getAttribute('data-pgmantra-alt') === 'true')
        .forEach((el) => safeRemoveElement(el));
      const parsedAlternates = JSON.parse(serializedAlternates) as SeoAlternateLink[];
      for (const alt of parsedAlternates) {
        const link = document.createElement('link');
        link.setAttribute('rel', 'alternate');
        link.setAttribute('hreflang', alt.hrefLang);
        link.setAttribute(
          'href',
          /^https?:\/\//i.test(alt.href)
            ? alt.href
            : `${origin}${alt.href.startsWith('/') ? alt.href : `/${alt.href}`}`
        );
        link.setAttribute('data-pgmantra-alt', 'true');
        document.head.appendChild(link);
        addedAlternates.push(link);
      }
    }

    let injectedScriptId: string | null = null;
    if (jsonLdId && serializedJsonLd && document.head) {
      safeRemoveElement(document.getElementById('pgmantra-ssr-jsonld'));
      safeRemoveElement(document.getElementById(jsonLdId));
      const script = document.createElement('script');
      script.id = jsonLdId;
      script.type = 'application/ld+json';
      script.textContent = serializedJsonLd;
      document.head.appendChild(script);
      injectedScriptId = jsonLdId;
    }

    return () => {
      if (injectedScriptId && typeof document !== 'undefined') {
        safeRemoveElement(document.getElementById(injectedScriptId));
      }
      for (const link of addedAlternates) {
        safeRemoveElement(link);
      }
      if (typeof document !== 'undefined' && document.documentElement && prevLang) {
        document.documentElement.setAttribute('lang', prevLang);
      }
    };
  }, [title, description, canonicalPath, robots, ogType, lang, serializedAlternates, jsonLdId, serializedJsonLd]);

  return null;
}
