/* Sidest AI@Right - shared composer-filling logic.
   Loaded both as a content script (isolated world) and via chrome.debugger
   Runtime.evaluate, so both injection channels behave identically. */

var SR_SELECTORS = {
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
  'kimi': ['[data-lexical-editor="true"]', 'textarea[placeholder*="Kimi" i]', 'textarea'],
  'tongyi.aliyun.com': ['textarea', '[contenteditable="true"]'],
  'doubao.com': ['textarea', '[contenteditable="true"]'],
  'gemini.google.com': ['textarea', '[contenteditable="true"]', '.ProseMirror'],
  'claude.ai': ['.ProseMirror[contenteditable="true"]', 'div[contenteditable="true"]', 'textarea'],
  'chatglm.cn': ['textarea', '[contenteditable="true"]'],
  'yiyan.baidu.com': ['textarea', '[contenteditable="true"]']
};

function SR_hostKeys(doc) {
  var host = (doc.location ? doc.location.hostname : '').toLowerCase();
  return Object.keys(SR_SELECTORS)
    .filter(function (key) { return host.indexOf(key) !== -1; })
    .sort(function (a, b) { return b.length - a.length; });
}

function SR_deepQuery(root, selector) {
  var found = null;
  try { found = root.querySelector(selector); } catch (e) { return null; }
  if (found) return found;
  var hosts = root.querySelectorAll('*');
  for (var i = 0; i < hosts.length; i++) {
    if (hosts[i].shadowRoot) {
      var inner = SR_deepQuery(hosts[i].shadowRoot, selector);
      if (inner) return inner;
    }
  }
  return null;
}

function SR_visible(el) {
  if (!el || el.disabled || el.readOnly) return false;
  try { return el.getClientRects().length > 0; } catch (e) { return true; }
}

function SR_findEditor(doc) {
  var candidates = [];
  SR_hostKeys(doc).forEach(function (key) {
    SR_SELECTORS[key].forEach(function (s) { candidates.push(s); });
  });
  candidates.push('textarea:not([readonly])', '[contenteditable="true"]', '.ProseMirror');

  for (var i = 0; i < candidates.length; i++) {
    var el = SR_deepQuery(doc, candidates[i]);
    if (SR_visible(el)) return el;
  }
  return null;
}

function SR_reactFallback(el, value) {
  try {
    var key = Object.keys(el).find(function (k) { return k.indexOf('__reactProps$') === 0; });
    var props = key ? el[key] : null;
    var handler = props && (props.onChange || props.onInput);
    if (typeof handler === 'function') {
      handler({ target: el, currentTarget: el, data: value, currentValue: value });
    }
  } catch (e) { /* ignore */ }
}

function SR_writeText(el, text, mode, win, doc) {
  var append = mode !== 'replace';
  el.focus();

  var isRich = !!el.isContentEditable || el.getAttribute('contenteditable') !== null;

  if (isRich) {
    var selection = win.getSelection();
    if (selection) {
      var range = doc.createRange();
      range.selectNodeContents(el);
      if (append) range.collapse(false);
      selection.removeAllRanges();
      selection.addRange(range);
    }

    var done = false;
    try { done = doc.execCommand('insertText', false, text); } catch (e) { /* ignore */ }

    if (!done) {
      var current = el.innerText || '';
      el.innerText = append ? current + text : text;
      el.dispatchEvent(new win.InputEvent('input', {
        bubbles: true,
        inputType: 'insertText',
        data: text
      }));
    }
    return true;
  }

  var proto = el.tagName === 'TEXTAREA' ? win.HTMLTextAreaElement.prototype : win.HTMLInputElement.prototype;
  var descriptor = Object.getOwnPropertyDescriptor(proto, 'value');
  var base = el.value || '';
  var next = append ? base + text : text;

  if (descriptor && descriptor.set) descriptor.set.call(el, next);
  else el.value = next;

  el.dispatchEvent(new win.Event('input', { bubbles: true }));
  el.dispatchEvent(new win.Event('change', { bubbles: true }));
  SR_reactFallback(el, next);

  try { el.setSelectionRange(next.length, next.length); } catch (e) { /* ignore */ }

  return true;
}

/* Returns { ok, reason, hasEditor }. */
function SR_FILL(text, mode) {
  var doc = document;
  var win = window;
  var el = SR_findEditor(doc);
  if (!el) return { ok: false, reason: 'no-editor', hasEditor: false };
  try {
    SR_writeText(el, String(text || ''), mode, win, doc);
    return { ok: true, reason: '', hasEditor: true };
  } catch (e) {
    return { ok: false, reason: String(e), hasEditor: true };
  }
}
