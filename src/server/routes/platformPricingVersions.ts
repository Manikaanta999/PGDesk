import type { RequestHandler, Response } from 'express';
import { z } from 'zod';
import type { AuthRequest } from '../../middleware/auth.ts';
import {
  executePricingPublicationSchema,
  PricingPublicationError,
  publishPricingVersion,
  requestPricingPublicationChallenge,
  requestPricingPublicationChallengeSchema,
  retirePricingVersion,
  type PricingPublicationDeps,
} from '../pricing/pricingPublicationOtp.ts';
import {
  previewPricing,
  PricingPreviewError,
  pricingPreviewRequestSchema,
  type PricingPreviewVersionLoader,
} from '../pricing/pricingPreview.ts';
import {
  createDbPricingDraftRepository,
  createPricingDraftSchema,
  createPricingVersionDraft,
  PricingDraftError,
  updatePricingDraftSchema,
  updatePricingVersionDraft,
  type PricingDraftRepository,
} from '../pricing/pricingVersionDrafts.ts';
import {
  getPricingVersionDetails,
  listPricingVersionHistory,
  type PricingVersionDetailsRow,
  type PricingVersionHistoryQuery,
  type PricingVersionHistoryResult,
} from '../pricing/pricingVersionHistory.ts';
import { toPricingConfiguration } from '../pricing/persistedConfiguration.ts';
import { logServerError } from '../safeLogger.ts';

export const PRICING_VERSION_HISTORY_DEFAULT_PAGE = 1;
export const PRICING_VERSION_HISTORY_DEFAULT_PAGE_SIZE = 25;
export const PRICING_VERSION_HISTORY_MAX_PAGE_SIZE = 100;

const positiveIntegerQueryValue = z
  .string()
  .regex(/^[1-9]\d*$/)
  .transform(Number)
  .refine((value) => Number.isSafeInteger(value));

const pricingVersionHistoryQuerySchema = z
  .object({
    offer: z.enum(['LAUNCH', 'STANDARD']).optional(),
    status: z.enum(['DRAFT', 'PUBLISHED', 'RETIRED']).optional(),
    page: positiveIntegerQueryValue.optional(),
    pageSize: positiveIntegerQueryValue.optional(),
  })
  .strict();

const pricingVersionIdSchema = z.string().refine((value) => value.trim().length > 0);

/** Pagination defaults to page 1 and 25 rows; requested page sizes are capped at 100. */
export function parsePricingVersionHistoryQuery(
  input: unknown
): { success: true; data: PricingVersionHistoryQuery } | { success: false } {
  const parsed = pricingVersionHistoryQuerySchema.safeParse(input);
  if (!parsed.success) return { success: false };

  const page = parsed.data.page ?? PRICING_VERSION_HISTORY_DEFAULT_PAGE;
  const pageSize = Math.min(
    parsed.data.pageSize ?? PRICING_VERSION_HISTORY_DEFAULT_PAGE_SIZE,
    PRICING_VERSION_HISTORY_MAX_PAGE_SIZE
  );
  if (!Number.isSafeInteger((page - 1) * pageSize)) return { success: false };

  return {
    success: true,
    data: {
      ...(parsed.data.offer ? { offer: parsed.data.offer } : {}),
      ...(parsed.data.status ? { status: parsed.data.status } : {}),
      page,
      pageSize,
    },
  };
}

export function formatPricingVersionDetailsResponse(version: PricingVersionDetailsRow) {
  const configuration = toPricingConfiguration(version);
  if (!Number.isSafeInteger(version.revision) || version.revision < 1) {
    throw new RangeError('Pricing version revision must be a positive safe integer.');
  }

  return {
    versionId: configuration.versionId,
    offer: configuration.offer,
    effectiveFrom: configuration.effectiveFrom,
    status: z.enum(['DRAFT', 'PUBLISHED', 'RETIRED']).parse(version.status),
    revision: version.revision,
    firstPropertyMonthlyPaise: configuration.firstPropertyMonthlyPaise,
    additionalPropertyMonthlyPaise: configuration.additionalPropertyMonthlyPaise,
    perBedMonthlyPaise: configuration.perBedMonthlyPaise,
    minimumMonthlyPaise: configuration.minimumMonthlyPaise,
    annualDiscountBasisPoints: configuration.annualDiscountBasisPoints,
    trialDurationDays: configuration.trialDurationDays,
    priceLockMonths: configuration.priceLockMonths,
    whatsappUtilityPerMessagePaise: configuration.whatsappUtilityPerMessagePaise,
    whatsappMarketingPerMessagePaise: configuration.whatsappMarketingPerMessagePaise,
    emailFreePerBedPerMonth: configuration.freeEmailsPerBedPerMonth,
    inAppPerMessagePaise: configuration.inAppPerMessagePaise,
    createdBy: { id: version.createdBy.id, name: version.createdBy.name },
    createdAt: version.createdAt,
    publishedBy: version.publishedBy
      ? { id: version.publishedBy.id, name: version.publishedBy.name }
      : null,
    publishedAt: version.publishedAt,
  };
}

