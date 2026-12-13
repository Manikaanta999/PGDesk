import { ApiError, apiFetch } from './api.ts';
import type {
  CreatePricingDraftPayload,
  ExecutePricingPublicationPayload,
  PricingApiErrorPayload,
  PricingPreviewRequest,
  PricingPreviewResponse,
  PricingPublicationChallengeResponse,
  PricingVersionDetails,
  PricingVersionHistoryQuery,
  PricingVersionHistoryResponse,
  RequestPricingPublicationChallengePayload,
  UpdatePricingDraftPayload,
} from './types/pricing.ts';

const PRICING_BASE_PATH = '/api/platform/pricing-versions';

function encodeVersionId(versionId: string): string {
  const trimmed = versionId.trim();
  if (trimmed.length === 0) {
    throw new ApiError('Pricing version ID is required.', 400, {
      error: 'Pricing version ID is required.',
      code: 'INVALID_PRICING_VERSION_ID',
    });
  }
  return encodeURIComponent(trimmed);
}

export function getPricingErrorPayload(error: unknown): PricingApiErrorPayload | null {
  if (error instanceof ApiError && error.data && typeof error.data === 'object') {
    return error.data as PricingApiErrorPayload;
  }
  return null;
}

export function getPricingErrorCode(error: unknown): string | null {
  const payload = getPricingErrorPayload(error);
  return typeof payload?.code === 'string' ? payload.code : null;
}

export async function listPricingVersions(
  query: PricingVersionHistoryQuery = {}
): Promise<PricingVersionHistoryResponse> {
  const params = new URLSearchParams();
  if (query.offer) params.set('offer', query.offer);
  if (query.status) params.set('status', query.status);
  if (query.page !== undefined) params.set('page', String(query.page));
  if (query.pageSize !== undefined) params.set('pageSize', String(query.pageSize));
  const qs = params.toString();
  const url = qs ? `${PRICING_BASE_PATH}?${qs}` : PRICING_BASE_PATH;
  return apiFetch<PricingVersionHistoryResponse>(url);
}

export async function getPricingVersion(versionId: string): Promise<PricingVersionDetails> {
  return apiFetch<PricingVersionDetails>(`${PRICING_BASE_PATH}/${encodeVersionId(versionId)}`);
}

export async function createPricingDraft(
  payload: CreatePricingDraftPayload
): Promise<PricingVersionDetails> {
  return apiFetch<PricingVersionDetails>(PRICING_BASE_PATH, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function updatePricingDraft(
  versionId: string,
  payload: UpdatePricingDraftPayload
): Promise<PricingVersionDetails> {
  return apiFetch<PricingVersionDetails>(`${PRICING_BASE_PATH}/${encodeVersionId(versionId)}`, {
    method: 'PATCH',
    body: JSON.stringify(payload),
  });
}

export async function previewPricingEstimate(
  payload: PricingPreviewRequest
): Promise<PricingPreviewResponse> {
  return apiFetch<PricingPreviewResponse>(`${PRICING_BASE_PATH}/preview`, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function requestPricingPublicationChallenge(
  versionId: string,
  payload: RequestPricingPublicationChallengePayload
): Promise<PricingPublicationChallengeResponse> {
  return apiFetch<PricingPublicationChallengeResponse>(
    `${PRICING_BASE_PATH}/${encodeVersionId(versionId)}/publication-challenge`,
    {
      method: 'POST',
      body: JSON.stringify(payload),
    }
  );
}

export async function publishPricingVersion(
  versionId: string,
  payload: ExecutePricingPublicationPayload
): Promise<PricingVersionDetails> {
  return apiFetch<PricingVersionDetails>(
    `${PRICING_BASE_PATH}/${encodeVersionId(versionId)}/publish`,
    {
      method: 'POST',
      body: JSON.stringify(payload),
    }
  );
}

export async function retirePricingVersion(
  versionId: string,
  payload: ExecutePricingPublicationPayload
): Promise<PricingVersionDetails> {
  return apiFetch<PricingVersionDetails>(
    `${PRICING_BASE_PATH}/${encodeVersionId(versionId)}/retire`,
    {
      method: 'POST',
      body: JSON.stringify(payload),
    }
  );
}
