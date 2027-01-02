export type JoinBannerVariant = 'WHATSAPP_SQUARE' | 'POSTER_A4';

export interface RenderJoinBannerInput {
  propertyName: string;
  slug: string;
  joinUrl: string;
  joinCode: string | null;
  qrDataUrl: string;
  variant: JoinBannerVariant;
}

export function buildJoinWhatsappInviteText(input: {
  propertyName: string;
  joinUrl: string;
  joinCode: string | null;
}): string {
  return [
    `🏠 *${input.propertyName} — Resident Digital Admission*`,
    '',
    `Hi everyone! Please fill your hostel admission form and activate your PGMantra Student Portal:`,
    `👉 Open link: ${input.joinUrl}`,
    input.joinCode ? `🔑 4-Digit Join Code: *${input.joinCode}*` : '',
    '',
    `1. Enter the Join Code`,
    `2. Fill your Name, Mobile, College/Workplace & Room #`,
    `3. Set your login password (for rent receipts & UPI uploads)`,
  ]
    .filter((line, idx, arr) => !(line === '' && (arr[idx - 1] === '' || idx === 0)))
    .join('\n');
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = src;
  });
}

async function loadImageOptional(src: string): Promise<HTMLImageElement | null> {
  try {
    return await loadImage(src);
  } catch {
    return null;
  }
}

function roundRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number
) {
  const r = Math.min(radius, width / 2, height / 2);
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + width, y, x + width, y + height, r);
  ctx.arcTo(x + width, y + height, x, y + height, r);
  ctx.arcTo(x, y + height, x, y, r);
  ctx.arcTo(x, y, x + width, y, r);
  ctx.closePath();
}