export function createPricingVersionHistoryHandler(
  listHistory: (
    query: PricingVersionHistoryQuery
  ) => Promise<PricingVersionHistoryResult> = listPricingVersionHistory
): RequestHandler {
  return async (req, res) => {
    const parsed = parsePricingVersionHistoryQuery(req.query);
    if (!parsed.success) {
      return res.status(400).json({ error: 'Invalid pricing version history query.' });
    }

    try {
      const result = await listHistory(parsed.data);
      const versions = result.versions.map((version) => ({
        versionId: version.versionId,
        offer: z.enum(['LAUNCH', 'STANDARD']).parse(version.offer),
        effectiveFrom: version.effectiveFrom,
        status: z.enum(['DRAFT', 'PUBLISHED', 'RETIRED']).parse(version.status),
        createdBy: { id: version.createdBy.id, name: version.createdBy.name },
        createdAt: version.createdAt,
        publishedBy: version.publishedBy
          ? { id: version.publishedBy.id, name: version.publishedBy.name }
          : null,
        publishedAt: version.publishedAt,
      }));

      return res.json({
        versions,
        total: result.total,
        page: parsed.data.page,
        pageSize: parsed.data.pageSize,
      });
    } catch (error) {
      logServerError('platform.pricing_versions_list_failed', error, { req, res });
      return res.status(500).json({ error: 'Pricing version history could not be loaded.' });
    }
  };
}

export function createPricingVersionDetailsHandler(
  findVersion: (versionId: string) => Promise<PricingVersionDetailsRow | null> =
    getPricingVersionDetails
): RequestHandler {
  return async (req, res) => {
    const parsedVersionId = pricingVersionIdSchema.safeParse(req.params.versionId);
    if (!parsedVersionId.success) {
      return res.status(400).json({ error: 'Invalid pricing version ID.' });
    }

    try {
      const version = await findVersion(parsedVersionId.data);
      if (!version) return res.status(404).json({ error: 'Pricing version not found.' });

      return res.json(formatPricingVersionDetailsResponse(version));
    } catch (error) {
      logServerError('platform.pricing_version_details_failed', error, { req, res, context: { versionId: parsedVersionId.data } });
      return res.status(500).json({ error: 'Pricing version details could not be loaded.' });
    }
  };
}

export function createPricingVersionDraftHandler(
  repository: PricingDraftRepository = createDbPricingDraftRepository()
): RequestHandler {
  return async (req: AuthRequest, res) => {
    const actor = req.user;
    if (!actor) {
      return res.status(401).json({ error: 'Authentication required' });
    }

    const parsedBody = createPricingDraftSchema.safeParse(req.body);
    if (!parsedBody.success) {
      return res.status(400).json({
        error: parsedBody.error.issues[0]?.message || 'Invalid pricing draft payload.',
        code: 'INVALID_PRICING_DRAFT',
      });
    }

    try {
      const created = await createPricingVersionDraft(
        {
          input: parsedBody.data,
          actor: {
            id: actor.id,
            organizationId: actor.organizationId,
            name: actor.name,
            role: actor.role,
          },
          requestId: req.requestId,
        },
        repository
      );
      return res.status(201).json(formatPricingVersionDetailsResponse(created));
    } catch (error) {
      if (error instanceof PricingDraftError) {
        return res.status(error.statusCode).json({
          error: error.message,
          code: error.code,
          ...(error.details ?? {}),
        });
      }
      if (error instanceof RangeError || error instanceof TypeError) {
        return res.status(400).json({
          error: error.message,
          code: 'INVALID_PRICING_CONFIGURATION',
        });
      }
      logServerError('platform.pricing_version_create_failed', error, {
        req,
        res,
        actorId: actor.id,
        organizationId: actor.organizationId,
      });
      return res.status(500).json({
        error: 'Pricing draft could not be created.',
        code: 'INTERNAL_SERVER_ERROR',
      });
    }
  };
}

