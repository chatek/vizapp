import { svgToCanvas } from '@elucim/core';

export type PosterCaptureErrorCode = 'no-scene' | 'tainted' | 'blank';

/** A capture failure the share sheet can show verbatim. */
export class PosterCaptureError extends Error {
  readonly code: PosterCaptureErrorCode;

  constructor(code: PosterCaptureErrorCode, message: string) {
    super(message);
    this.name = 'PosterCaptureError';
    this.code = code;
  }
}

export interface PosterCapture {
  dataUrl: string;
  width: number;
  height: number;
  /** Lowercase hex of the PNG bytes, when Web Crypto is available. */
  sha256?: string;
}

const POSTER_WIDTH = 1280;
const POSTER_HEIGHT = 720;
const FALLBACK_BACKGROUND = '#1a1618';

/** CSS custom properties the scene primitives read from the document root. */
const CUSTOM_PROPERTIES = [
  '--scene-primary',
  '--scene-result',
  '--scene-secondary',
  '--scene-axis',
  '--scene-grid',
  '--scene-tick',
  '--elucim-background',
] as const;

/**
 * Capture the scene inside `host` as a 1280x720 PNG poster.
 *
 * Elucim tutorials are SVG and go through `svgToCanvas` from `@elucim/core`.
 * VectorPlay and hand-rolled Three.js scenes are WebGL canvases without
 * `preserveDrawingBuffer`, so their pixels are read back immediately (and once
 * more on the next animation frame if the first read was empty).
 */
export async function capturePoster(host: HTMLElement): Promise<PosterCapture> {
  if (!host) throw new PosterCaptureError('no-scene', 'No visualization was found to capture.');

  // In the desktop app the main process captures the guest page itself. That
  // avoids the canvas taint that rasterising an SVG with foreignObject (KaTeX)
  // causes in Chromium.
  const bridge = (window as Window & { __vizshare?: { port: number; cap: string } }).__vizshare;
  if (bridge) {
    try {
      return await captureViaBridge(host, bridge);
    } catch (error) {
      if (!host.querySelector('svg') && !host.querySelector('canvas')) throw error;
    }
  }

  const svg = host.querySelector('svg');
  if (svg) return captureSvg(svg);

  const canvas = host.querySelector('canvas');
  if (canvas) return captureCanvas(canvas);

  throw new PosterCaptureError(
    'no-scene',
    'This tutorial has no scene to capture yet. Wait for it to finish loading and try again.',
  );
}

async function captureSvg(svg: SVGSVGElement): Promise<PosterCapture> {
  const size = intrinsicSize(svg);
  const fit = fitContain(size.width, size.height);
  const clone = prepareSvg(svg, fit.width, fit.height);

  let base: HTMLCanvasElement;
  try {
    base = await svgToCanvas(clone, fit.width, fit.height);
  } catch {
    throw new PosterCaptureError(
      'blank',
      'The scene could not be rendered to an image. Pause it, then try capturing again.',
    );
  }

  return finish(compose(base, fit.width, fit.height, svg));
}

async function captureCanvas(canvas: HTMLCanvasElement): Promise<PosterCapture> {
  if (canvas.width === 0 || canvas.height === 0) {
    throw new PosterCaptureError('blank', 'The 3D scene has not been sized yet. Try capturing again.');
  }

  // Read immediately: the renderer does not preserve the drawing buffer.
  let image = await loadImage(readCanvas(canvas));
  if (!image || isBlankImage(image)) {
    await nextAnimationFrame();
    image = await loadImage(readCanvas(canvas));
  }

  if (!image) throw new PosterCaptureError('blank', 'The 3D scene could not be read as an image.');
  if (isBlankImage(image)) {
    throw new PosterCaptureError('blank', 'The 3D scene rendered blank. Wait for it to draw and try again.');
  }

  return finish(compose(image, canvas.width, canvas.height, canvas));
}

interface BridgeCapture {
  dataUrl: string;
}

