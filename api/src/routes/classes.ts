import { Router, Request, Response } from 'express';
import { randomUUID } from 'node:crypto';
import { hasStudioAccess } from '../membership.js';
import { repositories, reservationKey, type ClassBooking } from '../application/persistence.js';
import type { TenantContext } from '../application/tenancy.js';
import type { ClassWaitlistEntry } from '../types.js';
import { requireAuth, requireLicenseFeature, requireRoles, tenantContext } from '../auth.js';

const router = Router();

/** Renumbers the class's waiting entries 1, 2, 3, ... in the order they joined. */
async function renumberWaitlist(ctx: TenantContext, classId: string): Promise<void> {
  const { classWaitlist } = repositories();
  const remaining = await classWaitlist.listWaiting(ctx, classId);
  for (let index = 0; index < remaining.length; index += 1) {
    const entry = remaining[index];
    if (entry.position !== index + 1) {
      await classWaitlist.setPosition(ctx, entry.id, index + 1);
    }
  }
}

async function promoteNextWaitlistedMember(ctx: TenantContext, classId: string): Promise<{ booking: ClassBooking; memberId: string } | null> {
  const { classBookings, classWaitlist, classes, members } = repositories();
  const cls = await classes.findById(ctx, classId);
  if (!cls || cls.spotsLeft <= 0) {
    return null;
  }

  const entries = await classWaitlist.listWaiting(ctx, classId);
  const next = entries[0];
  if (!next) {
    return null;
  }

  const member = await members.findById(ctx, next.memberId);
  if (!member) {
    await classWaitlist.markCancelled(ctx, next.id, new Date().toISOString());
    return null;
  }

  if (await classBookings.findForMember(ctx, member.id, classId)) {
    await classWaitlist.markCancelled(ctx, next.id, new Date().toISOString());
    return null;
  }

  const booking: ClassBooking = {
    id: randomUUID(),
    bookingKey: reservationKey(member.id, classId),
    classId,
    memberId: member.id,
    cancellationStarted: false,
    createdAt: new Date().toISOString()
  };

  await classBookings.insert(ctx, booking);
  await classWaitlist.markPromoted(ctx, next.id, new Date().toISOString());
  await classes.reserveSpot(ctx, classId);
  await renumberWaitlist(ctx, classId);

  return { booking, memberId: member.id };
}

