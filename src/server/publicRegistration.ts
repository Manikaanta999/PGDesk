import type { Request, Response } from 'express';

export function rejectPublicRegistration(_req: Request, res: Response) {
  return res.status(403).json({ error: 'Account registration is invitation-only.' });
}