export function updatePricingVersionDraftHandler(
  repository: PricingDraftRepository = createDbPricingDraftRepository()
): RequestHandler {
  return async (req: AuthRequest, res) => {
    const actor = req.user;
    if (!actor) {
      return res.status(401).json({ error: 'Authentication required' });
    }

    const parsedVersionId = pricingVersionIdSchema.safeParse(req.params.versionId);
    if (!parsedVersionId.success) {
      return res.status(400).json({ error: 'Invalid pricing version ID.' });
    }

    const parsedBody = updatePricingDraftSchema.safeParse(req.body);
    if (!parsedBody.success) {
      return res.status(400).json({
        error: parsedBody.error.issues[0]?.message || 'Invalid pricing draft update payload.',
        code: 'INVALID_PRICING_DRAFT',
      });
    }

    try {
      const updated = await updatePricingVersionDraft(
        {
          versionId: parsedVersionId.data,
          input: parsedBody.data,
          actor: {
            id: actor.id,
            organizationId: actor.organizationId,
            name: actor.name,
            role: actor.role,
          },
          requestId: req.requestId,
        },
        repository
      );
      return res.status(200).json(formatPricingVersionDetailsResponse(updated));
    } catch (error) {
      if (error instanceof PricingDraftError) {
        return res.status(error.statusCode).json({
          error: error.message,
          code: error.code,
          ...(error.details ?? {}),
        });
      }
      if (error instanceof RangeError || error instanceof TypeError) {
        return res.status(400).json({
          error: error.message,
          code: 'INVALID_PRICING_CONFIGURATION',
        });
      }
      logServerError('platform.pricing_version_update_failed', error, {
        req,
        res,
        actorId: actor.id,
        organizationId: actor.organizationId,
        context: { versionId: parsedVersionId.data },
      });
      return res.status(500).json({
        error: 'Pricing draft could not be updated.',
        code: 'INTERNAL_SERVER_ERROR',
      });
    }
  };
}

export function createPricingPreviewHandler(
  findVersion: PricingPreviewVersionLoader = getPricingVersionDetails
): RequestHandler {
  return async (req: AuthRequest, res) => {
    if (!req.user) {
      return res.status(401).json({ error: 'Authentication required' });
    }

    const parsedBody = pricingPreviewRequestSchema.safeParse(req.body);
    if (!parsedBody.success) {
      return res.status(400).json({
        error: parsedBody.error.issues[0]?.message || 'Invalid pricing preview request.',
        code: 'INVALID_PRICING_PREVIEW_REQUEST',
      });
    }

    try {
      const preview = await previewPricing(parsedBody.data, findVersion);
      return res.status(200).json(preview);
    } catch (error) {
      if (error instanceof PricingPreviewError) {
        return res.status(error.statusCode).json({
          error: error.message,
          code: error.code,
        });
      }
      logServerError('platform.pricing_version_preview_failed', error, {
        req,
        res,
        actorId: req.user.id,
        organizationId: req.user.organizationId,
      });
      return res.status(500).json({
        error: 'Pricing preview could not be calculated.',
        code: 'INTERNAL_SERVER_ERROR',
      });
    }
  };
}

function sendPricingPublicationError(res: Response, error: PricingPublicationError) {
  if (
    error.statusCode === 429 &&
    typeof error.details?.retryAfterSeconds === 'number' &&
    Number.isFinite(error.details.retryAfterSeconds)
  ) {
    res.setHeader(
      'Retry-After',
      String(Math.max(1, Math.ceil(error.details.retryAfterSeconds)))
    );
  }
  return res.status(error.statusCode).json({
    error: error.message,
    code: error.code,
    ...(error.details ?? {}),
  });
}

export function createPricingPublicationChallengeHandler(
  deps: PricingPublicationDeps = {}
): RequestHandler {
  return async (req: AuthRequest, res) => {
    const actor = req.user;
    if (!actor) {
      return res.status(401).json({ error: 'Authentication required' });
    }
    if (!req.sessionId) {
      return res.status(401).json({
        error: 'An active authenticated session is required.',
        code: 'SESSION_REQUIRED',
      });
    }

    const parsedVersionId = pricingVersionIdSchema.safeParse(req.params.versionId);
    if (!parsedVersionId.success) {
      return res.status(400).json({ error: 'Invalid pricing version ID.' });
    }

    const parsedBody = requestPricingPublicationChallengeSchema.safeParse(req.body);
    if (!parsedBody.success) {
      return res.status(400).json({
        error: parsedBody.error.issues[0]?.message || 'Invalid step-up challenge payload.',
        code: 'INVALID_STEP_UP_PAYLOAD',
      });
    }

    try {
      const challenge = await requestPricingPublicationChallenge(
        {
          versionId: parsedVersionId.data,
          input: parsedBody.data,
          actor: {
            id: actor.id,
            organizationId: actor.organizationId,
            name: actor.name,
            email: actor.email ?? '',
            role: actor.role,
            sessionId: req.sessionId,
          },
        },
        deps
      );
      return res.status(201).json(challenge);
    } catch (error) {
      if (error instanceof PricingPublicationError) {
        return sendPricingPublicationError(res, error);
      }
      logServerError('platform.pricing_publication_challenge_failed', error, {
        req,
        res,
        actorId: actor.id,
        organizationId: actor.organizationId,
        context: { versionId: parsedVersionId.data },
      });
      return res.status(500).json({
        error: 'Verification challenge could not be issued.',
        code: 'INTERNAL_SERVER_ERROR',
      });
    }
  };
}

