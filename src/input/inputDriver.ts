/**
 * Unified Keyboard + Mouse + Gamepad + Touch input driver emitting clean
 * deterministic InputFrame snapshots at 50 Hz.
 *
 * Touch controls stay strictly hidden (`touchActive === false`) on desktop boot
 * and only activate upon a genuine touch event (`touchstart` or `pointerType === "touch"`).
 */
import {
  DEFAULT_CONTROLS_PROFILE,
  createNeutralInputFrame,
  type ControlsProfile,
  type GamePhase,
  type InputFrame,
  type MenuCommand,
  type WeaponSlot,
} from "../contracts/index.js";
import { AxisBaselineCalibrator } from "./axisBaseline.js";

export interface DiverScreenAnchor {
  getDiverNormalizedScreenX(): number;
  getDiverNormalizedScreenY(): number;
  getAimDirectionFromScreen?(normX: number, normY: number): { readonly x: number; readonly y: number } | null;
}

function tryCapturePointer(el: HTMLElement, pointerId: number): void {
  try {
    el.setPointerCapture?.(pointerId);
  } catch {
    // Ignore NotFoundError for pointers already cancelled by the browser or synthetic test events
  }
}

export class InputDriver {
  private readonly targetEl: HTMLElement;
  private readonly anchor: DiverScreenAnchor;
  private readonly calibrator = new AxisBaselineCalibrator();
  private profile: ControlsProfile;
  private onTouchActiveChange: ((active: boolean) => void) | null = null;

  private readonly keysDown = new Set<string>();
  private readonly keysPressed = new Set<string>();
  private readonly commandQueue: MenuCommand[] = [];

  private currentPhase: GamePhase = "title";
  private currentWeaponSlot: WeaponSlot | null = null;
  private desiredWeaponSlot: WeaponSlot | null = null;
  private desiredWeaponTicksLeft = 0;
  private hitstopActive = false;
  private touchOverlayActiveForPhase = false;

  private mouseDownLeft = false;
  private mousePressedLeft = false;
  private mouseDownRight = false;
  private mousePressedRight = false;
  private mouseNormX = 0.7;
  private mouseNormY = 0.5;
  private hasSeenMousePointer = false;
  private mouseAimMoved = false;
  private lastAimActive = false;
  private wheelSwapPending = false;
  private wasPaused = false;

  // Edge tracking for gamepad buttons
  private prevPadPrimary = false;
  private prevPadSecondary = false;
  private prevPadInteract = false;
  private prevPadReload = false;
  private prevPadSwap = false;
  private prevPadPause = false;
  private prevPadLeft = false;
  private prevPadRight = false;
  private prevPadUp = false;
  private prevPadDown = false;
  private prevAimX = 1;
  private prevAimY = 0;

  // Strictly false at desktop boot — flipped only by real touch gestures
  private touchActive = false;
  private touchOverlayEl: HTMLElement | null = null;
  private touchStickKnobEl: HTMLElement | null = null;
  private touchPadLeftEl: HTMLElement | null = null;
  private touchPadRightEl: HTMLElement | null = null;
  private touchFireBtnEl: HTMLElement | null = null;
  private touchDashBtnEl: HTMLElement | null = null;
  private touchSushiDashBtnEl: HTMLElement | null = null;
  private touchActBtnEl: HTMLElement | null = null;

  private touchStickId: number | null = null;
  private touchOriginX = 0;
  private touchOriginY = 0;
  private touchStickMaxR = 44;
  private touchMoveX = 0;
  private touchMoveY = 0;
  private prevTouchStickSide: -1 | 0 | 1 = 0;

  private touchPadPointerId: number | null = null;
  private touchPadMoveX = 0;

  private touchFireId: number | null = null;
  private touchFireOriginX = 0;
  private touchFireOriginY = 0;
  private touchFireDragAiming = false;
  private touchFireAimX = 1;
  private touchFireAimY = 0;

  private touchCanvasAimId: number | null = null;
  private touchCanvasNormX = 0.7;
  private touchCanvasNormY = 0.5;

  private touchDashId: number | null = null;
  private touchDashHeld = false;
  private touchSushiDashId: number | null = null;
  private touchSushiDashHeld = false;
  private touchActId: number | null = null;
  private touchPrimaryHeld = false;
  private touchPrimaryPressed = false;
  private touchSecondaryPressed = false;
  private touchInteractHeld = false;
  private touchInteractPressed = false;
  private touchPromptPointerId: number | null = null;
  private touchPromptInteractHeld = false;
  private touchSwapPressed = false;
  private touchReloadPressed = false;
  private touchDronePressed = false;
  private touchGadgetPressed = false;
  private touchQteLeftPressed = false;
  private touchQteRightPressed = false;
  private touchGrateDelta: -1 | 0 | 1 = 0;

  constructor(
    targetEl: HTMLElement,
    anchor: DiverScreenAnchor,
    profile: ControlsProfile = DEFAULT_CONTROLS_PROFILE,
  ) {
    this.targetEl = targetEl;
    this.anchor = anchor;
    this.profile = profile;
    this.bindEvents();
  }

  setOnTouchActiveChange(listener: ((active: boolean) => void) | null): void {
    this.onTouchActiveChange = listener;
  }

