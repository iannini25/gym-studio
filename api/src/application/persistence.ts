// Persistence ports (docs/solution-architecture.md §5.1). Routes, services, and jobs depend only on these
// interfaces; adapters in infrastructure/persistence/<adapter>/ implement them, and the composition root
// (server.ts) chooses one and registers it with setPersistence().
//
// Rules for every port:
// - Domain types only. No driver types, query objects, SQL, cursors, or driver-specific fields cross the
//   boundary in either direction.
// - Tenant-owned repositories take a TenantContext first and see only that tenant's records. A tenant's
//   records can be written only once the tenant exists (TenantRepository).
// - Platform repositories take no TenantContext and hold platform metadata, never member data:
//   TenantRepository. LicenseRepository is a deployment-wide store of the retired licensing model and is
//   removed in milestone 6.6.
// - Records are values: changing a record a repository returned, or one a caller passed in, never changes
//   what is stored. Lists come back in no particular order unless the method says otherwise.
// - `insertMany` is all or nothing: when one record is rejected, none is stored.
// - A guarantee a caller relies on is stated on the method, and every adapter must provide it. The shared
//   repository contract suite (api/test/contract/) tests these guarantees on every adapter.
import type { Branding } from '../branding.js';
import type {
  ClassWaitlistEntry,
  FacilityAsset,
  FacilityAssetStatus,
  MaintenanceTicket,
  Member,
  OrientationRequest,
  StudioClass,
  StudioDetails
} from '../types.js';
import type { TenantContext, TenantStatus, UserRole } from './tenancy.js';

// ---------------------------------------------------------------------------------------------------
// Records that only the API stores (the shared API/UI types are in types.ts)

export interface UserAccount {
  id: string;
  email: string;
  passwordHash: string;
  role: UserRole;
  memberId: string | null;
  studioId: string;
  createdAt: string;
  active: boolean;
}

export interface SessionRecord {
  tokenHash: string;
  csrfToken: string;
  userId: string;
  expiresAt: string;
}

export interface ClassBooking {
  id: string;
  /** reservationKey(memberId, classId): one booking per member and class. */
  bookingKey: string;
  classId: string;
  memberId: string;
  cancellationStarted: boolean;
  createdAt: string;
}

export interface AccessPassRecord {
  memberId: string;
  tokenHash: string;
  expiresAt: string;
  consumed: boolean;
}

export interface EnrollmentRecord {
  id: string;
  memberId: string;
  studioId: string;
  channel: string;
  planId: string;
  status: string;
  identityReview: Record<string, unknown>;
  payment: Record<string, unknown>;
  createdAt: string;
  [field: string]: unknown;
}

/** A customer of the platform: one studio business. Platform metadata only (Pillar 8 §4). */
export interface TenantRecord {
  id: string;
  /** Unique, URL-safe name used in public addresses (/t/{slug}). */
  slug: string;
  name: string;
  status: TenantStatus;
  createdAt: string;
}

/** The key that makes a member's booking, or waitlist entry, unique per class. */
export function reservationKey(memberId: string, classId: string): string {
  return `${memberId}:${classId}`;
}

// ---------------------------------------------------------------------------------------------------
// Repositories

/** Platform repository: every tenant's metadata. Reachable only from platform and system use cases. */
export interface TenantRepository {
  list(): Promise<TenantRecord[]>;
  findById(id: string): Promise<TenantRecord | null>;
  /** Rejects a tenant whose id or slug is taken. */
  insert(tenant: TenantRecord): Promise<void>;
}

export interface MemberRepository {
  list(ctx: TenantContext): Promise<Member[]>;
  findById(ctx: TenantContext, id: string): Promise<Member | null>;
  findByIds(ctx: TenantContext, ids: readonly string[]): Promise<Member[]>;
  count(ctx: TenantContext): Promise<number>;
  /** Rejects a second member with the same id. */
  insert(ctx: TenantContext, member: Member): Promise<void>;
  insertMany(ctx: TenantContext, members: readonly Member[]): Promise<void>;
  /** Replaces the stored member that has the same id; does nothing when there is none. */
  save(ctx: TenantContext, member: Member): Promise<void>;
  /** False when there was no such member. */
  delete(ctx: TenantContext, id: string): Promise<boolean>;
  deleteAll(ctx: TenantContext): Promise<void>;
}

