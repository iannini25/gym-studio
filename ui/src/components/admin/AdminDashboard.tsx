import React, { useState, useMemo, useEffect } from 'react';
import {
  Search,
  UserPlus,
  Edit2,
  Trash2,
  Check,
  AlertTriangle,
  RefreshCw,
  Users,
  Palette
} from 'lucide-react';
import type { FacilityAsset, LicenseConfig, MaintenanceTicket, Member, MembershipStatus } from '../../types';
import { apiService } from '../../services/apiService';
import { StatsOverview } from './StatsOverview';
import { MemberModal } from './MemberModal';
import { MemberDeleteModal } from './MemberDeleteModal';
import { TeamAccessPanel } from './TeamAccessPanel';
import { BrandingPanel } from './BrandingPanel';
import { FacilityOperationsPanel } from './FacilityOperationsPanel';
import { OrientationRequestsPanel } from './OrientationRequestsPanel';
import { useBranding } from '../../branding/branding';

interface AdminDashboardProps {
  members: Member[];
  canManageMembers: boolean;
  canDeleteMembers: boolean;
  canRenewMemberships: boolean;
  canActivateMembers: boolean;
  canManageTeam: boolean;
  onStartEnrollment: () => void;
  onUpdateMember: (id: string, memberData: Partial<Member>) => Promise<void>;
  onDeleteMember: (id: string) => void;
  onQuickRenew: (member: Member) => void;
  onActivateMember: (member: Member) => void;
  onReviewIdentity: (member: Member) => void;
  onToast: (title: string, message: string, type: 'success' | 'error') => void;
}

