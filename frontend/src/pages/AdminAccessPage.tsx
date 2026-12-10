import { useState, type FormEvent } from 'react';
import { Activity, ArrowLeft, ArrowRight, LockKeyhole, LogOut, ShieldCheck, Swords, Trophy } from 'lucide-react';
import { Link } from 'react-router-dom';
import { AppShell } from '../components/layout/AppShell';
import { Button } from '../components/ui/Button';
import { Input } from '../components/ui/Input';
import { ApiClientError, NimbusApiClient } from '../lib/api-client';
import type { CoordinatorMatchSummary } from '../contracts/api';

export function AdminAccessPage() {
  const [token,setToken]=useState('');
  const [api,setApi]=useState<NimbusApiClient|null>(null);
  const [matches,setMatches]=useState<CoordinatorMatchSummary[]>([]);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  async function signIn(event:FormEvent<HTMLFormElement>){
    event.preventDefault();setBusy(true);setError('');
    const candidate=new NimbusApiClient({getAccessToken:()=>token});
    try{const result=await candidate.listMatches<CoordinatorMatchSummary>();setMatches(result.matches);setApi(candidate);}
    catch(cause){setError(cause instanceof ApiClientError?cause.message:'Could not verify admin access.');}
    finally{setBusy(false);}
  }
  return <AppShell><div className="mx-auto max-w-5xl">
    <Link to="/" className="mb-6 inline-flex items-center gap-2 text-xs font-semibold text-slate-400 hover:text-cyan-200"><ArrowLeft className="h-4 w-4"/> Back to overview</Link>
    {!api?<div className="grid overflow-hidden rounded-[2rem] border border-white/10 bg-slate-950/75 shadow-2xl lg:grid-cols-[1fr_1fr]">
      <div className="relative flex min-h-[480px] flex-col justify-between overflow-hidden bg-gradient-to-br from-indigo-950 via-slate-950 to-cyan-950/80 p-8 sm:p-10"><div className="auth-orbit" aria-hidden="true"/><div className="relative z-10"><span className="mb-5 inline-flex rounded-full border border-violet-300/20 bg-violet-300/10 px-3 py-1 text-[10px] font-bold uppercase tracking-[.2em] text-violet-200">Restricted operator zone</span><div className="mb-5 grid h-14 w-14 place-items-center rounded-2xl border border-cyan-200/20 bg-cyan-200/10 text-cyan-200"><ShieldCheck className="h-7 w-7"/></div><h1 className="text-4xl font-black leading-tight text-white">Command<br/><span className="hero-title-gradient">the arena.</span></h1><p className="mt-4 max-w-sm text-sm leading-6 text-slate-400">Authorized hosts can create competitions, control live rounds and publish results.</p></div><div className="relative z-10 flex items-center gap-3 text-xs text-slate-500"><LockKeyhole className="h-4 w-4 text-emerald-300"/> Server-verified bearer authentication</div></div>
      <div className="flex flex-col justify-center p-6 sm:p-10"><p className="text-[10px] font-bold uppercase tracking-[.22em] text-cyan-200">Admin authentication</p><h2 className="mt-2 text-2xl font-extrabold text-white">Secure sign in</h2><p className="mt-2 text-sm leading-6 text-slate-400">Enter the admin access token supplied by the NIMBUS project operator. Verification happens on the Worker.</p>
        <form onSubmit={signIn} className="mt-8 space-y-5"><Input label="Admin access token" type="password" autoComplete="current-password" placeholder="Paste your admin token" value={token} onChange={e=>setToken(e.target.value)} required minLength={16}/>{error&&<p role="alert" className="rounded-xl border border-rose-400/20 bg-rose-400/10 p-3 text-xs text-rose-200">{error}</p>}<Button type="submit" size="lg" fullWidth loading={busy} leftIcon={<LockKeyhole className="h-4 w-4"/>}>Verify & enter console</Button></form><p className="mt-5 text-xs leading-5 text-slate-500">The token is kept in this page's memory only and is not written to local storage.</p>
      </div>
    </div>:<div className="rounded-[2rem] border border-white/10 bg-slate-950/75 p-6 sm:p-9"><div className="flex flex-wrap items-center justify-between gap-4"><div><span className="text-[10px] font-bold uppercase tracking-[.2em] text-emerald-200">Access verified</span><h1 className="mt-2 text-3xl font-black text-white">Admin console</h1><p className="mt-2 text-sm text-slate-400">Authenticated match registry · latest 25 records</p></div><Button variant="secondary" onClick={()=>{setApi(null);setToken('');setMatches([]);}} leftIcon={<LogOut className="h-4 w-4"/>}>Sign out</Button></div>
      <div className="mt-8 grid gap-3 sm:grid-cols-3"><div className="rounded-2xl border border-white/10 bg-white/[.03] p-4"><Activity className="h-4 w-4 text-cyan-300"/><p className="mt-3 text-2xl font-black text-white">{matches.length}</p><p className="text-xs text-slate-500">Recent matches</p></div><div className="rounded-2xl border border-white/10 bg-white/[.03] p-4"><Trophy className="h-4 w-4 text-amber-300"/><p className="mt-3 text-2xl font-black text-white">{matches.filter(m=>m.status==='COMPLETED').length}</p><p className="text-xs text-slate-500">Completed</p></div><div className="rounded-2xl border border-white/10 bg-white/[.03] p-4"><Swords className="h-4 w-4 text-violet-300"/><p className="mt-3 text-2xl font-black text-white">{matches.filter(m=>['LOBBY','IN_PROGRESS','PAUSED'].includes(m.status)).length}</p><p className="text-xs text-slate-500">Active / in lobby</p></div></div>
      <div className="mt-8 flex items-center justify-between"><h2 className="text-lg font-bold text-white">Recent matches</h2><button onClick={()=>void api.listMatches<CoordinatorMatchSummary>().then(r=>setMatches(r.matches)).catch(e=>setError(e.message))} className="text-xs font-semibold text-cyan-200 hover:text-white">Refresh list</button></div>
      {error&&<p role="alert" className="mt-3 text-xs text-rose-300">{error}</p>}
      <div className="mt-4 space-y-2">{matches.length===0?<div className="rounded-2xl border border-dashed border-white/15 p-8 text-center text-sm text-slate-500">No matches have been created yet.</div>:matches.map(match=><div key={match.matchId} className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-white/10 bg-white/[.025] p-4"><div><p className="font-semibold text-slate-100">{match.title}</p><p className="mt-1 font-mono text-[10px] text-slate-500">{match.matchId}</p></div><span className="rounded-full border border-white/10 px-3 py-1 text-[10px] font-bold uppercase tracking-wider text-slate-300">{match.status.replace('_',' ')}</span></div>)}</div>
      <p className="mt-6 text-xs text-slate-500">Match creation and host lifecycle controls will appear here in the next admin-console implementation step.</p>
    </div>}
  </div></AppShell>;
}
