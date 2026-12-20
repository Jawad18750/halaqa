/*
 * A photo of a signature on paper → a small transparent PNG of the ink alone.
 * All in the browser: nothing but the cleaned result leaves the phone.
 *
 * 1. Scale the photo down (long side 1400 px).
 * 2. Estimate the paper's brightness everywhere (a heavy blur of a small copy),
 *    so a shadow or uneven light does not turn into ink.
 * 3. Ink is what is clearly darker than the paper around it; its edge is
 *    softened so the strokes stay smooth.
 * 4. Crop to the ink (ignoring stray specks), pad a little, and scale to at
 *    most 700 × 260. The ink is drawn in a dark blue-black.
 */

const MAX_WORK = 1400
const OUT_W = 700
const OUT_H = 260
const INK = [20, 33, 61] // #14213d

function loadImage(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file)
    const img = new Image()
    img.onload = () => { URL.revokeObjectURL(url); resolve(img) }
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('تعذّر فتح الصورة')) }
    img.src = url
  })
}

function canvas(w, h) {
  const c = document.createElement('canvas')
  c.width = w
  c.height = h
  return c
}

/** Box blur of a grayscale array, `r` pixels, done twice (close to a Gaussian). */
function blur(src, w, h, r) {
  let a = Float32Array.from(src)
  const b = new Float32Array(src.length)
  for (let pass = 0; pass < 2; pass++) {
    for (let y = 0; y < h; y++) {
      let sum = 0
      for (let x = -r; x <= r; x++) sum += a[y * w + Math.min(w - 1, Math.max(0, x))]
      for (let x = 0; x < w; x++) {
        b[y * w + x] = sum / (2 * r + 1)
        sum += a[y * w + Math.min(w - 1, x + r + 1)] - a[y * w + Math.max(0, x - r)]
      }
    }
    for (let x = 0; x < w; x++) {
      let sum = 0
      for (let y = -r; y <= r; y++) sum += b[Math.min(h - 1, Math.max(0, y)) * w + x]
      for (let y = 0; y < h; y++) {
        a[y * w + x] = sum / (2 * r + 1)
        sum += b[Math.min(h - 1, y + r + 1) * w + x] - b[Math.max(0, y - r) * w + x]
      }
    }
  }
  return a
}

export async function cleanSignature(file) {
  const img = await loadImage(file)
  const scale = Math.min(1, MAX_WORK / Math.max(img.width, img.height))
  const w = Math.max(1, Math.round(img.width * scale))
  const h = Math.max(1, Math.round(img.height * scale))
  const work = canvas(w, h)
  const ctx = work.getContext('2d', { willReadFrequently: true })
  ctx.drawImage(img, 0, 0, w, h)
  const px = ctx.getImageData(0, 0, w, h)
  const lum = new Float32Array(w * h)
  for (let i = 0; i < w * h; i++) {
    const r = px.data[i * 4]
    const g = px.data[i * 4 + 1]
    const b = px.data[i * 4 + 2]
    lum[i] = 0.299 * r + 0.587 * g + 0.114 * b
  }

  /* The paper: blur a 1/8 copy heavily (ink is thin, so it vanishes), then read it back at full size. */
  const sw = Math.max(1, Math.round(w / 8))
  const sh = Math.max(1, Math.round(h / 8))
  const small = new Float32Array(sw * sh)
  for (let y = 0; y < sh; y++) {
    for (let x = 0; x < sw; x++) {
      /* The brightest of each 8×8 block is the paper there, not the ink. */
      let max = 0
      for (let dy = 0; dy < 8; dy++) {
        for (let dx = 0; dx < 8; dx++) {
          const X = Math.min(w - 1, x * 8 + dx)
          const Y = Math.min(h - 1, y * 8 + dy)
          if (lum[Y * w + X] > max) max = lum[Y * w + X]
        }
      }
      small[y * sw + x] = max
    }
  }
  const paper = blur(small, sw, sh, 3)

  /* Ink strength: how much darker than the paper, ramped between 18% and 40% darker. */
  const alpha = new Uint8ClampedArray(w * h)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const bg = Math.max(40, paper[Math.min(sh - 1, Math.floor(y / 8)) * sw + Math.min(sw - 1, Math.floor(x / 8))])
      const dark = 1 - lum[y * w + x] / bg
      const t = Math.min(1, Math.max(0, (dark - 0.18) / 0.22))
      alpha[y * w + x] = Math.round(t * t * (3 - 2 * t) * 255)
    }
  }

  /* Crop to the ink: rows and columns with enough ink, so dust and a stray dot do not count. */
  const rowInk = new Uint32Array(h)
  const colInk = new Uint32Array(w)
  let total = 0
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (alpha[y * w + x] > 128) { rowInk[y]++; colInk[x]++; total++ }
    }
  }
  if (total < 60) throw new Error('لم نجد توقيعًا في الصورة. وقّع بقلم داكن على ورقة بيضاء، وصوّرها قريبًا وفي ضوء جيد.')
  const minRow = Math.max(2, Math.round(w * 0.002))
  const minCol = Math.max(2, Math.round(h * 0.002))
  let top = rowInk.findIndex(n => n >= minRow)
  let bottom = h - 1 - [...rowInk].reverse().findIndex(n => n >= minRow)
  let left = colInk.findIndex(n => n >= minCol)
  let right = w - 1 - [...colInk].reverse().findIndex(n => n >= minCol)
  if (top < 0 || left < 0 || bottom <= top || right <= left) throw new Error('لم نجد توقيعًا واضحًا. حاول مرة أخرى.')
  /* An ink area covering most of the photo is the paper's edge or a shadow, not a signature. */
  if ((bottom - top) * (right - left) > w * h * 0.9 && total > w * h * 0.25) {
    throw new Error('الصورة مظلمة أو فيها حواف الورقة. صوّر التوقيع وحده على ورقة بيضاء في ضوء جيد.')
  }
  const pad = Math.round(Math.max(bottom - top, right - left) * 0.04) + 4
  top = Math.max(0, top - pad)
  left = Math.max(0, left - pad)
  bottom = Math.min(h - 1, bottom + pad)
  right = Math.min(w - 1, right + pad)
  const cw = right - left + 1
  const ch = bottom - top + 1

  const inkCanvas = canvas(cw, ch)
  const ictx = inkCanvas.getContext('2d')
  const out = ictx.createImageData(cw, ch)
  for (let y = 0; y < ch; y++) {
    for (let x = 0; x < cw; x++) {
      const a = alpha[(y + top) * w + (x + left)]
      const i = (y * cw + x) * 4
      out.data[i] = INK[0]
      out.data[i + 1] = INK[1]
      out.data[i + 2] = INK[2]
      out.data[i + 3] = a
    }
  }
  ictx.putImageData(out, 0, 0)

  const fit = Math.min(1, OUT_W / cw, OUT_H / ch)
  const final = canvas(Math.max(1, Math.round(cw * fit)), Math.max(1, Math.round(ch * fit)))
  const fctx = final.getContext('2d')
  fctx.imageSmoothingQuality = 'high'
  fctx.drawImage(inkCanvas, 0, 0, final.width, final.height)
  return final.toDataURL('image/png')
}
