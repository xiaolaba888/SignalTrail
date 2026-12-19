// 生成扩展图标 public/icons/icon-{16,32,48,128}.png。
// 不依赖第三方库：用距离函数 + 超采样光栅化，再用 node:zlib 手写 PNG。
// 图案：靛蓝圆角方块，白色虚点路径从左下延伸到右上，终点是带光环的信号点。
// 用法：node scripts/generate-icons.mjs
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { deflateSync } from 'node:zlib'

const OUT = join(dirname(fileURLToPath(import.meta.url)), '..', 'public', 'icons')
const SIZES = [16, 32, 48, 128]
const BG = [0x4f, 0x46, 0xe5]
const FG = [0xff, 0xff, 0xff]
const SS = 4 // 每个像素 4×4 超采样

// ---------- 形状（坐标归一化到 0..1） ----------

function roundRectInside(x, y, r) {
  const cx = Math.min(Math.max(x, r), 1 - r)
  const cy = Math.min(Math.max(y, r), 1 - r)
  return (x - cx) ** 2 + (y - cy) ** 2 <= r * r
}

/** 小尺寸下细节会糊掉，按尺寸选择图案 */
function shapes(size) {
  if (size <= 16) {
    return {
      radius: 0.22,
      dots: [
        [0.27, 0.73, 0.11],
        [0.73, 0.27, 0.16],
      ],
      bridge: [[0.5, 0.5, 0.08]],
      ring: null,
    }
  }
  // 三次贝塞尔路径上取点：越往终点越大
  const p0 = [0.2, 0.8], p1 = [0.25, 0.42], p2 = [0.55, 0.62], p3 = [0.72, 0.3]
  const bez = (t) => {
    const u = 1 - t
    return [0, 1].map((i) => u ** 3 * p0[i] + 3 * u * u * t * p1[i] + 3 * u * t * t * p2[i] + t ** 3 * p3[i])
  }
  const n = size >= 48 ? 4 : 3
  const dots = []
  for (let i = 0; i < n; i++) {
    const t = i / n
    const [x, y] = bez(t)
    dots.push([x, y, 0.055 + 0.02 * t])
  }
  const [ex, ey] = p3
  dots.push([ex, ey, 0.1])
  return { radius: 0.22, dots, bridge: [], ring: [ex, ey, 0.16, size >= 48 ? 0.035 : 0.045] }
}

function sample(x, y, s) {
  if (!roundRectInside(x, y, s.radius)) return null
  for (const [cx, cy, r] of [...s.dots, ...s.bridge]) {
    if ((x - cx) ** 2 + (y - cy) ** 2 <= r * r) return FG
  }
  if (s.ring) {
    const [cx, cy, r, w] = s.ring
    const d = Math.hypot(x - cx, y - cy)
    // 只画朝右上方的半圈，像信号波
    if (Math.abs(d - r) <= w / 2 && x - cx + (cy - y) > 0) return FG
  }
  return BG
}

function render(size) {
  const s = shapes(size)
  const px = Buffer.alloc(size * size * 4)
  for (let py = 0; py < size; py++) {
    for (let pxi = 0; pxi < size; pxi++) {
      let r = 0, g = 0, b = 0, a = 0
      for (let sy = 0; sy < SS; sy++) {
        for (let sx = 0; sx < SS; sx++) {
          const c = sample((pxi + (sx + 0.5) / SS) / size, (py + (sy + 0.5) / SS) / size, s)
          if (!c) continue
          r += c[0]; g += c[1]; b += c[2]; a++
        }
      }
      const o = (py * size + pxi) * 4
      if (a) {
        px[o] = Math.round(r / a)
        px[o + 1] = Math.round(g / a)
        px[o + 2] = Math.round(b / a)
        px[o + 3] = Math.round((a / (SS * SS)) * 255)
      }
    }
  }
  return encodePng(size, size, px)
}

// ---------- PNG 编码 ----------

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
  return c >>> 0
})

function crc32(buf) {
  let c = 0xffffffff
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

function chunk(type, data) {
  const len = Buffer.alloc(4)
  len.writeUInt32BE(data.length)
  const td = Buffer.concat([Buffer.from(type, 'ascii'), data])
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(td))
  return Buffer.concat([len, td, crc])
}

function encodePng(w, h, rgba) {
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(w, 0)
  ihdr.writeUInt32BE(h, 4)
  ihdr[8] = 8 // bit depth
  ihdr[9] = 6 // RGBA
  const raw = Buffer.alloc((w * 4 + 1) * h)
  for (let y = 0; y < h; y++) {
    raw[y * (w * 4 + 1)] = 0 // filter: none
    rgba.copy(raw, y * (w * 4 + 1) + 1, y * w * 4, (y + 1) * w * 4)
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ])
}

mkdirSync(OUT, { recursive: true })
for (const size of SIZES) {
  const file = join(OUT, `icon-${size}.png`)
  writeFileSync(file, render(size))
  console.log('wrote', file)
}
