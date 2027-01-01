// 物理 BGRA 的每个采样点对应逻辑画面中的 2×2 像素。按行写入，避免额外的旋转缓冲区。
export function expandMotionPreview(src: Uint8Array, pixels: Uint32Array) {
  const width = 936;
  const height = 280;
  if (src.length !== width * height || pixels.length !== width * height) {
    throw new Error('同屏预览缓冲区大小不匹配');
  }
  for (let y = 0; y < height; y += 2) {
    let dst = y * width;
    for (let x = width - 2; x >= 0; x -= 2) {
      const off = x * height + y * 2;
      const color = 0xff000000 | (src[off]! << 16) | (src[off + 1]! << 8) | src[off + 2]!;
      pixels[dst++] = color;
      pixels[dst++] = color;
    }
    pixels.copyWithin(dst, dst - width, dst);
  }
}
