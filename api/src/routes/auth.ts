import { randomUUID } from 'node:crypto';
import { Router, type Request, type Response } from 'express';
import { repositories, type UserAccount } from '../application/persistence.js';
import {
  clearSessionCookie,
  hashPassword,
  requireAuth,
  requireRoles,
  startSession,
  tenantContext,
  verifyPassword
} from '../auth.js';

const router = Router();
const attempts = new Map<string, { count: number; resetAt: number }>();
const dummyPasswordHash = `00000000000000000000000000000000:${'0'.repeat(128)}`;
const STAFF_ROLES = ['staff', 'franchise-owner'] as const;

function isStaffRole(role: unknown): role is (typeof STAFF_ROLES)[number] {
  return (STAFF_ROLES as readonly unknown[]).includes(role);
}

function publicAccount(user: UserAccount) {
  return {
    id: user.id,
    email: user.email,
    role: user.role,
    studioId: user.studioId,
    active: user.active,
    createdAt: user.createdAt
  };
}

router.get('/users', requireAuth, requireRoles('admin'), async (req: Request, res: Response) => {
  try {
    const users = await repositories().users.listByRoles(tenantContext(req), STAFF_ROLES);
    return res.json({ success: true, data: users.map(publicAccount) });
  } catch (error) {
    console.error('Failed to load staff accounts', error);
    return res.status(500).json({ success: false, error: 'Staff accounts could not be loaded' });
  }
});

router.post('/users', requireAuth, requireRoles('admin'), async (req: Request, res: Response) => {
  try {
    const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    const role = req.body?.role;
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) {
      return res.status(400).json({ success: false, error: 'Enter a valid email address' });
    }
    if (password.length < 12 || password.length > 128) {
      return res.status(400).json({ success: false, error: 'Password must contain 12 to 128 characters' });
    }
    if (!isStaffRole(role)) {
      return res.status(400).json({ success: false, error: 'New accounts must have the staff or franchise-owner role' });
    }
    const ctx = tenantContext(req);
    const { users } = repositories();
    if (await users.findByEmail(ctx, email)) {
      return res.status(409).json({ success: false, error: 'An account already exists for this email address' });
    }
    const user: UserAccount = {
      id: `USR-${randomUUID()}`,
      email,
      passwordHash: await hashPassword(password),
      role,
      memberId: null,
      studioId: req.authUser!.studioId,
      createdAt: new Date().toISOString(),
      active: true
    };
    await users.insert(ctx, user);
    return res.status(201).json({ success: true, data: publicAccount(user) });
  } catch (error) {
    console.error('Failed to create staff account', error);
    return res.status(500).json({ success: false, error: 'Staff account could not be created' });
  }
});

router.patch('/users/:id', requireAuth, requireRoles('admin'), async (req: Request, res: Response) => {
  try {
    const ctx = tenantContext(req);
    const { sessions, users } = repositories();
    const user = await users.findById(ctx, req.params.id);
    if (!user || !isStaffRole(user.role) || user.studioId !== req.authUser!.studioId) {
      return res.status(404).json({ success: false, error: 'Staff account not found' });
    }
    const { active, role, password } = req.body ?? {};
    if (active !== undefined && typeof active !== 'boolean') {
      return res.status(400).json({ success: false, error: 'Active must be a boolean' });
    }
    if (role !== undefined && !isStaffRole(role)) {
      return res.status(400).json({ success: false, error: 'Role must be staff or franchise-owner' });
    }
    if (password !== undefined && (typeof password !== 'string' || password.length < 12 || password.length > 128)) {
      return res.status(400).json({ success: false, error: 'Password must contain 12 to 128 characters' });
    }
    const updated: UserAccount = {
      ...user,
      ...(active !== undefined ? { active } : {}),
      ...(role !== undefined ? { role } : {}),
      ...(password !== undefined ? { passwordHash: await hashPassword(password) } : {})
    };
    if (active === false || password !== undefined) {
      await sessions.deleteForUser(ctx, user.id);
    }
    await users.save(ctx, updated);
    return res.json({ success: true, data: publicAccount(updated) });
  } catch (error) {
    console.error('Failed to update staff account', error);
    return res.status(500).json({ success: false, error: 'Staff account could not be updated' });
  }
});

router.post('/login', async (req: Request, res: Response) => {
  try {
    // Express always sets req.ip for a connected socket; the fallbacks are defensive.
    /* c8 ignore next */
    const clientKey = req.ip || req.socket.remoteAddress || 'unknown';
    const now = Date.now();
    const attempt = attempts.get(clientKey);
    if (attempt && attempt.resetAt <= now) attempts.delete(clientKey);
    const current = attempts.get(clientKey);
    if (current && current.count >= 10) {
      res.setHeader('Retry-After', Math.ceil((current.resetAt - now) / 1000));
      return res.status(429).json({ success: false, error: 'Too many sign-in attempts. Try again later.' });
    }

    const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    if (!email || !password || email.length > 254 || password.length > 128) {
      return res.status(400).json({ success: false, error: 'Enter your email and password' });
    }

    const ctx = tenantContext(req);
    const user = await repositories().users.findActiveByEmail(ctx, email);
    const passwordMatches = await verifyPassword(password, user?.passwordHash || dummyPasswordHash);
    if (!user || !passwordMatches) {
      const nextAttempt = attempts.get(clientKey) || { count: 0, resetAt: now + 15 * 60 * 1000 };
      nextAttempt.count += 1;
      attempts.set(clientKey, nextAttempt);
      return res.status(401).json({ success: false, error: 'Invalid email or password' });
    }

    attempts.delete(clientKey);
    await repositories().sessions.deleteExpiredForUser(ctx, user.id, new Date().toISOString());
    const csrfToken = await startSession(ctx, user.id, res);
    return res.json({
      success: true,
      data: {
        csrfToken,
        user: {
          id: user.id,
          email: user.email,
          role: user.role,
          memberId: user.memberId || null,
          studioId: user.studioId
        }
      }
    });
  } catch (error) {
    console.error('Authentication failed', error);
    return res.status(500).json({ success: false, error: 'Sign-in is temporarily unavailable' });
  }
});

router.get('/me', requireAuth, (req: Request, res: Response) => {
  res.json({ success: true, data: { user: req.authUser, csrfToken: req.authSession?.csrfToken } });
});

router.post('/logout', requireAuth, async (req: Request, res: Response) => {
  try {
    await repositories().sessions.deleteByTokenHash(tenantContext(req), req.authSession!.tokenHash);
    clearSessionCookie(res);
    res.json({ success: true });
  } catch (error) {
    console.error('Failed to revoke session', error);
    res.status(500).json({ success: false, error: 'Sign-out failed' });
  }
});

export default router;
