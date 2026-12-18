import { Router, Request, Response } from 'express';
import { randomUUID } from 'node:crypto';
import { hasStudioAccess } from '../membership.js';
import { repositories, reservationKey, unitOfWork, type ClassBooking, type Repositories } from '../application/persistence.js';
import type { TenantContext } from '../application/tenancy.js';
import type { ClassWaitlistEntry } from '../types.js';
import { requireAuth, requireLicenseFeature, requireRoles, tenantContext } from '../auth.js';

const router = Router();

/**
 * Ends a unit of work early with a client error. Throwing it rolls back every write the work made, so a
 * refused booking or cancellation leaves nothing behind; the route answers with its status and message.
 */
class Refusal extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

function refuse(res: Response, error: unknown): boolean {
  if (!(error instanceof Refusal)) return false;
  res.status(error.status).json({ success: false, error: error.message });
  return true;
}

/** Renumbers the class's waiting entries 1, 2, 3, ... in the order they joined. */
async function renumberWaitlist(ctx: TenantContext, { classWaitlist }: Repositories, classId: string): Promise<void> {
  const remaining = await classWaitlist.listWaiting(ctx, classId);
  for (let index = 0; index < remaining.length; index += 1) {
    const entry = remaining[index];
    if (entry.position !== index + 1) {
      await classWaitlist.setPosition(ctx, entry.id, index + 1);
    }
  }
}

/** Books the next waiting member into a freed spot. Runs inside the cancellation's unit of work. */
async function promoteNextWaitlistedMember(ctx: TenantContext, repos: Repositories, classId: string): Promise<string | null> {
  const { classBookings, classWaitlist, classes, members } = repos;
  const [next] = await classWaitlist.listWaiting(ctx, classId);
  if (!next) {
    return null;
  }

  const member = await members.findById(ctx, next.memberId);
  if (!member || await classBookings.findForMember(ctx, member.id, classId)) {
    await classWaitlist.markCancelled(ctx, next.id, new Date().toISOString());
    return null;
  }

  // No spot left (it was taken again): the member keeps waiting.
  if (!await classes.reserveSpot(ctx, classId)) {
    return null;
  }

  await classBookings.insert(ctx, {
    id: randomUUID(),
    bookingKey: reservationKey(member.id, classId),
    classId,
    memberId: member.id,
    cancellationStarted: false,
    createdAt: new Date().toISOString()
  });
  await classWaitlist.markPromoted(ctx, next.id, new Date().toISOString());
  await renumberWaitlist(ctx, repos, classId);

  return member.id;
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

    // One unit of work, so the checks still hold when the entry is stored and two members joining at
    // once get different positions.
    const position = await unitOfWork().run(ctx, async (tx) => {
      if (await tx.classBookings.findForMember(ctx, memberId, id)) {
        throw new Refusal(409, 'You already have a reservation for this class');
      }
      if (await tx.classWaitlist.findForMember(ctx, memberId, id)) {
        throw new Refusal(409, 'You are already on the waitlist for this class');
      }
      if ((await tx.classes.findById(ctx, id))!.spotsLeft > 0) {
        throw new Refusal(409, 'This class still has open spots. Please book directly instead of joining the waitlist.');
      }

      const entries = await tx.classWaitlist.listWaiting(ctx, id);
      const waitlistEntry: ClassWaitlistEntry = {
        id: randomUUID(),
        classId: id,
        memberId,
        waitlistKey: reservationKey(memberId, id),
        status: 'waiting',
        position: entries.length + 1,
        createdAt: new Date().toISOString()
      };
      await tx.classWaitlist.insert(ctx, waitlistEntry);
      return waitlistEntry.position;
    });

    res.json({
      success: true,
      message: `You joined the waitlist for ${cls.name}`,
      data: { classId: id, position }
    });
  } catch (error) {
    if (refuse(res, error)) return;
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
    // One unit of work: leaving and renumbering the members behind are stored together or not at all.
    await unitOfWork().run(ctx, async (tx) => {
      const waitlistEntry = await tx.classWaitlist.findForMember(ctx, memberId, id);
      if (!waitlistEntry) {
        throw new Refusal(404, 'You are not on the waitlist for this class');
      }
      await tx.classWaitlist.markCancelled(ctx, waitlistEntry.id, new Date().toISOString());
      await renumberWaitlist(ctx, tx, id);
    });

    res.json({ success: true, message: 'You left the class waitlist' });
  } catch (error) {
    if (refuse(res, error)) return;
    console.error('Failed to remove class waitlist entry', error);
    res.status(500).json({ success: false, error: 'Class waitlist could not be updated' });
  }
});

