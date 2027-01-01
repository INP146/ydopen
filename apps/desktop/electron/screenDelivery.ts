import type { ScreenStreamPacket } from '../shared/ipc.js';

/** 限制主进程到画布之间的预览积压，不拦截依赖清晰基线的增量帧。 */
export class ScreenDelivery {
  private sequence = 0;
  private inFlight: number | undefined;
  private latest: ScreenStreamPacket | undefined;

  constructor(private readonly send: (packet: ScreenStreamPacket, previewId?: number) => void) {}

  reset(): void {
    // 序号不归零，上一条流迟到的回执不能释放新流。
    this.inFlight = undefined;
    this.latest = undefined;
  }

  push(packet: ScreenStreamPacket): void {
    if (packet.pixelFormat === 'preview-bgra' && packet.isKeyframe) {
      if (this.inFlight !== undefined) {
        this.latest = packet;
        return;
      }
      this.inFlight = ++this.sequence;
      this.send(packet, this.inFlight);
      return;
    }

    // 清晰帧接管画布后，旧预览不能再覆盖它。心跳也不能被旧亮屏状态反向覆盖。
    if (packet.pixels || this.latest?.screenAwake !== packet.screenAwake) {
      this.latest = undefined;
    }
    this.send(packet);
  }

  acknowledge(id: number): void {
    if (this.inFlight === undefined || id !== this.inFlight) return;
    this.inFlight = undefined;
    const next = this.latest;
    this.latest = undefined;
    if (next) this.push(next);
  }
}
