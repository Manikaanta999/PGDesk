import React, { useMemo } from 'react';
import QRCode from 'qrcode';

interface UpiQrCodeProps {
  value: string;
  size?: number;
  label?: string;
  className?: string;
}

/**
 * Renders a synchronous, zero-network SVG QR code using pure React elements
 * with a solid white quiet zone so dark-mode screens scan reliably on cameras.
 */
export function UpiQrCode({ value, size = 192, label = 'UPI Payment QR Code', className = '' }: UpiQrCodeProps) {
  const qr = useMemo(() => {
    try {
      const model = QRCode.create(value, { errorCorrectionLevel: 'M' });
      const count = model.modules.size;
      const data = model.modules.data;
      const pathParts: string[] = [];
      for (let row = 0; row < count; row += 1) {
        for (let col = 0; col < count; col += 1) {
          if (data[row * count + col]) {
            pathParts.push(`M${col},${row}h1v1h-1z`);
          }
        }
      }
      return {
        viewBox: `-3 -3 ${count + 6} ${count + 6}`,
        path: pathParts.join(''),
      };
    } catch {
      return null;
    }
  }, [value]);

  if (!qr) return null;

  return (
    <div
      className={`inline-flex items-center justify-center rounded-2xl border border-slate-200 bg-white p-2.5 shadow-sm ${className}`}
      role="img"
      aria-label={label}
    >
      <svg
        width={size}
        height={size}
        viewBox={qr.viewBox}
        shapeRendering="crispEdges"
        aria-hidden="true"
        className="block h-auto max-w-full"
      >
        <rect x="-3" y="-3" width="100%" height="100%" fill="#FFFFFF" />
        <path d={qr.path} fill="#0F172A" />
      </svg>
    </div>
  );
}
