/**
 * Gamepad analog axis & trigger resting baseline calibrator.
 *
 * Prevents phantom aim, drift, or held-fire triggers on Xbox, PlayStation,
 * Switch, and Tesla/DirectInput controllers whose unpressed trigger axes rest
 * at -1.0 (or occasionally +1.0) prior to first player actuation.
 */
export interface CalibratedTriggerState {
  readonly value: number; // normalized 0..1 relative to resting baseline
  readonly pressed: boolean;
}

export class AxisBaselineCalibrator {
  private readonly baselines = new Map<string, number>();
  private readonly movedAway = new Set<string>();

  reset(padKey?: string): void {
    if (padKey === undefined) {
      this.baselines.clear();
      this.movedAway.clear();
      return;
    }
    const prefix = `${padKey}:`;
    for (const k of [...this.baselines.keys()]) {
      if (k.startsWith(prefix)) this.baselines.delete(k);
    }
    for (const k of [...this.movedAway]) {
      if (k.startsWith(prefix)) this.movedAway.delete(k);
    }
  }

  private sampleBaseline(slotKey: string, raw: number): number {
    const safe = Number.isFinite(raw) ? raw : 0;
    const existing = this.baselines.get(slotKey);
    if (existing !== undefined) return existing;
    this.baselines.set(slotKey, safe);
    return safe;
  }

  /**
   * Calibrate a signed stick axis (-1..+1). Captures initial resting sample;
   * if a non-standard pad reports an axis glued near ±1.0 at rest (commonly a
   * mis-indexed trigger on Tesla/HID gamepads), it returns 0 until actually moved
   * away from that rail and always measures delta relative to rest center.
   */
  readStickAxis(padKey: string, axisIndex: number, raw: number, deadzone = 0.16): number {
    const safe = Number.isFinite(raw) ? raw : 0;
    const slotKey = `${padKey}:stick:${axisIndex}`;
    const base = this.sampleBaseline(slotKey, safe);
    const delta = safe - base;
    if (!this.movedAway.has(slotKey)) {
      if (Math.abs(delta) < Math.max(deadzone, 0.22)) return 0;
      this.movedAway.add(slotKey);
    }
    // If resting axis started like a centered stick (|base| < 0.35), re-normalize smoothly
    const center = Math.abs(base) < 0.35 ? base : 0;
    const centered = safe - center;
    const mag = Math.abs(centered);
    if (mag <= deadzone) return 0;
    const span = Math.max(0.05, 1 - deadzone - Math.abs(center) * 0.5);
    const scaled = Math.min(1, (mag - deadzone) / span);
    return centered >= 0 ? scaled : -scaled;
  }

  /**
   * Calibrate an analog trigger axis or button value into [0, 1].
   * Resting -1.0 (unpressed axis trigger), resting 0.0 (unpressed standard trigger),
   * or resting +1.0 (inverted trigger) all read strictly 0 until pulled past threshold.
   */
  readTriggerAxis(
    padKey: string,
    slotId: string,
    raw: number,
    pressThreshold = 0.35,
  ): CalibratedTriggerState {
    const safe = Number.isFinite(raw) ? raw : 0;
    const slotKey = `${padKey}:trig:${slotId}`;
    const base = this.sampleBaseline(slotKey, safe);
    const displacement = Math.abs(safe - base);
    if (!this.movedAway.has(slotKey)) {
      if (displacement < 0.14) {
        return { value: 0, pressed: false };
      }
      this.movedAway.add(slotKey);
    }
    // Typical full travel: 2.0 when resting at -1/+1, 1.0 when resting at 0
    const fullTravel = Math.abs(base) >= 0.7 ? 2.0 : 1.0;
    const norm = Math.max(0, Math.min(1, displacement / fullTravel));
    const adjusted = norm < 0.08 ? 0 : (norm - 0.08) / 0.92;
    return { value: adjusted, pressed: adjusted >= pressThreshold };
  }
}