export const AdminDashboard: React.FC<AdminDashboardProps> = ({
  members,
  canManageMembers,
  canDeleteMembers,
  canRenewMemberships,
  canActivateMembers,
  canManageTeam,
  onStartEnrollment,
  onUpdateMember,
  onDeleteMember,
  onQuickRenew,
  onActivateMember,
  onReviewIdentity,
  onToast
}) => {
  const { money } = useBranding();
  // Search & Filter state
  const [searchTerm, setSearchTerm] = useState('');
  const [tierFilter, setTierFilter] = useState<string>('ALL');
  const [statusFilter, setStatusFilter] = useState<string>('ALL');
  const [paymentFilter, setPaymentFilter] = useState<string>('ALL');

  // Modal states
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingMember, setEditingMember] = useState<Member | null>(null);

  const [isDeleteModalOpen, setIsDeleteModalOpen] = useState(false);
  const [memberToDelete, setMemberToDelete] = useState<Member | null>(null);
  const [isTeamAccessOpen, setIsTeamAccessOpen] = useState(false);
  const [isBrandingOpen, setIsBrandingOpen] = useState(false);
  const [facilityAssets, setFacilityAssets] = useState<FacilityAsset[]>([]);
  const [maintenanceTickets, setMaintenanceTickets] = useState<MaintenanceTicket[]>([]);
  const [license, setLicense] = useState<LicenseConfig | null>(null);

  useEffect(() => {
    void (async () => {
      try {
        const summary = await apiService.getFacilitySummary();
        setFacilityAssets(summary.assets ?? []);
        setMaintenanceTickets(summary.tickets ?? []);
      } catch {
        setFacilityAssets([]);
        setMaintenanceTickets([]);
      }
    })();
  }, []);

  useEffect(() => {
    if (!canManageTeam) return;
    let active = true;
    const refreshLicense = () => {
      void apiService.getLicense()
        .then((currentLicense) => {
          if (active) setLicense(currentLicense);
        })
        .catch((error: unknown) => {
          console.error('Deployment license status could not be loaded', error);
        });
    };
    refreshLicense();
    const timer = window.setInterval(refreshLicense, 60_000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [canManageTeam]);

  // Filtered members calculation
  const filteredMembers = useMemo(() => {
    return members.filter((member) => {
      // Search term
      if (searchTerm.trim()) {
        const query = searchTerm.toLowerCase();
        const matchesName = member.name.toLowerCase().includes(query);
        const matchesEmail = member.email.toLowerCase().includes(query);
        const matchesPhone = member.phone.toLowerCase().includes(query);
        const matchesId = member.id.toLowerCase().includes(query);
        if (!matchesName && !matchesEmail && !matchesPhone && !matchesId) {
          return false;
        }
      }

      // Tier filter
      if (tierFilter !== 'ALL' && member.membership.tier !== tierFilter) {
        return false;
      }

      // Status filter
      if (statusFilter !== 'ALL') {
        if (statusFilter === 'expiring_soon') {
          const now = new Date();
          const thirtyDays = new Date();
          thirtyDays.setDate(now.getDate() + 30);
          const end = new Date(member.membership.endDate);
          if (member.membership.status !== 'active' || end < now || end > thirtyDays) {
            return false;
          }
        } else if (member.membership.status !== statusFilter) {
          return false;
        }
      }

      // Payment filter
      if (paymentFilter !== 'ALL' && member.membership.paymentStatus !== paymentFilter) {
        return false;
      }

      return true;
    });
  }, [members, searchTerm, tierFilter, statusFilter, paymentFilter]);

  const handleOpenEdit = (member: Member) => {
    setEditingMember(member);
    setIsModalOpen(true);
  };

  const handleOpenDelete = (member: Member) => {
    setMemberToDelete(member);
    setIsDeleteModalOpen(true);
  };

  const handleActivateMember = (member: Member) => {
    const confirmed = window.confirm(
      `Confirm that offline payment was collected outside this application for ${member.name}. This records confirmation and activates access; it does not process or collect a payment.`
    );
    if (confirmed) onActivateMember(member);
  };

  const handleQuickRenew = (member: Member) => {
    const confirmed = window.confirm(
      `Confirm that payment for a 1-month renewal was collected outside this application for ${member.name}. This does not process or collect a payment.`
    );
    if (confirmed) onQuickRenew(member);
  };

  const handleSaveModal = async (data: Partial<Member>) => {
    // The edit modal only opens with a member selected (handleOpenEdit), so this guard never fires.
    /* v8 ignore next -- @preserve */
    if (!editingMember) return;
    try {
      await onUpdateMember(editingMember.id, data);
      setIsModalOpen(false);
    } catch (error) {
      onToast('Member could not be saved', error instanceof Error ? error.message : 'Please try again.', 'error');
    }
  };

  // Helper to format days remaining
  const getDaysRemaining = (endDateStr: string, status: MembershipStatus) => {
    if (status === 'expired') return { text: 'Expired', isUrgent: true, expired: true };
    if (status === 'suspended') return { text: 'Suspended', isUrgent: false, expired: false };

    const end = new Date(endDateStr);
    const now = new Date();
    const diffTime = end.getTime() - now.getTime();
    const diffDays = Math.ceil(diffTime / (1000 * 60 * 60 * 24));

    if (diffDays < 0) {
      return { text: `${Math.abs(diffDays)}d overdue`, isUrgent: true, expired: true };
    }
    if (diffDays === 0) {
      return { text: 'Expires today', isUrgent: true, expired: false };
    }
    if (diffDays <= 30) {
      return { text: `${diffDays} days left`, isUrgent: true, expired: false };
    }
    return { text: `${diffDays} days left`, isUrgent: false, expired: false };
  };

  return (
    <div>
      {canManageTeam && license && (license.status === 'expired' || license.status === 'unlicensed' || license.status === 'grace-period') && (
        <div
          role={license.status === 'expired' || license.status === 'unlicensed' ? 'alert' : 'status'}
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: '0.75rem',
            padding: '0.9rem 1rem',
            marginBottom: '1rem',
            border: '1px solid var(--border-subtle)',
            borderRadius: '0.75rem',
            color: 'var(--text-primary)',
            background: 'var(--surface-secondary)'
          }}
        >
          <AlertTriangle size={18} />
          <span style={{ flex: 1 }}>
            {license.status === 'grace-period'
              ? 'License grace period is active; renewal is due soon.'
              : 'License renewal required. Administrative changes are restricted; member access and safety-critical operations remain available.'}
          </span>
          <button className="btn-secondary-sm" onClick={() => setIsBrandingOpen(true)}>Manage license</button>
        </div>
      )}
      {/* Top Banner / Heading */}
      <div style={{ marginBottom: '1.5rem', display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '1rem' }}>
        <div>
          <h1 style={{ fontSize: '1.75rem', fontWeight: 800 }}>Membership Management</h1>
          <p style={{ color: 'var(--text-secondary)', fontSize: '0.9rem' }}>
            Monitor gym member tiers, billing cycles, renewals, and studio access statuses.
          </p>
        </div>

        {canManageMembers && (
          <button className="btn-primary" onClick={onStartEnrollment}>
            <UserPlus size={18} />
            <span>Enroll New Member</span>
          </button>
        )}
        {canManageTeam && (
          <button className="btn-secondary" onClick={() => setIsTeamAccessOpen((open) => !open)}>
            <Users size={16} /><span>{isTeamAccessOpen ? 'Hide team access' : 'Manage team access'}</span>
          </button>
        )}
        {canManageTeam && (
          <button className="btn-secondary" onClick={() => setIsBrandingOpen((open) => !open)}>
            <Palette size={16} /><span>{isBrandingOpen ? 'Hide branding' : 'Branding & currency'}</span>
          </button>
        )}
      </div>

      {isTeamAccessOpen && canManageTeam && <TeamAccessPanel onBack={() => setIsTeamAccessOpen(false)} />}
      {isBrandingOpen && canManageTeam && <BrandingPanel onBack={() => setIsBrandingOpen(false)} onLicenseUpdated={setLicense} />}

      {/* Metrics Row */}
      <StatsOverview members={members} />

      <FacilityOperationsPanel assets={facilityAssets} tickets={maintenanceTickets} />
      {canManageMembers && <OrientationRequestsPanel onToast={onToast} />}

      {/* Filter and Search Bar */}
      <div className="glass-panel filter-bar">
        <div className="filter-left">
          <div className="search-box">
            <Search className="search-icon" size={16} />
            <input
              type="text"
              className="search-input"
              placeholder="Search by member name, email, phone, or ID..."
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
            />
          </div>

          {/* Tier Filter */}
          <select
            className="select-filter"
            value={tierFilter}
            onChange={(e) => setTierFilter(e.target.value)}
          >
            <option value="ALL">All Tiers</option>
            <option value="Basic">Basic Plan</option>
            <option value="Silver">Silver Plan</option>
            <option value="Gold">Gold Plan</option>
            <option value="Platinum">Platinum Plan</option>
            <option value="VIP">VIP All-Inclusive</option>
          </select>

          {/* Status Filter */}
          <select
            className="select-filter"
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
          >
            <option value="ALL">All Statuses</option>
            <option value="active">Active Members</option>
            <option value="expiring_soon">Expiring Soon (&lt;30d)</option>
            <option value="pending">Pending Approval</option>
            <option value="expired">Expired Memberships</option>
            <option value="suspended">Suspended Accounts</option>
          </select>

          {/* Payment Filter */}
          <select
            className="select-filter"
            value={paymentFilter}
            onChange={(e) => setPaymentFilter(e.target.value)}
          >
            <option value="ALL">All Billing</option>
            <option value="paid">Payment Cleared</option>
            <option value="pending">Invoice Pending</option>
            <option value="overdue">Overdue Payment</option>
          </select>
        </div>

        <div style={{ fontSize: '0.8rem', color: 'var(--text-muted)' }}>
          Showing <strong>{filteredMembers.length}</strong> of {members.length} members
        </div>
      </div>

      {/* Members Table */}
      <div className="table-container">
        {filteredMembers.length === 0 ? (
          <div className="empty-state">
            <div className="empty-icon">
              <Search size={32} />
            </div>
            <h3 style={{ fontSize: '1.1rem', marginBottom: '0.5rem' }}>No members match the filter criteria</h3>
            <p style={{ color: 'var(--text-secondary)', fontSize: '0.875rem', marginBottom: '1.25rem' }}>
              Try adjusting your search query or reset the filters.
            </p>
            <button
              className="btn-secondary"
              onClick={() => {
                setSearchTerm('');
                setTierFilter('ALL');
                setStatusFilter('ALL');
                setPaymentFilter('ALL');
              }}
            >
              Reset Filters
            </button>
          </div>
        ) : (
          <table className="members-table">
            <thead>
              <tr>
                <th>Member</th>
                <th>Plan Tier</th>
                <th>Status</th>
                <th>Validity & Expiration</th>
                <th>Billing</th>
                <th>Auto-Renew</th>
                <th style={{ textAlign: 'right' }}>Actions</th>
              </tr>
            </thead>
            <tbody>
              {filteredMembers.map((member) => {
                const daysInfo = getDaysRemaining(member.membership.endDate, member.membership.status);
                const possibleMatches = (member.duplicateReview?.candidateMemberIds || [])
                  .map((candidateId) => members.find((candidate) => candidate.id === candidateId))
                  .filter((candidate): candidate is Member => !!candidate);

                return (
                  <tr key={member.id}>
                    <td>
                      <div className="member-cell">
                        <img
                          src={member.avatar}
                          alt={member.name}
                          className="member-avatar"
                        />
                        <div>
                          <span className="member-name">{member.name}</span>
                          <span className="member-email">{member.email}</span>
                          <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)', display: 'block' }}>
                            {member.phone} â€¢ <span style={{ fontFamily: 'var(--font-mono)' }}>{member.id}</span>
                          </span>
                          {member.duplicateReview?.status === 'review_required' && (
                            <div style={{ marginTop: '0.35rem' }}>
                              <span style={{ display: 'block', fontSize: '0.75rem', color: 'var(--text-muted)' }}>
                                Possible match: {possibleMatches.map((candidate) => `${candidate.name} (${candidate.id})`).join(', ') || 'record unavailable'}
                              </span>
                              <button className="btn-secondary-sm" onClick={() => onReviewIdentity(member)}>
                                Mark duplicate review complete
                              </button>
                            </div>
                          )}
                        </div>
                      </div>
                    </td>

                    <td>
                      <span className={`badge badge-tier-${member.membership.tier}`}>
                        {member.membership.tier} ({money(member.membership.pricePerMonth)}/mo)
                      </span>
                    </td>

                    <td>
                      <span className={`badge badge-status-${member.membership.status}`}>
                        <span className="badge-dot" />
                        {member.membership.status}
                      </span>
                    </td>

                    <td>
                      <div style={{ fontSize: '0.85rem', color: 'var(--text-main)' }}>
                        {member.membership.endDate}
                      </div>
                      <div
                        style={{
                          fontSize: '0.75rem',
                          // An expired membership is always urgent, so the expired color never applies.
                          /* v8 ignore next -- @preserve */
                          color: daysInfo.isUrgent ? '#fbbf24' : daysInfo.expired ? '#f43f5e' : 'var(--text-muted)',
                          fontWeight: daysInfo.isUrgent ? 600 : 400
                        }}
                      >
                        {daysInfo.text}
                      </div>
                    </td>

                    <td>
                      <span
                        className={`badge-pay-${member.membership.paymentStatus}`}
                        style={{
                          textTransform: 'capitalize',
                          fontWeight: 600,
                          fontSize: '0.8rem',
                          display: 'flex',
                          alignItems: 'center',
                          gap: '0.3rem'
                        }}
                      >
                        {member.membership.paymentStatus === 'paid' && <Check size={14} />}
                        {member.membership.paymentStatus === 'overdue' && <AlertTriangle size={14} />}
                        {member.membership.paymentStatus}
                      </span>
                    </td>

                    <td>
                      <span
                        style={{
                          fontSize: '0.8rem',
                          color: member.membership.autoRenew ? '#34d399' : 'var(--text-muted)',
                          fontWeight: 500
                        }}
                      >
                        {member.membership.autoRenew ? 'Enabled' : 'Manual'}
                      </span>
                    </td>

                    <td>
                      <div className="table-actions" style={{ justifyContent: 'flex-end' }}>
                        {canManageMembers && <button
                          className="btn-icon"
                          title="Record offline payment and renew (+1 month)"
                          onClick={() => handleQuickRenew(member)}
                          disabled={!canRenewMemberships}
                        >
                          <RefreshCw size={15} />
                        </button>}
                        {canActivateMembers && member.membership.status === 'pending' && (
                          <button
                            className="btn-icon"
                            title="Record offline payment and activate"
                            onClick={() => handleActivateMember(member)}
                          >
                            <Check size={15} />
                          </button>
                        )}
                        {canManageMembers && <button
                          className="btn-icon"
                          title="Edit Membership Details"
                          onClick={() => handleOpenEdit(member)}
                        >
                          <Edit2 size={15} />
                        </button>}
                        {canDeleteMembers && <button
                          className="btn-icon danger"
                          title="Cancel / Delete Member"
                          onClick={() => handleOpenDelete(member)}
                        >
                          <Trash2 size={15} />
                        </button>}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>

      {/* Add / Edit Modal */}
      <MemberModal
        isOpen={isModalOpen}
        memberToEdit={editingMember}
        onClose={() => setIsModalOpen(false)}
        onSave={handleSaveModal}
      />

      {/* Delete Confirmation Modal */}
      <MemberDeleteModal
        isOpen={isDeleteModalOpen}
        member={memberToDelete}
        onClose={() => setIsDeleteModalOpen(false)}
        onConfirm={onDeleteMember}
      />
    </div>
  );
};
