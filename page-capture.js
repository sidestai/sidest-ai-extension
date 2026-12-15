/* Sidest AI@Right - remembers the element that was right-clicked, in every frame. */

(function () {
  let lastTarget = null;
  let lastPoint = null;
  let lastAt = 0;

  function remember(event) {
    try {
      const path = typeof event.composedPath === 'function' ? event.composedPath() : [];
      lastTarget = path.length ? path[0] : event.target;
      lastPoint = { x: event.clientX, y: event.clientY };
      lastAt = Date.now();
    } catch (e) { /* ignore */ }
  }

  // mousedown fires before contextmenu; keep both so we have coordinates
  // even if the contextmenu event is consumed by the page.
  document.addEventListener('mousedown', (e) => { if (e.button === 2) remember(e); }, true);
  document.addEventListener('contextmenu', remember, true);

  function elOf(node) {
    if (!node) return null;
    return node.nodeType === 1 ? node : node.parentElement || null;
  }

  function alive(node) {
    const el = elOf(node);
    return !!el && document.contains(el);
  }

  function selectionText() {
    const selection = window.getSelection();
    return selection ? selection.toString() : '';
  }

  function textOf(node) {
    const el = elOf(node);
    if (!el) return { text: selectionText(), tag: '' };

    const editable = el.closest
      ? el.closest('[contenteditable]:not([contenteditable="false"])')
      : null;
    if (editable) {
      return { text: editable.innerText || editable.textContent || '', tag: editable.tagName };
    }

    if (el.matches && el.matches('input, textarea, select')) {
      if (el.tagName === 'SELECT') {
        return {
          text: Array.from(el.selectedOptions || []).map((o) => o.text).join('\n'),
          tag: el.tagName
        };
      }
      return { text: el.value || '', tag: el.tagName };
    }

    // Right-click landed on a wrapper: use the first field inside it.
    const inner = el.querySelector
      ? el.querySelector('input, textarea, [contenteditable]:not([contenteditable="false"])')
      : null;
    if (inner) return textOf(inner);

    return { text: selectionText(), tag: el.tagName };
  }

  function fromPoint(point) {
    if (!point) return null;
    try {
      const el = document.elementFromPoint(point.x, point.y);
      if (!el) return null;
      const path = typeof el.composedPath === 'function' ? el.composedPath() : [el];
      return path.length ? path[0] : el;
    } catch (e) {
      return null;
    }
  }

  chrome.runtime.onMessage.addListener((msg, sender, reply) => {
    if (!msg || msg.type !== 'SR_CAPTURE_CONTEXT') return;

    const fresh = Date.now() - lastAt < 20000;

    // In the parent frame the target is the <iframe> element itself; the real
    // input lives in the child frame. Stay silent so the child can answer.
    const freshEl = elOf(lastTarget);
    if (fresh && freshEl && freshEl.tagName === 'IFRAME') return;

    let node = fresh ? lastTarget : null;
    if (!node || !alive(node)) node = fresh ? fromPoint(lastPoint) : null;
    if (!node || !alive(node)) node = document.activeElement;

    const result = textOf(node);
    let text = result.text || '';
    if (!text && msg.selectionText) text = msg.selectionText;

    // Avoid an empty reply from an unrelated frame overriding the right one.
    if (!text && !fresh && !msg.selectionText) return;

    reply({
      text: text,
      tag: result.tag || (elOf(node) ? elOf(node).tagName : ''),
      url: location.href,
      fresh: fresh
    });
  });
})();