  isTouchActive(): boolean {
    return this.touchActive;
  }

  isAimActive(): boolean {
    return this.lastAimActive;
  }

  hasPassiveCursorAim(): boolean {
    return this.mouseAimMoved && !this.touchActive;
  }

  /**
   * Restores live mouse/crosshair tracking on frame 1 after closing an overlay
   * (F9 Playtest Drawer or Esc Pause) and re-anchors resting gamepad axes to
   * prevent drift from hijacking aim or movement.
   */
  restoreLiveMouseTracking(): void {
    this.keysPressed.clear();
    this.mouseDownLeft = false;
    this.mousePressedLeft = false;
    this.mouseDownRight = false;
    this.mousePressedRight = false;
    this.calibrator.reset();
    if (this.hasSeenMousePointer && !this.touchActive) {
      this.mouseAimMoved = true;
    }
    if (typeof document !== "undefined" && document.activeElement instanceof HTMLElement) {
      document.activeElement.blur?.();
    }
  }

  setProfile(profile: ControlsProfile): void {
    this.profile = profile;
    this.applyTouchOverlayStyle();
  }

  enqueueCommand(cmd: MenuCommand): void {
    this.commandQueue.push(cmd);
  }

  /** Keeps phase-specific touch visibility and target-slot weapon selection aligned with immutable SimState. */
  syncGameState(
    phase: GamePhase,
    paused: boolean,
    rescueModalOpen: boolean,
    activeSlot: WeaponSlot | null,
    hitstopActive = false,
  ): void {
    const phaseChanged = phase !== this.currentPhase;
    const unpausedNow = this.wasPaused && !paused;
    this.wasPaused = paused;
    this.currentPhase = phase;
    this.currentWeaponSlot = activeSlot;
    this.hitstopActive = hitstopActive && phase === "dive" && !paused && !rescueModalOpen;
    if (unpausedNow) {
      this.restoreLiveMouseTracking();
    }
    if (this.desiredWeaponSlot !== null && (phase !== "dive" || activeSlot === this.desiredWeaponSlot)) {
      this.desiredWeaponSlot = null;
      this.desiredWeaponTicksLeft = 0;
    }

    const playable = (phase === "dive" || phase === "sushi_service") && !paused && !rescueModalOpen;
    if ((phaseChanged || !playable) && this.touchOverlayActiveForPhase !== playable) {
      this.releaseAllTouchControls();
    } else if (phaseChanged) {
      this.releaseAllTouchControls();
    }
    this.touchOverlayActiveForPhase = playable;

    if (this.touchOverlayEl) {
      this.touchOverlayEl.hidden = !this.touchActive;
      this.touchOverlayEl.setAttribute?.("data-touch-mode", phase === "sushi_service" ? "sushi" : "dive");
      this.touchOverlayEl.setAttribute?.("data-phase-hidden", playable ? "false" : "true");
    }
  }

  /** Steps weaponSwapPressed cleanly across 50 Hz ticks until `slot` is equipped (zero sim mutation). */
  requestWeaponSlot(slot: WeaponSlot, triggerReloadIfActive = false): void {
    if (this.currentPhase !== "dive") return;
    if (this.currentWeaponSlot === slot) {
      this.desiredWeaponSlot = null;
      this.desiredWeaponTicksLeft = 0;
      if (triggerReloadIfActive) this.touchReloadPressed = true;
      return;
    }
    this.desiredWeaponSlot = slot;
    this.desiredWeaponTicksLeft = 65;
  }

  requestDroneExtract(): void {
    if (this.currentPhase !== "dive") return;
    this.touchDronePressed = true;
  }

  requestUseGadget(): void {
    if (this.currentPhase !== "dive") return;
    this.touchGadgetPressed = true;
  }

  /** Begins a resilient press-and-hold interaction tracked by pointerId on window across HUD innerHTML updates. */
  beginPromptInteract(pointerId: number): void {
    this.touchPromptPointerId = pointerId;
    this.touchPromptInteractHeld = true;
    this.touchInteractPressed = true;
  }

  triggerQteDirection(side: -1 | 1): void {
    if (side === -1) this.touchQteLeftPressed = true;
    else this.touchQteRightPressed = true;
  }

  triggerGrateStroke(dir: -1 | 1): void {
    this.touchGrateDelta = dir;
  }

  private applyTouchOverlayStyle(): void {
    const el = this.touchOverlayEl;
    if (!el) return;
    const bgAlpha = Math.max(0.24, Math.min(0.75, this.profile.touchOverlayOpacity));
    el.style.setProperty?.("--kd-touch-bg-alpha", bgAlpha.toFixed(2));
    el.style.setProperty?.("--kd-touch-scale", String(this.profile.touchOverlayScale));
    el.style.opacity = "0.94";
  }