/** The tenant's studio profile: one record per tenant. */
export interface StudioRepository {
  get(ctx: TenantContext): Promise<StudioDetails | null>;
  list(ctx: TenantContext): Promise<StudioDetails[]>;
  count(ctx: TenantContext): Promise<number>;
  insert(ctx: TenantContext, studio: StudioDetails): Promise<StudioDetails>;
  /** Replaces the tenant's studio record; does nothing when there is none. */
  save(ctx: TenantContext, studio: StudioDetails): Promise<void>;
  deleteAll(ctx: TenantContext): Promise<void>;
}

export interface ClassRepository {
  list(ctx: TenantContext, filter?: { category?: string }): Promise<StudioClass[]>;
  findById(ctx: TenantContext, id: string): Promise<StudioClass | null>;
  /** Atomically takes one spot. False, and nothing changes, when the class is full or missing. */
  reserveSpot(ctx: TenantContext, id: string): Promise<boolean>;
  /** Atomically gives one spot back. False, and nothing changes, when the class is already at capacity or missing. */
  releaseSpot(ctx: TenantContext, id: string): Promise<boolean>;
  count(ctx: TenantContext): Promise<number>;
  /** Rejects a class whose id is taken. */
  insertMany(ctx: TenantContext, classes: readonly StudioClass[]): Promise<void>;
  deleteAll(ctx: TenantContext): Promise<void>;
}

export interface ClassBookingRepository {
  list(ctx: TenantContext): Promise<ClassBooking[]>;
  listForMember(ctx: TenantContext, memberId: string): Promise<ClassBooking[]>;
  findForMember(ctx: TenantContext, memberId: string, classId: string): Promise<ClassBooking | null>;
  count(ctx: TenantContext): Promise<number>;
  /** Rejects a second booking with the same bookingKey. */
  insert(ctx: TenantContext, booking: ClassBooking): Promise<void>;
  delete(ctx: TenantContext, id: string): Promise<void>;
  /**
   * Atomically marks the booking as being cancelled. False when another request already claimed it, or there
   * is no such booking. A claim made in a unit of work that fails is undone with it.
   */
  claimCancellation(ctx: TenantContext, id: string): Promise<boolean>;
  deleteAll(ctx: TenantContext): Promise<void>;
}

export interface ClassWaitlistRepository {
  list(ctx: TenantContext): Promise<ClassWaitlistEntry[]>;
  /** Entries still waiting for the class, oldest first. */
  listWaiting(ctx: TenantContext, classId: string): Promise<ClassWaitlistEntry[]>;
  listWaitingForMember(ctx: TenantContext, memberId: string): Promise<ClassWaitlistEntry[]>;
  /** The member's entry for the class, whatever its status. */
  findForMember(ctx: TenantContext, memberId: string, classId: string): Promise<ClassWaitlistEntry | null>;
  count(ctx: TenantContext): Promise<number>;
  /** Rejects a second entry with the same waitlistKey. */
  insert(ctx: TenantContext, entry: ClassWaitlistEntry): Promise<void>;
  markCancelled(ctx: TenantContext, id: string, cancelledAt: string): Promise<void>;
  markPromoted(ctx: TenantContext, id: string, promotedAt: string): Promise<void>;
  setPosition(ctx: TenantContext, id: string, position: number): Promise<void>;
  deleteAll(ctx: TenantContext): Promise<void>;
}

export interface EnrollmentRepository {
  list(ctx: TenantContext): Promise<EnrollmentRecord[]>;
  findByMember(ctx: TenantContext, memberId: string): Promise<EnrollmentRecord | null>;
  count(ctx: TenantContext): Promise<number>;
  /** Rejects a second enrollment with the same id or for the same member. */
  insert(ctx: TenantContext, enrollment: EnrollmentRecord): Promise<void>;
  /** Replaces the stored enrollment that has the same id; does nothing when there is none. */
  save(ctx: TenantContext, enrollment: EnrollmentRecord): Promise<void>;
  delete(ctx: TenantContext, id: string): Promise<void>;
  deleteAll(ctx: TenantContext): Promise<void>;
}

