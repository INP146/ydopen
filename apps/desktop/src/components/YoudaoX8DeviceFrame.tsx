import {
  Camera,
  Layers,
  ShieldCheck,
  Terminal,
  Usb,
} from 'lucide-react';
import type {
  KeyboardEvent as ReactKeyboardEvent,
  PointerEvent as ReactPointerEvent,
  ReactNode,
} from 'react';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import type { ScreenshotCaptureResult } from '../../shared/ipc.js';
import { cn } from '../lib/utils.js';
import { Button } from './ui/button.js';

export interface YoudaoX8DeviceFrameProps {
  screenshot: ScreenshotCaptureResult | null;
  hasControl: boolean;
  busy: boolean;
  onCapture: () => void;
  /** Optional interactive live screen node (e.g. 936×280 <canvas>) mounted inside the screen aperture */
  liveScreenOverlay?: ReactNode;
  /** Optional physical hardware button callbacks on the bottom-right rim */
  onPhysicalHomeClick?: () => void;
  onPhysicalPowerClick?: () => void;
  /** Enable Electron window dragging on the device bezel (for standalone simulator window) */
  draggableFrame?: boolean;
  /** Optional live telemetry pills shown on the X8 standby screen before a screenshot is taken */
  telemetry?: {
    hardened?: boolean;
    activeSlot?: string | null;
    wifiIp?: string | null;
    sshRunning?: boolean;
    agentOnline?: boolean;
  };
  className?: string;
}

const BUTTON_PROXIMITY_ENTER = 18;
const BUTTON_PROXIMITY_EXIT = 23;
const BUTTON_EXTEND_OFFSET_Y = 10;
const BUTTON_PRESS_OFFSET_Y = 4.2;

const HOME_HIT_BOX = { minX: 676, maxX: 774, minY: 238, maxY: 272 } as const;
const POWER_HIT_BOX = { minX: 800, maxX: 880, minY: 238, maxY: 272 } as const;

function distanceToRect(
  px: number,
  py: number,
  minX: number,
  maxX: number,
  minY: number,
  maxY: number,
): number {
  const dx = Math.max(minX - px, 0, px - maxX);
  const dy = Math.max(minY - py, 0, py - maxY);
  return Math.hypot(dx, dy);
}

function pointInBox(
  px: number,
  py: number,
  box: { minX: number; maxX: number; minY: number; maxY: number },
): boolean {
  return (
    px >= box.minX && px <= box.maxX && py >= box.minY && py <= box.maxY
  );
}

/**
 * 1:1 photogrammetric vector & interactive screen replica of the Youdao Dictionary Pen X8
 * (`YDPX8-1 CHN PLUS`), modeled directly from physical top-down hardware measurements:
 * - ~4.0:1 stadium-squircle anodized silver-titanium outer unibody frame
 * - Twin spring-loaded scan trigger pins protruding from the left tip
 * - Full-face 2.5D curved piano-black glass cover with top/bottom specular reflection lines
 * - Left hollow transparent optical scan window with dark-crimson center aiming hairline
 * - Right-offset rounded 936×280 (3.343:1) display aperture
 * - Bottom-right physical button pair: matte silver smart/voice key + crimson-red power key
 */