  attachTouchOverlay(el: HTMLElement): void {
    this.touchOverlayEl = el;
    el.hidden = !this.touchActive;
    el.setAttribute?.("data-touch-mode", this.currentPhase === "sushi_service" ? "sushi" : "dive");
    el.setAttribute?.("data-phase-hidden", this.touchOverlayActiveForPhase ? "false" : "true");
    this.applyTouchOverlayStyle();

    const stickZone = el.querySelector<HTMLElement>("[data-touch-stick]");
    const stickKnob = el.querySelector<HTMLElement>("[data-touch-knob]");
    this.touchStickKnobEl = stickKnob;
    if (stickZone) {
      stickZone.addEventListener("pointerdown", (e) => {
        if (e.pointerType !== "touch") return;
        e.preventDefault();
        e.stopPropagation?.();
        this.activateTouch();
        tryCapturePointer(stickZone, e.pointerId);
        this.touchStickId = e.pointerId;
        const r = stickZone.getBoundingClientRect();
        this.touchOriginX = r.left + r.width * 0.5;
        this.touchOriginY = r.top + r.height * 0.5;
        this.touchStickMaxR = Math.max(28, Math.min(48, Math.min(r.width, r.height) * 0.39));
        stickZone.classList?.add("is-pressed");
        this.updateTouchStick(e.clientX, e.clientY, stickKnob);
      });
      stickZone.addEventListener("pointermove", (e) => {
        if (e.pointerId !== this.touchStickId) return;
        e.preventDefault();
        this.updateTouchStick(e.clientX, e.clientY, stickKnob);
      });
      const endStick = (e: PointerEvent) => {
        if (e.pointerId !== this.touchStickId) return;
        stickZone.classList?.remove("is-pressed");
        this.resetTouchStick();
      };
      stickZone.addEventListener("pointerup", endStick);
      stickZone.addEventListener("pointercancel", endStick);
    }

    // Sushi bar horizontal slide-friendly left/right movement pad
    const dpad = el.querySelector<HTMLElement>("[data-touch-dpad]");
    this.touchPadLeftEl = el.querySelector<HTMLElement>("[data-touch-left]");
    this.touchPadRightEl = el.querySelector<HTMLElement>("[data-touch-right]");
    if (dpad) {
      const updateDpad = (clientX: number) => {
        const r = dpad.getBoundingClientRect();
        if (r.width <= 0) return;
        const rel = (clientX - r.left) / r.width;
        const dir = rel < 0.48 ? -1 : rel > 0.52 ? 1 : this.touchPadMoveX || (rel < 0.5 ? -1 : 1);
        this.touchPadMoveX = dir;
        this.touchPadLeftEl?.classList?.toggle("is-pressed", dir < 0);
        this.touchPadRightEl?.classList?.toggle("is-pressed", dir > 0);
      };
      dpad.addEventListener("pointerdown", (e) => {
        if (e.pointerType !== "touch") return;
        e.preventDefault();
        e.stopPropagation?.();
        this.activateTouch();
        tryCapturePointer(dpad, e.pointerId);
        this.touchPadPointerId = e.pointerId;
        updateDpad(e.clientX);
      });
      dpad.addEventListener("pointermove", (e) => {
        if (e.pointerId !== this.touchPadPointerId) return;
        e.preventDefault();
        updateDpad(e.clientX);
      });
      const endDpad = (e: PointerEvent) => {
        if (e.pointerId !== this.touchPadPointerId) return;
        this.resetTouchPad();
      };
      dpad.addEventListener("pointerup", endDpad);
      dpad.addEventListener("pointercancel", endDpad);
    }

    // Primary Dive FIRE button with optional drag-to-aim directly from thumb press origin
    const fireBtn = el.querySelector<HTMLElement>("[data-touch-fire]");
    this.touchFireBtnEl = fireBtn;
    if (fireBtn) {
      fireBtn.addEventListener("pointerdown", (e) => {
        if (e.pointerType !== "touch") return;
        e.preventDefault();
        e.stopPropagation?.();
        this.activateTouch();
        tryCapturePointer(fireBtn, e.pointerId);
        this.touchFireId = e.pointerId;
        this.touchFireOriginX = typeof e.clientX === "number" ? e.clientX : 0;
        this.touchFireOriginY = typeof e.clientY === "number" ? e.clientY : 0;
        this.touchFireDragAiming = false;
        this.touchPrimaryHeld = true;
        this.touchPrimaryPressed = true;
        fireBtn.classList?.add("is-pressed");
      });
      fireBtn.addEventListener("pointermove", (e) => {
        if (e.pointerId !== this.touchFireId) return;
        e.preventDefault();
        const dx = e.clientX - this.touchFireOriginX;
        const dy = e.clientY - this.touchFireOriginY;
        const dist = Math.hypot(dx, dy);
        if (dist >= 10) {
          this.touchFireDragAiming = true;
          this.touchFireAimX = dx / dist;
          this.touchFireAimY = dy / dist;
        }
      });
      const releaseFire = (e: PointerEvent) => {
        if (this.touchFireId !== null && e.pointerId !== undefined && e.pointerId !== this.touchFireId) return;
        this.resetTouchFire();
      };
      fireBtn.addEventListener("pointerup", releaseFire);
      fireBtn.addEventListener("pointercancel", releaseFire);
    }

    const bindHold = (
      sel: string,
      getId: () => number | null,
      setId: (id: number | null) => void,
      setHeld: (v: boolean) => void,
      onPress?: () => void,
    ): HTMLElement | null => {
      const btn = el.querySelector<HTMLElement>(sel);
      if (!btn) return null;
      btn.addEventListener("pointerdown", (e) => {
        if (e.pointerType !== "touch") return;
        e.preventDefault();
        e.stopPropagation?.();
        this.activateTouch();
        tryCapturePointer(btn, e.pointerId);
        setId(e.pointerId);
        setHeld(true);
        btn.classList?.add("is-pressed");
        onPress?.();
      });
      const release = (e: PointerEvent) => {
        const activeId = getId();
        if (activeId !== null && e.pointerId !== undefined && e.pointerId !== activeId) return;
        setId(null);
        setHeld(false);
        btn.classList?.remove("is-pressed");
      };
      btn.addEventListener("pointerup", release);
      btn.addEventListener("pointercancel", release);
      return btn;
    };

    const bindTap = (sel: string, onPress: () => void) => {
      const btn = el.querySelector<HTMLElement>(sel);
      if (!btn) return;
      btn.addEventListener("pointerdown", (e) => {
        if (e.pointerType !== "touch") return;
        e.preventDefault();
        e.stopPropagation?.();
        this.activateTouch();
        btn.classList?.add("is-pressed");
        onPress();
      });
      const clear = () => btn.classList?.remove("is-pressed");
      btn.addEventListener("pointerup", clear);
      btn.addEventListener("pointercancel", clear);
      btn.addEventListener("pointerleave", clear);
    };

    this.touchDashBtnEl = bindHold(
      "[data-touch-dash]",
      () => this.touchDashId,
      (id) => (this.touchDashId = id),
      (v) => (this.touchDashHeld = v),
    );
    this.touchSushiDashBtnEl = bindHold(
      "[data-touch-sushi-dash]",
      () => this.touchSushiDashId,
      (id) => (this.touchSushiDashId = id),
      (v) => (this.touchSushiDashHeld = v),
    );
    this.touchActBtnEl = bindHold(
      "[data-touch-act]",
      () => this.touchActId,
      (id) => (this.touchActId = id),
      (v) => (this.touchInteractHeld = v),
      () => (this.touchInteractPressed = true),
    );
    bindTap("[data-touch-knife]", () => {
      this.touchSecondaryPressed = true;
    });
    bindTap("[data-touch-swap]", () => {
      this.desiredWeaponSlot = null;
      this.desiredWeaponTicksLeft = 0;
      this.touchSwapPressed = true;
    });
  }

