import {
  AlertTriangle,
  CheckCircle2,
  Database,
  Pencil,
  RefreshCw,
  Search,
  ToggleLeft,
  ToggleRight,
  Upload,
  XCircle,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { StudentRegistryRecord } from '../../contracts/api';
import { NimbusApiClient } from '../../lib/api-client';
import { stageStudentRosterImport, type StagedRosterImportResult } from '../../lib/roster';
import { Button } from '../ui/Button';

export function StudentRegistryWorkspace({ api }: { readonly api?: NimbusApiClient | null }) {
  const client = useMemo(() => api ?? new NimbusApiClient(), [api]);
  const fileRef = useRef<HTMLInputElement>(null);

  const [query, setQuery] = useState('');
  const [branchFilter, setBranchFilter] = useState('');
  const [sectionFilter, setSectionFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'inactive'>('all');

  const [rows, setRows] = useState<readonly StudentRegistryRecord[]>([]);
  const [totalCount, setTotalCount] = useState<number>(0);
  const [activeCount, setActiveCount] = useState<number>(0);
  const [branches, setBranches] = useState<readonly string[]>([]);
  const [sections, setSections] = useState<readonly string[]>([]);

  const [staged, setStaged] = useState<StagedRosterImportResult | null>(null);
  const [showDiagnostics, setShowDiagnostics] = useState(false);
  const [busy, setBusy] = useState(false);
  const [togglingId, setTogglingId] = useState<string | null>(null);
  const [editingStudent, setEditingStudent] = useState<StudentRegistryRecord | null>(null);
  const [editForm, setEditForm] = useState({ fullName: '', rollNumber: '', branch: '', section: '' });
  const [savingEdit, setSavingEdit] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');

  const loadStudents = useCallback(async () => {
    setBusy(true);
    setError('');
    try {
      const result = await client.listStudents({
        q: query.trim() || undefined,
        branch: branchFilter || undefined,
        section: sectionFilter || undefined,
        status: statusFilter,
      });
      setRows(result.students);
      setTotalCount(result.total ?? result.students.length);
      setActiveCount(
        result.activeTotal ?? result.students.filter((student) => student.isActive).length,
      );
      if (result.branches) setBranches(result.branches);
      if (result.sections) setSections(result.sections);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Student registry query failed.');
    } finally {
      setBusy(false);
    }
  }, [client, query, branchFilter, sectionFilter, statusFilter]);

  useEffect(() => {
    void loadStudents();
  }, [loadStudents]);

  async function chooseFile(file?: File): Promise<void> {
    if (!file) return;
    setError('');
    setMessage('');
    setStaged(null);
    setShowDiagnostics(false);
    try {
      const lower = file.name.toLowerCase();
      const result = await stageStudentRosterImport({
        fileName: file.name,
        ...(lower.endsWith('.xlsx')
          ? { arrayBuffer: await file.arrayBuffer() }
          : { textContent: await file.text() }),
      });
      setStaged(result);
      if (result.invalidRows.length > 0 || result.duplicateRows.length > 0) {
        setShowDiagnostics(true);
      }
      setMessage(
        `Staged ${result.validEntries.length} valid student rows from ${file.name}. Review diagnostics before committing to the permanent registry.`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not read this roster file.');
    }
  }

  async function importRoster(): Promise<void> {
    if (!staged?.validEntries.length) return;
    setBusy(true);
    setError('');
    setMessage('');
    try {
      const result = await client.importStudents(staged.validEntries);
      setMessage(
        `Registry updated: ${result.result.insertedRows} added, ${result.result.updatedRows} updated, ${result.result.skippedRows} skipped.`,
      );
      setStaged(null);
      setShowDiagnostics(false);
      await loadStudents();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Student import failed.');
    } finally {
      setBusy(false);
    }
  }

  async function toggleStatus(student: StudentRegistryRecord): Promise<void> {
    setTogglingId(student.studentId);
    setError('');
    try {
      const res = await client.setStudentStatus(student.studentId, !student.isActive);
      setRows((prev) =>
        prev.map((row) => (row.studentId === student.studentId ? res.student : row)),
      );
      setActiveCount((prev) => (res.student.isActive ? prev + 1 : Math.max(0, prev - 1)));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not update student status.');
    } finally {
      setTogglingId(null);
    }
  }

  function beginEdit(student: StudentRegistryRecord): void {
    setEditingStudent(student);
    setEditForm({ fullName: student.fullName, rollNumber: student.rollNumber ?? '', branch: student.branch ?? '', section: student.section ?? '' });
    setError(''); setMessage('');
  }

  async function saveStudentEdit(): Promise<void> {
    if (!editingStudent) return;
    setSavingEdit(true); setError(''); setMessage('');
    try {
      const result = await client.updateStudentDetails(editingStudent.studentId, editForm);
      setRows((current) => current.map((row) => row.studentId === editingStudent.studentId ? result.student : row));
      setEditingStudent(null);
      setMessage(`Updated details for ${result.student.studentId}. Student ID remains unchanged.`);
      await loadStudents();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not update student details.');
    } finally { setSavingEdit(false); }
  }

  return (
    <section className="space-y-6">
      {/* Header & KPI Strip */}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="text-[11px] font-semibold tracking-[0.18em] text-cyan-300 uppercase">
            Cloudflare D1 Directory
          </p>
          <h2 className="mt-1 font-display text-2xl font-bold text-white">
            Permanent Student Registry
          </h2>
          <p className="mt-1 text-xs text-slate-400">
            Maintain the permanent campus directory.{' '}
            <strong className="text-slate-200">Student ID</strong> (7-character campus ID) and{' '}
            <strong className="text-slate-200">Class Roll Number</strong> are stored strictly as
            separate fields.
          </p>
        </div>

        <div className="flex gap-3">
          <div className="rounded-2xl border border-slate-800 bg-[#0b1224] px-4 py-2.5 text-right">
            <p className="text-[10px] uppercase tracking-wider text-slate-400">Total Students</p>
            <p className="font-mono text-lg font-bold text-white tabular-nums">{totalCount}</p>
          </div>
          <div className="rounded-2xl border border-slate-800 bg-[#0b1224] px-4 py-2.5 text-right">
            <p className="text-[10px] uppercase tracking-wider text-slate-400">Active</p>
            <p className="font-mono text-lg font-bold text-emerald-300 tabular-nums">
              {activeCount}
            </p>
          </div>
        </div>
      </div>

      {/* Staged Import Card */}
      <div className="rounded-3xl border border-slate-800/90 bg-[#0b1224]/90 p-5 sm:p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="flex items-center gap-2 font-display text-base font-bold text-white">
              <Database className="h-4 w-4 text-cyan-300" />
              Import Campus Roster (CSV, XLSX, JSON)
            </h3>
            <p className="mt-0.5 text-xs text-slate-400">
              Maps <code className="font-mono text-slate-200">IDNO / Student ID</code> strictly to{' '}
              <code className="font-mono text-slate-200">studentId</code> and{' '}
              <code className="font-mono text-slate-200">RNO / Roll Number</code> to{' '}
              <code className="font-mono text-slate-200">rollNumber</code>.
            </p>
          </div>
          <input
            ref={fileRef}
            type="file"
            accept=".csv,.xlsx,.json"
            className="hidden"
            onChange={(event) => {
              void chooseFile(event.target.files?.[0]);
              event.target.value = '';
            }}
          />
          <Button
            type="button"
            variant="secondary"
            onClick={() => fileRef.current?.click()}
            leftIcon={<Upload className="h-4 w-4" />}
          >
            Select Roster File
          </Button>
        </div>

        {staged && (
          <div className="space-y-3 rounded-2xl border border-cyan-400/30 bg-[#070d1c] p-4">
            <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
              <div className="rounded-xl border border-slate-800 bg-[#050914] px-3 py-2">
                <p className="text-[10px] uppercase text-slate-400">Parsed Rows</p>
                <p className="font-mono text-base font-bold text-white tabular-nums">
                  {staged.totalDataRows}
                </p>
              </div>
              <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/8 px-3 py-2">
                <p className="text-[10px] uppercase text-emerald-200">Valid</p>
                <p className="font-mono text-base font-bold text-emerald-300 tabular-nums">
                  {staged.validEntries.length}
                </p>
              </div>
              <div className="rounded-xl border border-amber-500/30 bg-amber-500/8 px-3 py-2">
                <p className="text-[10px] uppercase text-amber-200">Duplicates</p>
                <p className="font-mono text-base font-bold text-amber-300 tabular-nums">
                  {staged.duplicateRows.length}
                </p>
              </div>
              <div className="rounded-xl border border-rose-500/30 bg-rose-500/8 px-3 py-2">
                <p className="text-[10px] uppercase text-rose-200">Invalid</p>
                <p className="font-mono text-base font-bold text-rose-300 tabular-nums">
                  {staged.invalidRows.length}
                </p>
              </div>
            </div>

            {(staged.invalidRows.length > 0 || staged.duplicateRows.length > 0) && (
              <div>
                <button
                  type="button"
                  onClick={() => setShowDiagnostics((prev) => !prev)}
                  className="text-xs font-medium text-amber-200 underline underline-offset-4"
                >
                  {showDiagnostics ? 'Hide row diagnostics' : 'Show invalid & duplicate row diagnostics'}
                </button>
                {showDiagnostics && (
                  <div className="mt-2 max-h-48 space-y-1.5 overflow-y-auto rounded-xl border border-slate-800 bg-[#050914] p-3 text-[11px]">
                    {[...staged.invalidRows, ...staged.duplicateRows].map((diag, idx) => (
                      <div key={`${diag.rowNumber}-${idx}`} className="flex items-start gap-2">
                        {diag.status === 'invalid' ? (
                          <XCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-400" />
                        ) : (
                          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-400" />
                        )}
                        <span className="text-slate-300">
                          <strong className="font-mono text-white">Row {diag.rowNumber}:</strong>{' '}
                          {diag.errors.join('; ')}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            <div className="flex flex-wrap items-center gap-2.5 pt-1">
              <Button
                type="button"
                variant="primary"
                loading={busy}
                disabled={busy || staged.validEntries.length === 0}
                onClick={() => void importRoster()}
                leftIcon={<CheckCircle2 className="h-4 w-4" />}
              >
                Import {staged.validEntries.length} Valid Students
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => setStaged(null)}
              >
                Discard Staged File
              </Button>
            </div>
          </div>
        )}
      </div>

      {/* Directory Search & Filter */}
      <div className="rounded-3xl border border-slate-800/90 bg-[#0b1224]/90 p-5 sm:p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h3 className="font-display text-base font-bold text-white">Student Directory</h3>
          <Button
            type="button"
            size="sm"
            variant="secondary"
            loading={busy}
            onClick={() => void loadStudents()}
            leftIcon={<RefreshCw className="h-3.5 w-3.5" />}
          >
            Refresh
          </Button>
        </div>

        <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-5">
          <div className="relative sm:col-span-2">
            <Search className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-slate-500" />
            <input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') void loadStudents();
              }}
              placeholder="Search Student ID, full name, or roll number…"
              className="w-full rounded-xl border border-slate-700/80 bg-[#070c1b] py-2 pr-3 pl-9 text-xs text-white placeholder:text-slate-500 outline-none focus:border-cyan-400"
            />
          </div>

          <select
            value={branchFilter}
            onChange={(e) => setBranchFilter(e.target.value)}
            aria-label="Filter by branch"
            className="rounded-xl border border-slate-700/80 bg-[#070c1b] px-3 py-2 text-xs text-slate-200 outline-none focus:border-cyan-400"
          >
            <option value="">All Branches</option>
            {branches.map((b) => (
              <option key={b} value={b}>
                {b}
              </option>
            ))}
          </select>

          <select
            value={sectionFilter}
            onChange={(e) => setSectionFilter(e.target.value)}
            aria-label="Filter by section"
            className="rounded-xl border border-slate-700/80 bg-[#070c1b] px-3 py-2 text-xs text-slate-200 outline-none focus:border-cyan-400"
          >
            <option value="">All Sections</option>
            {sections.map((s) => (
              <option key={s} value={s}>
                Section {s}
              </option>
            ))}
          </select>

          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as typeof statusFilter)}
            aria-label="Filter by status"
            className="rounded-xl border border-slate-700/80 bg-[#070c1b] px-3 py-2 text-xs text-slate-200 outline-none focus:border-cyan-400"
          >
            <option value="all">All Statuses</option>
            <option value="active">Active Only</option>
            <option value="inactive">Inactive Only</option>
          </select>
        </div>

        <div className="overflow-x-auto rounded-2xl border border-slate-800 bg-[#070c1b]">
          <table className="w-full min-w-[620px] text-left text-xs">
            <thead className="border-b border-slate-800 text-[10px] uppercase tracking-wider text-slate-400">
              <tr>
                <th className="px-3.5 py-2.5">Student ID</th>
                <th className="px-3.5 py-2.5">Full Name</th>
                <th className="px-3.5 py-2.5">Class Roll No.</th>
                <th className="px-3.5 py-2.5">Branch / Section</th>
                <th className="px-3.5 py-2.5">Status</th>
                <th className="px-3.5 py-2.5 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/70 text-slate-200">
              {rows.map((row) => (
                <tr key={row.studentId} className="hover:bg-slate-900/50">
                  <td className="px-3.5 py-2.5 font-mono font-semibold text-cyan-200">
                    {row.studentId}
                  </td>
                  <td className="px-3.5 py-2.5 font-medium text-white">{row.fullName}</td>
                  <td className="px-3.5 py-2.5 font-mono text-slate-400">
                    {row.rollNumber || '—'}
                  </td>
                  <td className="px-3.5 py-2.5 text-slate-300">
                    {[row.branch, row.section].filter(Boolean).join(' / ') || '—'}
                  </td>
                  <td className="px-3.5 py-2.5">
                    <span
                      className={
                        row.isActive
                          ? 'font-medium text-emerald-300'
                          : 'font-medium text-slate-500'
                      }
                    >
                      {row.isActive ? 'Active' : 'Inactive'}
                    </span>
                  </td>
                  <td className="px-3.5 py-2.5 text-right">
                    <div className="inline-flex items-center gap-1.5">
                    <button type="button" onClick={() => beginEdit(row)}
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-700 px-2.5 py-1 text-[11px] font-medium text-cyan-200 hover:border-cyan-400">
                      <Pencil className="h-3.5 w-3.5" /> Edit
                    </button>
                    <button
                      type="button"
                      disabled={togglingId === row.studentId}
                      onClick={() => void toggleStatus(row)}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 px-2.5 py-1 text-[11px] font-medium text-slate-200 transition-colors hover:border-cyan-400 hover:text-white disabled:opacity-50"
                    >
                      {row.isActive ? (
                        <>
                          <ToggleRight className="h-3.5 w-3.5 text-emerald-300" />
                          Deactivate
                        </>
                      ) : (
                        <>
                          <ToggleLeft className="h-3.5 w-3.5 text-slate-500" />
                          Activate
                        </>
                      )}
                    </button>
                    </div>
                  </td>
                </tr>
              ))}

              {rows.length === 0 && (
                <tr>
                  <td colSpan={6} className="px-4 py-8 text-center text-xs text-slate-400">
                    {busy
                      ? 'Loading permanent student registry…'
                      : 'No student records match your filters. Import a CSV, XLSX, or JSON campus roster above.'}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {editingStudent && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4" role="dialog" aria-modal="true" aria-labelledby="edit-student-title">
          <div className="w-full max-w-lg space-y-4 rounded-2xl border border-slate-700 bg-[#0b1224] p-5 shadow-2xl">
            <div><h3 id="edit-student-title" className="text-lg font-bold text-white">Edit student details</h3>
              <p className="mt-1 text-xs text-slate-400">Student ID <strong className="font-mono text-cyan-200">{editingStudent.studentId}</strong> is permanent and cannot be changed here.</p></div>
            <div className="grid gap-3 sm:grid-cols-2">
              {([['fullName','Full name',true],['rollNumber','Class roll number',false],['branch','Branch',false],['section','Section',false]] as const).map(([field,label,required]) => (
                <label key={field} className="space-y-1 text-xs text-slate-300">{label}
                  <input required={required} value={editForm[field]} onChange={(event) => setEditForm((current) => ({ ...current, [field]: event.target.value }))}
                    className="w-full rounded-xl border border-slate-700 bg-[#070c1b] px-3 py-2.5 text-sm text-white outline-none focus:border-cyan-400" />
                </label>
              ))}
            </div>
            <div className="flex justify-end gap-2">
              <Button type="button" variant="ghost" onClick={() => setEditingStudent(null)}>Cancel</Button>
              <Button type="button" loading={savingEdit} disabled={savingEdit || !editForm.fullName.trim()} onClick={() => void saveStudentEdit()}>Save changes</Button>
            </div>
          </div>
        </div>
      )}

      {message && (
        <p
          role="status"
          className="rounded-2xl border border-emerald-400/30 bg-emerald-500/10 px-4 py-3 text-xs text-emerald-200"
        >
          {message}
        </p>
      )}
      {error && (
        <p
          role="alert"
          className="rounded-2xl border border-rose-500/35 bg-rose-500/10 px-4 py-3 text-xs text-rose-200"
        >
          {error}
        </p>
      )}
    </section>
  );
}
