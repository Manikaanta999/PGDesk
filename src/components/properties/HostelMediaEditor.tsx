import { useState } from 'react';
import { Film, ImagePlus, Link2, Loader2, Star, Upload, X } from 'lucide-react';
import { uploadFileWithProgress, type FileUploadEndpoints } from '../../lib/fileUpload';
import { FILE_CATEGORY_POLICIES } from '../../lib/fileValidation';
import {
  resolveExternalVideoEmbed,
  toPublicPropertyMediaUrl,
} from '../../lib/propertyMedia';

interface HostelMediaEditorProps {
  photos: string[];
  videos: string[];
  onPhotosChange: (nextPhotos: string[]) => void;
  onVideosChange: (nextVideos: string[]) => void;
  onNotify: (msg: string, type?: 'success' | 'error') => void;
  isPublicListing?: boolean;
  uploadEndpoints?: FileUploadEndpoints;
  previewUrlResolver?: (url: string) => string;
}

const MAX_HOSTEL_PHOTOS = 6;
const MAX_HOSTEL_VIDEOS = 2;

export function HostelMediaEditor({
  photos,
  videos,
  onPhotosChange,
  onVideosChange,
  onNotify,
  isPublicListing = false,
  uploadEndpoints,
  previewUrlResolver,
}: HostelMediaEditorProps) {
  const [uploadingPhoto, setUploadingPhoto] = useState(false);
  const [photoProgress, setPhotoProgress] = useState(0);
  const [uploadingVideo, setUploadingVideo] = useState(false);
  const [videoProgress, setVideoProgress] = useState(0);
  const [externalVideoDraft, setExternalVideoDraft] = useState('');
  const [previewUrlMap, setPreviewUrlMap] = useState<Record<string, string>>({});

  const resolvePreviewSrc = (url: string) => {
    if (previewUrlMap[url]) return previewUrlMap[url];
    if (previewUrlResolver) return previewUrlResolver(url);
    return isPublicListing ? toPublicPropertyMediaUrl(url) : url;
  };

  const handlePhotoFiles = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0 || uploadingPhoto) return;
    const remainingSlots = MAX_HOSTEL_PHOTOS - photos.length;
    if (remainingSlots <= 0) {
      onNotify(`You can add up to ${MAX_HOSTEL_PHOTOS} hostel photos.`, 'error');
      return;
    }

    const selected = Array.from(fileList).slice(0, remainingSlots);
    setUploadingPhoto(true);
    const addedUrls: string[] = [];
    const addedPreviews: Record<string, string> = {};

    try {
      for (const file of selected) {
        setPhotoProgress(0);
        const uploaded = await uploadFileWithProgress({
          file,
          category: 'PROPERTY_IMAGE',
          onProgress: (pct) => setPhotoProgress(pct),
          endpoints: uploadEndpoints,
        });
        addedUrls.push(uploaded.url);
        if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
          addedPreviews[uploaded.url] = URL.createObjectURL(file);
        }
      }

      if (Object.keys(addedPreviews).length > 0) {
        setPreviewUrlMap((prev) => ({ ...prev, ...addedPreviews }));
      }
      const next = [...photos, ...addedUrls].slice(0, MAX_HOSTEL_PHOTOS);
      onPhotosChange(next);
      onNotify(`Uploaded ${addedUrls.length} hostel ${addedUrls.length === 1 ? 'photo' : 'photos'}.`);
    } catch (err: any) {
      onNotify(err?.message || 'Could not upload hostel photo.', 'error');
    } finally {
      setUploadingPhoto(false);
      setPhotoProgress(0);
    }
  };

  const handleVideoFile = async (fileList: FileList | null) => {
    const file = fileList?.[0];
    if (!file || uploadingVideo) return;
    if (videos.length >= MAX_HOSTEL_VIDEOS) {
      onNotify(`You can attach up to ${MAX_HOSTEL_VIDEOS} walkthrough videos.`, 'error');
      return;
    }

    setUploadingVideo(true);
    setVideoProgress(0);
    try {
      const uploaded = await uploadFileWithProgress({
        file,
        category: 'PROPERTY_VIDEO',
        onProgress: (pct) => setVideoProgress(pct),
        endpoints: uploadEndpoints,
      });
      if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
        const localUrl = URL.createObjectURL(file);
        setPreviewUrlMap((prev) => ({ ...prev, [uploaded.url]: localUrl }));
      }
      onVideosChange([...videos, uploaded.url]);
      onNotify('Uploaded hostel walkthrough video.');
    } catch (err: any) {
      onNotify(err?.message || 'Could not upload hostel video.', 'error');
    } finally {
      setUploadingVideo(false);
      setVideoProgress(0);
    }
  };

  const handleAddExternalVideo = () => {
    const trimmed = externalVideoDraft.trim();
    if (!trimmed) return;
    if (videos.length >= MAX_HOSTEL_VIDEOS) {
      onNotify(`You can attach up to ${MAX_HOSTEL_VIDEOS} walkthrough videos.`, 'error');
      return;
    }
    const resolved = resolveExternalVideoEmbed(trimmed);
    if (!resolved) {
      onNotify(
        'Enter a valid YouTube, YouTube Shorts, Instagram Reel, Vimeo, Google Drive, or direct MP4 link.',
        'error'
      );
      return;
    }
    if (videos.includes(trimmed)) {
      onNotify('This video is already attached.', 'error');
      return;
    }
    onVideosChange([...videos, trimmed]);
    setExternalVideoDraft('');
    onNotify(`Attached ${resolved.providerLabel} — will play inline on your public page.`);
  };

  return (
    <div className="sm:col-span-2 space-y-3 rounded-xl border border-slate-200/80 bg-slate-50/70 p-3.5 dark:border-slate-800 dark:bg-slate-950/60">
      {/* Hostel Photos */}
      <div>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <span className="text-xs font-semibold text-slate-800 dark:text-slate-100">
              Hostel Photos ({photos.length}/{MAX_HOSTEL_PHOTOS})
            </span>
            <p className="text-[11px] text-slate-500 dark:text-slate-400">
              {FILE_CATEGORY_POLICIES.PROPERTY_IMAGE.helperLabel}. Auto-compressed to KB to save storage. First image becomes the cover photo.
            </p>
          </div>
          <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-emerald-600/40 bg-emerald-50 px-3 py-1.5 text-xs font-semibold text-[#065F46] hover:bg-emerald-100 dark:border-emerald-700/60 dark:bg-emerald-950/60 dark:text-emerald-300">
            {uploadingPhoto ? (
              <>
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                <span>Uploading {photoProgress}%</span>
              </>
            ) : (
              <>
                <ImagePlus className="h-3.5 w-3.5" />
                <span>Add Photos</span>
              </>
            )}
            <input
              type="file"
              multiple
              disabled={uploadingPhoto || photos.length >= MAX_HOSTEL_PHOTOS}
              accept={FILE_CATEGORY_POLICIES.PROPERTY_IMAGE.accept}
              onChange={(e) => {
                void handlePhotoFiles(e.target.files);
                e.target.value = '';
              }}
              className="sr-only"
            />
          </label>
        </div>

        {photos.length > 0 && (
          <div className="mt-2.5 grid grid-cols-3 gap-2 sm:grid-cols-6">
            {photos.map((photoUrl, idx) => (
              <div
                key={`${photoUrl}-${idx}`}
                className="group relative aspect-square overflow-hidden rounded-lg border border-slate-200 bg-slate-900 dark:border-slate-700"
              >
                <img
                  src={resolvePreviewSrc(photoUrl)}
                  alt={`Hostel photo ${idx + 1}`}
                  className="h-full w-full object-cover"
                />
                {idx === 0 && (
                  <span className="absolute left-1 top-1 inline-flex items-center gap-0.5 rounded bg-emerald-600 px-1.5 py-0.5 text-[9px] font-bold text-white">
                    <Star className="h-2.5 w-2.5 fill-current" /> Cover
                  </span>
                )}
                <div className="absolute inset-x-1 bottom-1 flex justify-between gap-1">
                  {idx > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        const reordered = [photoUrl, ...photos.filter((_, i) => i !== idx)];
                        onPhotosChange(reordered);
                      }}
                      className="rounded bg-slate-900/80 px-1.5 py-0.5 text-[9px] font-semibold text-white hover:bg-emerald-700"
                    >
                      Set Cover
                    </button>
                  )}
                  <button
                    type="button"
                    aria-label={`Remove photo ${idx + 1}`}
                    onClick={() => onPhotosChange(photos.filter((_, i) => i !== idx))}
                    className="ml-auto inline-flex h-5 w-5 items-center justify-center rounded-full bg-rose-600/90 text-white hover:bg-rose-600"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Walkthrough Video (File Upload + External Link Rendered Inline) */}
      <div className="border-t border-slate-200/80 pt-3 dark:border-slate-800">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <span className="flex items-center gap-1.5 text-xs font-semibold text-slate-800 dark:text-slate-100">
              <Film className="h-3.5 w-3.5 text-[#10B981]" />
              Walkthrough Video ({videos.length}/{MAX_HOSTEL_VIDEOS})
            </span>
            <p className="text-[11px] text-slate-500 dark:text-slate-400">
              Upload {FILE_CATEGORY_POLICIES.PROPERTY_VIDEO.helperLabel} or paste a YouTube / Shorts / Reel / Drive / MP4 link (plays inline).
            </p>
          </div>
          <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-cyan-600/40 bg-cyan-50 px-3 py-1.5 text-xs font-semibold text-cyan-800 hover:bg-cyan-100 dark:border-cyan-700/60 dark:bg-cyan-950/50 dark:text-cyan-300">
            {uploadingVideo ? (
              <>
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                <span>Uploading {videoProgress}%</span>
              </>
            ) : (
              <>
                <Upload className="h-3.5 w-3.5" />
                <span>Upload Video</span>
              </>
            )}
            <input
              type="file"
              disabled={uploadingVideo || videos.length >= MAX_HOSTEL_VIDEOS}
              accept={FILE_CATEGORY_POLICIES.PROPERTY_VIDEO.accept}
              onChange={(e) => {
                void handleVideoFile(e.target.files);
                e.target.value = '';
              }}
              className="sr-only"
            />
          </label>
        </div>

        <div className="mt-2 flex gap-2">
          <div className="relative flex-1">
            <Link2 className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
            <input
              type="url"
              value={externalVideoDraft}
              onChange={(e) => setExternalVideoDraft(e.target.value)}
              placeholder="Paste YouTube, Shorts, Instagram Reel, Google Drive, or .mp4 URL"
              className="w-full rounded-lg border border-slate-200 bg-white py-1.5 pl-8 pr-2.5 text-xs dark:border-slate-700 dark:bg-slate-950"
            />
          </div>
          <button
            type="button"
            onClick={handleAddExternalVideo}
            disabled={!externalVideoDraft.trim() || videos.length >= MAX_HOSTEL_VIDEOS}
            className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:border-emerald-500 hover:text-[#065F46] disabled:opacity-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
          >
            Add Video
          </button>
        </div>

        {videos.length > 0 && (
          <div className="mt-2.5 grid gap-2 sm:grid-cols-2">
            {videos.map((vidUrl, idx) => {
              const resolved = resolveExternalVideoEmbed(resolvePreviewSrc(vidUrl));
              return (
                <div
                  key={`${vidUrl}-${idx}`}
                  className="overflow-hidden rounded-lg border border-slate-200 bg-slate-950 dark:border-slate-700"
                >
                  <div className="aspect-video w-full bg-black">
                    {resolved?.kind === 'native_video' ? (
                      <video
                        src={resolved.embedUrl}
                        controls
                        playsInline
                        preload="metadata"
                        className="h-full w-full object-contain"
                      />
                    ) : resolved?.kind === 'iframe' ? (
                      <iframe
                        src={resolved.embedUrl}
                        title={`Attached hostel video ${idx + 1}`}
                        loading="lazy"
                        allowFullScreen
                        className="h-full w-full border-0"
                      />
                    ) : (
                      <div className="flex h-full items-center justify-center px-2 text-center text-[11px] text-slate-400">
                        {vidUrl}
                      </div>
                    )}
                  </div>
                  <div className="flex items-center justify-between px-2.5 py-1.5 text-[11px] text-slate-300">
                    <span className="truncate font-semibold">{resolved?.providerLabel || 'Video'}</span>
                    <button
                      type="button"
                      onClick={() => onVideosChange(videos.filter((_, i) => i !== idx))}
                      className="inline-flex items-center gap-0.5 text-rose-400 hover:text-rose-300"
                    >
                      <X className="h-3 w-3" /> Remove
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
