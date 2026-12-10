/**
 * Minimal procedural Web Audio SFX synthesizer driven by SimEvent `sfx_cue` cues.
 * Lazily unlocks on first user gesture; zero external sound files.
 */
import type { RenderSettings, SimEvent } from "../contracts/index.js";

export class SynthAudioEngine {
  private ctx: AudioContext | null = null;
  private unlocked = false;

  unlock(): void {
    if (this.unlocked || typeof window === "undefined") return;
    const AudioCtor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtor) return;
    try {
      if (!this.ctx) this.ctx = new AudioCtor();
      if (this.ctx.state === "suspended") {
        void this.ctx.resume();
      }
      this.unlocked = true;
    } catch {
      // Headless or blocked audio context — stay silent cleanly
    }
  }

  playEvents(events: readonly SimEvent[], settings: RenderSettings): void {
    if (!this.ctx || this.ctx.state !== "running") return;
    const vol = Math.max(0, Math.min(1, settings.masterVolume * settings.sfxVolume));
    if (vol <= 0.005) return;

    for (let i = 0; i < events.length; i++) {
      const ev = events[i]!;
      if (ev.type !== "sfx_cue") continue;
      this.triggerCue(ev.key, vol * (ev.gain ?? 1));
    }
  }

  private tone(
    type: OscillatorType,
    freqStart: number,
    freqEnd: number,
    durationSec: number,
    gainPeak: number,
    delaySec = 0,
  ): void {
    const ctx = this.ctx;
    if (!ctx) return;
    const now = ctx.currentTime + delaySec;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(Math.max(40, freqStart), now);
    osc.frequency.exponentialRampToValueAtTime(Math.max(40, freqEnd), now + durationSec);
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(Math.min(0.28, gainPeak), now + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + durationSec);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + durationSec + 0.02);
  }

  private triggerCue(key: string, v: number): void {
    switch (key) {
      case "sfx_harpoon_fire":
        this.tone("triangle", 460, 140, 0.14, 0.16 * v);
        break;
      case "sfx_harpoon_hit":
        this.tone("square", 240, 95, 0.09, 0.13 * v);
        break;
      case "sfx_harpoon_deflect":
        this.tone("square", 860, 420, 0.08, 0.1 * v);
        break;
      case "sfx_harpoon_reel":
      case "sfx_qte_tick":
        this.tone("triangle", 540, 760, 0.06, 0.11 * v);
        break;
      case "sfx_catch_confirm":
        this.tone("triangle", 523, 659, 0.1, 0.15 * v, 0);
        this.tone("triangle", 659, 1046, 0.16, 0.15 * v, 0.08);
        break;
      case "sfx_firearm_shot":
        this.tone("sawtooth", 320, 72, 0.11, 0.14 * v);
        break;
      case "sfx_knife_slash":
        this.tone("sine", 680, 190, 0.09, 0.13 * v);
        break;
      case "sfx_dash_burst":
        this.tone("sine", 190, 340, 0.12, 0.09 * v);
        break;
      case "sfx_o2_refill":
        this.tone("sine", 420, 880, 0.18, 0.14 * v);
        this.tone("sine", 660, 1180, 0.18, 0.11 * v, 0.07);
        break;
      case "sfx_o2_warning":
        this.tone("sine", 780, 620, 0.18, 0.14 * v);
        break;
      case "sfx_diver_hit":
        this.tone("sawtooth", 160, 58, 0.22, 0.19 * v);
        break;
      case "sfx_upgrade_buy":
        this.tone("triangle", 440, 554, 0.09, 0.14 * v, 0);
        this.tone("triangle", 554, 659, 0.09, 0.14 * v, 0.07);
        this.tone("triangle", 659, 880, 0.18, 0.16 * v, 0.14);
        break;
      case "sfx_splash_enter":
        this.tone("sine", 280, 96, 0.26, 0.16 * v);
        break;
      case "sfx_pickup":
        this.tone("triangle", 620, 930, 0.11, 0.13 * v);
        break;
      case "sfx_ui_confirm":
        this.tone("triangle", 500, 720, 0.07, 0.1 * v);
        break;
      case "sfx_ui_cancel":
        this.tone("triangle", 260, 160, 0.08, 0.1 * v);
        break;
      default:
        this.tone("sine", 540, 600, 0.04, 0.06 * v);
        break;
    }
  }
}