  private resetTouchStick(): void {
    this.touchStickId = null;
    this.touchMoveX = 0;
    this.touchMoveY = 0;
    this.prevTouchStickSide = 0;
    if (this.touchStickKnobEl) {
      this.touchStickKnobEl.style.transform = "translate(0px, 0px)";
    }
  }

  private resetTouchPad(): void {
    this.touchPadPointerId = null;
    this.touchPadMoveX = 0;
    this.touchPadLeftEl?.classList?.remove("is-pressed");
    this.touchPadRightEl?.classList?.remove("is-pressed");
  }

  private resetTouchFire(): void {
    this.touchFireId = null;
    this.touchFireDragAiming = false;
    this.touchPrimaryHeld = false;
    this.touchFireBtnEl?.classList?.remove("is-pressed");
  }

  private releaseAllTouchControls(): void {
    this.resetTouchStick();
    this.resetTouchPad();
    this.resetTouchFire();
    this.touchCanvasAimId = null;
    this.touchDashId = null;
    this.touchDashHeld = false;
    this.touchDashBtnEl?.classList?.remove("is-pressed");
    this.touchSushiDashId = null;
    this.touchSushiDashHeld = false;
    this.touchSushiDashBtnEl?.classList?.remove("is-pressed");
    this.touchActId = null;
    this.touchInteractHeld = false;
    this.touchActBtnEl?.classList?.remove("is-pressed");
    this.touchPromptPointerId = null;
    this.touchPromptInteractHeld = false;
    this.touchPrimaryPressed = false;
    this.touchSecondaryPressed = false;
    this.touchInteractPressed = false;
    this.touchSwapPressed = false;
    this.touchReloadPressed = false;
    this.touchDronePressed = false;
    this.touchGadgetPressed = false;
    this.touchQteLeftPressed = false;
    this.touchQteRightPressed = false;
    this.touchGrateDelta = 0;
    this.desiredWeaponSlot = null;
    this.desiredWeaponTicksLeft = 0;
  }

  private updateTouchStick(cx: number, cy: number, knob: HTMLElement | null): void {
    const maxR = this.touchStickMaxR;
    const dx = cx - this.touchOriginX;
    const dy = cy - this.touchOriginY;
    const dist = Math.hypot(dx, dy);
    const clamped = Math.min(maxR, dist);
    const nx = dist > 4 ? (dx / dist) * (clamped / maxR) : 0;
    const ny = dist > 4 ? (dy / dist) * (clamped / maxR) : 0;
    this.touchMoveX = nx;
    this.touchMoveY = ny;
    if (knob) {
      knob.style.transform = `translate(${Math.round(nx * maxR)}px, ${Math.round(ny * maxR)}px)`;
    }
  }

