/* Sidest AI@Right - background service worker (Chrome MV3 / Edge MV3) */

const MENU_ID = 'sidest-right-send';
const RULESET_ID = 'allow-iframe';
const BUILD_TIME = '2026-12-15 11:34:58';

// ---- UI language via Accept-Language request header ----
const LANG_RULE_ID = 10001;
const LANG_HEADERS = {
  'zh-CN': 'zh-CN,zh;q=0.9',
  'zh-TW': 'zh-TW,zh;q=0.9',
  'en': 'en-US,en;q=0.9',
  'ja': 'ja,ja-JP;q=0.9',
  'ko': 'ko,ko-KR;q=0.9',
  'fr': 'fr,fr-FR;q=0.9',
  'de': 'de,de-DE;q=0.9'
};
const LANG_DOMAINS = [
  'chatgpt.com', 'openai.com', 'chat.deepseek.com', 'deepseek.com',
  'kimi.moonshot.cn', 'kimi.com', 'tongyi.aliyun.com', 'doubao.com',
  'gemini.google.com', 'claude.ai', 'chatglm.cn', 'yiyan.baidu.com'
];

async function applyLanguage(lang) {
  try {
    if (!lang || lang === 'auto' || !LANG_HEADERS[lang]) {
      // Restore browser default: remove our header override rule.
      await chrome.declarativeNetRequest.updateSessionRules({
        removeRuleIds: [LANG_RULE_ID]
      });
      return { ok: true, lang: 'auto' };
    }
    const rule = {
      id: LANG_RULE_ID,
      priority: 2,
      action: {
        type: 'modifyHeaders',
        requestHeaders: [
          { header: 'accept-language', operation: 'set', value: LANG_HEADERS[lang] }
        ]
      },
      condition: {
        requestDomains: LANG_DOMAINS,
        resourceTypes: ['main_frame', 'sub_frame']
      }
    };
    await chrome.declarativeNetRequest.updateSessionRules({
      removeRuleIds: [LANG_RULE_ID],
      addRules: [rule]
    });
    return { ok: true, lang: lang };
  } catch (e) {
    return { ok: false, error: String(e && e.message ? e.message : e) };
  }
}

/* ---- debugger-based injection into the side-panel AI iframe ----
   Content scripts are not injected into frames hosted by an extension page
   (chrome-extension:// side panel), so postMessage to the iframe never gets an
   ACK. chrome.debugger can attach to that iframe as a target and run the same
   fill code directly, which keeps the AI visually in the right sidebar. */

let fillCoreSource = null;
async function getFillCore() {
  if (fillCoreSource === null) {
    try {
      const res = await fetch(chrome.runtime.getURL('fill-core.js'));
      fillCoreSource = await res.text();
    } catch (e) {
      fillCoreSource = '';
    }
  }
  return fillCoreSource;
}

function aiTargets() {
  return new Promise((resolve) => {
    try {
      chrome.debugger.getTargets((targets) => resolve(targets || []));
    } catch (e) {
      resolve([]);
    }
  });
}

const AI_HOST_HINTS = [
  'chatgpt.com', 'openai.com', 'deepseek.com', 'kimi', 'tongyi.aliyun.com',
  'doubao.com', 'gemini.google.com', 'claude.ai', 'chatglm.cn', 'yiyan.baidu.com'
];

function targetDiagnostic(targets) {
  return (targets || [])
    .filter((t) => t && t.url)
    .map((t) => t.type + ':' + t.url.slice(0, 70))
    .slice(0, 12)
    .join(' | ');
}

async function findAiTarget(urlHint) {
  const targets = await aiTargets();
  const wanted = [];
  if (urlHint) {
    try { wanted.push(new URL(urlHint).hostname); } catch (e) { /* ignore */ }
  }

  const usable = targets.filter((t) => {
    if (!t.url || !/^https?:/.test(t.url)) return false;
    return t.type === 'iframe' || t.type === 'page';
  });
  if (!usable.length) {
    return { target: null, diagnostic: 'no-http-targets; ' + targetDiagnostic(targets) };
  }

  // 1) exact host match, iframe preferred
  let hit = usable.find((t) => wanted.some((h) => t.url.indexOf(h) !== -1) && t.type === 'iframe');
  // 2) any known AI host
  if (!hit) hit = usable.find((t) => AI_HOST_HINTS.some((h) => t.url.indexOf(h) !== -1));
  // 3) any https iframe (covers redirects / custom sites)
  if (!hit) hit = usable.find((t) => t.type === 'iframe');
  // 4) any https page
  if (!hit) hit = usable[0];

  return { target: hit || null, diagnostic: targetDiagnostic(targets) };
}

