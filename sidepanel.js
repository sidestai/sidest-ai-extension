/* Sidest AI@Right - side panel UI */
// Build stamp: bumped on every source change. If this exact string shows in
// the footer, the side panel is running THIS file (not a cached old version).
const BUILD_TIME = '2026-12-15 11:34:58';

const PROVIDERS = [
  { id: 'chatgpt', name: 'ChatGPT', url: 'https://chatgpt.com/' },
  { id: 'deepseek', name: 'DeepSeek', url: 'https://chat.deepseek.com/' },
  { id: 'kimi', name: 'Kimi', url: 'https://kimi.moonshot.cn/' },
  { id: 'tongyi', name: '通义千问', url: 'https://tongyi.aliyun.com/qianwen/' },
  { id: 'doubao', name: '豆包', url: 'https://www.doubao.com/chat/' },
  { id: 'gemini', name: 'Gemini', url: 'https://gemini.google.com/app' },
  { id: 'claude', name: 'Claude', url: 'https://claude.ai/new' },
  { id: 'glm', name: '智谱 GLM', url: 'https://chatglm.cn/main/alltoolsdetail' },
  { id: 'yiyan', name: '文心一言', url: 'https://yiyan.baidu.com/' }
];

const els = {
  frame: document.getElementById('ai-frame'),
  empty: document.getElementById('empty'),
  status: document.getElementById('status'),
  providerSelect: document.getElementById('provider-select'),
  settings: document.getElementById('settings'),
  headers: document.getElementById('opt-headers'),
  append: document.getElementById('opt-append'),
  customUrl: document.getElementById('custom-url'),
  openTab: document.getElementById('btn-open-tab'),
  reload: document.getElementById('btn-reload'),
  gear: document.getElementById('btn-settings'),
  custom: document.getElementById('btn-custom'),
  test: document.getElementById('btn-test'),
  diag: document.getElementById('btn-diag'),
  reloadExt: document.getElementById('btn-reload-ext'),
  langSelect: document.getElementById('lang-select'),
  lastUsed: document.getElementById('last-used')
};

let secret = '';
let frameReady = false;
let pendingText = null;
let pendingSent = false;
let currentProviderId = '';
let currentUrl = '';
let appendMode = true;
let ackTimer = null;
let retryTimers = [];
let handshakeShown = false;
let statusKey = null;
let statusHideTimer = null;
let uiLanguage = 'auto';

// Gemini accepts a ?hl= parameter; map our language codes to Google's locales.
const GEMINI_HL = {
  'zh-CN': 'zh-CN', 'zh-TW': 'zh-TW', 'en': 'en',
  'ja': 'ja', 'ko': 'ko', 'fr': 'fr', 'de': 'de'
};

function withLangParam(url, lang) {
  if (!url || !lang || lang === 'auto' || !GEMINI_HL[lang]) return url;
  try {
    const u = new URL(url);
    if (u.hostname === 'gemini.google.com') {
      u.searchParams.set('hl', GEMINI_HL[lang]);
    }
    return u.toString();
  } catch (e) {
    return url;
  }
}

function clearRetryTimers() {
  retryTimers.forEach((t) => clearTimeout(t));
  retryTimers = [];
}

function call(msg) {
  return new Promise((resolve) => {
    try {
      chrome.runtime.sendMessage(msg, (res) => {
        // Reading lastError marks it as handled. When the background worker is
        // cold-starting or its port closes before sendResponse, Chrome otherwise
        // logs "Unchecked runtime.lastError: The message port closed...".
        void chrome.runtime.lastError;
        resolve(res || {});
      });
    } catch (e) {
      resolve({});
    }
  });
}

function setStatus(text, kind) {
  // Only a real change (text or tone) restarts the auto-hide countdown.
  const key = String(text) + '\u0000' + (kind || '');
  if (key === statusKey) return;
  statusKey = key;

  els.status.textContent = text;
  els.status.className = 'status' + (kind ? ' ' + kind : '');
  els.status.classList.remove('quiet');

  clearTimeout(statusHideTimer);
  statusHideTimer = setTimeout(() => {
    els.status.classList.add('quiet');
  }, 10000);
}

function newSecret() {
  return Math.random().toString(36).slice(2) + Date.now().toString(36);
}