// POST /api/classes/:id/book - Reserve spot in a class
router.post('/:id/book', requireAuth, requireRoles('member'), requireLicenseFeature('class-booking'), async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const ctx = tenantContext(req);
    const repos = repositories();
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

    // One unit of work: the booking and the spot it takes are stored together or not at all.
    const { booking, refreshed } = await unitOfWork().run(ctx, async (tx) => {
      if (await tx.classBookings.findForMember(ctx, member.id, id)) {
        throw new Refusal(409, 'You already have a reservation for this class');
      }
      const booking: ClassBooking = {
        id: randomUUID(),
        bookingKey: reservationKey(member.id, id),
        classId: id,
        memberId: member.id,
        cancellationStarted: false,
        createdAt: new Date().toISOString()
      };
      await tx.classBookings.insert(ctx, booking);
      if (!await tx.classes.reserveSpot(ctx, id)) {
        throw new Refusal(409, 'Class is completely booked');
      }
      return { booking, refreshed: await tx.classes.findById(ctx, id) };
    });

    res.json({
      success: true,
      message: `Spot booked in ${cls.name}`,
      data: { class: refreshed, booking }
    });
  } catch (error) {
    if (refuse(res, error)) return;
    console.error('Failed to reserve class spot', error);
    res.status(500).json({ success: false, error: 'Class reservation could not be saved' });
  }
});

// POST /api/classes/:id/cancel - Cancel reservation in a class
router.post('/:id/cancel', requireAuth, requireRoles('member'), async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const ctx = tenantContext(req);
    const cls = await repositories().classes.findById(ctx, id);
    if (!cls) {
      return res.status(404).json({ success: false, error: `Class ${id} not found` });
    }
    const memberId = req.authUser!.memberId;
    if (!memberId) {
      return res.status(403).json({ success: false, error: 'Member account is not linked to a membership' });
    }

    // One unit of work: the cancellation, the spot it frees, and the waitlist promotion into that spot are
    // stored together or not at all.
    const { refreshed, promotedMemberId } = await unitOfWork().run(ctx, async (tx) => {
      const booking = await tx.classBookings.findForMember(ctx, memberId, id);
      if (!booking) {
        throw new Refusal(404, 'Class reservation was not found');
      }
      if (!await tx.classBookings.claimCancellation(ctx, booking.id)) {
        throw new Refusal(409, 'This class reservation is already being cancelled');
      }
      if (!await tx.classes.releaseSpot(ctx, id)) {
        throw new Refusal(409, 'Class capacity is already restored; contact studio staff');
      }
      await tx.classBookings.delete(ctx, booking.id);
      const refreshed = await tx.classes.findById(ctx, id);
      return { refreshed, promotedMemberId: await promoteNextWaitlistedMember(ctx, tx, id) };
    });

    res.json({
      success: true,
      message: `Reservation cancelled for ${cls.name}`,
      data: { class: refreshed, promotedMemberId }
    });
  } catch (error) {
    if (refuse(res, error)) return;
    console.error('Failed to cancel class reservation', error);
    res.status(500).json({ success: false, error: 'Class reservation could not be cancelled' });
  }
});

export default router;
