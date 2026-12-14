import {
  AlertTriangle,
  ChevronDown,
  ChevronUp,
  RefreshCw,
  Search,
  ShieldAlert,
  UserX,
  Users,
  Wifi,
  WifiOff,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import type {
  AdminParticipantView,
  AdminParticipantsResponse,
} from '../../contracts/api';
import { NimbusApiClient } from '../../lib/api-client';
import { formatDurationMs, formatScoreMilli } from '../../lib/match-rules';
import { Button } from '../ui/Button';

export interface ParticipantManagementPanelProps {
  readonly api: NimbusApiClient;
  readonly matchId: string;
  /** Incrementing counter from parent WS events to trigger lightweight refresh */
  readonly liveRefreshTick?: number;
  readonly onRevokeParticipant: (participantId: string, displayName: string) => Promise<void>;
}

export function ParticipantManagementPanel({
  api,
  matchId,
  liveRefreshTick = 0,
  onRevokeParticipant,
}: ParticipantManagementPanelProps) {
  const [data, setData] = useState<AdminParticipantsResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  // Search & filters
  const [query, setQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<'ALL' | 'CONNECTED' | 'DISCONNECTED' | 'REVOKED' | 'REMOVED'>('ALL');
  const [branchFilter, setBranchFilter] = useState('ALL');
  const [sectionFilter, setSectionFilter] = useState('ALL');
  const [teamFilter, setTeamFilter] = useState<'ALL' | 'A' | 'B'>('ALL');

  const [confirmRevokeId, setConfirmRevokeId] = useState<string | null>(null);
  const [confirmRemoveId, setConfirmRemoveId] = useState<string | null>(null);
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [removingId, setRemovingId] = useState<string | null>(null);
  const [showRejected, setShowRejected] = useState(false);

  const loadParticipants = useCallback(async () => {
    if (!matchId) return;
    setLoading(true);
    setError('');
    try {
      const response = await api.matchParticipants(matchId);
      setData(response);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load match participants.');
    } finally {
      setLoading(false);
    }
  }, [api, matchId]);

  useEffect(() => {
    void loadParticipants();
  }, [loadParticipants, liveRefreshTick]);

  const branches = useMemo(() => {
    const set = new Set<string>();
    for (const p of data?.participants ?? []) {
      if (p.branch) set.add(p.branch);
    }
    return [...set].sort();
  }, [data]);

  const sections = useMemo(() => {
    const set = new Set<string>();
    for (const p of data?.participants ?? []) {
      if (p.section) set.add(p.section);
    }
    return [...set].sort();
  }, [data]);

  const filtered = useMemo<readonly AdminParticipantView[]>(() => {
    const q = query.trim().toLowerCase();
    return (data?.participants ?? []).filter((p) => {
      if (statusFilter === 'REMOVED') {
        if (!p.removed) return false;
      } else {
        if (p.removed) return false;
        if (statusFilter !== 'ALL' && p.connectionStatus !== statusFilter) return false;
      }
      if (branchFilter !== 'ALL' && (p.branch ?? '') !== branchFilter) return false;
      if (sectionFilter !== 'ALL' && (p.section ?? '') !== sectionFilter) return false;
      if (teamFilter !== 'ALL' && p.teamId !== teamFilter) return false;
      if (!q) return true;
      return (
        p.studentId.toLowerCase().includes(q) ||
        p.displayName.toLowerCase().includes(q) ||
        (p.rollNumber ?? '').toLowerCase().includes(q)
      );
    });
  }, [data, query, statusFilter, branchFilter, sectionFilter, teamFilter]);

  async function handleConfirmRevoke(p: AdminParticipantView): Promise<void> {
    setRevokingId(p.participantId);
    try {
      await onRevokeParticipant(p.participantId, p.displayName);
      setConfirmRevokeId(null);
      await loadParticipants();
    } finally {
      setRevokingId(null);
    }
  }

  async function changeRemoval(p: AdminParticipantView, restore: boolean): Promise<void> {
    setRemovingId(p.participantId);
    setError('');
    try {
      if (restore) await api.restoreWaitingRoomParticipant(matchId, p.participantId);
      else await api.removeWaitingRoomParticipant(matchId, p.participantId);
      setConfirmRemoveId(null);
      await loadParticipants();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update participant access.');
    } finally {
      setRemovingId(null);
    }
  }

  return (
    <section className="space-y-4 rounded-3xl border border-slate-800/90 bg-[#0b1224]/90 p-5 sm:p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="flex items-center gap-2 font-display text-base font-bold text-white">
            <Users className="h-4 w-4 text-cyan-300" />
            Participant Management
          </h3>
          <p className="mt-0.5 text-xs text-slate-400">
            Live roster, connection telemetry, Student ID vs Roll Number verification, and session controls.
          </p>
        </div>
        <Button
          type="button"
          size="sm"
          variant="secondary"
          loading={loading}
          onClick={() => void loadParticipants()}
          leftIcon={<RefreshCw className="h-3.5 w-3.5" />}
        >
          Refresh
        </Button>
      </div>

      {/* Summary KPIs */}
      {data && (
        <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4 lg:grid-cols-6">
          <div className="rounded-2xl border border-slate-800 bg-[#070d1c] px-3.5 py-2.5">
            <p className="text-[10px] uppercase tracking-wider text-slate-400">Joined</p>
            <p className="mt-0.5 font-mono text-lg font-bold text-white tabular-nums">
              {data.summary.total}
              <span className="text-xs font-normal text-slate-500">/{data.maxParticipants}</span>
            </p>
          </div>
          <div className="rounded-2xl border border-slate-800 bg-[#070d1c] px-3.5 py-2.5">
            <p className="text-[10px] uppercase tracking-wider text-slate-400">Online</p>
            <p className="mt-0.5 font-mono text-lg font-bold text-emerald-300 tabular-nums">
              {data.summary.connected}
            </p>
          </div>
          <div className="rounded-2xl border border-slate-800 bg-[#070d1c] px-3.5 py-2.5">
            <p className="text-[10px] uppercase tracking-wider text-slate-400">Offline</p>
            <p className="mt-0.5 font-mono text-lg font-bold text-amber-300 tabular-nums">
              {data.summary.disconnected}
            </p>
          </div>
          <div className="rounded-2xl border border-slate-800 bg-[#070d1c] px-3.5 py-2.5">
            <p className="text-[10px] uppercase tracking-wider text-slate-400">Revoked</p>
            <p className="mt-0.5 font-mono text-lg font-bold text-rose-300 tabular-nums">
              {data.summary.revoked}
            </p>
          </div>
          {data.gameType === 'TUG_OF_WAR' && (
            <>
              <div className="rounded-2xl border border-cyan-500/25 bg-cyan-500/8 px-3.5 py-2.5">
                <p className="text-[10px] uppercase tracking-wider text-cyan-200">Team A</p>
                <p className="mt-0.5 font-mono text-lg font-bold text-cyan-200 tabular-nums">
                  {data.summary.teamACount}/5
                </p>
              </div>
              <div className="rounded-2xl border border-amber-500/25 bg-amber-500/8 px-3.5 py-2.5">
                <p className="text-[10px] uppercase tracking-wider text-amber-200">Team B</p>
                <p className="mt-0.5 font-mono text-lg font-bold text-amber-200 tabular-nums">
                  {data.summary.teamBCount}/5
                </p>
              </div>
            </>
          )}
        </div>
      )}

      {/* Search & Filter Controls */}
      <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-5">
        <div className="relative sm:col-span-2">
          <Search className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-slate-500" />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search Student ID, name, or roll number…"
            className="w-full rounded-xl border border-slate-700/80 bg-[#070c1b] py-2 pr-3 pl-9 text-xs text-white placeholder:text-slate-500 outline-none focus:border-cyan-400"
          />
        </div>

        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value as typeof statusFilter)}
          aria-label="Filter by connection status"
          className="rounded-xl border border-slate-700/80 bg-[#070c1b] px-3 py-2 text-xs text-slate-200 outline-none focus:border-cyan-400"
        >
          <option value="ALL">All Statuses</option>
          <option value="CONNECTED">Online Only</option>
          <option value="DISCONNECTED">Offline Only</option>
          <option value="REVOKED">Revoked Only</option>
          <option value="REMOVED">Removed Only</option>
        </select>

        {branches.length > 0 && (
          <select
            value={branchFilter}
            onChange={(e) => setBranchFilter(e.target.value)}
            aria-label="Filter by branch"
            className="rounded-xl border border-slate-700/80 bg-[#070c1b] px-3 py-2 text-xs text-slate-200 outline-none focus:border-cyan-400"
          >
            <option value="ALL">All Branches</option>
            {branches.map((b) => (
              <option key={b} value={b}>
                {b}
              </option>
            ))}
          </select>
        )}

        {sections.length > 0 && (
          <select
            value={sectionFilter}
            onChange={(e) => setSectionFilter(e.target.value)}
            aria-label="Filter by section"
            className="rounded-xl border border-slate-700/80 bg-[#070c1b] px-3 py-2 text-xs text-slate-200 outline-none focus:border-cyan-400"
          >
            <option value="ALL">All Sections</option>
            {sections.map((s) => (
              <option key={s} value={s}>
                Section {s}
              </option>
            ))}
          </select>
        )}

        {data?.gameType === 'TUG_OF_WAR' && (
          <select
            value={teamFilter}
            onChange={(e) => setTeamFilter(e.target.value as typeof teamFilter)}
            aria-label="Filter by team"
            className="rounded-xl border border-slate-700/80 bg-[#070c1b] px-3 py-2 text-xs text-slate-200 outline-none focus:border-cyan-400"
          >
            <option value="ALL">All Teams</option>
            <option value="A">Team A</option>
            <option value="B">Team B</option>
          </select>
        )}
      </div>

      {error && (
        <div className="flex items-center gap-2 rounded-xl border border-rose-500/40 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-200">
          <AlertTriangle className="h-4 w-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {/* Participant Table */}
      <div className="overflow-x-auto rounded-2xl border border-slate-800 bg-[#070c1b]">
        <table className="w-full min-w-[680px] text-left text-xs">
          <thead className="border-b border-slate-800 text-[10px] uppercase tracking-wider text-slate-400">
            <tr>
              <th className="px-3.5 py-2.5">Student ID</th>
              <th className="px-3.5 py-2.5">Name</th>
              <th className="px-3.5 py-2.5">Roll No.</th>
              <th className="px-3.5 py-2.5">Branch / Sec</th>
              {data?.gameType === 'TUG_OF_WAR' && <th className="px-3.5 py-2.5">Team</th>}
              <th className="px-3.5 py-2.5">Score</th>
              <th className="px-3.5 py-2.5">Status</th>
              <th className="px-3.5 py-2.5 text-right">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-800/70 text-slate-200">
            {filtered.map((p) => (
              <tr key={p.participantId} className="hover:bg-slate-900/50">
                <td className="px-3.5 py-2.5 font-mono text-cyan-200">{p.studentId}</td>
                <td className="px-3.5 py-2.5 font-medium text-white">
                  <div>{p.displayName}</div>
                  {p.tabSwitchCount > 0 && (
                    <span className="text-[10px] text-amber-300">
                      {p.tabSwitchCount} visibility change{p.tabSwitchCount === 1 ? '' : 's'}
                    </span>
                  )}
                </td>
                <td className="px-3.5 py-2.5 font-mono text-slate-400">{p.rollNumber ?? '—'}</td>
                <td className="px-3.5 py-2.5 text-slate-300">
                  {[p.branch, p.section].filter(Boolean).join(' / ') || '—'}
                </td>
                {data?.gameType === 'TUG_OF_WAR' && (
                  <td className="px-3.5 py-2.5 font-mono font-semibold">
                    {p.teamId === 'A' ? (
                      <span className="text-cyan-300">Team A</span>
                    ) : p.teamId === 'B' ? (
                      <span className="text-amber-300">Team B</span>
                    ) : (
                      '—'
                    )}
                  </td>
                )}
                <td className="px-3.5 py-2.5 font-mono tabular-nums">
                  <div className="font-semibold text-white">{formatScoreMilli(p.scoreMilli)}</div>
                  <div className="text-[10px] text-slate-400">
                    {p.correctCount}✓ {p.wrongCount}✕ · {formatDurationMs(p.totalAnswerTimeMs)}
                  </div>
                </td>
                <td className="px-3.5 py-2.5">
                  {p.connectionStatus === 'CONNECTED' ? (
                    <span className="inline-flex items-center gap-1.5 text-emerald-300">
                      <Wifi className="h-3.5 w-3.5" /> Online
                    </span>
                  ) : p.connectionStatus === 'REVOKED' ? (
                    <span className="inline-flex items-center gap-1.5 text-rose-300">
                      <UserX className="h-3.5 w-3.5" /> Revoked
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1.5 text-amber-300">
                      <WifiOff className="h-3.5 w-3.5" /> Offline
                    </span>
                  )}
                </td>
                <td className="px-3.5 py-2.5 text-right">
                  {p.removed ? (
                    <Button type="button" size="sm" variant="secondary" loading={removingId === p.participantId}
                      disabled={data?.status !== 'LOBBY' || removingId !== null}
                      onClick={() => void changeRemoval(p, true)}>Restore</Button>
                  ) : p.connectionStatus === 'REVOKED' ? (
                    <span className="text-[11px] text-slate-500">Session revoked</span>
                  ) : data?.status === 'LOBBY' ? (
                    <Button type="button" size="sm" variant="danger" loading={removingId === p.participantId}
                      disabled={removingId !== null}
                      onClick={() => setConfirmRemoveId(p.participantId)}>Remove</Button>
                  ) : confirmRevokeId === p.participantId ? (
                    <div className="inline-flex items-center gap-1.5">
                      <Button
                        type="button"
                        size="sm"
                        variant="danger"
                        loading={revokingId === p.participantId}
                        onClick={() => void handleConfirmRevoke(p)}
                      >
                        Confirm
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        onClick={() => setConfirmRevokeId(null)}
                      >
                        Cancel
                      </Button>
                    </div>
                  ) : (
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      onClick={() => setConfirmRevokeId(p.participantId)}
                      leftIcon={<UserX className="h-3.5 w-3.5" />}
                    >
                      Revoke
                    </Button>
                  )}
                </td>
              </tr>
            ))}

            {filtered.length === 0 && (
              <tr>
                <td
                  colSpan={data?.gameType === 'TUG_OF_WAR' ? 8 : 7}
                  className="px-4 py-8 text-center text-xs text-slate-400"
                >
                  {data && data.participants.length === 0
                    ? 'No participants have joined this competition yet.'
                    : 'No participants match the current search and filters.'}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {/* Accessible waiting-room removal confirmation */}
      {confirmRemoveId && data?.status === 'LOBBY' && (() => {
        const participant = data.participants.find((item) => item.participantId === confirmRemoveId);
        if (!participant) return null;
        return (
          <div
            className="fixed inset-0 z-[100] flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm"
            onKeyDown={(event) => {
              if (event.key === 'Escape') setConfirmRemoveId(null);
            }}
          >
            <div
              role="dialog"
              aria-modal="true"
              aria-labelledby="remove-participant-title"
              aria-describedby="remove-participant-description"
              className="w-full max-w-md rounded-2xl border border-rose-500/30 bg-[#0b1224] p-5 shadow-2xl"
            >
              <h4 id="remove-participant-title" className="text-base font-bold text-white">Remove participant?</h4>
              <p id="remove-participant-description" className="mt-2 text-sm text-slate-300">
                {participant.displayName} will be disconnected from this waiting room and cannot rejoin until an administrator restores access.
              </p>
              <div className="mt-5 flex justify-end gap-2">
                <Button type="button" size="sm" variant="ghost" onClick={() => setConfirmRemoveId(null)}>
                  Cancel
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="danger"
                  loading={removingId === participant.participantId}
                  disabled={removingId !== null}
                  onClick={() => void changeRemoval(participant, false)}
                >
                  Remove participant
                </Button>
              </div>
            </div>
          </div>
        );
      })()}

      {/* Collapsible Unauthorized / Rejected Join Attempts Audit Panel */}
      {data && data.rejectedJoinAttempts.length > 0 && (
        <div className="rounded-2xl border border-amber-500/30 bg-amber-500/6">
          <button
            type="button"
            onClick={() => setShowRejected((prev) => !prev)}
            className="flex w-full items-center justify-between px-4 py-3 text-left text-xs font-semibold text-amber-100"
          >
            <span className="flex items-center gap-2">
              <ShieldAlert className="h-4 w-4 text-amber-300" />
              Rejected / Unauthorized Join Attempts ({data.rejectedJoinAttempts.length})
            </span>
            {showRejected ? (
              <ChevronUp className="h-4 w-4 text-amber-300" />
            ) : (
              <ChevronDown className="h-4 w-4 text-amber-300" />
            )}
          </button>

          {showRejected && (
            <div className="border-t border-amber-500/20 px-4 py-3">
              <div className="max-h-56 space-y-2 overflow-y-auto">
                {data.rejectedJoinAttempts.map((attempt) => (
                  <div
                    key={attempt.attemptId}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-800 bg-[#070c1b] px-3 py-2 text-[11px]"
                  >
                    <div>
                      <span className="font-mono font-semibold text-amber-200">
                        {attempt.studentId ?? 'UNKNOWN'}
                      </span>
                      {attempt.displayName && (
                        <span className="ml-2 text-slate-300">({attempt.displayName})</span>
                      )}
                      <p className="mt-0.5 text-slate-400">{attempt.message}</p>
                    </div>
                    <div className="text-right font-mono text-[10px] text-slate-500">
                      <div className="text-rose-300">{attempt.reasonCode}</div>
                      <div>{new Date(attempt.attemptedAtMs).toLocaleTimeString()}</div>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