async function debuggerInsert(text, mode, urlHint) {
  const found = await findAiTarget(urlHint);
  const target = found.target;
  if (!target) return { ok: false, reason: 'no-target', diagnostic: found.diagnostic };

  const core = await getFillCore();
  if (!core) return { ok: false, reason: 'no-fill-core' };

  const expression =
    core + '\n;(function(){ return SR_FILL(' +
    JSON.stringify(String(text || '')) + ', ' +
    JSON.stringify(mode || 'append') + '); })()';

  const targetRef = { targetId: target.targetId };
  try {
    await new Promise((resolve, reject) => {
      chrome.debugger.attach(targetRef, '1.3', () => {
        if (chrome.runtime.lastError) reject(new Error(chrome.runtime.lastError.message));
        else resolve();
      });
    });
  } catch (e) {
    return { ok: false, reason: 'attach-failed: ' + e.message };
  }

  try {
    const res = await new Promise((resolve) => {
      chrome.debugger.sendCommand(targetRef, 'Runtime.evaluate', {
        expression: expression,
        returnByValue: true,
        awaitPromise: true
      }, (result) => resolve(result || {}));
    });
    const value = res && res.result && res.result.result ? res.result.result.value : null;
    if (value && value.ok) return { ok: true, target: target.url };
    return {
      ok: false,
      reason: (value && value.reason) || (res && res.exceptionDetails && res.exceptionDetails.text) || 'eval-failed'
    };
  } catch (e) {
    return { ok: false, reason: 'eval-error: ' + e.message };
  } finally {
    try {
      chrome.debugger.detach(targetRef, () => { void chrome.runtime.lastError; });
    } catch (e) { /* ignore */ }
  }
}

const MENU_TITLE = '发送到 Sidest AI@Right';
const MENU_CONTEXTS = ['editable', 'selection'];
const MENU_CREATE_PROPS = { id: MENU_ID, title: MENU_TITLE, contexts: MENU_CONTEXTS };
// update() must NOT include the id field - that is passed as the first argument.
const MENU_UPDATE_PROPS = { title: MENU_TITLE, contexts: MENU_CONTEXTS };

console.log('[Sidest AI@Right] background boot — build ' + BUILD_TIME + ' (update-first, lastError handled)');

let menuPromise = null;
function ensureMenu() {
  // MV3 workers restart and re-run top-level code, while Chrome keeps the
  // registered menu across restarts. So try to UPDATE the existing id first;
  // only CREATE when it genuinely does not exist. Both callbacks read lastError
  // so no "Unchecked runtime.lastError" can surface.
  if (menuPromise) return menuPromise;
  menuPromise = new Promise((resolve) => {
    chrome.contextMenus.update(MENU_ID, MENU_UPDATE_PROPS, () => {
      const missing = !!chrome.runtime.lastError; // read -> marks handled
      if (!missing) { resolve(); return; }
      // Not registered yet -> create it.
      chrome.contextMenus.create(MENU_CREATE_PROPS, () => {
        void chrome.runtime.lastError; // read -> marks handled
        resolve();
      });
    });
  });
  return menuPromise;
}

async function ensurePanelBehavior() {
  try {
    await chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
  } catch (e) {
    /* older Edge builds may not support setPanelBehavior; toolbar click still opens via manifest */
  }
}

// Session rules are cleared when the worker/browser restarts, so reapply the
// saved language preference on every wake-up.
async function restoreLanguage() {
  try {
    const data = await chrome.storage.local.get(['uiLanguage']);
    if (data.uiLanguage) await applyLanguage(data.uiLanguage);
  } catch (e) { /* ignore */ }
}

ensureMenu();
ensurePanelBehavior();
restoreLanguage();

chrome.runtime.onInstalled.addListener(() => {
  ensureMenu();
  ensurePanelBehavior();
  restoreLanguage();
});

chrome.runtime.onStartup.addListener(() => {
  ensureMenu();
  ensurePanelBehavior();
  restoreLanguage();
});