async function captureViaBridge(
  host: HTMLElement,
  bridge: { port: number; cap: string },
): Promise<PosterCapture> {
  const bounds = host.getBoundingClientRect();
  if (bounds.width < 1 || bounds.height < 1) {
    throw new PosterCaptureError('no-scene', 'The scene is not visible yet. Try capturing again.');
  }

  const response = await fetch(`http://127.0.0.1:${bridge.port}/v1/capture`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-vizshare-cap': bridge.cap },
    credentials: 'omit',
    body: JSON.stringify({
      rect: {
        x: bounds.x + window.scrollX,
        y: bounds.y + window.scrollY,
        width: bounds.width,
        height: bounds.height,
      },
    }),
  });
  if (!response.ok) {
    throw new PosterCaptureError('blank', 'The desktop app could not capture the scene.');
  }
  const payload = (await response.json()) as BridgeCapture;
  if (typeof payload.dataUrl !== 'string') {
    throw new PosterCaptureError('blank', 'The desktop app returned no image.');
  }

  const image = await loadImage(payload.dataUrl);
  if (!image) throw new PosterCaptureError('blank', 'The captured image could not be decoded.');
  if (isBlankImage(image)) throw new PosterCaptureError('blank', 'The captured scene is blank.');
  return finishEncoded(compose(image, image.naturalWidth, image.naturalHeight, host));
}

/** WebP first, then lower qualities, to stay under the 512 KiB upload cap. */
async function finishEncoded(canvas: HTMLCanvasElement): Promise<PosterCapture> {
  const limit = 512 * 1024;
  let dataUrl = canvas.toDataURL('image/webp', 0.85);
  for (const quality of [0.7, 0.5]) {
    if (dataUrl.length * 0.75 <= limit) break;
    dataUrl = canvas.toDataURL('image/webp', quality);
  }
  const sha256 = await sha256OfDataUrl(dataUrl);
  return sha256
    ? { dataUrl, width: canvas.width, height: canvas.height, sha256 }
    : { dataUrl, width: canvas.width, height: canvas.height };
}

function compose(
  source: CanvasImageSource,
  sourceWidth: number,
  sourceHeight: number,
  scene: Element,
): HTMLCanvasElement {
  const poster = document.createElement('canvas');
  poster.width = POSTER_WIDTH;
  poster.height = POSTER_HEIGHT;

  const context = poster.getContext('2d');
  if (!context) throw new PosterCaptureError('blank', 'The browser could not create a capture canvas.');

  const background = resolveBackground(scene);
  context.fillStyle = FALLBACK_BACKGROUND;
  context.fillRect(0, 0, POSTER_WIDTH, POSTER_HEIGHT);
  context.fillStyle = background;
  context.fillRect(0, 0, POSTER_WIDTH, POSTER_HEIGHT);

  const fit = fitContain(sourceWidth, sourceHeight);
  context.drawImage(
    source,
    Math.round((POSTER_WIDTH - fit.width) / 2),
    Math.round((POSTER_HEIGHT - fit.height) / 2),
    fit.width,
    fit.height,
  );

  assertNotBlank(context, POSTER_WIDTH, POSTER_HEIGHT);
  return poster;
}

async function finish(canvas: HTMLCanvasElement): Promise<PosterCapture> {
  const dataUrl = canvas.toDataURL('image/png');
  const sha256 = await sha256OfDataUrl(dataUrl);
  return sha256
    ? { dataUrl, width: canvas.width, height: canvas.height, sha256 }
    : { dataUrl, width: canvas.width, height: canvas.height };
}

function prepareSvg(svg: SVGSVGElement, width: number, height: number): SVGSVGElement {
  const clone = svg.cloneNode(true) as SVGSVGElement;
  clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
  clone.setAttribute('xmlns:xlink', 'http://www.w3.org/1999/xlink');
  clone.setAttribute('width', String(width));
  clone.setAttribute('height', String(height));

  // When the live SVG has no viewBox its CSS size is the only aspect we know.
  if (!clone.getAttribute('viewBox')) {
    const size = intrinsicSize(svg);
    clone.setAttribute('viewBox', `0 0 ${size.width} ${size.height}`);
  }

  copyCustomProperties(svg, clone);
  return clone;
}

/**
 * CSS variables are resolved in the live document but not in the serialized
 * SVG blob. Copy their computed values onto the clone so fills and strokes
 * survive the trip through an <img>.
 */
function copyCustomProperties(source: SVGSVGElement, target: SVGSVGElement): void {
  const computed = getComputedStyle(source);
  const names = new Set<string>(CUSTOM_PROPERTIES);

  for (let index = 0; index < computed.length; index += 1) {
    const name = computed.item(index);
    if (name.startsWith('--')) names.add(name);
  }

  for (const name of names) {
    const value = computed.getPropertyValue(name).trim();
    if (value) target.style.setProperty(name, value);
  }
}

function intrinsicSize(svg: SVGSVGElement): { width: number; height: number } {
  const viewBox = svg.viewBox.baseVal;
  if (viewBox.width > 0 && viewBox.height > 0) {
    return { width: viewBox.width, height: viewBox.height };
  }

  const bounds = svg.getBoundingClientRect();
  if (bounds.width > 0 && bounds.height > 0) {
    return { width: bounds.width, height: bounds.height };
  }

  return { width: POSTER_WIDTH, height: POSTER_HEIGHT };
}

