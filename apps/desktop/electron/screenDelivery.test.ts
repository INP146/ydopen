import { describe, expect, it } from 'vitest';
import type { ScreenStreamPacket } from '../shared/ipc.js';
import { ScreenDelivery } from './screenDelivery.js';

function frame(n: number, format: ScreenStreamPacket['pixelFormat'] = 'preview-bgra'): ScreenStreamPacket {
  return {
    dirtyX: 0, dirtyY: 0, dirtyW: 936, dirtyH: 280,
    screenAwake: true, brightness: 100, isKeyframe: true,
    compressedBytes: 1, deviceEncodeMs: 1, pixelFormat: format, pixels: Uint8Array.of(n),
  };
}

function setup() {
  const sent: Array<[number | undefined, number | undefined]> = [];
  const queue = new ScreenDelivery((packet, id) => sent.push([packet.pixels?.[0], id]));
  return { queue, sent };
}

describe('同屏预览背压', () => {
  it('慢接收端只收到在途帧和最新帧，重复回执无效', () => {
    const { queue, sent } = setup();
    for (let n = 1; n <= 200; n++) queue.push(frame(n));
    expect(sent).toEqual([[1, 1]]);
    queue.acknowledge(1);
    queue.push(frame(201));
    queue.acknowledge(1);
    expect(sent).toEqual([[1, 1], [200, 2]]);
    queue.acknowledge(2);
    expect(sent.at(-1)).toEqual([201, 3]);
  });

  it('清晰关键帧及后续增量按序通过，迟到的回执不会覆盖它们', () => {
    const { queue, sent } = setup();
    queue.push(frame(1));
    queue.push(frame(2));
    queue.push(frame(3, 'rgba'));
    for (const n of [4, 5]) queue.push({ ...frame(n, 'rgba'), isKeyframe: false, dirtyW: 1 });
    queue.acknowledge(1);
    expect(sent).toEqual([[1, 1], [3, undefined], [4, undefined], [5, undefined]]);
  });

  it('重新开流时清空待发帧并忽略上次会话回执', () => {
    const { queue, sent } = setup();
    queue.push(frame(1));
    queue.push(frame(2));
    queue.reset();
    queue.push(frame(3));
    queue.push(frame(4));
    queue.acknowledge(1);
    expect(sent).toEqual([[1, 1], [3, 2]]);
    queue.acknowledge(2);
    expect(sent.at(-1)).toEqual([4, 3]);
  });

  it('心跳立即送达，息屏后不再补发亮屏预览', () => {
    const { queue, sent } = setup();
    queue.push(frame(1));
    queue.push(frame(2));
    queue.push({ ...frame(0, 'rgba'), pixels: null, screenAwake: false, isKeyframe: false });
    queue.acknowledge(1);
    expect(sent).toEqual([[1, 1], [undefined, undefined]]);
  });
});
