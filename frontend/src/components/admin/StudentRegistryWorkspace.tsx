import { useRef, useState } from 'react';
import { NimbusApiClient } from '../../lib/api-client';
import { stageStudentRosterImport, type StagedRosterImportResult } from '../../lib/roster';
import { Button } from '../ui/Button';

interface StudentRow {
  readonly studentId: string;
  readonly fullName: string;
  readonly rollNumber?: string;
  readonly branch?: string;
  readonly section?: string;
  readonly isActive: boolean;
}

export function StudentRegistryWorkspace({ api }: { readonly api?: NimbusApiClient | null }) {
  const client = api ?? new NimbusApiClient();
  const fileRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState('');
  const [rows, setRows] = useState<readonly StudentRow[]>([]);
  const [staged, setStaged] = useState<StagedRosterImportResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');

  async function search(): Promise<void> {
    setBusy(true); setError(''); setMessage('');
    try {
      const result = await client.listStudents(query);
      setRows(result.students);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Student search failed.');
    } finally { setBusy(false); }
  }

  async function chooseFile(file?: File): Promise<void> {
    if (!file) return;
    setError(''); setMessage(''); setStaged(null);
    try {
      const lower = file.name.toLowerCase();
      const result = await stageStudentRosterImport({
        fileName: file.name,
        ...(lower.endsWith('.xlsx')
          ? { arrayBuffer: await file.arrayBuffer() }
          : { textContent: await file.text() }),
      });
      setStaged(result);
      setMessage(`Staged ${result.validEntries.length} valid students. Review invalid and duplicate rows before importing.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not read this roster file.');
    }
  }

  async function importRoster(): Promise<void> {
    if (!staged?.validEntries.length) return;
    setBusy(true); setError(''); setMessage('');
    try {
      const result = await client.importStudents(staged.validEntries);
      setMessage(`Import complete: ${result.result.insertedRows} added, ${result.result.updatedRows} updated.`);
      setStaged(null);
      const refreshed = await client.listStudents(query);
      setRows(refreshed.students);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Student import failed.');
    } finally { setBusy(false); }
  }

  return (
    <section className="space-y-5">
      <div>
        <h2 className="text-xl font-semibold text-white">Permanent Student Registry</h2>
        <p className="mt-1 text-sm text-slate-400">Manage the campus-wide directory independently of individual live competitions.</p>
      </div>
      <div className="rounded-xl border border-slate-700 bg-slate-900/60 p-4 space-y-3">
        <h3 className="font-semibold text-white">Import campus roster</h3>
        <p className="text-sm text-slate-400">Upload CSV, XLSX or JSON. Student ID and class roll number are treated as separate fields.</p>
        <input ref={fileRef} type="file" accept=".csv,.xlsx,.json" className="hidden"
          onChange={(event) => { void chooseFile(event.target.files?.[0]); event.target.value = ''; }} />
        <Button variant="secondary" onClick={() => fileRef.current?.click()}>Choose roster file</Button>
        {staged && (
          <div className="space-y-2 text-sm text-slate-300">
            <p>{staged.totalDataRows} rows · {staged.validEntries.length} valid · {staged.duplicateRows.length} duplicates · {staged.invalidRows.length} invalid</p>
            <Button variant="primary" disabled={busy || staged.validEntries.length === 0} onClick={() => void importRoster()}>
              {busy ? 'Importing…' : `Import ${staged.validEntries.length} students`}
            </Button>
          </div>
        )}
      </div>
      <div className="rounded-xl border border-slate-700 bg-slate-900/60 p-4 space-y-3">
        <h3 className="font-semibold text-white">Find students</h3>
        <div className="flex flex-wrap gap-2">
          <input value={query} onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => { if (event.key === 'Enter') void search(); }}
            placeholder="Student ID, name or roll number"
            className="min-w-0 flex-1 rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white" />
          <Button variant="secondary" disabled={busy} onClick={() => void search()}>Search</Button>
        </div>
        {rows.length > 0 && (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="text-xs uppercase text-slate-400"><tr><th className="p-2">Student ID</th><th className="p-2">Name</th><th className="p-2">Roll No.</th><th className="p-2">Branch / Section</th><th className="p-2">Status</th></tr></thead>
              <tbody>{rows.map((row) => <tr key={row.studentId} className="border-t border-slate-800 text-slate-200">
                <td className="p-2 font-mono">{row.studentId}</td><td className="p-2">{row.fullName}</td>
                <td className="p-2">{row.rollNumber ?? '—'}</td><td className="p-2">{[row.branch, row.section].filter(Boolean).join(' / ') || '—'}</td>
                <td className="p-2">{row.isActive ? 'Active' : 'Inactive'}</td>
              </tr>)}</tbody>
            </table>
          </div>
        )}
      </div>
      {message && <p role="status" className="text-sm text-emerald-300">{message}</p>}
      {error && <p role="alert" className="text-sm text-rose-300">{error}</p>}
    </section>
  );
}
