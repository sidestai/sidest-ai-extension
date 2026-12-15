/* Sidest AI@Right - injected into the AI site iframe inside the side panel.
   Dual channel: chrome.storage.session polling (primary) + window.postMessage
   (backup). Both carry an id so duplicates are ignored. */

(function () {
  'use strict';

  const SELECTORS = {
    'chatgpt.com': [
      'div.ProseMirror[contenteditable="true"]',
      'div.ProseMirror',
      '#prompt-textarea[contenteditable="true"]',
      'div#prompt-textarea',
      'textarea#prompt-textarea',
      'textarea[name="prompt-textarea"]',
      'textarea[data-id="root"]',
      '[data-testid="prompt-textarea"]'
    ],
    'deepseek.com': [
      'textarea[name="search"]',
      'textarea[placeholder*="DeepSeek" i]',
      'textarea[placeholder*="深度求索" i]',
      '#chat-input',
      'textarea'
    ],
    'kimi': [
      '[data-lexical-editor="true"]',
      'textarea[placeholder*="Kimi" i]',
      'textarea'
    ],
    'tongyi.aliyun.com': ['textarea', '[contenteditable="true"]'],
    'doubao.com': ['textarea', '[contenteditable="true"]'],
    'gemini.google.com': ['textarea', '[contenteditable="true"]', '.ProseMirror'],
    'claude.ai': ['.ProseMirror[contenteditable="true"]', 'div[contenteditable="true"]', 'textarea'],
    'chatglm.cn': ['textarea', '[contenteditable="true"]'],
    'yiyan.baidu.com': ['textarea', '[contenteditable="true"]']
  };

  function hostKeys() {
    const host = location.hostname.toLowerCase();
    return Object.keys(SELECTORS)
      .filter((key) => host.indexOf(key) !== -1)
      .sort((a, b) => b.length - a.length);
  }

  function deepQuery(root, selector) {
    let found = null;
    try {
      found = root.querySelector(selector);
    } catch (e) {
      return null;
    }
    if (found) return found;
    const hosts = root.querySelectorAll('*');
    for (let i = 0; i < hosts.length; i++) {
      if (hosts[i].shadowRoot) {
        const inner = deepQuery(hosts[i].shadowRoot, selector);
        if (inner) return inner;
      }
    }
    return null;
  }

  function visible(el) {
    if (!el || el.disabled || el.readOnly) return false;
    try {
      return el.getClientRects().length > 0;
    } catch (e) {
      return true;
    }
  }

  function findEditor() {
    const candidates = [];
    hostKeys().forEach((key) => SELECTORS[key].forEach((s) => candidates.push(s)));
    candidates.push('textarea:not([readonly])', '[contenteditable="true"]', '.ProseMirror');

    for (let i = 0; i < candidates.length; i++) {
      const el = deepQuery(document, candidates[i]);
      if (visible(el)) return el;
    }
    return null;
  }

  function reactFallback(el, value) {
    try {
      const key = Object.keys(el).find((k) => k.indexOf('__reactProps$') === 0);
      const props = key ? el[key] : null;
      const handler = props && (props.onChange || props.onInput);
      if (typeof handler === 'function') {
        handler({ target: el, currentTarget: el, data: value, currentValue: value });
      }
    } catch (e) { /* ignore */ }
  }

  function writeText(el, text, mode) {
    const append = mode !== 'replace';
    el.focus();

    const isRich = !!el.isContentEditable || el.getAttribute('contenteditable') !== null;

    if (isRich) {
      const selection = window.getSelection();
      if (selection) {
        const range = document.createRange();
        range.selectNodeContents(el);
        if (append) range.collapse(false);
        selection.removeAllRanges();
        selection.addRange(range);
      }

      let done = false;
      try {
        done = document.execCommand('insertText', false, text);
      } catch (e) { /* ignore */ }

      if (!done) {
        const current = el.innerText || '';
        el.innerText = append ? current + text : text;
        el.dispatchEvent(
          new InputEvent('input', {
            bubbles: true,
            inputType: 'insertText',
            data: text
          })
        );
      }
      return true;
    }

    const proto = el.tagName === 'TEXTAREA'
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype;
    const descriptor = Object.getOwnPropertyDescriptor(proto, 'value');
    const base = el.value || '';
    const next = append ? base + text : text;

    if (descriptor && descriptor.set) descriptor.set.call(el, next);
    else el.value = next;

    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    reactFallback(el, next);

    try {
      el.setSelectionRange(next.length, next.length);
    } catch (e) { /* ignore */ }

    return true;
  }

  function waitForEditor(timeout) {
    return new Promise((resolve) => {
      const started = Date.now();
      const poll = () => {
        const editor = findEditor();
        if (editor) return resolve(editor);
        if (Date.now() - started >= timeout) return resolve(null);
        setTimeout(poll, 200);
      };
      poll();
    });
  }

  function toParent(payload) {
    try {
      window.parent.postMessage(Object.assign({ fromSidest: true }, payload), '*');
    } catch (e) { /* ignore */ }
  }

  function store(patch) {
    try {
      chrome.storage.session.set(patch, () => { void chrome.runtime.lastError; });
    } catch (e) { /* ignore */ }
  }

  let lastInsertId = '';

  function doInsert(text, mode, requestId) {
    if (requestId && requestId === lastInsertId) return Promise.resolve({ ok: true, duplicate: true });
    if (requestId) lastInsertId = requestId;

    let editor = findEditor();
    const wait = editor ? Promise.resolve(editor) : waitForEditor(6000);
    return wait.then((el) => {
      if (!el) return { ok: false, reason: 'no-editor' };
      try {
        writeText(el, String(text || ''), mode);
        return { ok: true };
      } catch (e) {
        return { ok: false, reason: String(e) };
      }
    }).then((res) => {
      if (requestId) {
        store({ srdAck: Object.assign({ id: requestId, at: Date.now() }, res) });
        toParent({ type: 'SR_ACK', id: requestId, ok: res.ok, reason: res.reason || '' });
      }
      return res;
    });
  }

  // Primary channel: poll shared session storage. Works even if window.name
  // or postMessage wiring is disturbed by the AI site.
  function pollStorage() {
    try {
      chrome.storage.session.get(['srdInsert'], (data) => {
        const req = data && data.srdInsert;
        if (req && req.id && req.id !== lastInsertId) doInsert(req.text, req.mode, req.id);
      });
    } catch (e) { /* ignore */ }
  }
  setInterval(pollStorage, 400);
  pollStorage();

  // Backup channel: direct postMessage from the panel.
  window.addEventListener('message', (event) => {
    const data = event.data;
    if (!data || data.type !== 'SR_INSERT') return;
    if (window.parent && event.source !== window.parent) return;
    doInsert(data.text, data.mode, data.id);
  });

  function signalReady() {
    const info = {
      type: 'SR_READY',
      url: location.href,
      frameName: window.name,
      hasEditor: !!findEditor(),
      at: Date.now()
    };
    store({ srdFrameReady: info });
    toParent(info);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', signalReady, { once: true });
  } else {
    signalReady();
  }
  window.addEventListener('load', signalReady, { once: true });
  [600, 1500, 3000, 6000].forEach((t) => setTimeout(signalReady, t));
})();
