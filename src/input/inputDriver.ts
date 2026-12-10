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
  type InputFrame,
  type MenuCommand,
} from "../contracts/index.js";
import { AxisBaselineCalibrator } from "./axisBaseline.js";

export interface DiverScreenAnchor {
  getDiverNormalizedScreenX(): number;
  getDiverNormalizedScreenY(): number;
}

export class InputDriver {
  private readonly targetEl: HTMLElement;
  private readonly anchor: DiverScreenAnchor;
  private readonly calibrator = new AxisBaselineCalibrator();
  private profile: ControlsProfile;

  private readonly keysDown = new Set<string>();
  private readonly keysPressed = new Set<string>();
  private readonly commandQueue: MenuCommand[] = [];

  private mouseDownLeft = false;
  private mousePressedLeft = false;
  private mouseDownRight = false;
  private mousePressedRight = false;
  private mouseNormX = 0.7;
  private mouseNormY = 0.5;
  private mouseAimMoved = false;
  private lastAimActive = false;
  private wheelSwapPending = false;

  // Edge tracking for gamepad buttons
  private prevPadPrimary = false;
  private prevPadSecondary = false;
  private prevPadInteract = false;
  private prevPadReload = false;
  private prevPadSwap = false;
  private prevPadPause = false;
  private prevPadLeft = false;
  private prevPadRight = false;
  private prevAimX = 1;
  private prevAimY = 0;

  // Strictly false at desktop boot — flipped only by real touch gestures
  private touchActive = false;
  private touchOverlayEl: HTMLElement | null = null;
  private touchStickId: number | null = null;
  private touchOriginX = 0;
  private touchOriginY = 0;
  private touchMoveX = 0;
  private touchMoveY = 0;
  private touchDashHeld = false;
  private touchPrimaryHeld = false;
  private touchPrimaryPressed = false;
  private touchSecondaryPressed = false;
  private touchInteractHeld = false;
  private touchInteractPressed = false;
  private touchSwapPressed = false;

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

  isTouchActive(): boolean {
    return this.touchActive;
  }

  isAimActive(): boolean {
    return this.lastAimActive;
  }

  setProfile(profile: ControlsProfile): void {
    this.profile = profile;
    if (this.touchOverlayEl) {
      this.touchOverlayEl.style.opacity = String(profile.touchOverlayOpacity);
    }
  }

  enqueueCommand(cmd: MenuCommand): void {
    this.commandQueue.push(cmd);
  }

  attachTouchOverlay(el: HTMLElement): void {
    this.touchOverlayEl = el;
    el.hidden = !this.touchActive;
    el.style.opacity = String(this.profile.touchOverlayOpacity);

    const stickZone = el.querySelector<HTMLElement>("[data-touch-stick]");
    const stickKnob = el.querySelector<HTMLElement>("[data-touch-knob]");
    if (stickZone) {
      stickZone.addEventListener("pointerdown", (e) => {
        if (e.pointerType !== "touch") return;
        e.preventDefault();
        this.activateTouch();
        stickZone.setPointerCapture(e.pointerId);
        this.touchStickId = e.pointerId;
        const r = stickZone.getBoundingClientRect();
        this.touchOriginX = r.left + r.width * 0.5;
        this.touchOriginY = r.top + r.height * 0.5;
        this.updateTouchStick(e.clientX, e.clientY, stickKnob);
      });
      stickZone.addEventListener("pointermove", (e) => {
        if (e.pointerId !== this.touchStickId) return;
        e.preventDefault();
        this.updateTouchStick(e.clientX, e.clientY, stickKnob);
      });
      const endStick = (e: PointerEvent) => {
        if (e.pointerId !== this.touchStickId) return;
        this.touchStickId = null;
        this.touchMoveX = 0;
        this.touchMoveY = 0;
        if (stickKnob) stickKnob.style.transform = "translate(0px, 0px)";
      };
      stickZone.addEventListener("pointerup", endStick);
      stickZone.addEventListener("pointercancel", endStick);
    }

    const bindHold = (sel: string, setHeld: (v: boolean) => void, onPress?: () => void) => {
      const btn = el.querySelector<HTMLElement>(sel);
      if (!btn) return;
      btn.addEventListener("pointerdown", (e) => {
        if (e.pointerType !== "touch") return;
        e.preventDefault();
        this.activateTouch();
        setHeld(true);
        onPress?.();
      });
      const release = () => setHeld(false);
      btn.addEventListener("pointerup", release);
      btn.addEventListener("pointercancel", release);
      btn.addEventListener("pointerleave", release);
    };

    bindHold("[data-touch-fire]", (v) => (this.touchPrimaryHeld = v), () => (this.touchPrimaryPressed = true));
    bindHold("[data-touch-dash]", (v) => (this.touchDashHeld = v));
    bindHold("[data-touch-act]", (v) => (this.touchInteractHeld = v), () => (this.touchInteractPressed = true));
    bindHold("[data-touch-knife]", () => {}, () => (this.touchSecondaryPressed = true));
    bindHold("[data-touch-swap]", () => {}, () => (this.touchSwapPressed = true));
  }

