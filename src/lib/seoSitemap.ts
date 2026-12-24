import { SEO_LOCATIONS } from '../data/seoLocations.ts';

export interface SitemapPropertyEntry {
  slug: string;
  updatedAt: Date;
}

interface SitemapStaticRoute {
  path: string;
  changefreq: string;
  priority: string;
  alternates?: Array<{ hrefLang: string; path: string }>;
}

const HOME_AND_TOOL_ALTERNATES: Record<string, Array<{ hrefLang: string; path: string }>> = {
  '/': [
    { hrefLang: 'en-IN', path: '/' },
    { hrefLang: 'te-IN', path: '/te' },
    { hrefLang: 'x-default', path: '/' },
  ],
  '/te': [
    { hrefLang: 'en-IN', path: '/' },
    { hrefLang: 'te-IN', path: '/te' },
    { hrefLang: 'x-default', path: '/' },
  ],
  '/tools/whatsapp-rent-reminder-generator': [
    { hrefLang: 'en-IN', path: '/tools/whatsapp-rent-reminder-generator' },
    { hrefLang: 'te-IN', path: '/te/tools/whatsapp-rent-reminder-generator' },
    { hrefLang: 'x-default', path: '/tools/whatsapp-rent-reminder-generator' },
  ],
  '/te/tools/whatsapp-rent-reminder-generator': [
    { hrefLang: 'en-IN', path: '/tools/whatsapp-rent-reminder-generator' },
    { hrefLang: 'te-IN', path: '/te/tools/whatsapp-rent-reminder-generator' },
    { hrefLang: 'x-default', path: '/tools/whatsapp-rent-reminder-generator' },
  ],
};

export const PUBLIC_SITEMAP_ROUTES: readonly SitemapStaticRoute[] = [
  { path: '/', changefreq: 'weekly', priority: '1.0', alternates: HOME_AND_TOOL_ALTERNATES['/'] },
  { path: '/about', changefreq: 'monthly', priority: '0.8' },
  { path: '/security', changefreq: 'monthly', priority: '0.75' },
  { path: '/whatsapp', changefreq: 'monthly', priority: '0.8' },
  { path: '/help', changefreq: 'monthly', priority: '0.8' },
  { path: '/pricing', changefreq: 'weekly', priority: '0.9' },
  { path: '/pilot', changefreq: 'weekly', priority: '0.9' },
  { path: '/partners', changefreq: 'monthly', priority: '0.8' },
  { path: '/tools', changefreq: 'weekly', priority: '0.9' },
  { path: '/tools/electricity-bill-splitter', changefreq: 'monthly', priority: '0.85' },
  {
    path: '/tools/whatsapp-rent-reminder-generator',
    changefreq: 'monthly',
    priority: '0.85',
    alternates: HOME_AND_TOOL_ALTERNATES['/tools/whatsapp-rent-reminder-generator'],
  },
  { path: '/tools/roommate-expense-splitter', changefreq: 'monthly', priority: '0.85' },
  { path: '/blog', changefreq: 'weekly', priority: '0.8' },
  { path: '/blog/hostel-register-vs-pg-management-software', changefreq: 'monthly', priority: '0.8' },
  { path: '/blog/how-to-collect-pg-rent-on-time-whatsapp-upi', changefreq: 'monthly', priority: '0.8' },
  { path: '/hostel-management-software-vijayawada', changefreq: 'weekly', priority: '0.9' },
  { path: '/hostel-management-software-guntur', changefreq: 'weekly', priority: '0.9' },
  { path: '/te', changefreq: 'weekly', priority: '0.85', alternates: HOME_AND_TOOL_ALTERNATES['/te'] },
  {
    path: '/te/tools/whatsapp-rent-reminder-generator',
    changefreq: 'monthly',
    priority: '0.8',
    alternates: HOME_AND_TOOL_ALTERNATES['/te/tools/whatsapp-rent-reminder-generator'],
  },
  { path: '/hostels', changefreq: 'daily', priority: '0.95' },
  { path: '/contact', changefreq: 'monthly', priority: '0.7' },
  { path: '/privacy', changefreq: 'yearly', priority: '0.4' },
  { path: '/terms', changefreq: 'yearly', priority: '0.4' },
];

