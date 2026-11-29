import { MAX_BROWSER_ANNOTATIONS, MAX_SELECTOR_LENGTH, MAX_SNIPPET_LENGTH } from '@/lib/browser-annotations'

// The picker runs inside the guest page via webview.executeJavaScript. The
// helpers below are embedded into that script with Function.prototype.toString,
// so each one must stay fully self-contained: no references to module bindings,
// only standard browser globals. They are exported so tests can exercise them
// directly against a DOM.

/** Builds a robust CSS selector path for an element: nearest unique id, then tag:nth-of-type segments. */
export function buildSelectorPath(element: Element): string {
  const escapeAttr = (value: string) => value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')
  const idSelector = (value: string) => {
    if (/^[A-Za-z_][A-Za-z0-9_-]*$/.test(value)) return `#${value}`
    if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') return `#${CSS.escape(value)}`
    return `[id="${escapeAttr(value)}"]`
  }
  const parts: string[] = []
  let node: Element | null = element
  while (node && node.nodeType === 1 && parts.length < 32) {
    const tag = node.tagName.toLowerCase()
    if (tag === 'html') {
      parts.unshift('html')
      break
    }
    const id = node.getAttribute('id')
    if (id && node.ownerDocument && node.ownerDocument.querySelectorAll(`[id="${escapeAttr(id)}"]`).length === 1) {
      parts.unshift(idSelector(id))
      break
    }
    let index = 1
    let before: Element | null = node.previousElementSibling
    while (before) {
      if (before.tagName === node.tagName) index += 1
      before = before.previousElementSibling
    }
    let hasLaterTwin = false
    let after: Element | null = node.nextElementSibling
    while (after) {
      if (after.tagName === node.tagName) {
        hasLaterTwin = true
        break
      }
      after = after.nextElementSibling
    }
    parts.unshift(index > 1 || hasLaterTwin ? `${tag}:nth-of-type(${index})` : tag)
    node = node.parentElement
  }
  return parts.join(' > ')
}

/** Collapses whitespace and bounds visible text captured from the page. */
export function boundInnerText(value: string | null | undefined, maxLength: number): string {
  const collapsed = (value || '').replace(/\s+/g, ' ').trim()
  return collapsed.length > maxLength ? collapsed.slice(0, maxLength) : collapsed
}

/**
 * Resolves the element under a viewport point, descending into same-origin frames.
 *
 * `x`/`y` are client coordinates in `doc`'s viewport. When the hit is an iframe/frame,
 * its same-origin `contentDocument` is hit-tested again with the point translated by the
 * frame's border box plus its border/scroll offset (`getBoundingClientRect` + `clientLeft`/
 * `clientTop`). Every frame access is guarded: cross-origin or sandboxed frames (no
 * readable `contentDocument`, or a throwing accessor) resolve to the frame element itself,
 * and a document without `elementFromPoint` (e.g. jsdom) resolves to null so callers fall
 * back to the event target. Descent is capped at four levels; a point that is not over a
 * readable frame element resolves to that element.
 */
export function resolveElementAtPoint(x: number, y: number, doc: Document | null | undefined): Element | null {
  // Keep this function self-contained: it is stringified into the injected script.
  let target: Document | null | undefined = doc
  let pointX = x
  let pointY = y
  for (let depth = 0; depth < 4; depth += 1) {
    if (!target || typeof target.elementFromPoint !== 'function') return null
    let hit: Element | null = null
    try {
      hit = target.elementFromPoint(pointX, pointY)
    } catch {
      return null
    }
    if (!hit) return null
    if (hit.tagName !== 'IFRAME' && hit.tagName !== 'FRAME') return hit
    // <frame> exposes the same content accessors as <iframe>; either is a frame boundary.
    const frame = hit as HTMLIFrameElement
    let inner: Document | null = null
    let border: { left: number; top: number }
    try {
      inner = frame.contentDocument || frame.contentWindow?.document || null
      const rect = frame.getBoundingClientRect()
      border = { left: rect.left + (frame.clientLeft || 0), top: rect.top + (frame.clientTop || 0) }
    } catch {
      inner = null
      border = { left: 0, top: 0 }
    }
    // Cross-origin/sandboxed frame: opaque, annotate the frame box itself.
    if (!inner) return hit
    pointX -= border.left
    pointY -= border.top
    target = inner
  }
  // Depth cap reached while still inside frames: the outermost unresolved frame is the safest target.
  return null
}