export interface UserRepository {
  list(ctx: TenantContext): Promise<UserAccount[]>;
  listByRoles(ctx: TenantContext, roles: readonly UserRole[]): Promise<UserAccount[]>;
  findById(ctx: TenantContext, id: string): Promise<UserAccount | null>;
  findActiveById(ctx: TenantContext, id: string): Promise<UserAccount | null>;
  /** Emails are stored lower-case; pass a normalized email. */
  findByEmail(ctx: TenantContext, email: string): Promise<UserAccount | null>;
  findActiveByEmail(ctx: TenantContext, email: string): Promise<UserAccount | null>;
  findByMemberId(ctx: TenantContext, memberId: string): Promise<UserAccount | null>;
  count(ctx: TenantContext): Promise<number>;
  /** Rejects a second account with the same id or email. */
  insert(ctx: TenantContext, user: UserAccount): Promise<void>;
  /** Replaces the stored account that has the same id; does nothing when there is none. Rejects an email another account has. */
  save(ctx: TenantContext, user: UserAccount): Promise<void>;
  delete(ctx: TenantContext, id: string): Promise<void>;
}

export interface SessionRepository {
  /** Rejects a second session with the same token hash. */
  insert(ctx: TenantContext, session: SessionRecord): Promise<void>;
  findByTokenHash(ctx: TenantContext, tokenHash: string): Promise<SessionRecord | null>;
  deleteByTokenHash(ctx: TenantContext, tokenHash: string): Promise<void>;
  deleteForUser(ctx: TenantContext, userId: string): Promise<void>;
  /** Removes the user's sessions that expired before `now` (an ISO timestamp). */
  deleteExpiredForUser(ctx: TenantContext, userId: string, now: string): Promise<void>;
}

/** Per-tenant settings and secrets. */
export interface TenantSettingsRepository {
  /** The saved branding, or null when the tenant has never saved any. */
  getBranding(ctx: TenantContext): Promise<Partial<Branding> | null>;
  saveBranding(ctx: TenantContext, branding: Branding): Promise<void>;
  /** The hex-encoded access-pass signing key, or null when none was created yet. */
  getAccessPassKey(ctx: TenantContext): Promise<string | null>;
  /** Stores the key. Rejects when a key already exists, so concurrent creators agree on one key. */
  insertAccessPassKey(ctx: TenantContext, key: string): Promise<void>;
  deleteAccessPassKey(ctx: TenantContext): Promise<void>;
}

/** Deployment-wide license state of the retired self-hosted model (removed in milestone 6.6). */
export interface LicenseRepository {
  getLegacyLicense(): Promise<unknown>;
  saveLegacyLicense(license: unknown): Promise<void>;
  getSignedLicense(): Promise<unknown>;
  saveSignedLicense(file: unknown, importedAt: string): Promise<void>;
}

export interface AccessPassRepository {
  count(ctx: TenantContext): Promise<number>;
  /** Stores the member's current pass, replacing any earlier one, as not yet consumed. */
  issue(ctx: TenantContext, pass: Omit<AccessPassRecord, 'consumed'>): Promise<void>;
  findUnconsumed(ctx: TenantContext, memberId: string, tokenHash: string): Promise<AccessPassRecord | null>;
  /** Atomically consumes the pass. False when it was already consumed (or replaced). */
  consume(ctx: TenantContext, memberId: string, tokenHash: string): Promise<boolean>;
  deleteAll(ctx: TenantContext): Promise<void>;
}

export interface FacilityAssetRepository {
  list(ctx: TenantContext): Promise<FacilityAsset[]>;
  findById(ctx: TenantContext, id: string): Promise<FacilityAsset | null>;
  count(ctx: TenantContext): Promise<number>;
  /** Rejects an asset whose id or tag code is taken. */
  insertMany(ctx: TenantContext, assets: readonly FacilityAsset[]): Promise<void>;
  setStatus(ctx: TenantContext, id: string, status: FacilityAssetStatus, updatedAt: string): Promise<void>;
  deleteAll(ctx: TenantContext): Promise<void>;
}

