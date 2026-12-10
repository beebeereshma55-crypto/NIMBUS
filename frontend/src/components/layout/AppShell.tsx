import {
  Activity, Download, Layers, Menu, MonitorPlay, ShieldCheck, Sparkles, Swords, Volume2, VolumeX, X,
} from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { Link, NavLink } from 'react-router-dom';
import { usePreferences } from '../../hooks/usePreferences';
import { Button } from '../ui/Button';
import { ConnectionStatus, type ConnectionHealthState } from '../ui/ConnectionStatus';

interface BeforeInstallPromptEvent extends Event { prompt: () => Promise<void>; userChoice: Promise<{ outcome: 'accepted'|'dismissed' }>; }
export interface AppShellProps { readonly connectionState?: ConnectionHealthState; readonly connectionDetail?: string; readonly children: ReactNode; }
const NAV_ITEMS = [
  {to:'/',label:'Overview',icon:Activity,end:true},{to:'/play',label:'Player Arena',icon:Swords,end:false},
  {to:'/admin',label:'Admin Console',icon:ShieldCheck,end:false},{to:'/questions',label:'Question Packs',icon:Layers,end:false},
  {to:'/projector',label:'Projector',icon:MonitorPlay,end:false},
] as const;
export function AppShell({connectionState,connectionDetail,children}:AppShellProps){
 const {soundEnabled,toggleSound,reducedMotion,toggleReducedMotion}=usePreferences();
 const [mobileMenuOpen,setMobileMenuOpen]=useState(false);
 const [browserOnline,setBrowserOnline]=useState(()=>typeof navigator!=='undefined'?navigator.onLine:true);
 const [installPrompt,setInstallPrompt]=useState<BeforeInstallPromptEvent|null>(null);
 useEffect(()=>{const onOnline=()=>setBrowserOnline(true);const onOffline=()=>setBrowserOnline(false);const onInstall=(e:Event)=>{e.preventDefault();setInstallPrompt(e as BeforeInstallPromptEvent)};window.addEventListener('online',onOnline);window.addEventListener('offline',onOffline);window.addEventListener('beforeinstallprompt',onInstall);return()=>{window.removeEventListener('online',onOnline);window.removeEventListener('offline',onOffline);window.removeEventListener('beforeinstallprompt',onInstall)}},[]);
 const state=connectionState??(browserOnline?'READY':'OFFLINE');
 const install=async()=>{if(!installPrompt)return;await installPrompt.prompt();const choice=await installPrompt.userChoice;if(choice.outcome==='accepted')setInstallPrompt(null)};
 return <div className="flex min-h-screen flex-col">
  <header className="sticky top-0 z-40 border-b border-white/[.07] bg-[#080c19]/85 shadow-[0_8px_30px_-22px_rgba(34,211,238,.25)] backdrop-blur-xl">
   <div className="mx-auto flex max-w-7xl items-center justify-between gap-3 px-4 py-3 sm:px-6">
    <Link to="/" className="group flex items-center gap-3"><span className="relative grid h-10 w-10 place-items-center rounded-xl border border-cyan-300/35 bg-gradient-to-br from-cyan-300/20 via-indigo-400/10 to-violet-400/20 text-sm font-black text-cyan-100 shadow-[0_0_26px_-9px_rgba(34,211,238,.8)] transition-transform group-hover:rotate-6 group-hover:scale-105">N<span className="absolute -right-1 -top-1 h-2 w-2 rounded-full bg-emerald-300 shadow-[0_0_10px_#6ee7b7]"/></span><span className="leading-none"><span className="block text-sm font-black tracking-[.18em] text-white">NIMBUS</span><span className="mt-1 block text-[9px] font-semibold uppercase tracking-[.22em] text-slate-500">Buildathon 2.0</span></span></Link>
    <nav aria-label="Primary navigation" className="hidden items-center gap-1 lg:flex">{NAV_ITEMS.map(item=>{const Icon=item.icon;return <NavLink key={item.to} to={item.to} end={item.end} className={({isActive})=>['inline-flex items-center gap-2 rounded-xl border px-3 py-2 text-xs font-semibold transition-all duration-200',isActive?'border-cyan-300/25 bg-cyan-300/10 text-cyan-100 shadow-[inset_0_0_18px_rgba(34,211,238,.06)]':'border-transparent text-slate-400 hover:border-white/10 hover:bg-white/[.04] hover:text-white'].join(' ')}><Icon className="h-3.5 w-3.5"/>{item.label}</NavLink>})}</nav>
    <div className="flex items-center gap-2"><div className="hidden sm:block"><ConnectionStatus state={state} detail={connectionDetail}/></div>
     {installPrompt&&<Button variant="secondary" size="sm" onClick={()=>void install()} leftIcon={<Download className="h-3.5 w-3.5"/>}><span className="hidden sm:inline">Install</span></Button>}
     <button type="button" onClick={toggleSound} aria-pressed={soundEnabled} aria-label={soundEnabled?'Mute sound effects':'Enable sound effects'} title={soundEnabled?'Sound: On':'Sound: Off'} className="grid h-9 w-9 place-items-center rounded-xl border border-white/10 bg-white/[.035] text-slate-300 transition hover:border-cyan-300/30 hover:text-cyan-100">{soundEnabled?<Volume2 className="h-4 w-4"/>:<VolumeX className="h-4 w-4"/>}</button>
     <button type="button" onClick={toggleReducedMotion} aria-pressed={reducedMotion} aria-label={reducedMotion?'Disable reduced motion':'Enable reduced motion'} title={reducedMotion?'Reduced motion: On':'Reduced motion: Off'} className={['hidden h-9 items-center gap-1.5 rounded-xl border px-3 text-xs font-semibold transition sm:inline-flex',reducedMotion?'border-amber-300/30 bg-amber-300/10 text-amber-100':'border-white/10 bg-white/[.035] text-slate-300 hover:border-white/20'].join(' ')}><Sparkles className="h-3.5 w-3.5"/><span className="hidden md:inline">{reducedMotion?'Low Motion':'Motion'}</span></button>
     <button type="button" onClick={()=>setMobileMenuOpen(v=>!v)} aria-expanded={mobileMenuOpen} aria-label="Toggle navigation menu" className="grid h-9 w-9 place-items-center rounded-xl border border-white/10 bg-white/[.035] text-slate-200 lg:hidden">{mobileMenuOpen?<X className="h-4 w-4"/>:<Menu className="h-4 w-4"/>}</button>
    </div>
   </div>
   {mobileMenuOpen&&<nav aria-label="Mobile navigation" className="flex flex-col gap-1 border-t border-white/[.07] bg-[#0b1020]/95 px-4 py-3 backdrop-blur-xl lg:hidden"><div className="mb-2 sm:hidden"><ConnectionStatus state={state} detail={connectionDetail}/></div>{NAV_ITEMS.map(item=>{const Icon=item.icon;return <NavLink key={item.to} to={item.to} end={item.end} onClick={()=>setMobileMenuOpen(false)} className={({isActive})=>['flex items-center gap-3 rounded-xl px-3 py-3 text-sm font-semibold',isActive?'bg-cyan-300/10 text-cyan-100':'text-slate-400 hover:bg-white/5 hover:text-white'].join(' ')}><Icon className="h-4 w-4"/>{item.label}</NavLink>})}<button onClick={toggleReducedMotion} className="flex items-center gap-3 rounded-xl px-3 py-3 text-left text-sm text-slate-400"><Sparkles className="h-4 w-4"/> {reducedMotion?'Turn motion on':'Use low motion'}</button></nav>}
  </header>
  <main className="mx-auto w-full max-w-7xl flex-1 px-4 py-6 sm:px-6 sm:py-8">{children}</main>
  <footer className="border-t border-white/[.07] bg-[#080c19]/75 px-4 py-5 sm:px-6"><div className="mx-auto flex max-w-7xl flex-col items-center justify-between gap-2 text-[10px] text-slate-600 sm:flex-row"><span>NIMBUS Competition Platform · RGUKT Ongole Buildathon 2.0</span><span className="font-mono tracking-wider">EDGE REALTIME / WS 1.0 / PWA</span></div></footer>
 </div>
}