  private resolveScreenAim(normX: number, normY: number): { readonly x: number; readonly y: number } | null {
    const projected = this.anchor.getAimDirectionFromScreen?.(normX, normY);
    if (projected) return projected;
    const rect = this.targetEl.getBoundingClientRect();
    const aspect = rect.width / Math.max(1, rect.height);
    const dx = (normX - this.anchor.getDiverNormalizedScreenX()) * aspect;
    const dy = normY - this.anchor.getDiverNormalizedScreenY();
    const len = Math.hypot(dx, dy);
    if (len <= 0.015) return null;
    return { x: dx / len, y: dy / len };
  }

  private activateTouch(): void {
    if (this.touchActive) return;
    this.touchActive = true;
    if (this.touchOverlayEl) {
      this.touchOverlayEl.hidden = false;
      this.applyTouchOverlayStyle();
    }
    this.onTouchActiveChange?.(true);
  }

  private readonly onKeyDown = (e: KeyboardEvent): void => {
    if (e.code === "F9") return; // Reserved for dev playtest drawer
    if (!e.repeat) this.keysPressed.add(e.code);
    this.keysDown.add(e.code);
    if (
      e.code === "Space" ||
      e.code === "ArrowUp" ||
      e.code === "ArrowDown" ||
      e.code === "ArrowLeft" ||
      e.code === "ArrowRight"
    ) {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag !== "INPUT" && tag !== "SELECT" && tag !== "TEXTAREA" && tag !== "BUTTON") {
        e.preventDefault();
      }
    }
  };

  private readonly onKeyUp = (e: KeyboardEvent): void => {
    this.keysDown.delete(e.code);
  };

  private readonly onPointerMove = (e: PointerEvent): void => {
    if (e.pointerType === "touch") {
      if (e.pointerId === this.touchCanvasAimId) {
        const rect = this.targetEl.getBoundingClientRect();
        if (rect.width > 0 && rect.height > 0) {
          this.touchCanvasNormX = (e.clientX - rect.left) / rect.width;
          this.touchCanvasNormY = (e.clientY - rect.top) / rect.height;
        }
      }
      return;
    }
    const rect = this.targetEl.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    this.mouseNormX = (e.clientX - rect.left) / rect.width;
    this.mouseNormY = (e.clientY - rect.top) / rect.height;
    this.hasSeenMousePointer = true;
    this.mouseAimMoved = true;
  };

  private readonly onPointerDown = (e: PointerEvent): void => {
    if (e.pointerType === "touch") {
      this.activateTouch();
      if (
        e.target === this.targetEl &&
        this.currentPhase === "dive" &&
        this.touchOverlayActiveForPhase &&
        this.touchCanvasAimId === null
      ) {
        const rect = this.targetEl.getBoundingClientRect();
        if (rect.width > 0 && rect.height > 0) {
          this.touchCanvasAimId = e.pointerId;
          this.touchCanvasNormX = (e.clientX - rect.left) / rect.width;
          this.touchCanvasNormY = (e.clientY - rect.top) / rect.height;
          this.mouseAimMoved = false;
        }
      }
      return;
    }
    if (e.target !== this.targetEl) return;
    this.onPointerMove(e);
    if (e.button === 0) {
      this.mouseDownLeft = true;
      this.mousePressedLeft = true;
    } else if (e.button === 2) {
      this.mouseDownRight = true;
      this.mousePressedRight = true;
    }
  };

  private readonly releaseTrackedPointer = (pointerId: number | undefined): void => {
    if (pointerId === undefined) return;
    if (pointerId === this.touchPromptPointerId) {
      this.touchPromptPointerId = null;
      this.touchPromptInteractHeld = false;
    }
    if (pointerId === this.touchCanvasAimId) {
      this.touchCanvasAimId = null;
    }
    if (pointerId === this.touchStickId) {
      this.resetTouchStick();
    }
    if (pointerId === this.touchPadPointerId) {
      this.resetTouchPad();
    }
    if (pointerId === this.touchFireId) {
      this.resetTouchFire();
    }
    if (pointerId === this.touchDashId) {
      this.touchDashId = null;
      this.touchDashHeld = false;
      this.touchDashBtnEl?.classList?.remove("is-pressed");
    }
    if (pointerId === this.touchSushiDashId) {
      this.touchSushiDashId = null;
      this.touchSushiDashHeld = false;
      this.touchSushiDashBtnEl?.classList?.remove("is-pressed");
    }
    if (pointerId === this.touchActId) {
      this.touchActId = null;
      this.touchInteractHeld = false;
      this.touchActBtnEl?.classList?.remove("is-pressed");
    }
  };

  private readonly onPointerUp = (e: PointerEvent): void => {
    this.releaseTrackedPointer(e.pointerId);
    if (e.pointerType === "touch") return;
    if (e.button === 0) this.mouseDownLeft = false;
    else if (e.button === 2) this.mouseDownRight = false;
  };

  private readonly onPointerCancel = (e: PointerEvent): void => {
    this.releaseTrackedPointer(e.pointerId);
    if (e.pointerType === "touch") return;
    this.mouseDownLeft = false;
    this.mouseDownRight = false;
  };

  private readonly onTouchStart = (): void => {
    this.activateTouch();
  };

  private readonly onWheel = (e: WheelEvent): void => {
    if (e.target !== this.targetEl) return;
    if (Math.abs(e.deltaY) >= 4) this.wheelSwapPending = true;
  };

  private readonly onContextMenu = (e: MouseEvent): void => {
    if (e.target === this.targetEl) e.preventDefault();
  };

  private readonly onBlur = (): void => {
    this.keysDown.clear();
    this.keysPressed.clear();
    this.mouseDownLeft = false;
    this.mousePressedLeft = false;
    this.mouseDownRight = false;
    this.mousePressedRight = false;
    this.releaseAllTouchControls();
    this.lastAimActive = false;
  };

  private readonly onGamepadDisconnected = (e: GamepadEvent): void => {
    this.calibrator.reset(`${e.gamepad.index}:${e.gamepad.id}`);
  };

  private bindEvents(): void {
    window.addEventListener("keydown", this.onKeyDown);
    window.addEventListener("keyup", this.onKeyUp);
    window.addEventListener("pointermove", this.onPointerMove);
    window.addEventListener("pointerdown", this.onPointerDown);
    window.addEventListener("pointerup", this.onPointerUp);
    window.addEventListener("pointercancel", this.onPointerCancel);
    window.addEventListener("touchstart", this.onTouchStart, { passive: true });
    window.addEventListener("wheel", this.onWheel, { passive: true });
    window.addEventListener("contextmenu", this.onContextMenu);
    window.addEventListener("blur", this.onBlur);
    window.addEventListener("gamepadconnected", this.onGamepadDisconnected);
    window.addEventListener("gamepaddisconnected", this.onGamepadDisconnected);
  }

  sample(tick: number): InputFrame {
    const base = createNeutralInputFrame(tick);
    const kb = this.profile.keyboardBindings;
    const isDown = (code: string | undefined) => (code ? this.keysDown.has(code) : false);
    const wasPressed = (code: string | undefined) => (code ? this.keysPressed.has(code) : false);

    let moveX =
      (isDown(kb["moveRight"]) || isDown("ArrowRight") ? 1 : 0) -
      (isDown(kb["moveLeft"]) || isDown("ArrowLeft") ? 1 : 0);
    let moveY =
      (isDown(kb["moveDown"]) || isDown("ArrowDown") ? 1 : 0) -
      (isDown(kb["moveUp"]) || isDown("ArrowUp") ? 1 : 0);

    let aimX = this.prevAimX;
    let aimY = this.prevAimY;
    let aimActive = false;

    if (this.mouseAimMoved) {
      const mouseAim = this.resolveScreenAim(this.mouseNormX, this.mouseNormY);
      if (mouseAim) {
        aimX = mouseAim.x;
        // Preserve exact passive due-east cursor aim without colliding with neutral default (1, 0)
        aimY = mouseAim.x === 1 && mouseAim.y === 0 ? 1e-6 : mouseAim.y;
      }
    }
    if (this.mouseDownLeft || this.mouseDownRight || this.mousePressedLeft || this.mousePressedRight) {
      aimActive = true;
    }

    if (wasPressed("Digit1")) this.requestWeaponSlot("harpoon", false);
    else if (wasPressed("Digit2")) this.requestWeaponSlot("firearm", false);
    else if (wasPressed("Digit3")) this.requestWeaponSlot("knife", false);

    let directSlotSwap = false;
    if (this.desiredWeaponSlot !== null) {
      if (this.currentPhase !== "dive" || this.currentWeaponSlot === this.desiredWeaponSlot || this.desiredWeaponTicksLeft <= 0) {
        this.desiredWeaponSlot = null;
        this.desiredWeaponTicksLeft = 0;
      } else {
        directSlotSwap = true;
        if (!this.hitstopActive) {
          this.desiredWeaponTicksLeft -= 1;
        }
      }
    }

    let dashHeld = isDown(kb["dash"]) || isDown("ShiftRight") || this.touchDashHeld || this.touchSushiDashHeld;
    let primaryHeld = this.mouseDownLeft || this.touchPrimaryHeld;
    let primaryPressed = this.mousePressedLeft || this.touchPrimaryPressed;
    let secondaryPressed = wasPressed("KeyK") || wasPressed("KeyV") || this.touchSecondaryPressed;
    let interactHeld = isDown(kb["interact"]) || isDown("KeyE") || this.touchInteractHeld || this.touchPromptInteractHeld;
    let interactPressed = wasPressed(kb["interact"]) || wasPressed("KeyE") || this.touchInteractPressed;
    const discardHeld = isDown(kb["discard"]) || isDown("KeyX");
    let grateDelta =
      wasPressed(kb["moveUp"]) || wasPressed("ArrowUp")
        ? 1
        : wasPressed(kb["moveDown"]) || wasPressed("ArrowDown")
          ? -1
          : this.touchGrateDelta;
    let reloadPressed = wasPressed(kb["reload"]) || this.touchReloadPressed;
    const droneExtractPressed = wasPressed(kb["droneExtract"]) || this.touchDronePressed;
    const useGadgetPressed = wasPressed("KeyG") || wasPressed("Digit4") || this.touchGadgetPressed;
    let weaponSwapPressed =
      wasPressed(kb["weaponSwap"]) ||
      this.wheelSwapPending ||
      this.touchSwapPressed ||
      directSlotSwap;
    let pausePressed = wasPressed(kb["pause"]) || wasPressed("KeyP");
    const enterPressed = wasPressed("Enter") || wasPressed("NumpadEnter");
    const cancelPressed = wasPressed("Escape") || (this.currentPhase === "dive" && this.mousePressedRight);
    let qteLeftPressed = wasPressed(kb["moveLeft"]) || wasPressed("ArrowLeft") || this.touchQteLeftPressed;
    let qteRightPressed = wasPressed(kb["moveRight"]) || wasPressed("ArrowRight") || this.touchQteRightPressed;

    // Touch stick mixes seamlessly when active (orients aim without locking out dash)
    if (Math.hypot(this.touchMoveX, this.touchMoveY) > 0.08) {
      moveX = this.touchMoveX;
      moveY = this.touchMoveY;
      const tLen = Math.hypot(moveX, moveY);
      aimX = moveX / tLen;
      aimY = moveY / tLen;
      this.mouseAimMoved = false;
    }
    const stickSide: -1 | 0 | 1 = this.touchMoveX < -0.55 ? -1 : this.touchMoveX > 0.55 ? 1 : 0;
    if (stickSide === -1 && this.prevTouchStickSide !== -1) qteLeftPressed = true;
    if (stickSide === 1 && this.prevTouchStickSide !== 1) qteRightPressed = true;
    this.prevTouchStickSide = stickSide;

    // Sushi bar touch horizontal directional pad
    if (this.touchPadMoveX !== 0) {
      moveX = this.touchPadMoveX;
    }

    // Direct canvas tap/drag aim on dive phase
    if (this.touchCanvasAimId !== null) {
      const canvasAim = this.resolveScreenAim(this.touchCanvasNormX, this.touchCanvasNormY);
      if (canvasAim) {
        aimX = canvasAim.x;
        aimY = canvasAim.y;
      }
      aimActive = true;
    }

    // Drag-to-aim while pressing FIRE overrides stick/canvas direction
    if (this.touchFireDragAiming) {
      aimX = this.touchFireAimX;
      aimY = this.touchFireAimY;
      aimActive = true;
    }
    if (this.touchPrimaryHeld || this.touchPrimaryPressed) {
      aimActive = true;
    }

    // Calibrated gamepad sampling (zero phantom triggers on resting -1.0 axes)
    const pads = typeof navigator !== "undefined" && typeof navigator.getGamepads === "function"
      ? navigator.getGamepads()
      : [];
    let activePad: Gamepad | null = null;
    for (let i = 0; i < pads.length; i++) {
      const p = pads[i];
      if (p && p.connected) {
        activePad = p;
        break;
      }
    }

    if (activePad) {
      const padKey = `${activePad.index}:${activePad.id}`;
      const dz = this.profile.gamepadDeadzone;
      const lx = this.calibrator.readStickAxis(padKey, 0, activePad.axes[0] ?? 0, dz);
      const ly = this.calibrator.readStickAxis(padKey, 1, activePad.axes[1] ?? 0, dz);
      const rx = this.calibrator.readStickAxis(padKey, 2, activePad.axes[2] ?? 0, dz);
      const ry = this.calibrator.readStickAxis(padKey, 3, activePad.axes[3] ?? 0, dz);

      const dpadX = (activePad.buttons[15]?.pressed ? 1 : 0) - (activePad.buttons[14]?.pressed ? 1 : 0);
      const dpadY = (activePad.buttons[13]?.pressed ? 1 : 0) - (activePad.buttons[12]?.pressed ? 1 : 0);
      if (Math.hypot(lx, ly) > 0.12) {
        moveX = lx;
        moveY = ly;
      } else if (dpadX !== 0 || dpadY !== 0) {
        moveX = dpadX;
        moveY = dpadY;
      }

      if (Math.hypot(rx, ry) > 0.25) {
        const rLen = Math.hypot(rx, ry);
        aimX = rx / rLen;
        aimY = ry / rLen;
        aimActive = true;
        this.mouseAimMoved = false;
      }

      // Trigger calibration handles both button.value and raw -1..+1 HID axes[4]/axes[5]
      const ltBtn = this.calibrator.readTriggerAxis(padKey, "b6", activePad.buttons[6]?.value ?? 0, 0.35);
      const rtBtn = this.calibrator.readTriggerAxis(padKey, "b7", activePad.buttons[7]?.value ?? 0, 0.35);
      const ltAxis =
        activePad.axes.length > 4
          ? this.calibrator.readTriggerAxis(padKey, "a4", activePad.axes[4] ?? -1, 0.35)
          : { value: 0, pressed: false };
      const rtAxis =
        activePad.axes.length > 5
          ? this.calibrator.readTriggerAxis(padKey, "a5", activePad.axes[5] ?? -1, 0.35)
          : { value: 0, pressed: false };

      if (ltBtn.pressed || ltAxis.pressed) aimActive = true;
      const padPrimary = rtBtn.pressed || rtAxis.pressed;
      const padSecondary = Boolean(activePad.buttons[5]?.pressed);
      const padInteract = Boolean(activePad.buttons[0]?.pressed);
      const padDash = Boolean(activePad.buttons[1]?.pressed || activePad.buttons[4]?.pressed || activePad.buttons[10]?.pressed);
      const padReload = Boolean(activePad.buttons[2]?.pressed);
      const padSwap = Boolean(activePad.buttons[3]?.pressed);
      const padPause = Boolean(activePad.buttons[9]?.pressed);
      const padLeft = lx < -0.55 || Boolean(activePad.buttons[14]?.pressed);
      const padRight = lx > 0.55 || Boolean(activePad.buttons[15]?.pressed);
      const padUp = ly < -0.55 || Boolean(activePad.buttons[12]?.pressed);
      const padDown = ly > 0.55 || Boolean(activePad.buttons[13]?.pressed);

      if (padDash) dashHeld = true;
      if (padPrimary) primaryHeld = true;
      if (padPrimary && !this.prevPadPrimary) primaryPressed = true;
      if (padSecondary && !this.prevPadSecondary) secondaryPressed = true;
      if (padInteract) interactHeld = true;
      if (padInteract && !this.prevPadInteract) interactPressed = true;
      if (padReload && !this.prevPadReload) reloadPressed = true;
      if (padSwap && !this.prevPadSwap) weaponSwapPressed = true;
      if (padPause && !this.prevPadPause) pausePressed = true;
      if (padLeft && !this.prevPadLeft) qteLeftPressed = true;
      if (padRight && !this.prevPadRight) qteRightPressed = true;
      if (padUp && !this.prevPadUp && grateDelta === 0) grateDelta = 1;
      if (padDown && !this.prevPadDown && grateDelta === 0) grateDelta = -1;

      this.prevPadPrimary = padPrimary;
      this.prevPadSecondary = padSecondary;
      this.prevPadInteract = padInteract;
      this.prevPadReload = padReload;
      this.prevPadSwap = padSwap;
      this.prevPadPause = padPause;
      this.prevPadLeft = padLeft;
      this.prevPadRight = padRight;
      this.prevPadUp = padUp;
      this.prevPadDown = padDown;
    }

    this.prevAimX = aimX;
    this.prevAimY = aimY;
    this.lastAimActive = aimActive;
    const command = this.commandQueue.shift() ?? null;

    // Reset per-tick edge latches (preserve combat action latches during brief hitstop frames
    // while clearing inputs already handled immediately by stepSim/stepDiveDuringHitstop).
    if (this.hitstopActive) {
      this.keysPressed.delete("Escape");
      this.keysPressed.delete("KeyP");
      this.keysPressed.delete("KeyG");
      this.keysPressed.delete("Digit4");
      this.keysPressed.delete("Digit1");
      this.keysPressed.delete("Digit2");
      this.keysPressed.delete("Digit3");
      if (kb["pause"]) this.keysPressed.delete(kb["pause"]);
      if (kb["droneExtract"]) this.keysPressed.delete(kb["droneExtract"]);
      if (kb["weaponSwap"]) this.keysPressed.delete(kb["weaponSwap"]);
      this.mousePressedRight = false;
      this.wheelSwapPending = false;
      this.touchSwapPressed = false;
      this.touchDronePressed = false;
      this.touchGadgetPressed = false;
    } else {
      this.keysPressed.clear();
      this.mousePressedLeft = false;
      this.mousePressedRight = false;
      this.wheelSwapPending = false;
      this.touchPrimaryPressed = false;
      this.touchSecondaryPressed = false;
      this.touchInteractPressed = false;
      this.touchSwapPressed = false;
      this.touchReloadPressed = false;
      this.touchDronePressed = false;
      this.touchGadgetPressed = false;
      this.touchQteLeftPressed = false;
      this.touchQteRightPressed = false;
      this.touchGrateDelta = 0;
    }

    return {
      ...base,
      tick,
      moveX,
      moveY,
      aimX,
      aimY,
      aimActive,
      dashHeld,
      primaryHeld,
      primaryPressed,
      secondaryPressed,
      interactHeld,
      interactPressed,
      discardHeld,
      reloadPressed,
      weaponSwapPressed,
      droneExtractPressed,
      useGadgetPressed,
      qteTapPressed: primaryPressed || interactPressed,
      qteLeftPressed,
      qteRightPressed,
      pourHeld: interactHeld || primaryHeld || isDown(kb["moveDown"]) || isDown("ArrowDown"),
      grateDelta,
      pausePressed,
      confirmPressed: interactPressed || enterPressed,
      cancelPressed,
      command,
    };
  }

  dispose(): void {
    window.removeEventListener("keydown", this.onKeyDown);
    window.removeEventListener("keyup", this.onKeyUp);
    window.removeEventListener("pointermove", this.onPointerMove);
    window.removeEventListener("pointerdown", this.onPointerDown);
    window.removeEventListener("pointerup", this.onPointerUp);
    window.removeEventListener("pointercancel", this.onPointerCancel);
    window.removeEventListener("touchstart", this.onTouchStart);
    window.removeEventListener("wheel", this.onWheel);
    window.removeEventListener("contextmenu", this.onContextMenu);
    window.removeEventListener("blur", this.onBlur);
    window.removeEventListener("gamepadconnected", this.onGamepadDisconnected);
    window.removeEventListener("gamepaddisconnected", this.onGamepadDisconnected);
  }
}