// GET /api/classes - List all classes
router.get('/', async (req: Request, res: Response) => {
  try {
    const { category } = req.query;
    const filter = category && category !== 'ALL' ? { category: String(category) } : undefined;

    const classes = await repositories().classes.list(tenantContext(req), filter);
    res.json({ success: true, count: classes.length, data: classes });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.get('/bookings/me', requireAuth, requireRoles('member'), async (req: Request, res: Response) => {
  try {
    const bookings = await repositories().classBookings.listForMember(tenantContext(req), req.authUser!.memberId!);
    res.json({ success: true, data: bookings.map((booking) => booking.classId) });
  } catch (error) {
    console.error('Failed to load class bookings', error);
    res.status(500).json({ success: false, error: 'Class bookings could not be loaded' });
  }
});

router.get('/waitlist/me', requireAuth, requireRoles('member'), async (req: Request, res: Response) => {
  try {
    const waitlist = await repositories().classWaitlist.listWaitingForMember(tenantContext(req), req.authUser!.memberId!);
    res.json({ success: true, data: waitlist.map((entry) => entry.classId) });
  } catch (error) {
    console.error('Failed to load class waitlist', error);
    res.status(500).json({ success: false, error: 'Class waitlist could not be loaded' });
  }
});

router.get('/:id/waitlist', requireAuth, async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const ctx = tenantContext(req);
    const repos = repositories();
    const classRow = await repos.classes.findById(ctx, id);
    if (!classRow) {
      return res.status(404).json({ success: false, error: `Class ${id} not found` });
    }

    const entries = await repos.classWaitlist.listWaiting(ctx, id);
    const members = await repos.members.findByIds(ctx, entries.map((entry) => entry.memberId));
    const memberLookup = new Map(members.map((member) => [member.id, member.name]));

    res.json({
      success: true,
      data: entries
        .map((entry) => ({
          ...entry,
          memberName: memberLookup.get(entry.memberId) || 'Member'
        }))
    });
  } catch (error) {
    console.error('Failed to load class waitlist', error);
    res.status(500).json({ success: false, error: 'Class waitlist could not be loaded' });
  }
});

router.post('/:id/waitlist', requireAuth, requireRoles('member'), requireLicenseFeature('class-booking'), async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const ctx = tenantContext(req);
    const repos = repositories();
    const cls = await repos.classes.findById(ctx, id);
    if (!cls) {
      return res.status(404).json({ success: false, error: `Class ${id} not found` });
    }

    const memberId = req.authUser!.memberId;
    if (!memberId) {
      return res.status(403).json({ success: false, error: 'Member account is not linked to a membership' });
    }

    const member = await repos.members.findById(ctx, memberId);
    if (!member || !hasStudioAccess(member)) {
      return res.status(403).json({ success: false, error: 'Membership must be active and paid before joining a waitlist' });
    }

    if (await repos.classBookings.findForMember(ctx, memberId, id)) {
      return res.status(409).json({ success: false, error: 'You already have a reservation for this class' });
    }
    if (await repos.classWaitlist.findForMember(ctx, memberId, id)) {
      return res.status(409).json({ success: false, error: 'You are already on the waitlist for this class' });
    }
    if (cls.spotsLeft > 0) {
      return res.status(409).json({ success: false, error: 'This class still has open spots. Please book directly instead of joining the waitlist.' });
    }

    const entries = await repos.classWaitlist.listWaiting(ctx, id);
    const waitlistEntry: ClassWaitlistEntry = {
      id: randomUUID(),
      classId: id,
      memberId,
      waitlistKey: reservationKey(memberId, id),
      status: 'waiting',
      position: entries.length + 1,
      createdAt: new Date().toISOString()
    };

    await repos.classWaitlist.insert(ctx, waitlistEntry);
    res.json({
      success: true,
      message: `You joined the waitlist for ${cls.name}`,
      data: { classId: id, position: waitlistEntry.position }
    });
  } catch (error) {
    console.error('Failed to add class waitlist entry', error);
    res.status(500).json({ success: false, error: 'Class waitlist could not be updated' });
  }
});

router.delete('/:id/waitlist', requireAuth, requireRoles('member'), async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const memberId = req.authUser!.memberId;
    if (!memberId) {
      return res.status(403).json({ success: false, error: 'Member account is not linked to a membership' });
    }

    const ctx = tenantContext(req);
    const { classWaitlist } = repositories();
    const waitlistEntry = await classWaitlist.findForMember(ctx, memberId, id);
    if (!waitlistEntry) {
      return res.status(404).json({ success: false, error: 'You are not on the waitlist for this class' });
    }

    await classWaitlist.markCancelled(ctx, waitlistEntry.id, new Date().toISOString());
    await renumberWaitlist(ctx, id);

    res.json({ success: true, message: 'You left the class waitlist' });
  } catch (error) {
    console.error('Failed to remove class waitlist entry', error);
    res.status(500).json({ success: false, error: 'Class waitlist could not be updated' });
  }
});