export function createPricingPublishHandler(
  deps: PricingPublicationDeps = {}
): RequestHandler {
  return async (req: AuthRequest, res) => {
    const actor = req.user;
    if (!actor) {
      return res.status(401).json({ error: 'Authentication required' });
    }
    if (!req.sessionId) {
      return res.status(401).json({
        error: 'An active authenticated session is required.',
        code: 'SESSION_REQUIRED',
      });
    }

    const parsedVersionId = pricingVersionIdSchema.safeParse(req.params.versionId);
    if (!parsedVersionId.success) {
      return res.status(400).json({ error: 'Invalid pricing version ID.' });
    }

    const parsedBody = executePricingPublicationSchema.safeParse(req.body);
    if (!parsedBody.success) {
      return res.status(400).json({
        error: parsedBody.error.issues[0]?.message || 'Invalid publication verification payload.',
        code: 'INVALID_STEP_UP_PAYLOAD',
      });
    }

    try {
      const published = await publishPricingVersion(
        {
          versionId: parsedVersionId.data,
          input: parsedBody.data,
          actor: {
            id: actor.id,
            organizationId: actor.organizationId,
            name: actor.name,
            email: actor.email ?? '',
            role: actor.role,
            sessionId: req.sessionId,
          },
          requestId: req.requestId,
        },
        deps
      );
      return res.status(200).json(formatPricingVersionDetailsResponse(published));
    } catch (error) {
      if (error instanceof PricingPublicationError) {
        return sendPricingPublicationError(res, error);
      }
      logServerError('platform.pricing_version_publish_failed', error, {
        req,
        res,
        actorId: actor.id,
        organizationId: actor.organizationId,
        context: { versionId: parsedVersionId.data },
      });
      return res.status(500).json({
        error: 'Pricing version could not be published.',
        code: 'INTERNAL_SERVER_ERROR',
      });
    }
  };
}

export function createPricingRetireHandler(
  deps: PricingPublicationDeps = {}
): RequestHandler {
  return async (req: AuthRequest, res) => {
    const actor = req.user;
    if (!actor) {
      return res.status(401).json({ error: 'Authentication required' });
    }
    if (!req.sessionId) {
      return res.status(401).json({
        error: 'An active authenticated session is required.',
        code: 'SESSION_REQUIRED',
      });
    }

    const parsedVersionId = pricingVersionIdSchema.safeParse(req.params.versionId);
    if (!parsedVersionId.success) {
      return res.status(400).json({ error: 'Invalid pricing version ID.' });
    }

    const parsedBody = executePricingPublicationSchema.safeParse(req.body);
    if (!parsedBody.success) {
      return res.status(400).json({
        error: parsedBody.error.issues[0]?.message || 'Invalid retirement verification payload.',
        code: 'INVALID_STEP_UP_PAYLOAD',
      });
    }

    try {
      const retired = await retirePricingVersion(
        {
          versionId: parsedVersionId.data,
          input: parsedBody.data,
          actor: {
            id: actor.id,
            organizationId: actor.organizationId,
            name: actor.name,
            email: actor.email ?? '',
            role: actor.role,
            sessionId: req.sessionId,
          },
          requestId: req.requestId,
        },
        deps
      );
      return res.status(200).json(formatPricingVersionDetailsResponse(retired));
    } catch (error) {
      if (error instanceof PricingPublicationError) {
        return sendPricingPublicationError(res, error);
      }
      logServerError('platform.pricing_version_retire_failed', error, {
        req,
        res,
        actorId: actor.id,
        organizationId: actor.organizationId,
        context: { versionId: parsedVersionId.data },
      });
      return res.status(500).json({
        error: 'Pricing version could not be retired.',
        code: 'INTERNAL_SERVER_ERROR',
      });
    }
  };
}
