import React, { useEffect, useState } from 'react';
import { buildAuthHeaders } from '../../lib/api';

interface AuthorizedImageProps extends Omit<React.ImgHTMLAttributes<HTMLImageElement>, 'src'> {
  src: string | null | undefined;
  fallback?: React.ReactNode;
}

/**
 * Renders images stored behind authenticated `/api/files/:id` endpoints by negotiating
 * `?format=json` (rendering presigned URLs directly with `referrerPolicy="no-referrer"`,
 * or streaming `local_db` files via `buildAuthHeaders()` + `credentials: 'include'` Blob URL).
 */
export function AuthorizedImage({ src, alt, fallback = null, ...rest }: AuthorizedImageProps) {
  const [resolvedUrl, setResolvedUrl] = useState<string | null>(null);
  const [isRemoteUrl, setIsRemoteUrl] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!src) {
      setResolvedUrl(null);
      setIsRemoteUrl(false);
      setFailed(false);
      return;
    }

    if (!src.startsWith('/api/files/')) {
      setResolvedUrl(src);
      setIsRemoteUrl(false);
      setFailed(false);
      return;
    }

    const controller = new AbortController();
    let cancelled = false;
    let objectUrl: string | null = null;

    const load = async () => {
      try {
        const headers = await buildAuthHeaders();
        const separator = src.includes('?') ? '&' : '?';
        const metaRes = await fetch(`${src}${separator}format=json`, {
          headers,
          credentials: 'include',
          signal: controller.signal,
        });
        if (!metaRes.ok) throw new Error('Image fetch failed');

        const contentType = metaRes.headers.get('content-type') || '';
        if (contentType.includes('application/json')) {
          const data = (await metaRes.json()) as { mode?: string; url?: string | null };
          if (data?.url) {
            if (!cancelled) {
              setResolvedUrl(data.url);
              setIsRemoteUrl(true);
              setFailed(false);
            }
            return;
          }

          const streamRes = await fetch(src, {
            headers: await buildAuthHeaders(),
            credentials: 'include',
            signal: controller.signal,
          });
          if (!streamRes.ok) throw new Error('Image stream failed');
          const blob = await streamRes.blob();
          objectUrl = URL.createObjectURL(blob);
        } else {
          const blob = await metaRes.blob();
          objectUrl = URL.createObjectURL(blob);
        }

        if (!cancelled) {
          setResolvedUrl(objectUrl);
          setIsRemoteUrl(false);
          setFailed(false);
        } else if (objectUrl) {
          URL.revokeObjectURL(objectUrl);
          objectUrl = null;
        }
      } catch {
        if (!cancelled && !controller.signal.aborted) {
          setResolvedUrl(null);
          setIsRemoteUrl(false);
          setFailed(true);
        }
      }
    };

    void load();

    return () => {
      cancelled = true;
      controller.abort();
      if (objectUrl) {
        URL.revokeObjectURL(objectUrl);
      }
    };
  }, [src]);

  if (!src || failed || !resolvedUrl) {
    return <>{fallback}</>;
  }

  return (
    <img
      src={resolvedUrl}
      alt={alt || ''}
      referrerPolicy={isRemoteUrl ? 'no-referrer' : rest.referrerPolicy}
      onError={() => setFailed(true)}
      {...rest}
    />
  );
}
