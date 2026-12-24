export interface ResolvedVideoPlayer {
  kind: 'native_video' | 'iframe';
  embedUrl: string;
  originalUrl: string;
  providerLabel: string;
  isVertical?: boolean;
}

export interface UploadedMediaMeta {
  category?: string | null;
  mimeType?: string | null;
}

export function extractUploadedFileIdFromPath(url: string | null | undefined): number | null {
  if (!url) return null;
  const match = /^\/api\/files\/([1-9]\d*)$/.exec(url.trim());
  if (!match) return null;
  const id = Number(match[1]);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

export function toPublicPropertyMediaUrl(rawUrl: string): string {
  const id = extractUploadedFileIdFromPath(rawUrl);
  if (id !== null) {
    return `/api/public/media/${id}`;
  }
  return rawUrl;
}

export function resolveExternalVideoEmbed(rawInput: string): ResolvedVideoPlayer | null {
  const trimmed = rawInput.trim();
  if (!trimmed) return null;

  // Uploaded file served from backend
  if (/^\/api\/(?:files|public\/media)\/[1-9]\d*$/i.test(trimmed)) {
    return {
      kind: 'native_video',
      embedUrl: trimmed,
      originalUrl: trimmed,
      providerLabel: 'Hostel Tour Video',
    };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return null;
  }

  const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
  const path = parsed.pathname;

  // YouTube (standard watch, youtu.be, Shorts, live, embed)
  if (host === 'youtu.be') {
    const videoId = path.replace(/^\/+/, '').split('/')[0];
    if (videoId && /^[A-Za-z0-9_-]{6,20}$/.test(videoId)) {
      return {
        kind: 'iframe',
        embedUrl: `https://www.youtube-nocookie.com/embed/${videoId}?rel=0`,
        originalUrl: trimmed,
        providerLabel: 'YouTube Tour',
      };
    }
  }
  if (host === 'youtube.com' || host === 'm.youtube.com' || host === 'youtube-nocookie.com') {
    let videoId = parsed.searchParams.get('v') || '';
    let isVertical = false;
    if (!videoId) {
      const shortsMatch = /^\/shorts\/([A-Za-z0-9_-]{6,20})/i.exec(path);
      if (shortsMatch) {
        videoId = shortsMatch[1];
        isVertical = true;
      }
    }
    if (!videoId) {
      const embedMatch = /^\/(?:embed|live)\/([A-Za-z0-9_-]{6,20})/i.exec(path);
      if (embedMatch) videoId = embedMatch[1];
    }
    if (videoId && /^[A-Za-z0-9_-]{6,20}$/.test(videoId)) {
      return {
        kind: 'iframe',
        embedUrl: `https://www.youtube-nocookie.com/embed/${videoId}?rel=0`,
        originalUrl: trimmed,
        providerLabel: isVertical ? 'YouTube Shorts' : 'YouTube Tour',
        isVertical,
      };
    }
  }

  // Instagram Reels / Posts / IGTV
  if (host === 'instagram.com') {
    const igMatch = /^\/(reel|reels|p|tv)\/([A-Za-z0-9_-]{5,30})/i.exec(path);
    if (igMatch) {
      const kindSeg = igMatch[1].toLowerCase() === 'reels' ? 'reel' : igMatch[1].toLowerCase();
      return {
        kind: 'iframe',
        embedUrl: `https://www.instagram.com/${kindSeg}/${igMatch[2]}/embed/`,
        originalUrl: trimmed,
        providerLabel: 'Instagram Reel',
        isVertical: kindSeg === 'reel',
      };
    }
  }

  // Vimeo
  if (host === 'vimeo.com' || host === 'player.vimeo.com') {
    const vimeoMatch = /\/(?:video\/)?(\d{5,15})/.exec(path);
    if (vimeoMatch) {
      return {
        kind: 'iframe',
        embedUrl: `https://player.vimeo.com/video/${vimeoMatch[1]}`,
        originalUrl: trimmed,
        providerLabel: 'Vimeo Tour',
      };
    }
  }

  // Google Drive shared video file -> playable /preview iframe
  if (host === 'drive.google.com') {
    const drivePathMatch = /^\/file\/d\/([A-Za-z0-9_-]{10,80})/i.exec(path);
    const driveId = drivePathMatch?.[1] || parsed.searchParams.get('id') || '';
    if (driveId && /^[A-Za-z0-9_-]{10,80}$/.test(driveId)) {
      return {
        kind: 'iframe',
        embedUrl: `https://drive.google.com/file/d/${driveId}/preview`,
        originalUrl: trimmed,
        providerLabel: 'Video Tour',
      };
    }
  }

  // Direct remote video file (.mp4, .webm, .mov, .m4v, or explicit video CDN path)
  if (/\.(?:mp4|webm|mov|m4v)(?:$|\?)/i.test(trimmed)) {
    return {
      kind: 'native_video',
      embedUrl: trimmed,
      originalUrl: trimmed,
      providerLabel: 'Direct Video',
    };
  }

  return null;
}

export function isExternalVideoUrl(rawUrl: string): boolean {
  if (extractUploadedFileIdFromPath(rawUrl) !== null) return false;
  return resolveExternalVideoEmbed(rawUrl) !== null;
}

export function splitPropertyMedia(
  rawEntries: readonly string[],
  uploadedMetaById?: ReadonlyMap<number, UploadedMediaMeta>,
  forPublicDisplay = false
): { photos: string[]; videos: string[] } {
  const photos: string[] = [];
  const videos: string[] = [];

  for (const raw of rawEntries) {
    const url = typeof raw === 'string' ? raw.trim() : '';
    if (!url) continue;

    const fileId = extractUploadedFileIdFromPath(url);
    if (fileId !== null) {
      const meta = uploadedMetaById?.get(fileId);
      const isUploadedVideo =
        meta?.category === 'PROPERTY_VIDEO' ||
        Boolean(meta?.mimeType && meta.mimeType.toLowerCase().startsWith('video/'));
      const outUrl = forPublicDisplay ? toPublicPropertyMediaUrl(url) : url;
      if (isUploadedVideo) {
        if (!videos.includes(outUrl)) videos.push(outUrl);
      } else {
        if (!photos.includes(outUrl)) photos.push(outUrl);
      }
      continue;
    }

    if (isExternalVideoUrl(url)) {
      if (!videos.includes(url)) videos.push(url);
    } else {
      if (!photos.includes(url)) photos.push(url);
    }
  }

  return { photos, videos };
}

export function mergePhotosAndVideos(
  photos: readonly string[],
  videos: readonly string[]
): string[] {
  const cleanPhotos = photos.map((s) => s.trim()).filter(Boolean);
  const cleanVideos = videos.map((s) => s.trim()).filter(Boolean);
  return Array.from(new Set([...cleanPhotos, ...cleanVideos]));
}

export interface PublicListingReadiness {
  isPublic: boolean;
  realPhotoCount: number;
  videoCount: number;
  hasRealPhotos: boolean;
  hasVideo: boolean;
  hasExactPin: boolean;
  readyScore: number;
}

export function computePublicListingReadiness(input: {
  isPublic?: boolean;
  photos?: readonly string[] | null;
  videos?: readonly string[] | null;
  latitude?: number | null;
  longitude?: number | null;
}): PublicListingReadiness {
  const realPhotos = (Array.isArray(input.photos) ? input.photos : []).filter(
    (u) => Boolean(u) && !u.includes('hero_pg_coliving')
  );
  const realVideos = Array.isArray(input.videos) ? input.videos.filter(Boolean) : [];
  const hasRealPhotos = realPhotos.length > 0;
  const hasVideo = realVideos.length > 0;
  const hasExactPin =
    typeof input.latitude === 'number' &&
    Number.isFinite(input.latitude) &&
    typeof input.longitude === 'number' &&
    Number.isFinite(input.longitude);
  const isPublic = Boolean(input.isPublic);
  const readyScore =
    (isPublic ? 1 : 0) + (hasRealPhotos ? 1 : 0) + (hasVideo ? 1 : 0) + (hasExactPin ? 1 : 0);

  return {
    isPublic,
    realPhotoCount: realPhotos.length,
    videoCount: realVideos.length,
    hasRealPhotos,
    hasVideo,
    hasExactPin,
    readyScore,
  };
}