export function YoudaoX8DeviceFrame({
  screenshot,
  hasControl,
  busy,
  onCapture,
  liveScreenOverlay,
  onPhysicalHomeClick,
  onPhysicalPowerClick,
  draggableFrame = false,
  telemetry,
  className,
}: YoudaoX8DeviceFrameProps) {
  const uid = useId().replace(/:/g, '');
  const glassMaskId = `x8-glass-cutout-${uid}`;
  const metalGradId = `x8-metal-frame-${uid}`;
  const metalInnerId = `x8-metal-chamfer-${uid}`;
  const glassGradId = `x8-black-glass-${uid}`;
  const glassSheenId = `x8-glass-sheen-${uid}`;
  const specLineId = `x8-specular-line-${uid}`;
  const pinGradId = `x8-trigger-pin-${uid}`;
  const silverBtnId = `x8-silver-btn-${uid}`;
  const redBtnId = `x8-red-btn-${uid}`;
  const btnSlotShadowId = `x8-btn-slot-shadow-${uid}`;

  const frameRef = useRef<HTMLDivElement | null>(null);
  const [homeNear, setHomeNear] = useState(false);
  const [homeHovered, setHomeHovered] = useState(false);
  const [homeFocused, setHomeFocused] = useState(false);
  const [homePressed, setHomePressed] = useState(false);

  const [powerNear, setPowerNear] = useState(false);
  const [powerHovered, setPowerHovered] = useState(false);
  const [powerFocused, setPowerFocused] = useState(false);
  const [powerPressed, setPowerPressed] = useState(false);

  const hasHomeAction = Boolean(onPhysicalHomeClick);
  const hasPowerAction = Boolean(onPhysicalPowerClick);
  const hasInteractiveButtons = hasHomeAction || hasPowerAction;

  const resetAllButtonStates = useCallback(() => {
    setHomeNear(false);
    setHomeHovered(false);
    setHomePressed(false);
    setPowerNear(false);
    setPowerHovered(false);
    setPowerPressed(false);
  }, []);

  useEffect(() => {
    if (!hasHomeAction) {
      setHomeNear(false);
      setHomeHovered(false);
      setHomeFocused(false);
      setHomePressed(false);
    }
  }, [hasHomeAction]);

  useEffect(() => {
    if (!hasPowerAction) {
      setPowerNear(false);
      setPowerHovered(false);
      setPowerFocused(false);
      setPowerPressed(false);
    }
  }, [hasPowerAction]);

  const syncProximityAtClientPoint = useCallback(
    (clientX: number, clientY: number, buttons: number) => {
      if (!hasInteractiveButtons) return;
      // 屏幕或其他区域按住左键拖拽时立即收回实体键，防止被 pointerCapture 卡住
      if ((buttons & 1) !== 0 && !homePressed && !powerPressed) {
        setHomeNear(false);
        setHomeHovered(false);
        setPowerNear(false);
        setPowerHovered(false);
        return;
      }

      const el = frameRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;

      const svgX = ((clientX - rect.left) / rect.width) * 1000;
      const svgY = ((clientY - rect.top) / rect.height) * 264;

      const distHome = distanceToRect(svgX, svgY, 684, 766, 250, 262);
      const distPower = distanceToRect(svgX, svgY, 808, 872, 250, 262);
      const closerToHome = !hasPowerAction || distHome <= distPower;
      const closerToPower = !hasHomeAction || distPower < distHome;

      if (hasHomeAction) {
        const inHit = pointInBox(svgX, svgY, HOME_HIT_BOX);
        setHomeHovered(inHit);
        setHomeNear((prev) =>
          closerToHome &&
          distHome <= (prev ? BUTTON_PROXIMITY_EXIT : BUTTON_PROXIMITY_ENTER),
        );
      }
      if (hasPowerAction) {
        const inHit = pointInBox(svgX, svgY, POWER_HIT_BOX);
        setPowerHovered(inHit);
        setPowerNear((prev) =>
          closerToPower &&
          distPower <= (prev ? BUTTON_PROXIMITY_EXIT : BUTTON_PROXIMITY_ENTER),
        );
      }
    },
    [
      hasInteractiveButtons,
      hasHomeAction,
      hasPowerAction,
      homePressed,
      powerPressed,
    ],
  );

  const handleFramePointerMove = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>) => {
      syncProximityAtClientPoint(e.clientX, e.clientY, e.buttons);
    },
    [syncProximityAtClientPoint],
  );

  const handleKeyActivate = useCallback(
    (cb: (() => void) | undefined) => (e: ReactKeyboardEvent<SVGGElement>) => {
      if (!cb) return;
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        cb();
      }
    },
    [],
  );

  const homeExtended =
    hasHomeAction && (homeNear || homeHovered || homeFocused || homePressed);
  const powerExtended =
    hasPowerAction &&
    (powerNear || powerHovered || powerFocused || powerPressed);

  // 仅当任一按键处于冒出状态时挂载全局指针追踪，确保快速移出容器、canvas 捕获指针或窗口失焦时必定收回
  useEffect(() => {
    if (!homeExtended && !powerExtended) return;

    const onWindowPointerMove = (ev: PointerEvent) => {
      syncProximityAtClientPoint(ev.clientX, ev.clientY, ev.buttons);
    };
    const onWindowPointerUp = () => {
      setHomePressed(false);
      setPowerPressed(false);
    };
    const onWindowLeaveOrBlur = () => {
      resetAllButtonStates();
      setHomeFocused(false);
      setPowerFocused(false);
    };

    window.addEventListener('pointermove', onWindowPointerMove, {
      passive: true,
    });
    window.addEventListener('pointerup', onWindowPointerUp, { passive: true });
    window.addEventListener('blur', onWindowLeaveOrBlur);
    document.documentElement.addEventListener(
      'mouseleave',
      onWindowLeaveOrBlur,
    );

    return () => {
      window.removeEventListener('pointermove', onWindowPointerMove);
      window.removeEventListener('pointerup', onWindowPointerUp);
      window.removeEventListener('blur', onWindowLeaveOrBlur);
      document.documentElement.removeEventListener(
        'mouseleave',
        onWindowLeaveOrBlur,
      );
    };
  }, [
    homeExtended,
    powerExtended,
    syncProximityAtClientPoint,
    resetAllButtonStates,
  ]);

  const homeOffsetY = homeExtended
    ? homePressed
      ? BUTTON_PRESS_OFFSET_Y
      : BUTTON_EXTEND_OFFSET_Y
    : 0;
  const powerOffsetY = powerExtended
    ? powerPressed
      ? BUTTON_PRESS_OFFSET_Y
      : BUTTON_EXTEND_OFFSET_Y
    : 0;

  return (
    <div
      className={cn(
        'relative w-full select-none',
        hasInteractiveButtons && 'pb-1.5',
        className,
      )}
    >
      {/* Coordinate container locked to exact 1000 : 264 CAD viewBox */}
      <div
        ref={frameRef}
        onPointerMove={hasInteractiveButtons ? handleFramePointerMove : undefined}
        onPointerLeave={hasInteractiveButtons ? resetAllButtonStates : undefined}
        className="relative aspect-[1000/264] w-full drop-shadow-[0_14px_28px_rgba(0,0,0,0.65)]"
      >
        <svg
          viewBox="0 0 1000 264"
          className="block h-full w-full overflow-visible"
          aria-label="有道词典笔 X8 实机机身模型"
        >
          <defs>
            {/* Matte space-silver anodized aluminum outer rim */}
            <linearGradient id={metalGradId} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#d8d8df" />
              <stop offset="18%" stopColor="#b4b4be" />
              <stop offset="52%" stopColor="#8e8e99" />
              <stop offset="86%" stopColor="#6c6c76" />
              <stop offset="100%" stopColor="#52525c" />
            </linearGradient>

            {/* Inner metallic chamfer step */}
            <linearGradient id={metalInnerId} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#71717b" />
              <stop offset="50%" stopColor="#3f3f47" />
              <stop offset="100%" stopColor="#9f9faa" />
            </linearGradient>

            {/* Deep 2.5D laminated obsidian black glass */}
            <linearGradient id={glassGradId} x1="0" y1="0" x2="1" y2="1">
              <stop offset="0%" stopColor="#0b0b0f" />
              <stop offset="35%" stopColor="#050508" />
              <stop offset="75%" stopColor="#07070b" />
              <stop offset="100%" stopColor="#0d0d13" />
            </linearGradient>

            {/* Subtle diagonal studio reflection across the full 2.5D black glass */}
            <linearGradient id={glassSheenId} x1="0" y1="0" x2="0.65" y2="1">
              <stop offset="0%" stopColor="#ffffff" stopOpacity="0.05" />
              <stop offset="32%" stopColor="#ffffff" stopOpacity="0.018" />
              <stop offset="68%" stopColor="#ffffff" stopOpacity="0" />
              <stop offset="100%" stopColor="#ffffff" stopOpacity="0.02" />
            </linearGradient>

            {/* 2.5D curved-glass edge specular highlight line */}
            <linearGradient id={specLineId} x1="0" y1="0" x2="1" y2="0">
              <stop offset="0%" stopColor="#ffffff" stopOpacity="0" />
              <stop offset="8%" stopColor="#ffffff" stopOpacity="0.22" />
              <stop offset="50%" stopColor="#ffffff" stopOpacity="0.3" />
              <stop offset="92%" stopColor="#ffffff" stopOpacity="0.22" />
              <stop offset="100%" stopColor="#ffffff" stopOpacity="0" />
            </linearGradient>

            {/* Left twin spring-loaded scan trigger pins */}
            <linearGradient id={pinGradId} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#c4c4cc" />
              <stop offset="50%" stopColor="#9a9aa4" />
              <stop offset="100%" stopColor="#6e6e77" />
            </linearGradient>

            {/* Bottom matte silver voice/smart button */}
            <linearGradient id={silverBtnId} x1="0" y1="0" x2="1" y2="0">
              <stop offset="0%" stopColor="#7a7a85" />
              <stop offset="15%" stopColor="#bcbcc6" />
              <stop offset="85%" stopColor="#a5a5b0" />
              <stop offset="100%" stopColor="#686872" />
            </linearGradient>

            {/* Bottom signature Youdao crimson-red anodized power button */}
            <linearGradient id={redBtnId} x1="0" y1="0" x2="1" y2="0">
              <stop offset="0%" stopColor="#691116" />
              <stop offset="16%" stopColor="#c81e27" />
              <stop offset="55%" stopColor="#dc2626" />
              <stop offset="86%" stopColor="#b91c1c" />
              <stop offset="100%" stopColor="#5c0f14" />
            </linearGradient>

            {/* 铝机身底沿投在弹出按键根部的固定槽口阴影 */}
            <linearGradient id={btnSlotShadowId} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#000000" stopOpacity="0.5" />
              <stop offset="100%" stopColor="#000000" stopOpacity="0" />
            </linearGradient>

            {/* Mask punching the hollow scan window cleanly through the black glass & metal */}
            <mask id={glassMaskId}>
              <rect x="0" y="0" width="1000" height="264" fill="white" />
              <rect
                x="31"
                y="61"
                width="93"
                height="138"
                rx="18"
                fill="black"
              />
            </mask>
          </defs>

          {/* 1. Twin Left Protruding Spring Scan-Trigger Pins (笔头双弹簧微动触点) */}
          <g>
            <rect
              x="4.5"
              y="54"
              width="12"
              height="14.5"
              rx="3.2"
              fill={`url(#${pinGradId})`}
              stroke="#3f3f46"
              strokeWidth="0.6"
            />
            <rect
              x="4.5"
              y="191.5"
              width="12"
              height="14.5"
              rx="3.2"
              fill={`url(#${pinGradId})`}
              stroke="#3f3f46"
              strokeWidth="0.6"
            />
          </g>

          {/* 2. Bottom Protruding Physical Buttons (底部右侧银白语音/返回键 + 标志性红电源键；鼠标靠近时从机身槽内平滑冒出一节) */}
          <g className="pointer-events-none">
            {/* 银白智能 / Home 键 */}
            <g
              style={{
                transform: `translateY(${homeOffsetY}px)`,
                transition: homePressed
                  ? 'transform 75ms ease-out'
                  : 'transform 180ms cubic-bezier(0.22, 1, 0.36, 1)',
              }}
            >
              <rect
                x="684"
                y="232.2"
                width="82"
                height="24"
                rx="3"
                fill={`url(#${silverBtnId})`}
                stroke={homeHovered || homeFocused ? '#f4f4f5' : '#3f3f46'}
                strokeWidth={homeHovered || homeFocused ? '0.85' : '0.6'}
              />
              {homeExtended && (
                <rect
                  x="684.9"
                  y="233.1"
                  width="80.2"
                  height="22.2"
                  rx="2.2"
                  fill="none"
                  stroke="#ffffff"
                  strokeOpacity={homeHovered || homeFocused ? '0.45' : '0.2'}
                  strokeWidth="0.6"
                />
              )}
              {/* 按键从机身内滑出时显露的激光微雕 HOME 标识 */}
              <g
                opacity={
                  homeExtended ? (homeHovered || homeFocused ? 0.92 : 0.68) : 0
                }
                style={{ transition: 'opacity 140ms ease-out' }}
              >
                <path
                  d="M710.5 249.2 L713.8 246.3 L717.1 249.2 M711.6 248.5 V251.7 H716.0 V248.5"
                  fill="none"
                  stroke="#27272a"
                  strokeWidth="1.15"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
                <text
                  x="720.2"
                  y="251.3"
                  fill="#27272a"
                  fontSize="6.8"
                  fontWeight="700"
                  fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
                  letterSpacing="0.7"
                >
                  HOME
                </text>
              </g>
            </g>

            {/* 有道红阳极氧化电源 / 亮息屏键 */}
            <g
              style={{
                transform: `translateY(${powerOffsetY}px)`,
                transition: powerPressed
                  ? 'transform 75ms ease-out'
                  : 'transform 180ms cubic-bezier(0.22, 1, 0.36, 1)',
              }}
            >
              <rect
                x="808"
                y="232.4"
                width="64"
                height="24"
                rx="3"
                fill={`url(#${redBtnId})`}
                stroke={powerHovered || powerFocused ? '#fca5a5' : '#450a0a'}
                strokeWidth={powerHovered || powerFocused ? '0.85' : '0.6'}
              />
              {powerExtended && (
                <rect
                  x="808.9"
                  y="233.3"
                  width="62.2"
                  height="22.2"
                  rx="2.2"
                  fill="none"
                  stroke="#fecaca"
                  strokeOpacity={powerHovered || powerFocused ? '0.5' : '0.2'}
                  strokeWidth="0.6"
                />
              )}
              {/* 按键从机身内滑出时显露的激光微雕电源图标 */}
              <g
                opacity={
                  powerExtended
                    ? powerHovered || powerFocused
                      ? 0.96
                      : 0.76
                    : 0
                }
                style={{ transition: 'opacity 140ms ease-out' }}
              >
                <path
                  d="M 842.14 247.22 A 3.2 3.2 0 1 1 837.86 247.22 M 840 245.4 V 249.2"
                  fill="none"
                  stroke="#fff1f2"
                  strokeWidth="1.25"
                  strokeLinecap="round"
                />
              </g>
            </g>

            {/* 铝机身底沿 (y=252) 投射在滑动键体上的固定出槽口阴影 */}
            <rect
              x="684.5"
              y="252"
              width="81"
              height="2.5"
              fill={`url(#${btnSlotShadowId})`}
            />
            <rect
              x="808.5"
              y="252"
              width="63"
              height="2.5"
              fill={`url(#${btnSlotShadowId})`}
            />
          </g>

          {/* 3. Anodized Silver-Titanium Outer Unibody Frame */}
          <g mask={`url(#${glassMaskId})`}>
            <rect
              x="14"
              y="8"
              width="976"
              height="244"
              rx="46"
              fill={`url(#${metalGradId})`}
            />
            {/* Outer top metallic rim highlight */}
            <rect
              x="14.75"
              y="8.75"
              width="974.5"
              height="242.5"
              rx="45.25"
              fill="none"
              stroke="#f4f4f7"
              strokeOpacity="0.45"
              strokeWidth="1.1"
            />
            {/* Chamfered dark gasket channel between aluminum rim and 2.5D glass */}
            <rect
              x="19.5"
              y="13.5"
              width="965"
              height="233"
              rx="41.5"
              fill="#050507"
              stroke={`url(#${metalInnerId})`}
              strokeWidth="1"
            />

            {/* 4. Full-Face 2.5D Curved Black Glass Cover */}
            <rect
              x="21.5"
              y="15.5"
              width="961"
              height="229"
              rx="39.5"
              fill={`url(#${glassGradId})`}
            />

            {/* Subtle diagonal studio sheen across the full 2.5D black glass */}
            <rect
              x="21.5"
              y="15.5"
              width="961"
              height="229"
              rx="39.5"
              fill={`url(#${glassSheenId})`}
            />

            {/* 2.5D Curved Glass Top & Bottom Specular Highlight Lines */}
            <line
              x1="64"
              y1="20.5"
              x2="940"
              y2="20.5"
              stroke={`url(#${specLineId})`}
              strokeWidth="1.15"
            />
            <line
              x1="64"
              y1="239.5"
              x2="940"
              y2="239.5"
              stroke={`url(#${specLineId})`}
              strokeWidth="0.85"
              opacity="0.55"
            />
          </g>

          {/* 5. Left Hollow Transparent Scan Window (左侧真实镂空透明扫描视窗 + 准星中心线) */}
          <g>
            {/* Inner recessed wall shadow casting slightly from the black glass thickness */}
            <rect
              x="32.5"
              y="62.5"
              width="90"
              height="135"
              rx="16.5"
              fill="none"
              stroke="#040406"
              strokeOpacity="0.65"
              strokeWidth="2.5"
            />
            {/* Machined inner bezel rim highlight */}
            <rect
              x="31"
              y="61"
              width="93"
              height="138"
              rx="18"
              fill="none"
              stroke="#3f3f48"
              strokeOpacity="0.7"
              strokeWidth="1.1"
            />
            {/* Signature Youdao X8 horizontal crimson aiming hairline on left inner edge */}
            <line
              x1="32"
              y1="130"
              x2="54.5"
              y2="130"
              stroke="#a11d24"
              strokeWidth="1.35"
              strokeLinecap="round"
            />
          </g>

          {/* 6. Active 936×280 Rounded Screen Sub-Bezel Hairline */}
          <rect
            x="317.5"
            y="33.5"
            width="643"
            height="193"
            rx="15.5"
            fill="#030305"
            stroke="#1f1f26"
            strokeWidth="1"
          />

          {/* 6b. 顶层靠近感应带与宽容错实体按键点击热区（位于屏幕 y<=226 外侧，不遮挡触控屏） */}
          {hasInteractiveButtons && (
            <g>
              {/* 下方贴边靠近感应带：让鼠标从机身正下方移近时触发按键冒出 */}
              <rect
                x="664"
                y="250"
                width="228"
                height="26"
                fill="transparent"
              />

              {onPhysicalHomeClick && (
                <g
                  role="button"
                  tabIndex={0}
                  aria-label="点击触发词典笔 Home 返回桌面键"
                  className="cursor-pointer outline-none"
                  onPointerEnter={() => setHomeHovered(true)}
                  onPointerLeave={() => {
                    setHomeHovered(false);
                    setHomePressed(false);
                  }}
                  onPointerDown={(e) => {
                    if (e.button === 0) {
                      // 阻止鼠标点击残留 DOM focus 导致移开后不缩回
                      e.preventDefault();
                      setHomePressed(true);
                    }
                  }}
                  onPointerUp={() => setHomePressed(false)}
                  onPointerCancel={() => setHomePressed(false)}
                  onFocus={(e) => {
                    if (e.currentTarget.matches(':focus-visible')) {
                      setHomeFocused(true);
                    }
                  }}
                  onBlur={() => {
                    setHomeFocused(false);
                    setHomePressed(false);
                  }}
                  onKeyDown={handleKeyActivate(onPhysicalHomeClick)}
                  onClick={onPhysicalHomeClick}
                >
                  <rect
                    x={HOME_HIT_BOX.minX}
                    y={HOME_HIT_BOX.minY}
                    width={HOME_HIT_BOX.maxX - HOME_HIT_BOX.minX}
                    height={HOME_HIT_BOX.maxY - HOME_HIT_BOX.minY}
                    rx="7"
                    fill="transparent"
                  />
                  <title>点击触发词典笔 Home 返回桌面键</title>
                </g>
              )}

              {onPhysicalPowerClick && (
                <g
                  role="button"
                  tabIndex={0}
                  aria-label="点击切换词典笔屏幕亮屏 / 息屏"
                  className="cursor-pointer outline-none"
                  onPointerEnter={() => setPowerHovered(true)}
                  onPointerLeave={() => {
                    setPowerHovered(false);
                    setPowerPressed(false);
                  }}
                  onPointerDown={(e) => {
                    if (e.button === 0) {
                      e.preventDefault();
                      setPowerPressed(true);
                    }
                  }}
                  onPointerUp={() => setPowerPressed(false)}
                  onPointerCancel={() => setPowerPressed(false)}
                  onFocus={(e) => {
                    if (e.currentTarget.matches(':focus-visible')) {
                      setPowerFocused(true);
                    }
                  }}
                  onBlur={() => {
                    setPowerFocused(false);
                    setPowerPressed(false);
                  }}
                  onKeyDown={handleKeyActivate(onPhysicalPowerClick)}
                  onClick={onPhysicalPowerClick}
                >
                  <rect
                    x={POWER_HIT_BOX.minX}
                    y={POWER_HIT_BOX.minY}
                    width={POWER_HIT_BOX.maxX - POWER_HIT_BOX.minX}
                    height={POWER_HIT_BOX.maxY - POWER_HIT_BOX.minY}
                    rx="7"
                    fill="transparent"
                  />
                  <title>点击切换词典笔屏幕亮屏 / 息屏</title>
                </g>
              )}
            </g>
          )}
        </svg>

        {/* 6c. 独立模拟器窗口模式：在机身金属与黑玻璃边框上铺设原生拖拽区（避开左侧镂空视窗、屏幕触控区与右下实体键） */}
        {draggableFrame && (
          <>
            {/* 左侧黑玻璃区（镂空扫描视窗右侧至屏幕左侧，x=126..316） */}
            <div
              aria-hidden="true"
              className="app-drag-region absolute"
              style={{ left: '12.6%', top: '3.5%', width: '19%', height: '91.5%' }}
            />
            {/* 顶部外框（笔头至机身右端） */}
            <div
              aria-hidden="true"
              className="app-drag-region absolute"
              style={{ left: '3%', top: '3%', width: '94%', height: '10%' }}
            />
            {/* 底部左侧外框（避开右侧 Home/Power 实体键靠近感应带） */}
            <div
              aria-hidden="true"
              className="app-drag-region absolute"
              style={{ left: '3%', top: '85.5%', width: '63%', height: '10%' }}
            />
            {/* 右侧外框 */}
            <div
              aria-hidden="true"
              className="app-drag-region absolute"
              style={{ left: '96%', top: '3.5%', width: '3%', height: '91.5%' }}
            />
          </>
        )}

        {/* 7. Exact 1:1 Screen Aperture Portal (x=318..960, y=34..226 => 642×192 => 936:280) */}
        <div
          style={{
            left: '31.8%',
            top: '12.8788%',
            width: '64.2%',
            height: '72.7273%',
            borderRadius: '2.35% / 7.8%',
          }}
          className={cn(
            'group absolute overflow-hidden bg-[#040406]',
            draggableFrame && 'app-no-drag',
          )}
        >
          {liveScreenOverlay ? (
            liveScreenOverlay
          ) : screenshot ? (
            <>
              <img
                src={`data:image/png;base64,${screenshot.pngBase64}`}
                alt="有道词典笔 X8 936×280 实机画面"
                className="block h-full w-full object-cover"
              />
              {/* Hover quick re-capture pill inside screen corner */}
              {hasControl && (
                <div className="pointer-events-none absolute inset-0 flex items-end justify-end bg-gradient-to-t from-black/55 via-transparent to-transparent p-2.5 opacity-0 transition-opacity duration-150 group-hover:opacity-100">
                  <Button
                    type="button"
                    size="xs"
                    variant="secondary"
                    disabled={busy}
                    onClick={onCapture}
                    className="pointer-events-auto border border-zinc-700/80 bg-zinc-900/90 text-zinc-100 backdrop-blur-md hover:bg-zinc-800"
                  >
                    <Camera className="size-3" />
                    刷新实机画面
                  </Button>
                </div>
              )}
            </>
          ) : hasControl ? (
            /* X8 Launcher-inspired 4-tile horizontal dark HUD standby view */
            <div className="relative flex h-full w-full items-center gap-2.5 bg-gradient-to-r from-[#07070b] via-[#0c0c13] to-[#0a0a10] px-3 py-2.5">
              {/* Iconic X8 left vertical pagination pill + dot (matching real X8 home screen) */}
              <div
                aria-hidden="true"
                className="flex shrink-0 flex-col items-center gap-1 pl-0.5"
              >
                <span className="h-2.5 w-1 rounded-full bg-zinc-100/90" />
                <span className="size-1 rounded-full bg-zinc-600" />
              </div>

              {/* Stylized X8 launcher mini-cards echoing real pen card proportions */}
              <div className="grid h-full flex-1 grid-cols-3 gap-2 sm:grid-cols-4">
                <div className="flex flex-col justify-between rounded-xl border border-emerald-500/20 bg-gradient-to-br from-emerald-500/15 via-zinc-900/90 to-zinc-950 p-2.5">
                  <ShieldCheck className="size-4 text-emerald-400" />
                  <div className="flex flex-col">
                    <span className="truncate text-[11px] font-semibold text-zinc-100">
                      {telemetry?.hardened ? 'Ydopen 硬化' : 'ADB root'}
                    </span>
                    <span className="truncate font-mono text-[9.5px] text-zinc-400">
                      {telemetry?.agentOnline ? 'Agent 在线' : 'ADB 会话就绪'}
                    </span>
                  </div>
                </div>

                <div className="flex flex-col justify-between rounded-xl border border-sky-500/20 bg-gradient-to-br from-sky-500/15 via-zinc-900/90 to-zinc-950 p-2.5">
                  <Layers className="size-4 text-sky-400" />
                  <div className="flex flex-col">
                    <span className="truncate text-[11px] font-semibold text-zinc-100">
                      A/B 系统槽
                    </span>
                    <span className="truncate font-mono text-[9.5px] text-zinc-400">
                      {telemetry?.activeSlot
                        ? `运行槽 ${telemetry.activeSlot}`
                        : '双槽保护'}
                    </span>
                  </div>
                </div>

                <div className="hidden flex-col justify-between rounded-xl border border-purple-500/20 bg-gradient-to-br from-purple-500/15 via-zinc-900/90 to-zinc-950 p-2.5 sm:flex">
                  <Terminal className="size-4 text-purple-400" />
                  <div className="flex flex-col">
                    <span className="truncate text-[11px] font-semibold text-zinc-100">
                      OpenSSH
                    </span>
                    <span className="truncate font-mono text-[9.5px] text-zinc-400">
                      {telemetry?.wifiIp
                        ? telemetry.wifiIp
                        : telemetry?.sshRunning
                          ? '服务运行中'
                          : '待连 Wi-Fi'}
                    </span>
                  </div>
                </div>

                {/* Action Tile: Click to wake & capture real 936×280 screen */}
                <button
                  type="button"
                  disabled={busy}
                  onClick={onCapture}
                  className="flex cursor-pointer flex-col justify-between rounded-xl border border-zinc-700/80 bg-gradient-to-br from-zinc-800/90 via-zinc-900 to-zinc-950 p-2.5 text-left transition-all hover:border-zinc-500 hover:from-zinc-800 disabled:pointer-events-none disabled:opacity-50"
                >
                  <Camera className="size-4 text-zinc-100" />
                  <div className="flex flex-col">
                    <span className="truncate text-[11px] font-semibold text-zinc-50">
                      亮屏抓图
                    </span>
                    <span className="truncate font-mono text-[9.5px] text-zinc-400">
                      936 × 280 预览
                    </span>
                  </div>
                </button>
              </div>
            </div>
          ) : (
            /* Powered-off / USB Disconnected OLED Glass Standby */
            <div className="relative flex h-full w-full flex-col items-center justify-center gap-1.5 bg-[radial-gradient(ellipse_at_top,rgba(39,39,42,0.22),transparent_70%)] px-4 text-center">
              <div className="flex items-center gap-1.5 font-mono text-[11px] tracking-wide text-zinc-500">
                <Usb className="size-3.5 text-zinc-600" />
                <span>有道词典笔 X8 · 936×280 实机视窗</span>
              </div>
              <span className="hidden text-[11px] text-zinc-600 sm:inline">
                接入 USB 后可在此实时投映笔端原生屏幕或一键唤醒 Ydopen 面板
              </span>
            </div>
          )}

          {/* Subtle laminated 2.5D glass reflection overlay across top of active screen */}
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-x-0 top-0 h-1/3 bg-gradient-to-b from-white/[0.035] to-transparent"
          />
        </div>
      </div>
    </div>
  );
}