function renderProviders() {
  PROVIDERS.forEach((p) => {
    const option = document.createElement('option');
    option.value = p.id;
    option.textContent = p.name;
    els.providerSelect.appendChild(option);
  });

  const custom = document.createElement('option');
  custom.value = 'custom';
  custom.textContent = '自定义…';
  els.providerSelect.appendChild(custom);

  els.providerSelect.addEventListener('change', () => {
    const id = els.providerSelect.value;
    if (id === 'custom') {
      els.settings.classList.remove('hidden');
      els.customUrl.focus();
      if (!els.customUrl.value.trim()) return;
    }
    loadProvider(id);
  });
}

function markActive(id) {
  els.providerSelect.value = id;
}

function loadProvider(id) {
  let url = '';
  let name = id;

  if (id === 'custom') {
    url = (els.customUrl.value || '').trim();
    name = '自定义站点';
  } else {
    const provider = PROVIDERS.find((p) => p.id === id);
    if (provider) {
      url = provider.url;
      name = provider.name;
    }
  }

  if (!url) {
    els.settings.classList.remove('hidden');
    setStatus('请先填写自定义站点地址', 'warn');
    return;
  }

  currentProviderId = id;
  currentUrl = withLangParam(url, uiLanguage);
  markActive(id);

  frameReady = false;
  handshakeShown = false;
  pendingSent = false;
  clearRetryTimers();
  clearTimeout(ackTimer);
  secret = newSecret();

  els.frame.name = 'srd-' + secret;
  els.frame.src = currentUrl;
  els.empty.classList.add('hidden');
  setStatus('正在打开 ' + name + ' …');

  // Remember the most recently selected AI so the next panel open restores it.
  chrome.storage.local.set({
    providerId: id,
    lastProviderId: id,
    lastProviderName: name
  });
  els.lastUsed.textContent = '上次选择：' + name;
}

function flushPending(force) {
  if (!pendingText || pendingSent) return;
  // Don't require frameReady: the debugger channel targets the iframe as a
  // browser target, independent of the content-script handshake.
  pendingSent = true;
  const text = pendingText;
  const mode = appendMode ? 'append' : 'replace';
  setStatus('正在填入 AI 输入框…（不会自动发送）');

  // Primary channel: background attaches chrome.debugger to the AI iframe and
  // runs the fill code directly. Works even though content scripts don't run
  // inside extension-page iframes.
  call({ type: 'SR_INSERT', text: text, mode: mode, url: currentUrl })
    .then((res) => {
      if (res && res.ok) {
        finishInsert(true, '已填入输入框（未发送），修饰后由你自行发送');
      } else {
        // Surface the exact failure reason on the status bar so the user does
        // not have to dig through console logs.
        let why = (res && res.reason) || '未知原因';
        if (why === 'no-target') {
          why = '未找到右侧 AI 页面目标，请确认已加载完成（稍后自动重试）';
        } else if (why.indexOf('attach') !== -1) {
          why = '调试附加失败（可能打开了开发者工具）：' + why;
        } else if (why.indexOf('no-editor') !== -1) {
          why = '未找到输入框，请确认已登录并进入聊天页';
        }
        setStatus('填入失败 — ' + why, 'warn');
        // Backup channel: ask any injected content script via postMessage.
        // Keep pendingSent false so the scheduled retries can re-attach via
        // debugger once the iframe target appears.
        tryPostMessage(text, mode);
        pendingSent = false;
      }
    })
    .catch(() => {
      tryPostMessage(text, mode);
      pendingSent = false;
    });

  clearTimeout(ackTimer);
  ackTimer = setTimeout(() => {
    if (pendingText && pendingSent) {
      setStatus('填入超时：请在 AI 输入框手动粘贴，或点 ⟳ 刷新后重试', 'warn');
      pendingText = null;
      pendingSent = false;
    }
  }, 15000);
}

function tryPostMessage(text, mode) {
  try {
    els.frame.contentWindow.postMessage(
      { type: 'SR_INSERT', id: 'pm-' + Date.now(), text: text, mode: mode },
      '*'
    );
  } catch (e) { /* ignored; timeout will report */ }
}

function finishInsert(ok, message) {
  clearTimeout(ackTimer);
  clearRetryTimers();
  setStatus(message, ok ? 'ok' : 'warn');
  if (ok) {
    pendingText = null;
    call({ type: 'SR_TAKE_PENDING', clear: true });
  }
  pendingSent = false;
}

