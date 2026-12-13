let audioCtx: AudioContext | null = null;

function getContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const AudioCtor =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AudioCtor) return null;
  if (!audioCtx) {
    try {
      audioCtx = new AudioCtor();
    } catch {
      return null;
    }
  }
  if (audioCtx.state === 'suspended') {
    void audioCtx.resume().catch(() => {});
  }
  return audioCtx;
}

function playTone(
  frequency: number,
  durationSec: number,
  type: OscillatorType = 'sine',
  gainPeak = 0.06,
  delaySec = 0,
): void {
  const ctx = getContext();
  if (!ctx) return;
  const now = ctx.currentTime + delaySec;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(frequency, now);
  gain.gain.setValueAtTime(0.0001, now);
  gain.gain.exponentialRampToValueAtTime(gainPeak, now + 0.015);
  gain.gain.exponentialRampToValueAtTime(0.0001, now + durationSec);
  osc.connect(gain);
  gain.connect(ctx.destination);
  osc.start(now);
  osc.stop(now + durationSec + 0.02);
}

export const soundEffects = {
  select(enabled: boolean): void {
    if (!enabled) return;
    playTone(520, 0.07, 'triangle', 0.05);
  },
  accepted(enabled: boolean): void {
    if (!enabled) return;
    playTone(587.33, 0.1, 'sine', 0.055, 0);
    playTone(880, 0.14, 'sine', 0.055, 0.07);
  },
  rejected(enabled: boolean): void {
    if (!enabled) return;
    playTone(220, 0.16, 'sawtooth', 0.04, 0);
  },
  tick(enabled: boolean): void {
    if (!enabled) return;
    playTone(740, 0.04, 'sine', 0.025);
  },
  victory(enabled: boolean): void {
    if (!enabled) return;
    playTone(523.25, 0.14, 'triangle', 0.06, 0);
    playTone(659.25, 0.14, 'triangle', 0.06, 0.1);
    playTone(783.99, 0.16, 'triangle', 0.06, 0.2);
    playTone(1046.5, 0.3, 'triangle', 0.065, 0.32);
  },
};
