import { ArrowUpRight, ShieldCheck, Swords, Trophy, Users, Clock3, CheckCircle2 } from 'lucide-react';
import { Link } from 'react-router-dom';
import { AppShell } from '../components/layout/AppShell';
import { Button } from '../components/ui/Button';
import { StatusBadge } from '../components/ui/StatusBadge';

export function LandingPage() {
  return (
    <AppShell>
      <div className="space-y-8 sm:space-y-10">
        <section className="nimbus-hero relative isolate overflow-hidden rounded-[2rem] border border-white/10">
          <div className="hero-grid" aria-hidden="true" />
          <div className="hero-orb hero-orb-cyan" aria-hidden="true" />
          <div className="hero-orb hero-orb-violet" aria-hidden="true" />
          <div className="hero-orb hero-orb-amber" aria-hidden="true" />
          <div className="hero-scanline" />
          <div className="relative z-10 grid items-center gap-10 px-6 py-10 sm:px-10 sm:py-14 lg:grid-cols-[1.1fr_.9fr] lg:px-14 lg:py-16">
            <div className="max-w-2xl">
              <div className="mb-6 flex flex-wrap gap-2">
                <StatusBadge label="RGUKT Ongole · Buildathon 2.0" tone="cyan" pulse />
                <StatusBadge label="Two live games" tone="amber" />
              </div>
              <p className="mb-3 flex items-center gap-2 text-[11px] font-bold uppercase tracking-[.28em] text-cyan-200/75"><span className="h-px w-8 bg-cyan-300/70" /> Welcome to NIMBUS</p>
              <h1 className="text-4xl font-black leading-[1.04] tracking-[-.045em] text-white sm:text-6xl xl:text-7xl">Think fast.<br/><span className="hero-title-gradient">Play together.</span><br/>Win the arena.</h1>
              <p className="mt-6 max-w-xl text-sm leading-7 text-slate-300 sm:text-base">A shared competition space for students to test their knowledge, play as a team and enjoy a fair, exciting challenge.</p>
              <div className="mt-8 flex flex-col gap-3 sm:flex-row">
                <Link to="/play"><Button size="lg" leftIcon={<Swords className="h-4 w-4"/>}>Participant Login</Button></Link>
                <Link to="/admin"><Button size="lg" variant="secondary" leftIcon={<ShieldCheck className="h-4 w-4"/>}>Admin Login</Button></Link>
              </div>
              <div className="mt-8 flex flex-wrap gap-x-5 gap-y-2 text-xs text-slate-400">
                <span className="inline-flex items-center gap-2"><CheckCircle2 className="h-3.5 w-3.5 text-emerald-300"/> No participant account required</span>
                <span className="inline-flex items-center gap-2"><Users className="h-3.5 w-3.5 text-cyan-300"/> Join with a match link or code</span>
              </div>
            </div>
            <div className="hero-stage relative mx-auto w-full max-w-[510px]" aria-label="NIMBUS arena illustration">
              <div className="stage-halo"/><div className="stage-ring stage-ring-one"/><div className="stage-ring stage-ring-two"/><div className="stage-ring stage-ring-three"/>
              <div className="stage-platform"><div className="platform-top"><div className="platform-core"><span>N</span></div><div className="platform-crosshair"/></div><div className="platform-side"/></div>
              <div className="stage-card stage-card-top"><span className="stage-card-icon"><Trophy className="h-4 w-4"/></span><span><b>LIVE QUIZ</b><small>Individual competition</small></span><span className="stage-live-dot"/></div>
              <div className="stage-card stage-card-bottom"><span className="stage-card-icon amber"><Swords className="h-4 w-4"/></span><span><b>TUG OF WAR</b><small>Two teams · One winner</small></span><ArrowUpRight className="ml-auto h-4 w-4 text-amber-200"/></div>
              <div className="stage-float stage-float-a"><Clock3 className="h-4 w-4"/><span>PLAY LIVE</span></div>
              <div className="stage-float stage-float-b"><span>✦</span></div><div className="stage-floor"/>
            </div>
          </div>
          <div className="hero-bottomline relative z-10 flex items-center justify-between gap-3 border-t border-white/10 px-6 py-4 sm:px-10"><span className="text-[10px] font-semibold uppercase tracking-[.2em] text-slate-500">Two games · One shared arena</span><span className="text-[10px] font-semibold tracking-[.16em] text-cyan-200/70">NIMBUS</span></div>
        </section>

        <section className="grid gap-4 md:grid-cols-2">
          <Link to="/play" className="game-card game-card-cyan group">
            <div className="game-card-glow"/><div className="relative z-10 flex items-start justify-between"><div className="game-symbol"><Trophy className="h-6 w-6"/></div><span className="text-[10px] font-bold uppercase tracking-[.2em] text-cyan-200">Individual game</span></div>
            <div className="relative z-10 mt-8"><p className="text-[10px] font-bold uppercase tracking-[.24em] text-cyan-200/70">Knowledge · Accuracy · Speed</p><h2 className="mt-2 text-2xl font-extrabold text-white sm:text-3xl">Live Quiz</h2><p className="mt-3 max-w-md text-sm leading-6 text-slate-300">Answer each question within the time limit. Faster correct answers earn more points, and the leaderboard updates after every question.</p><span className="mt-6 inline-flex items-center gap-2 text-sm font-bold text-cyan-200">Join as participant <ArrowUpRight className="h-4 w-4 transition-transform group-hover:-translate-y-1 group-hover:translate-x-1"/></span></div>
            <div className="quiz-visual" aria-hidden="true"><div className="quiz-orbit"/><div className="quiz-core">?</div><span className="quiz-dot qd1"/><span className="quiz-dot qd2"/><span className="quiz-dot qd3"/></div>
          </Link>
          <Link to="/play" className="game-card game-card-amber group">
            <div className="game-card-glow"/><div className="relative z-10 flex items-start justify-between"><div className="game-symbol amber"><Swords className="h-6 w-6"/></div><span className="text-[10px] font-bold uppercase tracking-[.2em] text-amber-200">Team game</span></div>
            <div className="relative z-10 mt-8"><p className="text-[10px] font-bold uppercase tracking-[.24em] text-amber-200/70">Teamwork · Accuracy · Momentum</p><h2 className="mt-2 text-2xl font-extrabold text-white sm:text-3xl">Tug of War</h2><p className="mt-3 max-w-md text-sm leading-6 text-slate-300">Two teams answer their shuffled questions. Every correct answer adds points to the team and pulls the rope toward victory.</p><span className="mt-6 inline-flex items-center gap-2 text-sm font-bold text-amber-200">Join your team <ArrowUpRight className="h-4 w-4 transition-transform group-hover:-translate-y-1 group-hover:translate-x-1"/></span></div>
            <div className="tug-visual" aria-hidden="true"><div className="tug-rope"/><div className="tug-knot"/><span className="tug-team tug-a">A</span><span className="tug-team tug-b">B</span></div>
          </Link>
        </section>
        <section className="grid gap-3 rounded-2xl border border-white/10 bg-slate-950/45 p-5 sm:grid-cols-3 sm:p-6">
          <div><p className="text-xs font-bold text-white">01 · Choose a game</p><p className="mt-2 text-xs leading-5 text-slate-400">Open the participant page using the link or QR code shared by the admin.</p></div>
          <div><p className="text-xs font-bold text-white">02 · Enter your details</p><p className="mt-2 text-xs leading-5 text-slate-400">Provide your name, Student ID and team when the selected game requires it.</p></div>
          <div><p className="text-xs font-bold text-white">03 · Play together</p><p className="mt-2 text-xs leading-5 text-slate-400">Answer the questions and follow the live progress and final results.</p></div>
        </section>
      </div>
    </AppShell>
  );
}
