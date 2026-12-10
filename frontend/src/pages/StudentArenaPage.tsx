import { useMemo, useState, type FormEvent } from 'react';
import { Activity, ArrowLeft, ArrowRight, CheckCircle2, Clock3, Gamepad2, LoaderCircle, ShieldCheck, Users, Wifi, WifiOff } from 'lucide-react';
import { Link } from 'react-router-dom';
import { AppShell } from '../components/layout/AppShell';
import { Button } from '../components/ui/Button';
import { Input } from '../components/ui/Input';
import { NimbusApiClient, ApiClientError } from '../lib/api-client';
import { useRealtimeConnection } from '../hooks/useRealtimeConnection';
import type { JoinMatchResponse } from '../contracts/api';
import type { RealtimeCredential } from '../lib/realtime-client';
import type { ServerWsMessage } from '../contracts/ws';

const messageId = () => crypto.randomUUID();
export function StudentArenaPage() {
  const [matchId, setMatchId] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [studentId, setStudentId] = useState('');
  const [teamId, setTeamId] = useState<'A'|'B'>('A');
  const [joined, setJoined] = useState<JoinMatchResponse|null>(null);
  const [credential, setCredential] = useState<RealtimeCredential|null>(null);
  const [participants, setParticipants] = useState(0);
  const [matchTitle, setMatchTitle] = useState('');
  const [matchState, setMatchState] = useState('LOBBY');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const api = useMemo(() => new NimbusApiClient(), []);
  const onMessage = (message: ServerWsMessage) => {
    if (message.type === 'lobby.snapshot') { setParticipants(message.participants.length); setMatchState(message.status); }
    if (message.type === 'player.joined') setParticipants((n) => n + 1);
    if (message.type === 'match.state') setMatchState(message.status);
  };
  const realtime = useRealtimeConnection({
    matchId: joined?.matchId ?? null,
    credential,
    onMessage,
    onCredential: (next) => setCredential(next),
  });

  async function join(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setError(''); setBusy(true);
    try {
      const status = await api.publicMatchStatus(matchId.trim());
      setMatchTitle(status.title);
      if (status.status !== 'LOBBY' && status.status !== 'CREATED') {
        throw new Error('This match is not accepting new players right now.');
      }
      const response = await api.joinMatch(matchId.trim(), {
        displayName: displayName.trim(), studentId,
        ...(status.gameType === 'TUG_OF_WAR' ? { teamId } : {}),
      });
      setJoined(response); setCredential({type:'session',token:response.sessionToken});
    } catch (cause) {
      setError(cause instanceof ApiClientError ? cause.message : cause instanceof Error ? cause.message : 'Could not join this match.');
    } finally { setBusy(false); }
  }

  function ready() {
    if (!joined) return;
    realtime.send({protocolVersion:'1.0',messageId:messageId(),matchId:joined.matchId,type:'player.ready',ready:true});
  }

  return <AppShell><div className="mx-auto max-w-5xl">
    <Link to="/" className="mb-6 inline-flex items-center gap-2 text-xs font-semibold text-slate-400 hover:text-cyan-200"><ArrowLeft className="h-4 w-4"/> Back to overview</Link>
    {!joined ? <div className="grid overflow-hidden rounded-[2rem] border border-white/10 bg-slate-950/70 shadow-2xl lg:grid-cols-[.85fr_1.15fr]">
      <aside className="relative hidden min-h-[560px] overflow-hidden border-r border-white/10 bg-gradient-to-br from-cyan-950/70 via-slate-950 to-violet-950/60 p-9 lg:flex lg:flex-col lg:justify-between">
        <div className="auth-orbit" aria-hidden="true"/><div className="relative z-10"><span className="mb-5 inline-flex rounded-full border border-cyan-300/20 bg-cyan-300/10 px-3 py-1 text-[10px] font-bold uppercase tracking-[.2em] text-cyan-200">Player gateway</span><h1 className="text-4xl font-black leading-tight text-white">Your next<br/><span className="hero-title-gradient">move matters.</span></h1><p className="mt-4 max-w-xs text-sm leading-6 text-slate-400">Enter your match code and verified student details to step into the live arena.</p></div>
        <div className="relative z-10 space-y-3 text-xs text-slate-400"><p className="flex items-center gap-2"><ShieldCheck className="h-4 w-4 text-emerald-300"/> One match-scoped player session</p><p className="flex items-center gap-2"><Wifi className="h-4 w-4 text-cyan-300"/> Automatic reconnect support</p><p className="flex items-center gap-2"><Clock3 className="h-4 w-4 text-amber-300"/> Server-controlled timers</p></div>
      </aside>
      <div className="p-6 sm:p-10"><div className="mb-8"><div className="mb-3 grid h-12 w-12 place-items-center rounded-2xl border border-cyan-300/20 bg-cyan-300/10 text-cyan-200"><Gamepad2 className="h-6 w-6"/></div><p className="text-[10px] font-bold uppercase tracking-[.22em] text-cyan-200">NIMBUS · Student Arena</p><h2 className="mt-2 text-2xl font-extrabold text-white">Join a competition</h2><p className="mt-2 text-sm text-slate-400">Use the match ID shared by your event host.</p></div>
        <form onSubmit={join} className="space-y-5">
          <Input label="Match ID" placeholder="Enter match code" value={matchId} onChange={e=>setMatchId(e.target.value.trim())} required minLength={4} maxLength={64} autoCapitalize="none"/>
          <Input label="Your name" placeholder="Name shown on the leaderboard" value={displayName} onChange={e=>setDisplayName(e.target.value)} required maxLength={48} autoComplete="name"/>
          <Input label="7-digit Student ID" placeholder="0000000" value={studentId} onChange={e=>setStudentId(e.target.value.replace(/\D/g,'').slice(0,7))} required inputMode="numeric" pattern="\d{7}" maxLength={7} hint="Enter exactly 7 numeric digits."/>
          <div><label className="mb-2 block text-xs font-semibold uppercase tracking-wider text-slate-300">Team selection <span className="normal-case font-normal text-slate-500">(Tug of War only)</span></label><div className="grid grid-cols-2 gap-3">{(['A','B'] as const).map(team=><button key={team} type="button" onClick={()=>setTeamId(team)} className={['rounded-xl border p-3 text-sm font-bold transition-all',teamId===team?'border-amber-300/50 bg-amber-300/10 text-amber-100 shadow-[0_0_22px_-12px_rgba(245,158,11,.7)]':'border-white/10 bg-white/[.03] text-slate-400 hover:border-white/20'].join(' ')}>Team {team}</button>)}</div></div>
          {error && <p role="alert" className="rounded-xl border border-rose-400/20 bg-rose-400/10 p-3 text-xs text-rose-200">{error}</p>}
          <Button type="submit" size="lg" fullWidth loading={busy} leftIcon={<ArrowRight className="h-4 w-4"/>}>Find match & join</Button>
        </form>
        <p className="mt-5 text-center text-[11px] leading-5 text-slate-500">No student account required. Your Student ID is used only for this match.</p>
      </div>
    </div> : <div className="rounded-[2rem] border border-emerald-300/20 bg-slate-950/75 p-6 shadow-2xl sm:p-10">
      <div className="flex flex-wrap items-center justify-between gap-3"><span className="inline-flex items-center gap-2 rounded-full border border-emerald-300/20 bg-emerald-300/10 px-3 py-1.5 text-xs font-bold text-emerald-200"><CheckCircle2 className="h-4 w-4"/> Joined successfully</span><span className="font-mono text-xs text-slate-500">{joined.matchId}</span></div>
      <h1 className="mt-6 text-3xl font-black text-white">{matchTitle || 'Competition lobby'}</h1><p className="mt-2 text-sm text-slate-400">Welcome, {displayName}. You are registered for this match.</p>
      <div className="mt-8 grid gap-3 sm:grid-cols-3"><div className="rounded-2xl border border-white/10 bg-white/[.03] p-4"><p className="text-xs text-slate-500">Players in lobby</p><p className="mt-2 text-2xl font-black text-white">{participants}</p></div><div className="rounded-2xl border border-white/10 bg-white/[.03] p-4"><p className="text-xs text-slate-500">Match status</p><p className="mt-2 text-lg font-bold text-cyan-200">{matchState.replace('_',' ')}</p></div><div className="rounded-2xl border border-white/10 bg-white/[.03] p-4"><p className="text-xs text-slate-500">Connection</p><p className="mt-2 flex items-center gap-2 text-lg font-bold text-white">{realtime.status==='connected'?<Wifi className="h-4 w-4 text-emerald-300"/>:<WifiOff className="h-4 w-4 text-amber-300"/>}{realtime.status}</p></div></div>
      {realtime.error && <p role="alert" className="mt-4 text-xs text-rose-300">{realtime.error}</p>}
      <div className="mt-7 flex flex-wrap gap-3"><Button onClick={ready} disabled={realtime.status!=='connected'} leftIcon={<CheckCircle2 className="h-4 w-4"/>}>I'm ready</Button><Button variant="secondary" onClick={()=>{realtime.disconnect();setJoined(null);setCredential(null);setParticipants(0);}}>Leave lobby</Button></div>
      <p className="mt-5 text-xs text-slate-500">Keep this tab open. Your match state is controlled by the host; the countdown and scoring are authoritative on the server.</p>
    </div>}
  </div></AppShell>;
}