function emptyHint(info) {
  const tag = info && info.tag ? '，右键目标：' + info.tag : '';
  return '没捕获到可填入的文字' + tag + '；请在输入框内右键，或先选中文字再右键';
}

function acceptText(text, info) {
  if (!text) {
    setStatus(emptyHint(info), 'warn');
    return;
  }
  pendingText = text;
  pendingSent = false;
  setStatus('收到文字，正在填入 AI 输入框（不会自动发送）…', 'warn');
  clearRetryTimers();
  armPendingRetries();
  flushPending();
}

function armPendingRetries() {
  clearRetryTimers();
  // If the first attempt failed (e.g. iframe target not ready yet), retry the
  // full debugger insertion after a short delay.
  [2500, 6000].forEach((delay) => {
    retryTimers.push(setTimeout(() => {
      if (pendingText && !pendingSent) {
        setStatus('正在重试填入 AI 输入框…（不会自动发送）', 'warn');
        flushPending(true);
      }
    }, delay));
  });
}

window.addEventListener('message', (event) => {
  const data = event.data;
  if (!data || !data.fromSidest) return;
  if (event.source !== els.frame.contentWindow) return;

  if (data.type === 'SR_READY') {
    frameReady = true;
    if (!handshakeShown) {
      handshakeShown = true;
      setStatus(
        data.hasEditor
          ? 'AI 页面已就绪，输入框已找到；可右键发送文字'
          : 'AI 页面已就绪，但未找到输入框（请确认已登录）',
        data.hasEditor ? 'ok' : 'warn'
      );
    }
    flushPending();
    return;
  }

  if (data.type === 'SR_ACK') {
    if (data.ok) {
      finishInsert(true, '已填入输入框（未发送），修饰后由你自行发送');
    } else {
      const hint = data.reason === 'no-editor'
        ? '未找到输入框，请确认已登录并进入聊天页'
        : '填入失败：' + (data.reason || '未知原因');
      finishInsert(false, hint);
      pendingText = null;
    }
  }
});

// iframe load fires even for cross-origin pages; use it as a backup handshake
// in case the content script's SR_READY message is missed.
els.frame.addEventListener('load', () => {
  frameReady = true;
  flushPending();
});

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg && msg.type === 'SR_PENDING_TEXT') {
    acceptText(msg.text, msg.captureInfo);
    // Always acknowledge so the sender's port closes cleanly.
    if (typeof sendResponse === 'function') sendResponse({ ok: true });
  }
});

els.openTab.addEventListener('click', () => {
  if (!currentUrl) return;
  call({ type: 'SR_OPEN_TAB', url: currentUrl });
  setStatus('已在新标签页打开，登录完成后点 ⟳ 刷新', 'ok');
});

els.reload.addEventListener('click', () => loadProvider(currentProviderId));

els.gear.addEventListener('click', () => {
  els.settings.classList.toggle('hidden');
});

els.append.addEventListener('change', () => {
  appendMode = els.append.checked;
  chrome.storage.local.set({ appendMode: appendMode });
});

els.headers.addEventListener('change', async () => {
  const res = await call({ type: 'SR_SET_RULES', enabled: els.headers.checked });
  if (!res.ok) {
    els.headers.checked = !els.headers.checked;
    setStatus('规则切换失败：' + (res.error || ''), 'warn');
    return;
  }
  chrome.storage.local.set({ headersEnabled: els.headers.checked });
  setStatus(els.headers.checked ? '嵌入规则已开启' : '嵌入规则已关闭，AI 页面可能被拦截', 'ok');
  if (currentUrl) loadProvider(currentProviderId);
});

els.test.addEventListener('click', () => {
  acceptText('【Sidest AI@Right 测试】文字已填入，未发送，请检查 AI 输入框');
});