  private updateTouchStick(cx: number, cy: number, knob: HTMLElement | null): void {
    const maxR = 44;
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

  private activateTouch(): void {
    if (this.touchActive) return;
    this.touchActive = true;
    if (this.touchOverlayEl) {
      this.touchOverlayEl.hidden = false;
      this.touchOverlayEl.style.opacity = String(this.profile.touchOverlayOpacity);
    }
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
    if (e.pointerType === "touch") return;
    const rect = this.targetEl.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    this.mouseNormX = (e.clientX - rect.left) / rect.width;
    this.mouseNormY = (e.clientY - rect.top) / rect.height;
    this.mouseAimMoved = true;
  };

  private readonly onPointerDown = (e: PointerEvent): void => {
    if (e.pointerType === "touch") {
      this.activateTouch();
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

  private readonly onPointerUp = (e: PointerEvent): void => {
    if (e.pointerType === "touch") return;
    if (e.button === 0) this.mouseDownLeft = false;
    else if (e.button === 2) this.mouseDownRight = false;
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
    this.touchDashHeld = false;
    this.touchPrimaryHeld = false;
    this.touchPrimaryPressed = false;
    this.touchInteractHeld = false;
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
      const rect = this.targetEl.getBoundingClientRect();
      const aspect = rect.width / Math.max(1, rect.height);
      const dx = (this.mouseNormX - this.anchor.getDiverNormalizedScreenX()) * aspect;
      const dy = this.mouseNormY - this.anchor.getDiverNormalizedScreenY();
      const len = Math.hypot(dx, dy);
      if (len > 0.015) {
        aimX = dx / len;
        aimY = dy / len;
      }
    }
    if (this.mouseDownLeft || this.mouseDownRight || this.mousePressedLeft || this.mousePressedRight) {
      aimActive = true;
    }

    let dashHeld = isDown(kb["dash"]) || isDown("ShiftRight") || this.touchDashHeld;
    let primaryHeld = this.mouseDownLeft || this.touchPrimaryHeld;
    let primaryPressed = this.mousePressedLeft || this.touchPrimaryPressed;
    let secondaryPressed = this.mousePressedRight || wasPressed("KeyK") || this.touchSecondaryPressed;
    let interactHeld = isDown(kb["interact"]) || isDown("KeyE") || this.touchInteractHeld;
    let interactPressed = wasPressed(kb["interact"]) || wasPressed("KeyE") || this.touchInteractPressed;
    const discardHeld = isDown(kb["discard"]) || isDown("KeyX");
    const grateDelta =
      wasPressed(kb["moveUp"]) || wasPressed("ArrowUp")
        ? 1
        : wasPressed(kb["moveDown"]) || wasPressed("ArrowDown")
          ? -1
          : 0;
    let reloadPressed = wasPressed(kb["reload"]);
    let weaponSwapPressed =
      wasPressed(kb["weaponSwap"]) ||
      wasPressed("Digit1") ||
      wasPressed("Digit2") ||
      wasPressed("Digit3") ||
      this.wheelSwapPending ||
      this.touchSwapPressed;
    let pausePressed = wasPressed(kb["pause"]) || wasPressed("KeyP");
    let qteLeftPressed = wasPressed(kb["moveLeft"]) || wasPressed("ArrowLeft");
    let qteRightPressed = wasPressed(kb["moveRight"]) || wasPressed("ArrowRight");

    // Touch stick mixes seamlessly when active (orients aim without locking out dash)
    if (Math.hypot(this.touchMoveX, this.touchMoveY) > 0.08) {
      moveX = this.touchMoveX;
      moveY = this.touchMoveY;
      const tLen = Math.hypot(moveX, moveY);
      aimX = moveX / tLen;
      aimY = moveY / tLen;
      this.mouseAimMoved = false;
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
      if (Math.hypot(lx, ly) > 0.05) {
        moveX = lx;
        moveY = ly;
      } else if (dpadX !== 0 || dpadY !== 0) {
        moveX = dpadX;
        moveY = dpadY;
      }

      if (Math.hypot(rx, ry) > 0.2) {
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

      this.prevPadPrimary = padPrimary;
      this.prevPadSecondary = padSecondary;
      this.prevPadInteract = padInteract;
      this.prevPadReload = padReload;
      this.prevPadSwap = padSwap;
      this.prevPadPause = padPause;
      this.prevPadLeft = padLeft;
      this.prevPadRight = padRight;
    }

    this.prevAimX = aimX;
    this.prevAimY = aimY;
    this.lastAimActive = aimActive;
    const command = this.commandQueue.shift() ?? null;

    // Reset per-tick edge latches
    this.keysPressed.clear();
    this.mousePressedLeft = false;
    this.mousePressedRight = false;
    this.wheelSwapPending = false;
    this.touchPrimaryPressed = false;
    this.touchSecondaryPressed = false;
    this.touchInteractPressed = false;
    this.touchSwapPressed = false;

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
      qteTapPressed: primaryPressed || interactPressed,
      qteLeftPressed,
      qteRightPressed,
      pourHeld: interactHeld || primaryHeld || isDown(kb["moveDown"]) || isDown("ArrowDown"),
      grateDelta,
      pausePressed,
      confirmPressed: interactPressed || wasPressed("Enter"),
      cancelPressed: wasPressed("Escape"),
      command,
    };
  }

  dispose(): void {
    window.removeEventListener("keydown", this.onKeyDown);
    window.removeEventListener("keyup", this.onKeyUp);
    window.removeEventListener("pointermove", this.onPointerMove);
    window.removeEventListener("pointerdown", this.onPointerDown);
    window.removeEventListener("pointerup", this.onPointerUp);
    window.removeEventListener("touchstart", this.onTouchStart);
    window.removeEventListener("wheel", this.onWheel);
    window.removeEventListener("contextmenu", this.onContextMenu);
    window.removeEventListener("blur", this.onBlur);
    window.removeEventListener("gamepadconnected", this.onGamepadDisconnected);
    window.removeEventListener("gamepaddisconnected", this.onGamepadDisconnected);
  }
}