/** Contain within the poster box, preserving the scene's aspect ratio. */
function fitContain(width: number, height: number): { width: number; height: number } {
  const scale = Math.min(POSTER_WIDTH / width, POSTER_HEIGHT / height);
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

/** First opaque backgroundColor on the path from the scene to the document. */
function resolveBackground(scene: Element): string {
  let node: Element | null = scene;
  while (node) {
    const color = getComputedStyle(node).backgroundColor;
    if (!isTransparent(color)) return color;
    node = node.parentElement;
  }
  return FALLBACK_BACKGROUND;
}

function isTransparent(color: string): boolean {
  if (!color || color === 'transparent') return true;
  const match = /^rgba?\(([^)]+)\)$/.exec(color);
  if (!match) return false;
  const parts = match[1]!.split(/[,/\s]+/).filter(Boolean);
  return parts.length >= 4 && Number(parts[3]) === 0;
}

function readCanvas(canvas: HTMLCanvasElement): string {
  try {
    return canvas.toDataURL('image/png');
  } catch (error) {
    if (isSecurityError(error)) {
      throw new PosterCaptureError(
        'tainted',
        'This scene embeds cross-origin content, so the browser will not let it be captured.',
      );
    }
    throw new PosterCaptureError('blank', 'The 3D scene could not be read as an image.');
  }
}

function loadImage(dataUrl: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    if (!dataUrl || dataUrl === 'data:,') {
      resolve(null);
      return;
    }
    const image = new Image();
    image.onload = () => resolve(image.naturalWidth > 0 ? image : null);
    image.onerror = () => resolve(null);
    image.src = dataUrl;
  });
}

function nextAnimationFrame(): Promise<void> {
  return new Promise((resolve) => {
    if (typeof requestAnimationFrame !== 'function') {
      resolve();
      return;
    }
    requestAnimationFrame(() => resolve());
  });
}

/** A lost WebGL buffer reads back as one uniform colour. */
function isBlankImage(image: HTMLImageElement): boolean {
  const width = image.naturalWidth;
  const height = image.naturalHeight;
  if (width === 0 || height === 0) return true;

  // Downscale so a 4K canvas does not cost a full-resolution readback.
  const scale = Math.min(1, 640 / Math.max(width, height));
  const sampleWidth = Math.max(1, Math.round(width * scale));
  const sampleHeight = Math.max(1, Math.round(height * scale));

  const canvas = document.createElement('canvas');
  canvas.width = sampleWidth;
  canvas.height = sampleHeight;

  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context) return true;

  context.drawImage(image, 0, 0, sampleWidth, sampleHeight);
  try {
    return isUniform(context.getImageData(0, 0, sampleWidth, sampleHeight).data);
  } catch {
    return true;
  }
}

function assertNotBlank(context: CanvasRenderingContext2D, width: number, height: number): void {
  let pixels: Uint8ClampedArray;
  try {
    pixels = context.getImageData(0, 0, width, height).data;
  } catch (error) {
    if (isSecurityError(error)) {
      throw new PosterCaptureError(
        'tainted',
        'This scene embeds cross-origin content, so the browser will not let it be captured.',
      );
    }
    throw new PosterCaptureError('blank', 'The scene could not be read as pixels.');
  }

  if (isUniform(pixels)) {
    throw new PosterCaptureError(
      'blank',
      'The visualization rendered blank. Wait for it to draw, then try capturing again.',
    );
  }
}

function isUniform(pixels: Uint8ClampedArray): boolean {
  if (pixels.length < 4) return true;
  const red = pixels[0]!;
  const green = pixels[1]!;
  const blue = pixels[2]!;
  const alpha = pixels[3]!;

  for (let index = 4; index < pixels.length; index += 4) {
    if (
      pixels[index] !== red ||
      pixels[index + 1] !== green ||
      pixels[index + 2] !== blue ||
      pixels[index + 3] !== alpha
    ) {
      return false;
    }
  }
  return true;
}

function isSecurityError(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'name' in error && error.name === 'SecurityError';
}

async function sha256OfDataUrl(dataUrl: string): Promise<string | undefined> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) return undefined;

  const comma = dataUrl.indexOf(',');
  if (comma < 0) return undefined;

  try {
    const binary = atob(dataUrl.slice(comma + 1));
    const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
    const digest = await subtle.digest('SHA-256', bytes);
    return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
  } catch {
    return undefined;
  }
}