// POST /api/classes/:id/book - Reserve spot in a class
router.post('/:id/book', requireAuth, requireRoles('member'), requireLicenseFeature('class-booking'), async (req: Request, res: Response) => {
  const ctx = tenantContext(req);
  const repos = repositories();
  let insertedBookingId: string | undefined;
  let reservedSpot = false;
  try {
    const { id } = req.params;
    const cls = await repos.classes.findById(ctx, id);
    const actor = req.authUser!;
    if (!cls) {
      return res.status(404).json({ success: false, error: `Class ${id} not found` });
    }
    const member = actor.memberId ? await repos.members.findById(ctx, actor.memberId) : null;
    if (!member || !hasStudioAccess(member)) {
      return res.status(403).json({ success: false, error: 'Membership must be active and paid before booking classes' });
    }
    if (member.healthScreening?.physicianClearanceRequired && ['High', 'Extreme'].includes(cls.intensity)) {
      return res.status(403).json({ success: false, error: 'Physician clearance is required before booking high-intensity classes' });
    }
    if (await repos.classBookings.findForMember(ctx, member.id, id)) {
      return res.status(409).json({ success: false, error: 'You already have a reservation for this class' });
    }
    const booking: ClassBooking = {
      id: randomUUID(),
      bookingKey: reservationKey(member.id, id),
      classId: id,
      memberId: member.id,
      cancellationStarted: false,
      createdAt: new Date().toISOString()
    };
    await repos.classBookings.insert(ctx, booking);
    insertedBookingId = booking.id;
    if (!await repos.classes.reserveSpot(ctx, id)) {
      await repos.classBookings.delete(ctx, booking.id);
      insertedBookingId = undefined;
      return res.status(409).json({ success: false, error: 'Class is completely booked' });
    }
    reservedSpot = true;
    const refreshed = await repos.classes.findById(ctx, id);
    res.json({
      success: true,
      message: `Spot booked in ${cls.name}`,
      data: { class: refreshed, booking }
    });
  } catch (error) {
    if (insertedBookingId) {
      if (reservedSpot) {
        try {
          await repos.classes.releaseSpot(ctx, req.params.id);
        } catch (rollbackError) {
          console.error('Failed to restore class capacity after reservation error', rollbackError);
        }
      }
      try {
        await repos.classBookings.delete(ctx, insertedBookingId);
      } catch (rollbackError) {
        console.error('Failed to remove incomplete class reservation', rollbackError);
      }
    }
    console.error('Failed to reserve class spot', error);
    res.status(500).json({ success: false, error: 'Class reservation could not be saved' });
  }
});

// POST /api/classes/:id/cancel - Cancel reservation in a class
router.post('/:id/cancel', requireAuth, requireRoles('member'), async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const ctx = tenantContext(req);
    const { classBookings, classes } = repositories();
    const cls = await classes.findById(ctx, id);
    if (!cls) {
      return res.status(404).json({ success: false, error: `Class ${id} not found` });
    }
    const memberId = req.authUser!.memberId;
    if (!memberId) {
      return res.status(403).json({ success: false, error: 'Member account is not linked to a membership' });
    }
    const booking = await classBookings.findForMember(ctx, memberId, id);
    if (!booking) {
      return res.status(404).json({ success: false, error: 'Class reservation was not found' });
    }
    if (!await classBookings.claimCancellation(ctx, booking.id)) {
      return res.status(409).json({ success: false, error: 'This class reservation is already being cancelled' });
    }
    if (!await classes.releaseSpot(ctx, id)) {
      await classBookings.releaseCancellation(ctx, booking.id);
      return res.status(409).json({ success: false, error: 'Class capacity is already restored; contact studio staff' });
    }
    try {
      await classBookings.delete(ctx, booking.id);
    } catch (error) {
      await classes.reserveSpot(ctx, id);
      await classBookings.releaseCancellation(ctx, booking.id);
      throw error;
    }
    const refreshed = await classes.findById(ctx, id);
    const promotedMember = await promoteNextWaitlistedMember(ctx, id);
    res.json({
      success: true,
      message: `Reservation cancelled for ${cls.name}`,
      data: {
        class: refreshed,
        promotedMemberId: promotedMember?.memberId ?? null
      }
    });
  } catch (error) {
    console.error('Failed to cancel class reservation', error);
    res.status(500).json({ success: false, error: 'Class reservation could not be cancelled' });
  }
});

export default router;
