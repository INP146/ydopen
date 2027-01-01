import {
  AlertTriangle,
  Camera,
  ClipboardCopy,
  House,
  Moon,
  Pin,
  PinOff,
  RefreshCw,
  Sun,
  X,
} from 'lucide-react';
import type { PointerEvent as ReactPointerEvent } from 'react';
import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  ScreenInputRequest,
  ScreenPoint,
  ScreenStreamPacket,
  SimulatorWindowBounds,
} from '../shared/ipc.js';
import { expandMotionPreview } from '../shared/screenPreview.js';
import { desktopApi } from './api.js';
import { YoudaoX8DeviceFrame } from './components/YoudaoX8DeviceFrame.js';
import { cn } from './lib/utils.js';

const SIMULATOR_MIN_FRAME_WIDTH = 440;
const SIMULATOR_MAX_FRAME_WIDTH = 1600;
const SIMULATOR_ASPECT = 1000 / 264;
const SIMULATOR_PAD_X = 56;
const SIMULATOR_PAD_Y = 90;

type ResizeEdge = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw';

interface ActiveResizeState {
  edge: ResizeEdge;
  startScreenX: number;
  startScreenY: number;
  startBounds: SimulatorWindowBounds | null;
  latestScreenX: number;
  latestScreenY: number;
}

function computeResizedBounds(
  edge: ResizeEdge,
  startBounds: SimulatorWindowBounds,
  dx: number,
  dy: number,
): SimulatorWindowBounds {
  const hasE = edge.includes('e');
  const hasW = edge.includes('w');
  const hasS = edge.includes('s');
  const hasN = edge.includes('n');

  const horizDelta = hasE ? dx : hasW ? -dx : 0;
  const vertDeltaAsWidth = (hasS ? dy : hasN ? -dy : 0) * SIMULATOR_ASPECT;

  const deltaFrameWidth =
    (hasE || hasW) && (hasN || hasS)
      ? Math.abs(horizDelta) >= Math.abs(vertDeltaAsWidth)
        ? horizDelta
        : vertDeltaAsWidth
      : hasE || hasW
        ? horizDelta
        : vertDeltaAsWidth;

  const startFrameWidth = startBounds.width - SIMULATOR_PAD_X;
  const nextFrameWidth = Math.max(
    SIMULATOR_MIN_FRAME_WIDTH,
    Math.min(SIMULATOR_MAX_FRAME_WIDTH, Math.round(startFrameWidth + deltaFrameWidth)),
  );
  const nextWidth = nextFrameWidth + SIMULATOR_PAD_X;
  const nextHeight = Math.round(nextFrameWidth / SIMULATOR_ASPECT) + SIMULATOR_PAD_Y;

  const nextX = hasW ? startBounds.x + (startBounds.width - nextWidth) : startBounds.x;
  const nextY = hasN ? startBounds.y + (startBounds.height - nextHeight) : startBounds.y;

  return {
    x: nextX,
    y: nextY,
    width: nextWidth,
    height: nextHeight,
  };
}