async function captureFromTab(tabId, info) {
  const message = {
    type: 'SR_CAPTURE_CONTEXT',
    selectionText: info.selectionText || ''
  };

  // Ask the exact frame that was right-clicked. info.frameUrl identifies it;
  // without this, a top-frame content script would see only an <iframe> tag.
  let frameId = 0;
  try {
    if (info.frameUrl && tabId !== undefined) {
      const frames = await chrome.webNavigation.getAllFrames({ tabId: tabId });
      const hit = (frames || []).find((frame) => frame.url === info.frameUrl);
      if (hit) frameId = hit.frameId;
    }
  } catch (e) { /* older browsers without webNavigation */ }

  try {
    return await chrome.tabs.sendMessage(tabId, message, { frameId: frameId });
  } catch (e) {
    try {
      return await chrome.tabs.sendMessage(tabId, message);
    } catch (e2) {
      return null;
    }
  }
}

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (info.menuItemId !== MENU_ID) return;

  let text = info.selectionText || '';
  let captureInfo = { source: 'selection', tag: '', frameUrl: info.frameUrl || '' };

  // Only fill the AI input - never send the message. Read the whole field
  // value (input/textarea/contenteditable), not just the selected text.
  if (tab && tab.id !== undefined) {
    const res = await captureFromTab(tab.id, info);
    if (res && typeof res.text === 'string') {
      text = res.text;
      captureInfo = {
        source: res.fresh ? 'field' : 'fallback',
        tag: res.tag || '',
        frameUrl: info.frameUrl || ''
      };
    }
  }

  text = String(text || '').trim();

  await chrome.storage.session.set({
    pendingText: text,
    pendingAt: Date.now(),
    captureInfo: captureInfo
  });

  // Panel may be closed. Use the callback form and read lastError explicitly
  // so Chrome does not log an unhandled error when there is no receiver.
  chrome.runtime.sendMessage(
    { type: 'SR_PENDING_TEXT', text, captureInfo: captureInfo },
    () => { void chrome.runtime.lastError; }
  );

  if (tab && tab.id !== undefined) {
    try {
      await chrome.sidePanel.open({ tabId: tab.id });
    } catch (e) {
      // open() needs a user gesture; context-menu click normally provides one.
    }
  }
});

// Guarantee exactly one response, with a hard timeout. If a debugger callback
// never fires (invalid/busy target), the port used to hang open until Chrome
// closed it -> "The message port closed before a response was received".
function replyOnce(sendResponse, work, ms, fallback) {
  let done = false;
  const finish = (value) => {
    if (done) return;
    done = true;
    try { sendResponse(value); } catch (e) { void chrome.runtime.lastError; }
  };
  const timer = setTimeout(() => finish(fallback), ms);
  Promise.resolve()
    .then(work)
    .then((value) => { clearTimeout(timer); finish(value); })
    .catch((e) => {
      clearTimeout(timer);
      finish({ ok: false, reason: String(e && e.message ? e.message : e) });
    });
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || typeof msg.type !== 'string') return;

  // Synchronous version handshake so the panel can detect a stale worker.
  if (msg.type === 'SR_VERSION') {
    sendResponse({ build: BUILD_TIME });
    return false;
  }

  if (msg.type === 'SR_SET_LANG') {
    replyOnce(
      sendResponse,
      () => applyLanguage(msg.lang),
      4000,
      { ok: false, error: 'timeout' }
    );
    return true;
  }

  if (msg.type === 'SR_INSERT') {
    replyOnce(
      sendResponse,
      () => debuggerInsert(msg.text, msg.mode, msg.url),
      12000,
      { ok: false, reason: 'timeout: 后台填入超时（调试目标无响应）' }
    );
    return true;
  }

  if (msg.type === 'SR_DIAG') {
    replyOnce(
      sendResponse,
      () => findAiTarget(msg.url).then((found) => ({
        target: found.target ? found.target.type + ':' + found.target.url : null,
        diagnostic: found.diagnostic || ''
      })),
      6000,
      { target: null, diagnostic: 'timeout: 枚举调试目标超时' }
    );
    return true;
  }

  if (msg.type === 'SR_TAKE_PENDING') {
    replyOnce(
      sendResponse,
      () => chrome.storage.session.get(['pendingText', 'pendingAt', 'captureInfo']).then((data) => {
        if (msg.clear) chrome.storage.session.remove(['pendingText', 'pendingAt', 'captureInfo']);
        return data || {};
      }),
      4000,
      {}
    );
    return true;
  }

  if (msg.type === 'SR_SET_RULES') {
    const update = msg.enabled
      ? { enableRulesetIds: [RULESET_ID] }
      : { disableRulesetIds: [RULESET_ID] };
    replyOnce(
      sendResponse,
      () => chrome.declarativeNetRequest.updateEnabledRulesets(update).then(() => ({ ok: true })),
      4000,
      { ok: false, error: 'timeout' }
    );
    return true;
  }

  if (msg.type === 'SR_GET_RULES') {
    replyOnce(
      sendResponse,
      () => chrome.declarativeNetRequest.getEnabledRulesets().then((ids) => ({ enabled: ids.includes(RULESET_ID) })),
      4000,
      { enabled: true }
    );
    return true;
  }

  if (msg.type === 'SR_OPEN_TAB') {
    replyOnce(
      sendResponse,
      () => chrome.tabs.create({ url: msg.url, active: false }).then((t) => ({ ok: true, id: t.id })),
      4000,
      { ok: false }
    );
    return true;
  }
});