/**
 * Offset from an element's own viewport to the top-level viewport, accumulating each
 * ancestor frame's border box and border/scroll inset. Returns `{x: 0, y: 0}` for
 * top-document elements and stops safely at the first unreadable frame.
 */
export function documentFrameOffset(element: Element): { x: number; y: number } {
  // Keep this function self-contained: it is stringified into the injected script.
  let offsetX = 0
  let offsetY = 0
  let node: Element | null = element
  for (let depth = 0; node && depth < 8; depth += 1) {
    const docNode: Document | null = node.ownerDocument
    let frame: Element | null = null
    try {
      frame = docNode?.defaultView?.frameElement || null
      if (!frame) break
      const rect = frame.getBoundingClientRect()
      offsetX += rect.left + (frame.clientLeft || 0)
      offsetY += rect.top + (frame.clientTop || 0)
    } catch {
      break
    }
    node = frame
  }
  return { x: offsetX, y: offsetY }
}

const NAMESPACE = '__primeAnnotator'

// Idempotent bootstrap: defines window.__primeAnnotator once and touches no
// other page global. stop() removes every listener and the hover overlay;
// destroy() additionally clears markers and deletes the namespace.
const ENSURE_SCRIPT = `(function () {
  if (window.${NAMESPACE}) return;
  var buildSelectorPath = ${buildSelectorPath.toString()};
  var boundInnerText = ${boundInnerText.toString()};
  var resolveElementAtPoint = ${resolveElementAtPoint.toString()};
  var documentFrameOffset = ${documentFrameOffset.toString()};
  var state = { picking: false, pending: [], hover: null, onMove: null, onClick: null, docs: [], markerRoot: null, markers: [], reposition: null, raf: 0 };
  function ownedNode(target) {
    return target === state.hover || (state.markerRoot && state.markerRoot.contains(target));
  }
  function isFrame(target) {
    return !!target && (target.tagName === 'IFRAME' || target.tagName === 'FRAME');
  }
  function contentDocumentOf(frame) {
    try { return frame.contentDocument || (frame.contentWindow && frame.contentWindow.document) || null; } catch (error) { return null; }
  }
  function capture(el) {
    var rect = el.getBoundingClientRect();
    // Report the rect in top-level viewport coordinates so annotations picked inside a
    // same-origin frame line up with everything else the inspector draws.
    var offset = documentFrameOffset(el);
    var anchor = typeof el.closest === 'function' ? el.closest('a[href]') : null;
    return {
      selector: buildSelectorPath(el),
      tagName: el.tagName ? el.tagName.toLowerCase() : '',
      id: el.getAttribute && el.getAttribute('id') ? el.getAttribute('id') : '',
      classes: Array.prototype.slice.call(el.classList || [], 0, 10),
      text: boundInnerText(el.innerText || el.textContent || '', ${MAX_SNIPPET_LENGTH}),
      href: typeof el.href === 'string' ? el.href : anchor && typeof anchor.href === 'string' ? anchor.href : '',
      src: typeof el.currentSrc === 'string' && el.currentSrc ? el.currentSrc : typeof el.src === 'string' ? el.src : '',
      rect: { x: rect.left + offset.x, y: rect.top + offset.y, width: rect.width, height: rect.height }
    };
  }
  // Same-origin frames get their own listeners: mouse events inside a frame never reach
  // the top document, so picking in the local show shell's scene frame depends on this.
  function bindDocument(doc) {
    if (!doc || typeof doc.addEventListener !== 'function') return;
    for (var i = 0; i < state.docs.length; i += 1) { if (state.docs[i] === doc) return; }
    try {
      doc.addEventListener('mousemove', state.onMove, true);
      doc.addEventListener('click', state.onClick, true);
      state.docs.push(doc);
    } catch (error) { /* unreadable document: leave it unbound */ }
  }
  function bindFrameTree(frame, depth) {
    var inner = contentDocumentOf(frame);
    if (!inner) return; // cross-origin or sandboxed: opaque, never scripted
    bindDocument(inner);
    if (depth >= 4) return;
    var nested = [];
    try { nested = inner.querySelectorAll('iframe, frame'); } catch (error) { nested = []; }
    for (var i = 0; i < nested.length; i += 1) bindFrameTree(nested[i], depth + 1);
  }
  function unbindDocuments() {
    for (var i = 0; i < state.docs.length; i += 1) {
      var doc = state.docs[i];
      try {
        doc.removeEventListener('mousemove', state.onMove, true);
        doc.removeEventListener('click', state.onClick, true);
      } catch (error) { /* ignore */ }
    }
    state.docs = [];
  }
  // The hit under an event, descending into a same-origin frame when the browser handed
  // us the frame element itself. Documents without elementFromPoint (test DOMs) keep the
  // raw event target.
  function hitAt(event) {
    var target = event.target;
    if (!isFrame(target)) return target;
    var resolved = resolveElementAtPoint(event.clientX, event.clientY, target.ownerDocument || document);
    return resolved || target;
  }
  function placeHover(hit) {
    var rect = hit.getBoundingClientRect();
    var offset = documentFrameOffset(hit);
    state.hover.style.display = 'block';
    state.hover.style.left = rect.left + offset.x - 2 + 'px';
    state.hover.style.top = rect.top + offset.y - 2 + 'px';
    state.hover.style.width = rect.width + 'px';
    state.hover.style.height = rect.height + 'px';
  }
  function positionMarkers() {
    for (var i = 0; i < state.markers.length; i += 1) {
      var entry = state.markers[i];
      var rect = entry.el.getBoundingClientRect();
      var offset = documentFrameOffset(entry.el);
      var missing = rect.width === 0 && rect.height === 0 && rect.left === 0 && rect.top === 0;
      entry.box.style.display = missing ? 'none' : 'block';
      entry.box.style.left = rect.left + offset.x - 2 + 'px';
      entry.box.style.top = rect.top + offset.y - 2 + 'px';
      entry.box.style.width = rect.width + 'px';
      entry.box.style.height = rect.height + 'px';
    }
  }
  var ns = {
    start: function () {
      if (state.picking) return;
      state.picking = true;
      var hover = document.createElement('div');
      hover.style.cssText = 'position:fixed;z-index:2147483646;pointer-events:none;display:none;border:2px solid #2488ff;background:rgba(36,136,255,0.14);border-radius:2px;left:0;top:0;width:0;height:0;';
      (document.body || document.documentElement).appendChild(hover);
      state.hover = hover;
      state.onMove = function (event) {
        var target = event.target;
        if (!target || target.nodeType !== 1) { hover.style.display = 'none'; return; }
        // Hovering a same-origin frame binds its document so the next move inside it is ours.
        if (isFrame(target)) bindFrameTree(target, 1);
        var hit = hitAt(event);
        if (!hit || hit.nodeType !== 1 || ownedNode(hit)) { hover.style.display = 'none'; return; }
        placeHover(hit);
      };
      state.onClick = function (event) {
        var target = event.target;
        if (!target || target.nodeType !== 1) return;
        var hit = isFrame(target) ? hitAt(event) : target;
        if (!hit || hit.nodeType !== 1 || ownedNode(hit)) return;
        event.preventDefault();
        event.stopPropagation();
        if (state.pending.length < ${MAX_BROWSER_ANNOTATIONS}) state.pending.push(capture(hit));
        hover.style.display = 'none';
      };
      bindDocument(document);
      var frames = [];
      try { frames = document.querySelectorAll('iframe, frame'); } catch (error) { frames = []; }
      for (var i = 0; i < frames.length; i += 1) bindFrameTree(frames[i], 1);
    },
    stop: function () {
      if (!state.picking) return;
      state.picking = false;
      unbindDocuments();
      state.onMove = null;
      state.onClick = null;
      if (state.hover && state.hover.parentNode) state.hover.parentNode.removeChild(state.hover);
      state.hover = null;
    },
    take: function () {
      if (state.pending.length === 0) return null;
      var out = state.pending;
      state.pending = [];
      return JSON.stringify(out);
    },
    setMarkers: function (list) {
      if (state.markerRoot && state.markerRoot.parentNode) state.markerRoot.parentNode.removeChild(state.markerRoot);
      if (state.reposition) {
        window.removeEventListener('scroll', state.reposition, true);
        window.removeEventListener('resize', state.reposition);
        state.reposition = null;
      }
      state.markerRoot = null;
      state.markers = [];
      if (!Array.isArray(list) || list.length === 0) return 0;
      var root = document.createElement('div');
      root.style.cssText = 'position:fixed;left:0;top:0;right:0;bottom:0;z-index:2147483645;pointer-events:none;';
      for (var i = 0; i < list.length && i < ${MAX_BROWSER_ANNOTATIONS}; i += 1) {
        var el = null;
        try { el = document.querySelector(String(list[i].selector)); } catch (error) { el = null; }
        if (!el) continue;
        var box = document.createElement('div');
        box.style.cssText = 'position:fixed;border:1.5px solid #2488ff;background:rgba(36,136,255,0.08);border-radius:3px;';
        var badge = document.createElement('div');
        badge.textContent = String(Math.floor(Number(list[i].index)) || 0);
        badge.style.cssText = 'position:absolute;right:-10px;top:-10px;min-width:20px;height:20px;display:flex;align-items:center;justify-content:center;padding:0 3px;box-sizing:border-box;border:2px solid #fff;border-radius:10px;color:#fff;background:#2488ff;font:700 11px system-ui,sans-serif;';
        box.appendChild(badge);
        root.appendChild(box);
        state.markers.push({ el: el, box: box });
      }
      if (state.markers.length === 0) return 0;
      positionMarkers();
      (document.body || document.documentElement).appendChild(root);
      state.markerRoot = root;
      state.reposition = function () {
        if (state.raf) return;
        state.raf = requestAnimationFrame(function () { state.raf = 0; positionMarkers(); });
      };
      window.addEventListener('scroll', state.reposition, true);
      window.addEventListener('resize', state.reposition);
      return state.markers.length;
    },
    destroy: function () {
      ns.stop();
      ns.setMarkers([]);
      state.pending = [];
      delete window.${NAMESPACE};
    }
  };
  window.${NAMESPACE} = ns;
})();`