function truncateToFit(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string {
  if (ctx.measureText(text).width <= maxWidth) return text;
  let clipped = text;
  while (clipped.length > 4 && ctx.measureText(`${clipped}…`).width > maxWidth) {
    clipped = clipped.slice(0, -1);
  }
  return `${clipped}…`;
}

export async function renderShareableJoinBanner(input: RenderJoinBannerInput): Promise<string> {
  if (typeof document === 'undefined') {
    throw new Error('Banner rendering requires a browser canvas.');
  }

  const qrImg = await loadImage(input.qrDataUrl);

  if (input.variant === 'POSTER_A4') {
    const frameImg = await loadImageOptional('/images/marketing/poster-qr-frame.jpg');
    const canvas = document.createElement('canvas');
    canvas.width = frameImg?.naturalWidth || 900;
    canvas.height = frameImg?.naturalHeight || 1200;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas 2D context unavailable');

    if (frameImg) {
      ctx.drawImage(frameImg, 0, 0, canvas.width, canvas.height);
    } else {
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.fillStyle = '#065F46';
      ctx.fillRect(0, 0, canvas.width, canvas.height * 0.2);
      ctx.fillStyle = '#FFFFFF';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.font = `800 ${Math.round(canvas.width * 0.07)}px Manrope, Inter, sans-serif`;
      ctx.fillText('PGMantra', canvas.width / 2, canvas.height * 0.09);
    }

    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#065F46';
    ctx.font = `800 ${Math.round(canvas.width * 0.036)}px Manrope, Inter, sans-serif`;
    const propTitle = truncateToFit(ctx, input.propertyName, canvas.width * 0.82);
    ctx.fillText(propTitle, canvas.width / 2, canvas.height * 0.252);

    const qrSide = Math.round(Math.min(canvas.width * 0.44, canvas.height * 0.33));
    const qrX = Math.round((canvas.width - qrSide) / 2);
    const qrY = Math.round(canvas.height * 0.475 - qrSide / 2);
    ctx.drawImage(qrImg, qrX, qrY, qrSide, qrSide);

    if (input.joinCode) {
      ctx.fillStyle = '#052E16';
      ctx.font = `800 ${Math.round(canvas.width * 0.044)}px "JetBrains Mono", monospace`;
      ctx.fillText(
        input.joinCode.split('').join(' '),
        canvas.width / 2,
        canvas.height * 0.758
      );
    }

    ctx.fillStyle = '#047857';
    ctx.font = `600 ${Math.round(canvas.width * 0.022)}px "JetBrains Mono", monospace`;
    const cleanLink = truncateToFit(
      ctx,
      input.joinUrl.replace(/^https?:\/\//i, ''),
      canvas.width * 0.86
    );
    ctx.fillText(cleanLink, canvas.width / 2, canvas.height * 0.808);

    return canvas.toDataURL('image/png');
  }

  // WHATSAPP_SQUARE (1080x1080 PNG)
  const logoImg = await loadImageOptional('/images/brand/emblem-dark.webp');
  const size = 1080;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas 2D context unavailable');

  // Deep obsidian background + emerald radial glows
  ctx.fillStyle = '#030712';
  ctx.fillRect(0, 0, size, size);

  const glowTop = ctx.createRadialGradient(880, 140, 20, 880, 140, 560);
  glowTop.addColorStop(0, 'rgba(16, 185, 129, 0.28)');
  glowTop.addColorStop(1, 'rgba(16, 185, 129, 0)');
  ctx.fillStyle = glowTop;
  ctx.fillRect(0, 0, size, size);

  const glowBottom = ctx.createRadialGradient(180, 920, 20, 180, 920, 540);
  glowBottom.addColorStop(0, 'rgba(6, 95, 70, 0.34)');
  glowBottom.addColorStop(1, 'rgba(6, 95, 70, 0)');
  ctx.fillStyle = glowBottom;
  ctx.fillRect(0, 0, size, size);

  // Subtle grid lines
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.03)';
  ctx.lineWidth = 1;
  for (let p = 72; p < size; p += 72) {
    ctx.beginPath();
    ctx.moveTo(p, 0);
    ctx.lineTo(p, size);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(0, p);
    ctx.lineTo(size, p);
    ctx.stroke();
  }

  // Main rounded glass card
  roundRectPath(ctx, 40, 40, size - 80, size - 80, 36);
  ctx.fillStyle = 'rgba(9, 17, 32, 0.9)';
  ctx.fill();
  ctx.strokeStyle = 'rgba(16, 185, 129, 0.38)';
  ctx.lineWidth = 2;
  ctx.stroke();

  // Top Header Row: Brand emblem + PGMantra left, Badge right
  let brandTextX = 86;
  if (logoImg) {
    ctx.drawImage(logoImg, 84, 78, 56, 56);
    brandTextX = 154;
  }
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  ctx.fillStyle = '#FFFFFF';
  ctx.font = '800 30px Manrope, Inter, sans-serif';
  ctx.fillText('PGMantra', brandTextX, 80);
  ctx.fillStyle = '#6EE7B7';
  ctx.font = '600 17px Inter, sans-serif';
  ctx.fillText('Smart Hostel Management', brandTextX, 117);

  // Right Pill
  roundRectPath(ctx, size - 328, 86, 244, 42, 21);
  ctx.fillStyle = 'rgba(16, 185, 129, 0.16)';
  ctx.fill();
  ctx.strokeStyle = 'rgba(16, 185, 129, 0.5)';
  ctx.lineWidth = 1.5;
  ctx.stroke();
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#A7F3D0';
  ctx.font = '700 17px Inter, sans-serif';
  ctx.fillText('TENANT ADMISSION QR', size - 206, 107);

  // Hostel Name + Headline
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#FFFFFF';
  ctx.font = '800 44px Manrope, Inter, sans-serif';
  ctx.fillText(truncateToFit(ctx, input.propertyName, size - 160), size / 2, 204);

  ctx.fillStyle = '#CBD5E1';
  ctx.font = '500 24px Inter, sans-serif';
  ctx.fillText('Scan QR or open link to submit room details & join portal', size / 2, 250);

  // Center White QR Card
  const cardW = 470;
  const cardH = 490;
  const cardX = (size - cardW) / 2;
  const cardY = 288;
  roundRectPath(ctx, cardX, cardY, cardW, cardH, 32);
  ctx.fillStyle = '#FFFFFF';
  ctx.fill();
  ctx.strokeStyle = '#10B981';
  ctx.lineWidth = 4;
  ctx.stroke();

  const qrDrawSize = 372;
  ctx.drawImage(qrImg, (size - qrDrawSize) / 2, cardY + 24, qrDrawSize, qrDrawSize);

  // Join Code Pill inside bottom of QR card
  const codePillW = 360;
  const codePillH = 56;
  roundRectPath(ctx, (size - codePillW) / 2, cardY + cardH - 76, codePillW, codePillH, 16);
  ctx.fillStyle = '#065F46';
  ctx.fill();

  ctx.fillStyle = '#FFFFFF';
  ctx.font = '800 27px "JetBrains Mono", monospace';
  const codeText = input.joinCode ? `JOIN CODE: ${input.joinCode}` : 'OPEN LINK BELOW';
  ctx.fillText(codeText, size / 2, cardY + cardH - 48);

  // Invite Link Strip
  const linkBoxW = 880;
  const linkBoxH = 62;
  roundRectPath(ctx, (size - linkBoxW) / 2, 810, linkBoxW, linkBoxH, 18);
  ctx.fillStyle = '#050A14';
  ctx.fill();
  ctx.strokeStyle = 'rgba(16, 185, 129, 0.42)';
  ctx.lineWidth = 1.5;
  ctx.stroke();

  ctx.fillStyle = '#6EE7B7';
  ctx.font = '600 22px "JetBrains Mono", monospace';
  const cleanUrl = truncateToFit(ctx, input.joinUrl.replace(/^https?:\/\//i, ''), linkBoxW - 48);
  ctx.fillText(cleanUrl, size / 2, 841);

  // Bottom 3 quick steps strip
  const steps = ['1. Scan QR / Open Link', '2. Fill Name & Room', '3. Instant Portal Access'];
  const colW = 290;
  const startX = size / 2 - colW;
  steps.forEach((stepLabel, idx) => {
    const cx = startX + idx * colW;
    roundRectPath(ctx, cx - 134, 906, 268, 46, 14);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.05)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.18)';
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.fillStyle = '#E2E8F0';
    ctx.font = '600 17px Inter, sans-serif';
    ctx.fillText(stepLabel, cx, 929);
  });

  return canvas.toDataURL('image/png');
}

export async function dataUrlToPngFile(dataUrl: string, filename: string): Promise<File> {
  const res = await fetch(dataUrl);
  const blob = await res.blob();
  return new File([blob], filename, { type: 'image/png' });
}
