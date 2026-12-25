import { useState } from 'react';
import { ExternalLink, LocateFixed, MapPin, Search } from 'lucide-react';
import { apiFetch } from '../../lib/api';
import { extractCoordinatesFromMapUrl } from '../../lib/geoRanking';

interface ExactLocationPinFieldProps {
  address: string;
  locality: string;
  city: string;
  pincode?: string;
  landmarks?: string;
  latitude: string;
  longitude: string;
  geocodeEndpoint: string;
  onChangeCoordinates: (lat: string, lng: string) => void;
  onNotify: (msg: string, type?: 'success' | 'error') => void;
  title?: string;
}

export function ExactLocationPinField({
  address,
  locality,
  city,
  pincode = '',
  landmarks = '',
  latitude,
  longitude,
  geocodeEndpoint,
  onChangeCoordinates,
  onNotify,
  title = 'Exact Hostel Block Pin (Directions & Near-Me Search)',
}: ExactLocationPinFieldProps) {
  const [mapInput, setMapInput] = useState('');
  const [resolving, setResolving] = useState(false);

  const parsedLat = latitude.trim() ? Number(latitude) : NaN;
  const parsedLng = longitude.trim() ? Number(longitude) : NaN;
  const hasValidPin =
    Number.isFinite(parsedLat) &&
    Number.isFinite(parsedLng) &&
    parsedLat >= -90 &&
    parsedLat <= 90 &&
    parsedLng >= -180 &&
    parsedLng <= 180;

  const applyCoords = (lat: number, lng: number) => {
    onChangeCoordinates(lat.toFixed(5), lng.toFixed(5));
  };

  const handleResolveText = async (rawValue: string, showErrorIfMissing = true) => {
    const trimmed = rawValue.trim();
    if (!trimmed) {
      if (showErrorIfMissing) {
        onNotify('Paste a Google Maps link, Plus Code (e.g. 6HP2+55M), or lat, lng first.', 'error');
      }
      return;
    }

    const fullAddressContext = [address.trim(), pincode.trim()].filter(Boolean).join(', ');
    const instant = extractCoordinatesFromMapUrl(trimmed, {
      address: fullAddressContext,
      locality,
      city,
    });
    if (instant) {
      applyCoords(instant.latitude, instant.longitude);
      onNotify('Extracted exact block pin!');
      return;
    }

    setResolving(true);
    try {
      const qs = new URLSearchParams();
      qs.set('q', trimmed);
      if (fullAddressContext) qs.set('address', fullAddressContext);
      if (locality.trim()) qs.set('locality', locality.trim());
      if (city.trim()) qs.set('city', city.trim());
      if (landmarks.trim()) qs.set('landmarks', landmarks.trim());

      const res = await apiFetch<{ latitude: number; longitude: number; displayName: string }>(
        `${geocodeEndpoint}?${qs.toString()}`
      );
      applyCoords(res.latitude, res.longitude);
      onNotify(`Exact pin resolved: ${res.displayName}`);
    } catch (err: any) {
      if (showErrorIfMissing) {
        onNotify(
          err?.message ||
            'Could not extract pin from that text. Open Google Maps, drop a pin on your hostel block, and paste the Share link or Plus Code.',
          'error'
        );
      }
    } finally {
      setResolving(false);
    }
  };

  const handleAutoDetectFromAddress = async () => {
    const fullAddressContext = [address.trim(), pincode.trim()].filter(Boolean).join(', ');
    if (!fullAddressContext && !locality.trim() && !city.trim()) {
      onNotify('Enter block/street address, area, or city first.', 'error');
      return;
    }

    const instantFromAddress = extractCoordinatesFromMapUrl(fullAddressContext, {
      address: fullAddressContext,
      locality,
      city,
    });
    if (instantFromAddress) {
      applyCoords(instantFromAddress.latitude, instantFromAddress.longitude);
      onNotify('Resolved exact block pin from Plus Code / address!');
      return;
    }

    setResolving(true);
    try {
      const qs = new URLSearchParams();
      if (fullAddressContext) qs.set('address', fullAddressContext);
      if (locality.trim()) qs.set('locality', locality.trim());
      if (city.trim()) qs.set('city', city.trim());
      if (landmarks.trim()) qs.set('landmarks', landmarks.trim());

      const res = await apiFetch<{ latitude: number; longitude: number; displayName: string }>(
        `${geocodeEndpoint}?${qs.toString()}`
      );
      applyCoords(res.latitude, res.longitude);
      onNotify(`Pinned location: ${res.displayName}`);
    } catch (err: any) {
      onNotify(err?.message || 'Could not auto-detect exact coordinates.', 'error');
    } finally {
      setResolving(false);
    }
  };

  const handleCaptureGps = () => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      onNotify('GPS is not supported in this browser.', 'error');
      return;
    }
    setResolving(true);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        applyCoords(pos.coords.latitude, pos.coords.longitude);
        setResolving(false);
        onNotify(
          pos.coords.accuracy > 1500
            ? 'Approximate browser location captured. If off by a block, paste your Google Maps Share link or Plus Code.'
            : 'Captured exact GPS coordinates for your hostel block!'
        );
      },
      () => {
        navigator.geolocation.getCurrentPosition(
          (pos) => {
            applyCoords(pos.coords.latitude, pos.coords.longitude);
            setResolving(false);
            onNotify('Captured GPS coordinates.');
          },
          (err) => {
            setResolving(false);
            onNotify(
              err?.message || 'Location permission denied. Paste a Google Maps link or Plus Code instead.',
              'error'
            );
          },
          { enableHighAccuracy: false, timeout: 6000, maximumAge: 60000 }
        );
      },
      { enableHighAccuracy: true, timeout: 12000, maximumAge: 0 }
    );
  };

  return (
    <div className="sm:col-span-2 space-y-2.5 rounded-xl border border-slate-200/80 bg-slate-50/70 p-3.5 dark:border-slate-800 dark:bg-slate-950/60">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="flex items-center gap-1.5 text-xs font-semibold text-slate-800 dark:text-slate-100">
          <MapPin className="h-3.5 w-3.5 text-[#10B981]" />
          {title}
        </span>
        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            disabled={resolving}
            onClick={() => void handleAutoDetectFromAddress()}
            className="text-xs font-semibold text-cyan-700 hover:underline disabled:opacity-50 dark:text-cyan-400"
          >
            {resolving ? 'Finding...' : 'Auto-Find from Address'}
          </button>
          <button
            type="button"
            disabled={resolving}
            onClick={handleCaptureGps}
            className="inline-flex items-center gap-1 text-xs font-semibold text-[#065F46] hover:underline disabled:opacity-50 dark:text-emerald-400"
          >
            <LocateFixed className="h-3 w-3" />
            <span>Capture Current GPS</span>
          </button>
        </div>
      </div>

      <p className="text-[11px] leading-relaxed text-slate-500 dark:text-slate-400">
        Paste a Google Maps share link (<code>maps.app.goo.gl/...</code> or <code>@lat,lng</code>), a{' '}
        <strong>Plus Code</strong> (like <code>6HP2+55M, Vignan University Main Rd, Vadlamudi, 522213</code>),
        or exact <code>lat, lng</code> so <strong>Directions</strong> opens the exact hostel block — not just the nearby college.
      </p>

      <div className="flex gap-2">
        <input
          type="text"
          value={mapInput}
          onChange={(e) => {
            const val = e.target.value;
            setMapInput(val);
            const fullContext = [address.trim(), pincode.trim()].filter(Boolean).join(', ');
            const instant = extractCoordinatesFromMapUrl(val, {
              address: fullContext,
              locality,
              city,
            });
            if (instant) {
              applyCoords(instant.latitude, instant.longitude);
              onNotify('Extracted exact block pin from link / Plus Code!');
            }
          }}
          placeholder="Paste Google Maps link, Plus Code (6HP2+55M, Vadlamudi), or lat, lng"
          className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-950"
        />
        <button
          type="button"
          disabled={resolving || !mapInput.trim()}
          onClick={() => void handleResolveText(mapInput, true)}
          className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-emerald-600/40 bg-emerald-50 px-3 py-1.5 text-xs font-semibold text-[#065F46] hover:bg-emerald-100 disabled:opacity-50 dark:border-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-300"
        >
          <Search className="h-3 w-3" />
          <span>Resolve Pin</span>
        </button>
      </div>

      <div className="grid grid-cols-2 gap-2">
        <div>
          <label className="mb-1 block text-[11px] font-medium text-slate-600 dark:text-slate-400">
            Latitude
          </label>
          <input
            value={latitude}
            onChange={(e) => onChangeCoordinates(e.target.value, longitude)}
            placeholder="e.g., 16.23546"
            className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-xs dark:border-slate-700 dark:bg-slate-950"
          />
        </div>
        <div>
          <label className="mb-1 block text-[11px] font-medium text-slate-600 dark:text-slate-400">
            Longitude
          </label>
          <input
            value={longitude}
            onChange={(e) => onChangeCoordinates(latitude, e.target.value)}
            placeholder="e.g., 80.55042"
            className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-xs dark:border-slate-700 dark:bg-slate-950"
          />
        </div>
      </div>

      {hasValidPin && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-emerald-500/25 bg-emerald-50/70 px-2.5 py-1.5 text-[11px] dark:bg-emerald-950/25">
          <span className="font-mono text-emerald-900 dark:text-emerald-300">
            Pin locked: {parsedLat.toFixed(5)}, {parsedLng.toFixed(5)}
          </span>
          <a
            href={`https://www.google.com/maps/search/?api=1&query=${parsedLat},${parsedLng}`}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 font-semibold text-[#065F46] hover:underline dark:text-emerald-300"
          >
            <span>Verify Pin on Maps</span>
            <ExternalLink className="h-3 w-3" />
          </a>
        </div>
      )}
    </div>
  );
}
