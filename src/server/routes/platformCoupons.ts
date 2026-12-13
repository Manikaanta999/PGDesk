import { Router } from 'express';
import { z, ZodError } from 'zod';
import { AuthRequest } from '../../middleware/auth.ts';
import {
  assignCouponToOrganization,
  CouponError,
  createCoupon,
  listCoupons,
  removeCouponFromOrganization,
  retireCoupon,
  updateCoupon,
} from '../coupons/couponService.ts';
import { logServerError } from '../safeLogger.ts';

export const platformCouponsRouter = Router();

function toCouponActor(req: AuthRequest) {
  const user = req.user!;
  return {
    id: user.id,
    organizationId: user.organizationId,
    name: user.name,
    role: user.role,
  };
}

function parsePositiveId(raw: string | undefined): number | null {
  const parsed = Number(raw);
  return Number.isSafeInteger(parsed) && parsed >= 1 ? parsed : null;
}

function handleCouponRouteError(error: unknown, res: any, req: AuthRequest, logKey: string) {
  if (error instanceof CouponError) {
    return res.status(error.statusCode).json({ code: error.code, error: error.message });
  }
  if (error instanceof ZodError) {
    return res.status(400).json({ error: error.issues[0]?.message || 'Invalid coupon details.' });
  }
  if (error instanceof RangeError || error instanceof TypeError) {
    return res.status(400).json({ error: error.message });
  }
  logServerError(logKey, error, {
    req,
    res,
    actorId: req.user?.id,
    organizationId: req.user?.organizationId,
  });
  return res.status(500).json({ error: 'Coupon operation failed.' });
}

platformCouponsRouter.get('/', async (req: AuthRequest, res) => {
  try {
    const activeOnly = req.query.activeOnly === 'true';
    const coupons = await listCoupons(activeOnly ? { activeOnly: true } : undefined);
    return res.json({ coupons });
  } catch (error) {
    return handleCouponRouteError(error, res, req, 'platform.coupons_list_failed');
  }
});

platformCouponsRouter.post('/', async (req: AuthRequest, res) => {
  try {
    const coupon = await createCoupon({
      input: req.body,
      actor: toCouponActor(req),
      requestId: typeof res.locals?.requestId === 'string' ? res.locals.requestId : undefined,
    });
    return res.status(201).json({ coupon });
  } catch (error) {
    return handleCouponRouteError(error, res, req, 'platform.coupon_create_failed');
  }
});

platformCouponsRouter.patch('/:couponId', async (req: AuthRequest, res) => {
  const couponId = parsePositiveId(req.params.couponId);
  if (!couponId) return res.status(400).json({ error: 'Invalid coupon ID.' });
  try {
    const coupon = await updateCoupon({
      couponId,
      input: req.body,
      actor: toCouponActor(req),
      requestId: typeof res.locals?.requestId === 'string' ? res.locals.requestId : undefined,
    });
    return res.json({ coupon });
  } catch (error) {
    return handleCouponRouteError(error, res, req, 'platform.coupon_update_failed');
  }
});

platformCouponsRouter.post('/:couponId/retire', async (req: AuthRequest, res) => {
  const couponId = parsePositiveId(req.params.couponId);
  if (!couponId) return res.status(400).json({ error: 'Invalid coupon ID.' });
  const reason = typeof req.body?.reason === 'string' ? req.body.reason : '';
  try {
    const coupon = await retireCoupon({
      couponId,
      reason,
      actor: toCouponActor(req),
      requestId: typeof res.locals?.requestId === 'string' ? res.locals.requestId : undefined,
    });
    return res.json({ coupon });
  } catch (error) {
    return handleCouponRouteError(error, res, req, 'platform.coupon_retire_failed');
  }
});

const assignSchema = z.object({ organizationId: z.coerce.number().int().positive() }).strict();

platformCouponsRouter.post('/:couponId/assign', async (req: AuthRequest, res) => {
  const couponId = parsePositiveId(req.params.couponId);
  if (!couponId) return res.status(400).json({ error: 'Invalid coupon ID.' });
  const parsed = assignSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Enter a valid organization ID.' });
  try {
    await assignCouponToOrganization({
      couponId,
      organizationId: parsed.data.organizationId,
      actor: toCouponActor(req),
      requestId: typeof res.locals?.requestId === 'string' ? res.locals.requestId : undefined,
    });
    return res.json({ assigned: true, couponId, organizationId: parsed.data.organizationId });
  } catch (error) {
    return handleCouponRouteError(error, res, req, 'platform.coupon_assign_failed');
  }
});

platformCouponsRouter.post('/:couponId/unassign', async (req: AuthRequest, res) => {
  const couponId = parsePositiveId(req.params.couponId);
  if (!couponId) return res.status(400).json({ error: 'Invalid coupon ID.' });
  const parsed = assignSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Enter a valid organization ID.' });
  try {
    await removeCouponFromOrganization({
      couponId,
      organizationId: parsed.data.organizationId,
      actor: toCouponActor(req),
      requestId: typeof res.locals?.requestId === 'string' ? res.locals.requestId : undefined,
    });
    return res.json({ unassigned: true, couponId, organizationId: parsed.data.organizationId });
  } catch (error) {
    return handleCouponRouteError(error, res, req, 'platform.coupon_unassign_failed');
  }
});