els.diag.addEventListener('click', async () => {
  const res = await call({ type: 'SR_DIAG', url: currentUrl });
  setStatus(
    '目标：' + (res.target || '未找到') + '（诊断详情见右键菜单可复制文本）',
    res.target ? 'ok' : 'warn'
  );
  // Put full diagnostic on clipboard for easy reporting.
  const detail = 'Sidest AI@Right 诊断\n当前 URL: ' + currentUrl +
    '\n命中 target: ' + (res.target || '无') +
    '\n所有 target: ' + (res.diagnostic || '无');
  try {
    await navigator.clipboard.writeText(detail);
    setStatus('诊断已复制到剪贴板：命中 ' + (res.target || '无'), res.target ? 'ok' : 'warn');
  } catch (e) {
    console.log(detail);
  }
});

els.custom.addEventListener('click', () => {
  const url = els.customUrl.value.trim();
  if (!url) return;
  chrome.storage.local.set({ customUrl: url });
  loadProvider('custom');
});

// Language change: persist preference, push Accept-Language rule to the
// background, then reload the AI iframe so the site re-evaluates its language.
if (els.langSelect) {
  els.langSelect.addEventListener('change', async () => {
    uiLanguage = els.langSelect.value || 'auto';
    chrome.storage.local.set({ uiLanguage: uiLanguage });
    const res = await call({ type: 'SR_SET_LANG', lang: uiLanguage });
    if (res && res.ok === false) {
      setStatus('语言规则设置失败：' + (res.error || '未知原因'), 'warn');
      return;
    }
    const label = uiLanguage === 'auto' ? '自动（跟随浏览器）' : (els.langSelect.selectedOptions[0]?.textContent || uiLanguage);
    setStatus('界面语言已设为 ' + label + '，正在刷新 AI 页面…', 'ok');
    if (currentProviderId) loadProvider(currentProviderId);
  });
}

// Force a full extension reload from inside the extension. This tears down the
// stale service worker and loads the current background.js, which a normal
// "reload" in chrome://extensions sometimes fails to do while DevTools is open.
if (els.reloadExt) {
  els.reloadExt.addEventListener('click', () => {
    setStatus('正在重载扩展，请稍候…');
    chrome.runtime.reload();
  });
}

(async function init() {
  // Surface the build time so it is obvious which version is loaded. Also ask
  // the background worker for its build so a stale worker is immediately visible.
  const bt = document.getElementById('build-time');
  const showBuild = (bgBuild) => {
    if (!bt) return;
    if (!bgBuild) {
      bt.textContent = 'build ' + BUILD_TIME + ' · 后台无响应';
      bt.style.color = '#c0392b';
    } else if (bgBuild !== BUILD_TIME) {
      bt.textContent = 'build ' + BUILD_TIME + ' · 后台旧版 ' + bgBuild + '（需重载后台）';
      bt.style.color = '#c0392b';
    } else {
      bt.textContent = 'build ' + BUILD_TIME + ' · 后台已同步';
      bt.style.color = '';
    }
  };
  const bg = await call({ type: 'SR_VERSION' });
  showBuild(bg && bg.build);

  renderProviders();

  const prefs = await chrome.storage.local.get([
    'providerId', 'lastProviderId', 'lastProviderName', 'customUrl', 'appendMode', 'uiLanguage'
  ]);
  if (prefs.customUrl) els.customUrl.value = prefs.customUrl;
  appendMode = prefs.appendMode !== false;
  els.append.checked = appendMode;

  // Restore the saved UI language and reassert its request-header rule, since
  // session rules may have been cleared on a worker/browser restart.
  uiLanguage = prefs.uiLanguage || 'auto';
  if (els.langSelect) els.langSelect.value = uiLanguage;
  call({ type: 'SR_SET_LANG', lang: uiLanguage });

  const rules = await call({ type: 'SR_GET_RULES' });
  els.headers.checked = !!rules.enabled;

  const pending = await call({ type: 'SR_TAKE_PENDING' });
  if (pending && pending.text) {
    pendingText = pending.text;
    setStatus('收到文字，等待 AI 页面就绪…（不会自动发送）', 'warn');
    armPendingRetries();
  } else if (pending && pending.captureInfo) {
    setStatus(emptyHint(pending.captureInfo), 'warn');
  }

  const savedId = prefs.lastProviderId || prefs.providerId || 'chatgpt';
  const restoredId = savedId === 'custom' && !els.customUrl.value ? 'chatgpt' : savedId;
  if (prefs.lastProviderName && restoredId === savedId) {
    els.lastUsed.textContent = '上次选择：' + prefs.lastProviderName;
  }
  loadProvider(restoredId);
})();
