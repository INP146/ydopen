#!/bin/sh
# 交叉编译设备端静态 ARMv7 二进制（mkfs.erofs + ydopen-adbd + ydopen-agent）到 apps/desktop/resources/device-bin/。
set -eu

ROOT="$(git rev-parse --show-toplevel 2>/dev/null || pwd)"
OUT_DIR="${ROOT}/apps/desktop/resources/device-bin"
mkdir -p "${OUT_DIR}"

echo "==> [1/3] 构建静态 ARMv7 mkfs.erofs..."
docker build --platform linux/arm/v7 \
  -f "${ROOT}/toolchains/armv7-musl/Dockerfile.mkfs-erofs" \
  --target export \
  --output "type=local,dest=${OUT_DIR}" \
  "${ROOT}/toolchains/armv7-musl"

echo "==> [2/3] 构建静态 ARMv7 ydopen-adbd..."
docker build --platform linux/arm/v7 \
  -f "${ROOT}/toolchains/armv7-musl/Dockerfile.adbd" \
  --target export \
  --output "type=local,dest=${OUT_DIR}" \
  "${ROOT}/toolchains/armv7-musl"

echo "==> [3/3] 构建静态 ARMv7 Rust ydopen-agent..."
docker build -t ydopen-armv7-rust:local -f "${ROOT}/toolchains/armv7-musl/Dockerfile" "${ROOT}/toolchains/armv7-musl"
docker run --rm \
  -v "${ROOT}/apps/device/agent:/src" \
  ydopen-armv7-rust:local \
  sh -c "cargo test && cargo build --release --target armv7-unknown-linux-musleabihf"

cp "${ROOT}/apps/device/agent/target/armv7-unknown-linux-musleabihf/release/ydopen-agent" "${OUT_DIR}/ydopen-agent"
chmod 755 "${OUT_DIR}/mkfs.erofs" "${OUT_DIR}/ydopen-adbd" "${OUT_DIR}/ydopen-agent"

ls -lh "${OUT_DIR}/mkfs.erofs" "${OUT_DIR}/ydopen-adbd" "${OUT_DIR}/ydopen-agent"
file "${OUT_DIR}/mkfs.erofs" "${OUT_DIR}/ydopen-adbd" "${OUT_DIR}/ydopen-agent"