function embedJson(value: unknown): string {
  return JSON.stringify(value).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029')
}

/** Starts or stops element picking inside the page. Injecting is idempotent. */
export function annotationPickerScript(command: 'start' | 'stop'): string {
  return `${ENSURE_SCRIPT}\nwindow.${NAMESPACE}.${command}();`
}

/** Drains any element selections the user clicked. Resolves to a JSON string or null. */
export function annotationTakeScript(): string {
  return `window.${NAMESPACE} ? window.${NAMESPACE}.take() : null`
}

export interface AnnotationMarker {
  selector: string
  index: number
}

/** Renders (or clears, with an empty list) the persistent numbered markers. */
export function annotationMarkersScript(markers: AnnotationMarker[]): string {
  const safe = markers.slice(0, MAX_BROWSER_ANNOTATIONS).map((marker) => ({
    selector: String(marker.selector).slice(0, MAX_SELECTOR_LENGTH),
    index: Number.isFinite(marker.index) ? Math.floor(marker.index) : 0,
  }))
  return `${ENSURE_SCRIPT}\nwindow.${NAMESPACE}.setMarkers(${embedJson(safe)});`
}

/** Removes every listener, overlay, and the namespace itself from the page. */
export function annotationTeardownScript(): string {
  return `window.${NAMESPACE} ? (window.${NAMESPACE}.destroy(), true) : false`
}
