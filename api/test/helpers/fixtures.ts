import { randomInt, randomUUID } from 'node:crypto';
import { expect } from 'vitest';
import { ApiClient, signIn } from './client.js';
import { ADMIN } from './server.js';

/** Any running API: a child-process TestServer or an in-process server. */
export interface ApiServer {
  baseUrl: string;
}

export const MEMBER_PASSWORD = 'suite-member-password-1';
export const STAFF_PASSWORD = 'suite-staff-password-1';

/** The API computes "today" in UTC. */
export function todayUtc(): string {
  return new Date().toISOString().slice(0, 10);
}

export function addDays(dateText: string, days: number): string {
  const date = new Date(`${dateText}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

export function uniqueEmail(prefix: string): string {
  return `${prefix}-${randomUUID().slice(0, 8)}@suite.test`;
}

export function enrollmentBody(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const tag = randomUUID().slice(0, 6);
  const name = `Suite Member ${tag}`;
  return {
    name,
    email: uniqueEmail('member'),
    // A random phone keeps the duplicate-identity check (phone + similar name) from flagging test members.
    phone: `555${randomInt(1_000_000, 9_999_999)}`,
    planId: 'Gold',
    startDate: todayUtc(),
    dateOfBirth: '1990-04-12',
    parqResponses: { heartCondition: false, chestPain: false, medicalAdvice: false, boneOrJointCondition: false },
    waiverAccepted: true,
    contractAccepted: true,
    signerName: name,
    password: MEMBER_PASSWORD,
    channel: 'WEB',
    ...overrides
  };
}

export interface EnrolledMember {
  memberId: string;
  email: string;
  /** Signed in as the new member: self-enrollment starts a session. */
  client: ApiClient;
}

export async function enrollMember(server: ApiServer, overrides: Record<string, unknown> = {}): Promise<EnrolledMember> {
  const client = new ApiClient(server.baseUrl);
  const body = enrollmentBody(overrides);
  const response = await client.post('/api/enrollments', body);
  expect(response.status, response.text).toBe(201);
  return { memberId: response.body.data.memberId, email: String(body.email), client };
}

export async function activateMember(admin: ApiClient, memberId: string): Promise<void> {
  const response = await admin.post(`/api/members/${memberId}/activate`, { offlinePaymentConfirmed: true });
  expect(response.status, response.text).toBe(200);
}

/** Enrolls a member and records offline payment so the membership is active and paid. */
export async function activeMember(server: ApiServer, admin: ApiClient, overrides: Record<string, unknown> = {}): Promise<EnrolledMember> {
  const member = await enrollMember(server, overrides);
  await activateMember(admin, member.memberId);
  return member;
}

export function signInAdmin(server: ApiServer): Promise<ApiClient> {
  return signIn(server.baseUrl, ADMIN.email, ADMIN.password);
}

export async function createStaff(server: ApiServer, admin: ApiClient, role: 'staff' | 'franchise-owner' = 'staff'): Promise<{ id: string; email: string; client: ApiClient }> {
  const email = uniqueEmail(role);
  const response = await admin.post('/api/auth/users', { email, password: STAFF_PASSWORD, role });
  expect(response.status, response.text).toBe(201);
  return { id: response.body.data.id, email, client: await signIn(server.baseUrl, email, STAFF_PASSWORD) };
}

const STARTER_FEATURES = ['member-directory', 'class-booking', 'brand-customization'];

/** Writes the development-only unsigned license (allowed outside production without LICENSE_PUBLIC_KEY). */
export async function setLicense(admin: ApiClient, overrides: Record<string, unknown> = {}) {
  const response = await admin.put('/api/license', {
    sku: 'STARTER',
    customerName: 'Suite Studio',
    status: 'active',
    expiresAt: `${addDays(todayUtc(), 365)}T00:00:00.000Z`,
    gracePeriodDays: 7,
    maxStudios: 1,
    maxMembers: 500,
    features: STARTER_FEATURES,
    ...overrides
  });
  expect(response.status, response.text).toBe(200);
  return response.body.data;
}
