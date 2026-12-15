import { Router, Request, Response } from 'express';
import { getPersistence, repositories } from '../application/persistence.js';
import { getLicense } from '../license.js';
import { requireAuth, requireRoles, tenantContext } from '../auth.js';

const router = Router();

router.get('/diagnostics', requireAuth, requireRoles('admin'), async (req: Request, res: Response) => {
  try {
    const ctx = tenantContext(req);
    const repos = repositories();
    const [license, members, studios, classes, bookings, waitlist, enrollments, assets, tickets, users, passes] =
      await Promise.all([
        getLicense(),
        repos.members.count(ctx),
        repos.studio.count(ctx),
        repos.classes.count(ctx),
        repos.classBookings.count(ctx),
        repos.classWaitlist.count(ctx),
        repos.enrollments.count(ctx),
        repos.facilityAssets.count(ctx),
        repos.maintenanceTickets.count(ctx),
        repos.users.count(ctx),
        repos.accessPasses.count(ctx)
      ]);

    res.setHeader('Cache-Control', 'no-store');
    res.json({
      success: true,
      data: {
        generatedAt: new Date().toISOString(),
        applicationVersion: process.env.APP_VERSION || '1.0.0',
        nodeVersion: process.version,
        runtime: process.env.NODE_ENV || 'development',
        storage: getPersistence().name,
        uptimeSeconds: Math.floor(process.uptime()),
        license: {
          status: license.status,
          sku: license.sku,
          expiresAt: license.expiresAt
        },
        configuration: {
          licenseVerificationConfigured: Boolean(process.env.LICENSE_PUBLIC_KEY),
          bootstrapAdminConfigured: Boolean(process.env.ADMIN_EMAIL && process.env.ADMIN_PASSWORD)
        },
        recordCounts: {
          members,
          studios,
          classes,
          bookings,
          waitlist,
          enrollments,
          assets,
          maintenanceTickets: tickets,
          userAccounts: users,
          accessPasses: passes
        },
        logAvailability: 'Application logs are written to the deployment runtime; use the documented container log command.'
      }
    });
  } catch (error: unknown) {
    res.status(500).json({
      success: false,
      error: error instanceof Error ? error.message : 'Support diagnostics could not be generated'
    });
  }
});

router.get('/export', requireAuth, requireRoles('admin'), async (req: Request, res: Response) => {
  try {
    const ctx = tenantContext(req);
    const repos = repositories();
    const [members, studio, classes, bookings, waitlist, enrollments, assets, tickets, users, branding, orientations] =
      await Promise.all([
        repos.members.list(ctx),
        repos.studio.list(ctx),
        repos.classes.list(ctx),
        repos.classBookings.list(ctx),
        repos.classWaitlist.list(ctx),
        repos.enrollments.list(ctx),
        repos.facilityAssets.list(ctx),
        repos.maintenanceTickets.list(ctx),
        repos.users.list(ctx),
        repos.settings.getBranding(ctx),
        repos.orientationRequests.list(ctx)
      ]);

    const filename = `gym-studio-export-${new Date().toISOString().replace(/[:.]/g, '-')}.json`;
    const exportedUsers = users.map((user) => ({
      id: user.id,
      email: user.email,
      role: user.role,
      memberId: user.memberId ?? null,
      studioId: user.studioId,
      active: user.active,
      createdAt: user.createdAt
    }));
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.json({
      schemaVersion: 1,
      generatedAt: new Date().toISOString(),
      applicationVersion: process.env.APP_VERSION || '1.0.0',
      data: {
        members,
        studios: studio,
        classes,
        classBookings: bookings,
        classWaitlist: waitlist,
        enrollments,
        facilityAssets: assets,
        maintenanceTickets: tickets,
        orientationRequests: orientations,
        userAccounts: exportedUsers,
        branding
      },
      excluded: ['password hashes', 'sessions', 'access-pass tokens', 'license signing material']
    });
  } catch (error: unknown) {
    res.status(500).json({
      success: false,
      error: error instanceof Error ? error.message : 'Customer data export could not be generated'
    });
  }
});

export default router;