export function SimulatorApp() {
  const [streamEpoch, setStreamEpoch] = useState(0);
  const [hasFrame, setHasFrame] = useState(false);
  const [screenAwake, setScreenAwake] = useState(true);
  const [streamError, setStreamError] = useState<string | null>(null);
  const [alwaysOnTop, setAlwaysOnTop] = useState(false);
  const [flashNotice, setFlashNotice] = useState<string | null>(null);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const cursorDotRef = useRef<HTMLDivElement | null>(null);
  const statusTextRef = useRef<HTMLSpanElement | null>(null);
  const noticeTimerRef = useRef<number | null>(null);
  const resizeStateRef = useRef<ActiveResizeState | null>(null);

  const hasFrameRef = useRef(false);
  const screenAwakeRef = useRef(true);
  const pointerDownRef = useRef(false);
  const inputInFlightRef = useRef(false);
  const inputQueueRef = useRef<ScreenInputRequest[]>([]);

  const showFlashNotice = useCallback((msg: string) => {
    setFlashNotice(msg);
    if (noticeTimerRef.current !== null) {
      window.clearTimeout(noticeTimerRef.current);
    }
    noticeTimerRef.current = window.setTimeout(() => {
      setFlashNotice(null);
      noticeTimerRef.current = null;
    }, 1800);
  }, []);

  useEffect(() => {
    return () => {
      if (noticeTimerRef.current !== null) {
        window.clearTimeout(noticeTimerRef.current);
      }
    };
  }, []);

  const setCursorDot = useCallback((pt: ScreenPoint | null) => {
    const el = cursorDotRef.current;
    if (!el) return;
    if (!pt) {
      el.style.opacity = '0';
      return;
    }
    el.style.left = `${(pt.x / 935) * 100}%`;
    el.style.top = `${(pt.y / 279) * 100}%`;
    el.style.opacity = '1';
  }, []);

  const pumpInputQueue = useCallback(() => {
    if (inputInFlightRef.current) return;
    const nextReq = inputQueueRef.current.shift();
    if (!nextReq) return;

    inputInFlightRef.current = true;
    void desktopApi()
      .sendScreenInput(nextReq)
      .then((res) => {
        if (res.screenAwake !== screenAwakeRef.current) {
          screenAwakeRef.current = res.screenAwake;
          setScreenAwake(res.screenAwake);
        }
      })
      .catch((err) => {
        const msg = err instanceof Error ? err.message : String(err);
        setStreamError(msg);
      })
      .finally(() => {
        inputInFlightRef.current = false;
        if (inputQueueRef.current.length > 0) {
          pumpInputQueue();
        }
      });
  }, []);

  const dispatchScreenInput = useCallback(
    (req: ScreenInputRequest) => {
      const queue = inputQueueRef.current;
      if (req.action === 'touch_move') {
        const incomingPts: ScreenPoint[] = req.points
          ? req.points
          : req.x !== undefined && req.y !== undefined
            ? [{ x: req.x, y: req.y }]
            : [];
        if (incomingPts.length === 0) return;

        const tail = queue[queue.length - 1];
        if (tail && tail.action === 'touch_move') {
          const merged = tail.points ? [...tail.points] : [];
          for (const pt of incomingPts) {
            const last = merged[merged.length - 1];
            if (!last || last.x !== pt.x || last.y !== pt.y) {
              merged.push(pt);
            }
          }
          tail.points = merged.length > 20 ? merged.slice(merged.length - 20) : merged;
          delete tail.x;
          delete tail.y;
          pumpInputQueue();
          return;
        }
        queue.push({ action: 'touch_move', points: incomingPts });
      } else {
        queue.push(req);
      }
      pumpInputQueue();
    },
    [pumpInputQueue],
  );

  // 窗口打开即自动启动 YDS2 LZ4 实时帧流
  useEffect(() => {
    let disposed = false;
    hasFrameRef.current = false;
    setHasFrame(false);
    setStreamError(null);

    let framesSinceReport = 0;
    let lastReportTime = performance.now();

    const updateStatusDom = (force = false) => {
      const now = performance.now();
      const elapsed = now - lastReportTime;
      if (!force && elapsed < 420) return;
      const fps = elapsed > 0 ? Math.round((framesSinceReport * 1000) / elapsed) : 0;
      framesSinceReport = 0;
      lastReportTime = now;
      if (statusTextRef.current) {
        statusTextRef.current.textContent = fps > 0 ? `${fps} FPS` : '待命';
      }
    };

    let preview: { image: ImageData; pixels: Uint32Array } | undefined;
    const handlePacket = (pkt: ScreenStreamPacket) => {
      if (disposed) return;

      if (pkt.screenAwake !== screenAwakeRef.current) {
        screenAwakeRef.current = pkt.screenAwake;
        setScreenAwake(pkt.screenAwake);
      }

      if (pkt.dirtyW > 0 && pkt.dirtyH > 0 && pkt.pixels) {
        const canvas = canvasRef.current;
        if (canvas) {
          const ctx = canvas.getContext('2d');
          if (ctx) {
            if (pkt.pixelFormat === 'preview-bgra') {
              if (!preview) {
                const image = ctx.createImageData(pkt.dirtyW, pkt.dirtyH);
                preview = { image, pixels: new Uint32Array(image.data.buffer) };
              }
              expandMotionPreview(pkt.pixels, preview.pixels);
              ctx.putImageData(preview.image, 0, 0);
            } else {
              const { buffer, byteOffset, byteLength } = pkt.pixels;
              const clamped = new Uint8ClampedArray(buffer, byteOffset, byteLength);
              ctx.putImageData(
                new ImageData(clamped, pkt.dirtyW, pkt.dirtyH),
                pkt.dirtyX,
                pkt.dirtyY,
              );
            }
            if (!hasFrameRef.current) {
              hasFrameRef.current = true;
              setHasFrame(true);
            }
          }
        }
        framesSinceReport += 1;
        updateStatusDom(!hasFrameRef.current);
      } else {
        updateStatusDom(false);
      }
    };

    const unsubPacket = desktopApi().onScreenStreamPacket(handlePacket);
    const unsubError = desktopApi().onScreenStreamError((msg) => {
      if (disposed) return;
      setStreamError(msg);
    });

    const idleRefreshTimer = window.setInterval(() => {
      updateStatusDom(false);
    }, 1000);

    void desktopApi()
      .startScreenStream()
      .catch((err) => {
        if (disposed) return;
        setStreamError(err instanceof Error ? err.message : String(err));
      });

    return () => {
      disposed = true;
      window.clearInterval(idleRefreshTimer);
      unsubPacket();
      unsubError();
      void desktopApi().stopScreenStream().catch(() => undefined);
      const hadActiveTouch = pointerDownRef.current;
      pointerDownRef.current = false;
      if (hadActiveTouch) {
        inputQueueRef.current = [];
        setCursorDot(null);
        void desktopApi()
          .sendScreenInput({ action: 'touch_up' })
          .catch(() => undefined);
      }
    };
  }, [streamEpoch, setCursorDot]);

  const mapCanvasPointerToLogical = useCallback(
    (clientX: number, clientY: number): ScreenPoint | null => {
      const canvas = canvasRef.current;
      if (!canvas) return null;
      const rect = canvas.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return null;
      return {
        x: Math.max(0, Math.min(935, Math.round(((clientX - rect.left) / rect.width) * 935))),
        y: Math.max(0, Math.min(279, Math.round(((clientY - rect.top) / rect.height) * 279))),
      };
    },
    [],
  );

  const handleCanvasPointerDown = useCallback(
    (e: ReactPointerEvent<HTMLCanvasElement>) => {
      if (e.button !== 0 || streamError) return;
      const pt = mapCanvasPointerToLogical(e.clientX, e.clientY);
      if (!pt) return;
      e.preventDefault();
      e.currentTarget.setPointerCapture(e.pointerId);
      pointerDownRef.current = true;
      setCursorDot(pt);
      dispatchScreenInput({
        action: 'touch_down',
        x: pt.x,
        y: pt.y,
        autoWake: true,
      });
    },
    [streamError, mapCanvasPointerToLogical, setCursorDot, dispatchScreenInput],
  );

  const handleCanvasPointerMove = useCallback(
    (e: ReactPointerEvent<HTMLCanvasElement>) => {
      if (!pointerDownRef.current) return;
      const pt = mapCanvasPointerToLogical(e.clientX, e.clientY);
      if (!pt) return;
      setCursorDot(pt);
      dispatchScreenInput({ action: 'touch_move', x: pt.x, y: pt.y });
    },
    [mapCanvasPointerToLogical, setCursorDot, dispatchScreenInput],
  );

  const finishCanvasPointer = useCallback(() => {
    if (!pointerDownRef.current) return;
    pointerDownRef.current = false;
    setCursorDot(null);
    dispatchScreenInput({ action: 'touch_up' });
  }, [setCursorDot, dispatchScreenInput]);

  const extractCurrentPngBase64 = useCallback((): string | null => {
    if (!hasFrameRef.current || !canvasRef.current) return null;
    const dataUrl = canvasRef.current.toDataURL('image/png');
    const prefix = 'data:image/png;base64,';
    return dataUrl.startsWith(prefix) ? dataUrl.slice(prefix.length) : null;
  }, []);

  const handleCopyScreenshot = useCallback(async () => {
    const pngBase64 = extractCurrentPngBase64();
    if (!pngBase64) return;
    try {
      await desktopApi().copyScreenshotToClipboard(pngBase64);
      showFlashNotice('已复制到剪贴板');
    } catch (err) {
      showFlashNotice(err instanceof Error ? err.message : '复制失败');
    }
  }, [extractCurrentPngBase64, showFlashNotice]);

  const handleSaveScreenshot = useCallback(async () => {
    const pngBase64 = extractCurrentPngBase64();
    if (!pngBase64) return;
    try {
      const saved = await desktopApi().saveScreenshotPng(pngBase64);
      if (saved) showFlashNotice('截图已保存');
    } catch (err) {
      showFlashNotice(err instanceof Error ? err.message : '保存失败');
    }
  }, [extractCurrentPngBase64, showFlashNotice]);

  const handleToggleAlwaysOnTop = useCallback(async () => {
    const next = await desktopApi().setSimulatorAlwaysOnTop(!alwaysOnTop);
    setAlwaysOnTop(next);
    showFlashNotice(next ? '已置顶窗口' : '已取消置顶');
  }, [alwaysOnTop, showFlashNotice]);

  const handleResizePointerDown = useCallback(
    (edge: ResizeEdge) => (e: ReactPointerEvent<HTMLDivElement>) => {
      if (e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      e.currentTarget.setPointerCapture(e.pointerId);

      const state: ActiveResizeState = {
        edge,
        startScreenX: e.screenX,
        startScreenY: e.screenY,
        startBounds: null,
        latestScreenX: e.screenX,
        latestScreenY: e.screenY,
      };
      resizeStateRef.current = state;

      void desktopApi()
        .getSimulatorBounds()
        .then((bounds) => {
          if (resizeStateRef.current !== state || !bounds) return;
          state.startBounds = bounds;
          const dx = state.latestScreenX - state.startScreenX;
          const dy = state.latestScreenY - state.startScreenY;
          if (dx !== 0 || dy !== 0) {
            desktopApi().setSimulatorBounds(
              computeResizedBounds(state.edge, bounds, dx, dy),
            );
          }
        });
    },
    [],
  );

  const handleResizePointerMove = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>) => {
      const state = resizeStateRef.current;
      if (!state) return;
      state.latestScreenX = e.screenX;
      state.latestScreenY = e.screenY;
      if (!state.startBounds) return;

      const dx = e.screenX - state.startScreenX;
      const dy = e.screenY - state.startScreenY;
      desktopApi().setSimulatorBounds(
        computeResizedBounds(state.edge, state.startBounds, dx, dy),
      );
    },
    [],
  );

  const finishResizePointer = useCallback(() => {
    resizeStateRef.current = null;
  }, []);

  // Xcode Simulator 风格快捷键（⌘+ / ⌘- 连续缩放，⌘0 恢复默认尺寸）
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey;
      if (!mod) return;
      const key = e.key.toLowerCase();

      if (key === 'w') {
        e.preventDefault();
        void desktopApi().closeScreenSimulator();
      } else if (e.shiftKey && key === 'h') {
        e.preventDefault();
        dispatchScreenInput({ action: 'key', key: 'home' });
      } else if (key === 'l') {
        e.preventDefault();
        dispatchScreenInput({ action: 'screen_power', mode: 'toggle' });
      } else if (key === 'c') {
        e.preventDefault();
        void handleCopyScreenshot();
      } else if (key === 's') {
        e.preventDefault();
        void handleSaveScreenshot();
      } else if (key === 't') {
        e.preventDefault();
        void handleToggleAlwaysOnTop();
      } else if (key === '=' || key === '+') {
        e.preventDefault();
        void desktopApi().nudgeSimulatorSize(80);
      } else if (key === '-') {
        e.preventDefault();
        void desktopApi().nudgeSimulatorSize(-80);
      } else if (key === '0') {
        e.preventDefault();
        void desktopApi().nudgeSimulatorSize('reset');
        showFlashNotice('已恢复默认尺寸');
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    dispatchScreenInput,
    handleCopyScreenshot,
    handleSaveScreenshot,
    handleToggleAlwaysOnTop,
    showFlashNotice,
  ]);

  const resizeHandleProps = (edge: ResizeEdge) => ({
    onPointerDown: handleResizePointerDown(edge),
    onPointerMove: handleResizePointerMove,
    onPointerUp: finishResizePointer,
    onPointerCancel: finishResizePointer,
    onLostPointerCapture: finishResizePointer,
  });

  return (
    <div className="flex h-full w-full flex-col items-center justify-start bg-transparent px-7 pt-2 pb-9 select-none">
      {/* 顶部常驻极简控制胶囊 */}
      <div className="mb-2.5 flex h-9 w-full items-center justify-center">
        <div className="flex items-center gap-1 rounded-full border border-white/12 bg-zinc-950/88 px-2.5 py-1 text-[11px] text-zinc-200 shadow-[0_10px_28px_rgba(0,0,0,0.55)] backdrop-blur-xl">
          {/* 左侧：状态指示 + 窗口拖拽柄 */}
          <div className="app-drag-region flex items-center gap-2 pr-1.5">
            <span
              className={cn(
                'size-2 shrink-0 rounded-full',
                streamError
                  ? 'bg-amber-400'
                  : hasFrame
                    ? 'bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.75)]'
                    : 'animate-pulse bg-sky-400',
              )}
            />
            <span className="font-medium tracking-tight text-zinc-100">
              Youdao X8
            </span>
            <span className="text-zinc-600">·</span>
            {flashNotice ? (
              <span className="font-medium text-emerald-300">{flashNotice}</span>
            ) : streamError ? (
              <span className="text-amber-300">已断开</span>
            ) : (
              <span
                ref={statusTextRef}
                className="font-mono text-[10.5px] text-zinc-400"
              >
                连接中…
              </span>
            )}
            {!screenAwake && !streamError && !flashNotice && (
              <span className="rounded bg-zinc-800 px-1.5 py-0.5 text-[10px] text-zinc-400">
                息屏
              </span>
            )}
          </div>

          <div className="h-3.5 w-px bg-white/10" />

          {/* 右侧：快捷操作按钮 */}
          <div className="app-no-drag flex items-center gap-0.5 pl-0.5">
            <button
              type="button"
              title={alwaysOnTop ? '取消置顶 (⌘T)' : '置顶窗口 (⌘T)'}
              onClick={() => void handleToggleAlwaysOnTop()}
              className={cn(
                'flex size-6 cursor-pointer items-center justify-center rounded-full transition-colors',
                alwaysOnTop
                  ? 'bg-sky-500/20 text-sky-300 hover:bg-sky-500/30'
                  : 'text-zinc-400 hover:bg-white/10 hover:text-zinc-100',
              )}
            >
              {alwaysOnTop ? <Pin className="size-3.5" /> : <PinOff className="size-3.5" />}
            </button>

            <button
              type="button"
              title="Home 键 (⇧⌘H)"
              disabled={Boolean(streamError)}
              onClick={() => dispatchScreenInput({ action: 'key', key: 'home' })}
              className="flex size-6 cursor-pointer items-center justify-center rounded-full text-zinc-400 transition-colors hover:bg-white/10 hover:text-zinc-100 disabled:pointer-events-none disabled:opacity-35"
            >
              <House className="size-3.5" />
            </button>

            <button
              type="button"
              title={screenAwake ? '息屏 (⌘L)' : '亮屏 (⌘L)'}
              disabled={Boolean(streamError)}
              onClick={() =>
                dispatchScreenInput({ action: 'screen_power', mode: 'toggle' })
              }
              className="flex size-6 cursor-pointer items-center justify-center rounded-full text-zinc-400 transition-colors hover:bg-white/10 hover:text-zinc-100 disabled:pointer-events-none disabled:opacity-35"
            >
              {screenAwake ? <Moon className="size-3.5" /> : <Sun className="size-3.5" />}
            </button>

            <button
              type="button"
              title="复制当前画面 (⌘C)"
              disabled={!hasFrame}
              onClick={() => void handleCopyScreenshot()}
              className="flex size-6 cursor-pointer items-center justify-center rounded-full text-zinc-400 transition-colors hover:bg-white/10 hover:text-zinc-100 disabled:pointer-events-none disabled:opacity-35"
            >
              <ClipboardCopy className="size-3.5" />
            </button>

            <button
              type="button"
              title="保存 PNG 截图 (⌘S)"
              disabled={!hasFrame}
              onClick={() => void handleSaveScreenshot()}
              className="flex size-6 cursor-pointer items-center justify-center rounded-full text-zinc-400 transition-colors hover:bg-white/10 hover:text-zinc-100 disabled:pointer-events-none disabled:opacity-35"
            >
              <Camera className="size-3.5" />
            </button>

            <div className="mx-0.5 h-3.5 w-px bg-white/10" />

            <button
              type="button"
              title="关闭实时同屏 (⌘W)"
              onClick={() => void desktopApi().closeScreenSimulator()}
              className="flex size-6 cursor-pointer items-center justify-center rounded-full text-zinc-400 transition-colors hover:bg-red-500/20 hover:text-red-300"
            >
              <X className="size-3.5" />
            </button>
          </div>
        </div>
      </div>

      {/* 1:1 透明背景有道词典笔 X8 实机模型（四周与四角支持无级等比拖拽缩放） */}
      <div
        className="relative"
        style={{ width: 'min(100%, calc((100vh - 90px) * 1000 / 264))' }}
      >
        <YoudaoX8DeviceFrame
          screenshot={null}
          hasControl={!streamError}
          busy={false}
          draggableFrame
          onCapture={() => setStreamEpoch((n) => n + 1)}
          onPhysicalHomeClick={
            !streamError
              ? () => dispatchScreenInput({ action: 'key', key: 'home' })
              : undefined
          }
          onPhysicalPowerClick={
            !streamError
              ? () =>
                  dispatchScreenInput({ action: 'screen_power', mode: 'toggle' })
              : undefined
          }
          liveScreenOverlay={
            <div className="relative h-full w-full bg-[#040406]">
              <canvas
                ref={canvasRef}
                width={936}
                height={280}
                onPointerDown={handleCanvasPointerDown}
                onPointerMove={handleCanvasPointerMove}
                onPointerUp={finishCanvasPointer}
                onPointerCancel={finishCanvasPointer}
                onLostPointerCapture={finishCanvasPointer}
                onContextMenu={(e) => e.preventDefault()}
                className="block h-full w-full cursor-crosshair touch-none overscroll-contain"
              />

              {streamError ? (
                <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-zinc-950/90 px-5 text-center">
                  <div className="flex items-center gap-1.5 text-xs font-medium text-amber-300">
                    <AlertTriangle className="size-3.5 shrink-0" />
                    <span>实时同屏连接中断</span>
                  </div>
                  <p className="line-clamp-2 max-w-md font-mono text-[10.5px] text-zinc-400">
                    {streamError}
                  </p>
                  <button
                    type="button"
                    onClick={() => setStreamEpoch((n) => n + 1)}
                    className="mt-0.5 inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-zinc-700 bg-zinc-900 px-2.5 py-1 text-[11px] font-medium text-zinc-100 transition-colors hover:bg-zinc-800"
                  >
                    <RefreshCw className="size-3" />
                    重新连接
                  </button>
                </div>
              ) : (
                !hasFrame && (
                  <div className="pointer-events-none absolute inset-0 flex items-center justify-center font-mono text-xs text-zinc-400">
                    正在连接词典笔帧缓冲推流 /dev/fb0…
                  </div>
                )
              )}

              <div
                ref={cursorDotRef}
                aria-hidden="true"
                style={{ opacity: 0 }}
                className="pointer-events-none absolute size-5 -translate-x-1/2 -translate-y-1/2 rounded-full border border-sky-300/90 bg-sky-400/30 shadow-[0_0_12px_rgba(56,189,248,0.65)]"
              />
            </div>
          }
        />

        {/* 贴合机身外缘的四边与四角透明缩放热区（像普通窗口一样自由拖拽等比缩放，避开底部 Home/Power 实体键） */}
        <div
          aria-hidden="true"
          {...resizeHandleProps('n')}
          className="app-no-drag absolute -top-1.5 right-4 left-4 h-3 cursor-ns-resize"
        />
        <div
          aria-hidden="true"
          {...resizeHandleProps('s')}
          className="app-no-drag absolute bottom-0 left-4 h-3 cursor-ns-resize"
          style={{ width: '62%' }}
        />
        <div
          aria-hidden="true"
          {...resizeHandleProps('w')}
          className="app-no-drag absolute top-4 bottom-4 -left-1.5 w-3 cursor-ew-resize"
        />
        <div
          aria-hidden="true"
          {...resizeHandleProps('e')}
          className="app-no-drag absolute top-4 -right-1.5 bottom-4 w-3 cursor-ew-resize"
        />
        <div
          aria-hidden="true"
          {...resizeHandleProps('nw')}
          className="app-no-drag absolute -top-1.5 -left-1.5 size-5 cursor-nwse-resize"
        />
        <div
          aria-hidden="true"
          {...resizeHandleProps('ne')}
          className="app-no-drag absolute -top-1.5 -right-1.5 size-5 cursor-nesw-resize"
        />
        <div
          aria-hidden="true"
          {...resizeHandleProps('sw')}
          className="app-no-drag absolute bottom-0 -left-1.5 size-5 cursor-nesw-resize"
        />
        <div
          aria-hidden="true"
          {...resizeHandleProps('se')}
          className="app-no-drag absolute -right-1.5 bottom-0 size-5 cursor-nwse-resize"
        />
      </div>
    </div>
  );
}