export interface MaintenanceTicketRepository {
  list(ctx: TenantContext): Promise<MaintenanceTicket[]>;
  findById(ctx: TenantContext, id: string): Promise<MaintenanceTicket | null>;
  count(ctx: TenantContext): Promise<number>;
  /** Rejects a ticket whose id is taken. */
  insert(ctx: TenantContext, ticket: MaintenanceTicket): Promise<void>;
  insertMany(ctx: TenantContext, tickets: readonly MaintenanceTicket[]): Promise<void>;
  /** Sets the given fields and leaves the others unchanged; does nothing when there is no such ticket. */
  update(ctx: TenantContext, id: string, changes: Partial<MaintenanceTicket>): Promise<void>;
  deleteAll(ctx: TenantContext): Promise<void>;
}

export interface OrientationRequestRepository {
  list(ctx: TenantContext): Promise<OrientationRequest[]>;
  listForMember(ctx: TenantContext, memberId: string): Promise<OrientationRequest[]>;
  findPendingForMember(ctx: TenantContext, memberId: string): Promise<OrientationRequest | null>;
  /** The pending request with this id; with `memberId`, only when it belongs to that member. */
  findPending(ctx: TenantContext, id: string, memberId?: string): Promise<OrientationRequest | null>;
  /** Rejects a request whose id is taken. */
  insert(ctx: TenantContext, request: OrientationRequest): Promise<void>;
  /** Replaces the stored request that has the same id; does nothing when there is none. */
  save(ctx: TenantContext, request: OrientationRequest): Promise<void>;
  deleteForMember(ctx: TenantContext, memberId: string): Promise<void>;
  deleteAll(ctx: TenantContext): Promise<void>;
}

export interface Repositories {
  tenants: TenantRepository;
  members: MemberRepository;
  studio: StudioRepository;
  classes: ClassRepository;
  classBookings: ClassBookingRepository;
  classWaitlist: ClassWaitlistRepository;
  enrollments: EnrollmentRepository;
  users: UserRepository;
  sessions: SessionRepository;
  settings: TenantSettingsRepository;
  license: LicenseRepository;
  accessPasses: AccessPassRepository;
  facilityAssets: FacilityAssetRepository;
  maintenanceTickets: MaintenanceTicketRepository;
  orientationRequests: OrientationRequestRepository;
}

// ---------------------------------------------------------------------------------------------------
// Unit of work and the persistence adapter

/**
 * Groups a multi-record change. Use the repositories passed to `work`, not repositories(), inside it.
 *
 * - Units of work for the same tenant never interleave: each one sees the effects of those before it.
 * - The repositories passed to `work` serve only the tenant of `ctx`.
 * - Atomicity: every adapter commits all of the work or none of it, including writes to the
 *   deployment-wide LicenseRepository. Work that fails must rethrow, so the adapter rolls back.
 * - A unit of work started inside another one is rejected.
 */
export interface UnitOfWork {
  run<T>(ctx: TenantContext, work: (repos: Repositories) => Promise<T>): Promise<T>;
}

export interface Persistence {
  /** Short storage name, reported by support diagnostics. */
  readonly name: string;
  /** One-line description, reported by the health check. */
  readonly description: string;
  /** Where the data lives, for startup logs. */
  readonly location: string;
  readonly repositories: Repositories;
  readonly unitOfWork: UnitOfWork;
  /** Prepares the store (indexes, migrations) before the API serves requests. Safe to run again. */
  init(): Promise<void>;
  /** Releases connections. The adapter cannot be used afterwards. */
  close(): Promise<void>;
}

// ---------------------------------------------------------------------------------------------------
// Registry: the composition root registers the adapter; everything else reads it from here.

let active: Persistence | null = null;

export function setPersistence(persistence: Persistence): void {
  active = persistence;
}

export function getPersistence(): Persistence {
  if (!active) throw new Error('Persistence is not configured: the composition root must call setPersistence() first');
  return active;
}

export function repositories(): Repositories {
  return getPersistence().repositories;
}

export function unitOfWork(): UnitOfWork {
  return getPersistence().unitOfWork;
}