export function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export function buildRobotsTxt(baseUrl = 'https://pgmantra.in'): string {
  const cleanBase = baseUrl.replace(/\/$/, '');
  const allowedAgents = [
    'Googlebot',
    'Bingbot',
    'OAI-SearchBot',
    'GPTBot',
    'ChatGPT-User',
    'ClaudeBot',
    'Claude-Web',
    'PerplexityBot',
    'Google-Extended',
    'Applebot-Extended',
    'Amazonbot',
    'meta-externalagent',
    '*',
  ];

  const blocks = allowedAgents.map((agent) =>
    [
      `User-agent: ${agent}`,
      'Allow: /',
      'Allow: /llms.txt',
      'Allow: /llms-full.txt',
      'Allow: /about',
      'Allow: /security',
      'Allow: /whatsapp',
      'Allow: /help',
      'Allow: /pricing',
      'Allow: /tools',
      'Allow: /tools/',
      'Allow: /blog',
      'Allow: /blog/',
      'Allow: /pilot',
      'Allow: /partners',
      'Allow: /te',
      'Allow: /te/',
      'Allow: /hostels',
      'Allow: /hostels/',
      'Allow: /hostel-management-software-vijayawada',
      'Allow: /hostel-management-software-guntur',
      'Allow: /pg/',
      'Allow: /api/public/',
      'Disallow: /dashboard',
      'Disallow: /tenant',
      'Disallow: /platform-admin',
      'Disallow: /login',
      'Disallow: /set-password',
      'Disallow: /accept-invitation',
      'Disallow: /api',
    ].join('\n')
  );

  return `${blocks.join('\n\n')}\n\nSitemap: ${cleanBase}/sitemap.xml\n`;
}

export function buildSitemapXml(
  baseUrl = 'https://pgmantra.in',
  properties: readonly SitemapPropertyEntry[] = [],
  extraHubSlugs: readonly string[] = []
): string {
  const safeBaseUrl = escapeXml(baseUrl.replace(/\/$/, ''));

  const staticUrls = PUBLIC_SITEMAP_ROUTES.map((route) => {
    const locPath = route.path === '/' ? '' : route.path;
    const altLinks = (route.alternates ?? [])
      .map((alt) => {
        const altPath = alt.path === '/' ? '' : alt.path;
        return `<xhtml:link rel="alternate" hreflang="${escapeXml(alt.hrefLang)}" href="${safeBaseUrl}${escapeXml(altPath)}"/>`;
      })
      .join('');
    return `<url><loc>${safeBaseUrl}${escapeXml(locPath)}</loc>${altLinks}<changefreq>${route.changefreq}</changefreq><priority>${route.priority}</priority></url>`;
  });

  const staticHubSet = new Set(SEO_LOCATIONS.map((loc) => loc.slug));
  const citySeoUrls = SEO_LOCATIONS.map(
    (loc) =>
      `<url><loc>${safeBaseUrl}/hostels/${escapeXml(loc.slug)}</loc><changefreq>weekly</changefreq><priority>${
        loc.priority === 1 ? '0.9' : loc.priority === 2 ? '0.85' : '0.8'
      }</priority></url>`
  );

  const discoveredHubUrls = Array.from(new Set(extraHubSlugs))
    .filter((slug) => /^[a-z0-9-]+$/.test(slug) && !staticHubSet.has(slug))
    .map(
      (slug) =>
        `<url><loc>${safeBaseUrl}/hostels/${escapeXml(slug)}</loc><changefreq>daily</changefreq><priority>0.85</priority></url>`
    );

  const propertyUrls = properties.map(
    (prop) =>
      `<url><loc>${safeBaseUrl}/pg/${escapeXml(prop.slug)}</loc><lastmod>${prop.updatedAt
        .toISOString()
        .slice(0, 10)}</lastmod><changefreq>daily</changefreq><priority>0.9</priority></url>`
  );

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">',
    ...staticUrls,
    ...citySeoUrls,
    ...discoveredHubUrls,
    ...propertyUrls,
    '</urlset>',
  ].join('');
}
