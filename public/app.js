const state = {
  view: 'chat',
  chats: [],
  activeChatId: null,
  activeChat: null,
  messages: [],
  proposals: [],
  contextUsage: { estimatedTokens: 0, ctxSize: 8192, percent: 0 },
  runtime: null,
  gpu: null,
  settings: null,
  modelsData: null,
  memories: [],
  attachments: [],
  enableThinking: true,
  enableWeb: false,
  conciseMode: false,
  autoApply: false,
  agentMode: 'act',
  sessionsOpen: window.innerWidth >= 1360,
  inspectorOpen: window.innerWidth >= 1024,
  inspectorWide: false,
  inspectorTab: 'files',
  changesFilter: 'all',
  terminalFilter: 'all',
  collapsedDirs: new Set(),
  expandAllDiffs: false,
  editorFocused: false,
  workspaceTreeItems: [],
  liveCommandsMap: new Map(),
  paletteItems: [],
  paletteIndex: 0,
  streaming: false,
  streamAbort: null,
  canvasFilePath: '',
  canvasDirty: false,
  lastModalTrigger: null,
  pollTimer: null
};

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => Array.from(document.querySelectorAll(sel));

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n >= 1024 ** 3) return `${(n / 1024 ** 3).toFixed(2)} GB`;
  if (n >= 1024 ** 2) return `${(n / 1024 ** 2).toFixed(1)} MB`;
  if (n >= 1024) return `${Math.round(n / 1024)} KB`;
  return `${n} B`;
}

function formatRelativeTime(ts) {
  if (!ts) return '';
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return 'baru saja';
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins} mnt lalu`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs} jam lalu`;
  const days = Math.floor(hrs / 24);
  return `${days} hari lalu`;
}

function showToast(message, tone = 'info') {
  const region = $('#toastRegion');
  const el = document.createElement('div');
  el.className = `toast ${tone === 'ok' ? 'ok' : tone === 'err' ? 'err' : ''}`;
  el.textContent = message;
  region.appendChild(el);
  setTimeout(() => {
    el.classList.add('toast-leaving');
    setTimeout(() => el.remove(), 190);
  }, 4000);
}

function flashCopiedButton(btn, label = 'Tersalin') {
  if (!btn) return;
  if (!btn.dataset.origLabel) btn.dataset.origLabel = btn.textContent;
  clearTimeout(Number(btn.dataset.copyTimer || 0));
  btn.textContent = label;
  btn.classList.add('is-copied');
  const id = setTimeout(() => {
    btn.textContent = btn.dataset.origLabel || 'Salin';
    btn.classList.remove('is-copied');
    delete btn.dataset.copyTimer;
  }, 1400);
  btn.dataset.copyTimer = String(id);
}

const prefersReducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const SEGMENTED_CONTAINERS = [
  '.mode-switch',
  '.inspector-tabs',
  '#changesFilterGroup',
  '#terminalFilterGroup',
  '.theme-switch'
];

function syncSlidingPill(container) {
  if (!container) return;
  const pill = container.querySelector(':scope > .seg-indicator');
  const active = container.querySelector(':scope > .active');
  if (!pill || !active) return;
  if (active.offsetWidth === 0 || active.offsetHeight === 0) return;
  const isFirst = !container.classList.contains('seg-ready');
  if (isFirst) pill.style.transition = 'none';
  pill.style.setProperty('--pill-x', `${active.offsetLeft}px`);
  pill.style.setProperty('--pill-y', `${active.offsetTop}px`);
  pill.style.setProperty('--pill-w', `${active.offsetWidth}px`);
  pill.style.setProperty('--pill-h', `${active.offsetHeight}px`);
  pill.style.opacity = '1';
  container.classList.add('seg-ready');
  if (isFirst) {
    void pill.offsetWidth;
    pill.style.transition = '';
  }
}

function syncAllSlidingPills() {
  requestAnimationFrame(() => {
    for (const sel of SEGMENTED_CONTAINERS) {
      syncSlidingPill($(sel));
    }
  });
}

function initInteractiveEffects() {
  for (const sel of SEGMENTED_CONTAINERS) {
    const el = $(sel);
    if (!el || el.querySelector(':scope > .seg-indicator')) continue;
    const pill = document.createElement('span');
    pill.className = 'seg-indicator';
    pill.setAttribute('aria-hidden', 'true');
    el.prepend(pill);
    if (typeof ResizeObserver === 'function') {
      new ResizeObserver(() => syncSlidingPill(el)).observe(el);
    }
  }
  syncAllSlidingPills();

  // Delegated pointer-tracking spotlight (rAF-throttled, zero idle work)
  let spotRaf = 0;
  let lastSpotEv = null;
  document.addEventListener(
    'pointermove',
    (e) => {
      if (prefersReducedMotion()) return;
      lastSpotEv = e;
      if (spotRaf) return;
      spotRaf = requestAnimationFrame(() => {
        spotRaf = 0;
        const ev = lastSpotEv;
        if (!ev) return;
        const target = ev.target?.closest?.(
          '.mission-card, .panel-card, .status-cell, .composer-box, .proposal-card, .command-card, .history-item'
        );
        if (!target) return;
        const rect = target.getBoundingClientRect();
        target.style.setProperty('--mx', `${Math.round(ev.clientX - rect.left)}px`);
        target.style.setProperty('--my', `${Math.round(ev.clientY - rect.top)}px`);
      });
    },
    { passive: true }
  );

  // Tactile localized ripple on primary/tool buttons & mission cards
  document.addEventListener(
    'pointerdown',
    (e) => {
      if (prefersReducedMotion() || e.button !== 0) return;
      const btn = e.target?.closest?.(
        '.btn:not(:disabled), .tool-btn:not(:disabled), .mission-card, .tree-dir-btn, .tree-row, .ws-path-trigger, .history-btn'
      );
      if (!btn) return;
      const rect = btn.getBoundingClientRect();
      const size = Math.max(rect.width, rect.height) * 1.9;
      const ripple = document.createElement('span');
      ripple.className = 'nori-ripple';
      ripple.style.width = `${size}px`;
      ripple.style.height = `${size}px`;
      ripple.style.left = `${e.clientX - rect.left}px`;
      ripple.style.top = `${e.clientY - rect.top}px`;
      btn.appendChild(ripple);
      const cleanup = () => ripple.remove();
      ripple.addEventListener('animationend', cleanup, { once: true });
      setTimeout(cleanup, 520);
    },
    { passive: true }
  );
}

function flashProposalCards(ids) {
  if (!Array.isArray(ids) || ids.length === 0) return;
  requestAnimationFrame(() => {
    const sumBar = $('#changesSummaryBar');
    if (sumBar && !sumBar.hidden) {
      sumBar.classList.remove('summary-flash');
      void sumBar.offsetWidth;
      sumBar.classList.add('summary-flash');
      setTimeout(() => sumBar.classList.remove('summary-flash'), 680);
    }
    for (const id of ids) {
      document.querySelectorAll(`[data-proposal-id="${CSS.escape(String(id))}"]`).forEach((card) => {
        card.classList.remove('proposal-flash');
        void card.offsetWidth;
        card.classList.add('proposal-flash');
        setTimeout(() => card.classList.remove('proposal-flash'), 700);
      });
    }
  });
}

async function apiJson(url, options = {}) {
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
    ...options
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `Permintaan gagal (HTTP ${res.status})`);
  }
  return data;
}

/**
 * Safe offline Markdown renderer (XSS-safe: escapes HTML before formatting).
 */
function renderMarkdown(rawText) {
  const text = String(rawText || '');
  if (!text.trim()) return '';

  const codeBlocks = [];
  const withPlaceholders = text.replace(/```([a-zA-Z0-9_+-]*)\n([\s\S]*?)```/g, (_, lang, code) => {
    const idx = codeBlocks.length;
    codeBlocks.push({ lang: lang || 'teks', code: code.replace(/\n$/, '') });
    return `\u0000CODEBLOCK_${idx}\u0000`;
  });

  const escaped = escapeHtml(withPlaceholders);
  const lines = escaped.split('\n');
  const htmlParts = [];
  let inUl = false;
  let inOl = false;

  const closeLists = () => {
    if (inUl) {
      htmlParts.push('</ul>');
      inUl = false;
    }
    if (inOl) {
      htmlParts.push('</ol>');
      inOl = false;
    }
  };

  const inlineFmt = (line) =>
    line
      .replace(/`([^`]+)`/g, '<code>$1</code>')
      .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
      .replace(/\*([^*]+)\*/g, '<em>$1</em>')
      .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>');

  for (const line of lines) {
    const cbMatch = line.trim().match(/^\u0000CODEBLOCK_(\d+)\u0000$/);
    if (cbMatch) {
      closeLists();
      const cb = codeBlocks[Number(cbMatch[1])];
      htmlParts.push(
        `<div class="code-block"><div class="code-block-head"><span class="mono">${escapeHtml(cb.lang)}</span><button type="button" class="msg-action-btn copy-code-btn" data-code="${escapeHtml(cb.code)}">Salin kode</button></div><pre><code>${escapeHtml(cb.code)}</code></pre></div>`
      );
      continue;
    }

    if (!line.trim()) {
      closeLists();
      continue;
    }

    const hMatch = line.match(/^(#{1,3})\s+(.+)$/);
    if (hMatch) {
      closeLists();
      const lvl = Math.min(4, hMatch[1].length + 1);
      htmlParts.push(`<h${lvl}>${inlineFmt(hMatch[2])}</h${lvl}>`);
      continue;
    }

    if (line.startsWith('&gt; ')) {
      closeLists();
      htmlParts.push(`<blockquote>${inlineFmt(line.slice(5))}</blockquote>`);
      continue;
    }

    const ulMatch = line.match(/^\s*[-*]\s+(.+)$/);
    if (ulMatch) {
      if (inOl) {
        htmlParts.push('</ol>');
        inOl = false;
      }
      if (!inUl) {
        htmlParts.push('<ul>');
        inUl = true;
      }
      htmlParts.push(`<li>${inlineFmt(ulMatch[1])}</li>`);
      continue;
    }

    const olMatch = line.match(/^\s*\d+\.\s+(.+)$/);
    if (olMatch) {
      if (inUl) {
        htmlParts.push('</ul>');
        inUl = false;
      }
      if (!inOl) {
        htmlParts.push('<ol>');
        inOl = true;
      }
      htmlParts.push(`<li>${inlineFmt(olMatch[1])}</li>`);
      continue;
    }

    closeLists();
    htmlParts.push(`<p>${inlineFmt(line)}</p>`);
  }
  closeLists();

  return htmlParts.join('');
}

// --- Theme Management ---
let themeTransitionTimer = 0;
function applyTheme(theme, persist = false) {
  const mode = theme === 'dark' ? 'dark' : 'light';
  if (persist && !prefersReducedMotion()) {
    document.documentElement.classList.add('theme-transitioning');
    clearTimeout(themeTransitionTimer);
    themeTransitionTimer = setTimeout(() => {
      document.documentElement.classList.remove('theme-transitioning');
    }, 300);
  }
  document.documentElement.setAttribute('data-theme', mode);
  localStorage.setItem('nori_theme', mode);
  $('#themeLightBtn').classList.toggle('active', mode === 'light');
  $('#themeLightBtn').setAttribute('aria-pressed', String(mode === 'light'));
  $('#themeDarkBtn').classList.toggle('active', mode === 'dark');
  $('#themeDarkBtn').setAttribute('aria-pressed', String(mode === 'dark'));
  syncAllSlidingPills();
  try {
    window.chrome?.webview?.postMessage({ type: 'theme', theme: mode });
  } catch {
    // Running outside WebView2 desktop host
  }
  if (persist) {
    apiJson('/api/settings', { method: 'PUT', body: JSON.stringify({ theme: mode }) }).catch(() => {});
  }
}

// --- Navigation & Layout ---
function isOverlayInspectorViewport() {
  return window.innerWidth < 1024;
}

function isOverlaySessionsViewport() {
  return window.innerWidth < 1360;
}

function syncSessionsUi() {
  const shell = $('#appShell');
  const toggleBtn = $('#toggleSessionsBtn');
  const mobileBtn = $('#mobileMenuBtn');
  const backdrop = $('#sidebarBackdrop');
  if (!shell) return;

  shell.classList.toggle('sessions-closed', !state.sessionsOpen);
  if (toggleBtn) {
    toggleBtn.classList.toggle('active', state.sessionsOpen);
    toggleBtn.setAttribute('aria-expanded', String(state.sessionsOpen));
  }
  if (mobileBtn) {
    mobileBtn.setAttribute('aria-expanded', String(state.sessionsOpen));
  }
  if (backdrop) {
    backdrop.hidden = !(state.sessionsOpen && isOverlaySessionsViewport());
  }
  if (state.sessionsOpen) syncAllSlidingPills();
}

function setSessionsOpen(open, { persist = true } = {}) {
  state.sessionsOpen = Boolean(open);
  if (persist && !isOverlaySessionsViewport()) {
    localStorage.setItem('nori_sessions_open', state.sessionsOpen ? '1' : '0');
  }
  syncSessionsUi();
}

function syncRailHighlights() {
  const inChat = state.view === 'chat';
  const railMap = {
    files: '#railFilesBtn',
    changes: '#railChangesBtn',
    terminal: '#railTerminalBtn'
  };
  for (const [tab, sel] of Object.entries(railMap)) {
    const el = $(sel);
    if (el) el.classList.toggle('active', inChat && state.inspectorOpen && state.inspectorTab === tab);
  }
}

function syncInspectorUi() {
  const split = $('#workbenchSplit');
  const toggleBtn = $('#toggleInspectorBtn');
  const backdrop = $('#inspectorBackdrop');
  const expandBtn = $('#expandInspectorBtn');
  if (!split) return;

  const inWorkbench = state.view === 'chat';
  if (toggleBtn) {
    toggleBtn.hidden = !inWorkbench;
    toggleBtn.classList.toggle('active', state.inspectorOpen);
    toggleBtn.setAttribute('aria-expanded', String(state.inspectorOpen));
  }
  split.classList.toggle('inspector-closed', !state.inspectorOpen);
  split.classList.toggle('inspector-wide', state.inspectorOpen && state.inspectorWide && !isOverlayInspectorViewport());
  if (expandBtn) {
    expandBtn.setAttribute('aria-pressed', String(state.inspectorWide));
  }
  if (backdrop) {
    backdrop.hidden = !(inWorkbench && state.inspectorOpen && isOverlayInspectorViewport());
  }
  syncRailHighlights();
  if (state.inspectorOpen) syncAllSlidingPills();
}

function setInspectorOpen(open, { persist = true } = {}) {
  state.inspectorOpen = Boolean(open);
  if (persist && !isOverlayInspectorViewport()) {
    localStorage.setItem('nori_inspector_open', state.inspectorOpen ? '1' : '0');
  }
  syncInspectorUi();
  if (state.inspectorOpen) {
    if (state.inspectorTab === 'files') loadWorkspaceTree();
    else if (state.inspectorTab === 'changes') renderCanvasProposals();
    else if (state.inspectorTab === 'terminal') renderInspectorTerminal();
  }
}

function setInspectorTab(tabName) {
  const valid = ['files', 'changes', 'terminal'];
  const next = valid.includes(tabName) ? tabName : 'files';
  state.inspectorTab = next;

  $$('.inspector-tab[data-inspector-tab]').forEach((btn) => {
    const active = btn.dataset.inspectorTab === next;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-selected', String(active));
  });

  const panelMap = {
    files: '#inspectorTabFiles',
    changes: '#inspectorTabChanges',
    terminal: '#inspectorTabTerminal'
  };
  for (const [key, sel] of Object.entries(panelMap)) {
    const el = $(sel);
    if (!el) continue;
    const active = key === next;
    el.classList.toggle('active', active);
    el.hidden = !active;
  }

  syncRailHighlights();
  syncAllSlidingPills();
  if (next === 'files') loadWorkspaceTree();
  else if (next === 'changes') renderCanvasProposals();
  else if (next === 'terminal') renderInspectorTerminal();
}

function setActiveView(viewName) {
  state.view = viewName;
  $$('.nav-item[data-view], .rail-btn[data-view]').forEach((btn) => {
    const active = btn.dataset.view === viewName;
    btn.classList.toggle('active', active);
    if (active) btn.setAttribute('aria-current', 'page');
    else btn.removeAttribute('aria-current');
  });
  $$('.view-pane').forEach((pane) => {
    const active = pane.id === `view-${viewName}`;
    pane.classList.toggle('active', active);
    pane.hidden = !active;
  });

  if (isOverlaySessionsViewport()) setSessionsOpen(false, { persist: false });
  syncInspectorUi();

  if (viewName === 'runtime') {
    refreshRuntimeAndModels();
  } else if (viewName === 'settings') {
    populateSettingsForm();
  } else if (viewName === 'chat' && state.inspectorOpen) {
    if (state.inspectorTab === 'files') loadWorkspaceTree();
    else if (state.inspectorTab === 'changes') renderCanvasProposals();
    else if (state.inspectorTab === 'terminal') renderInspectorTerminal();
  }
}

function openMobileSidebar() {
  setSessionsOpen(true, { persist: false });
}

function closeMobileSidebar() {
  if (isOverlaySessionsViewport() && state.sessionsOpen) {
    setSessionsOpen(false, { persist: false });
  }
}

// --- Hardware & Runtime Status Rendering ---
function renderGpuAndRuntime() {
  const gpu = state.gpu;
  const rt = state.runtime;

  if (gpu) {
    if (gpu.gpuAvailable && gpu.vramTotalMiB > 0) {
      const pct = Math.min(100, Math.round((gpu.vramUsedMiB / gpu.vramTotalMiB) * 100));
      $('#vramLabel').textContent = 'VRAM';
      $('#vramValue').textContent = `${gpu.vramUsedMiB} / ${gpu.vramTotalMiB} MiB`;
      $('#vramMeter').setAttribute('aria-valuenow', String(pct));
      const fill = $('#vramFill');
      fill.style.width = `${pct}%`;
      fill.className = `meter-fill ${pct >= 90 ? 'danger' : pct >= 80 ? 'warn' : ''}`;
      $('#rtGpuText').textContent = `${gpu.gpuName} (${gpu.vramUsedMiB}/${gpu.vramTotalMiB} MiB)`;
    } else {
      const pct = gpu.ramTotalMiB > 0 ? Math.min(100, Math.round((gpu.ramUsedMiB / gpu.ramTotalMiB) * 100)) : 0;
      $('#vramLabel').textContent = 'RAM';
      $('#vramValue').textContent = `${(gpu.ramUsedMiB / 1024).toFixed(1)} / ${(gpu.ramTotalMiB / 1024).toFixed(1)} GB`;
      $('#vramMeter').setAttribute('aria-valuenow', String(pct));
      $('#vramFill').style.width = `${pct}%`;
      $('#rtGpuText').textContent = 'Tidak ada GPU NVIDIA';
    }
    $('#rtRamText').textContent = `${(gpu.ramUsedMiB / 1024).toFixed(1)} / ${(gpu.ramTotalMiB / 1024).toFixed(1)} GB`;
  }

  if (rt) {
    const dotState = rt.state || 'stopped';
    $('#runtimeNavDot').dataset.state = dotState;
    $('#composerModelDot').dataset.state = dotState;

    const statusLabels = {
      running: 'Aktif (llama-server)',
      starting: 'Memuat model...',
      stopped: 'Berhenti',
      error: 'Gagal berjalan',
      external: 'API Eksternal siap'
    };
    $('#rtStatusText').textContent = statusLabels[dotState] || dotState;
    $('#rtModelText').textContent = rt.modelName || 'Belum dipilih';

    const shortModel = rt.modelName
      ? rt.modelName.replace(/\.gguf$/i, '').slice(0, 26)
      : 'Pilih model';
    $('#composerModelLabel').textContent = shortModel;

    $('#startServerBtn').disabled = rt.provider === 'external' || dotState === 'starting';
    $('#startServerBtn').textContent = dotState === 'running' ? 'Muat Ulang Server' : dotState === 'starting' ? 'Memuat...' : 'Nyalakan llama-server';
    $('#stopServerBtn').disabled = rt.provider === 'external' || (dotState !== 'running' && dotState !== 'starting');

    if (rt.logs && rt.logs.length > 0) {
      const box = $('#runtimeLogsBox');
      box.textContent = rt.logs.join('\n');
      box.scrollTop = box.scrollHeight;
    }
  }
}

function updateContextPill() {
  const pct = state.contextUsage?.percent ?? 0;
  $('#contextPctLabel').textContent = `${pct}%`;
  const fill = $('#contextBarFill');
  fill.style.width = `${Math.min(100, pct)}%`;
  fill.classList.toggle('warn', pct >= 65 && pct < 80);
  fill.classList.toggle('danger', pct >= 80);
  const pill = $('#contextPill');
  if (pill) {
    pill.title = `Estimasi konteks ${pct}% (Auto-Compact otomatis aktif saat >= 80%)`;
  }
}

function updateWorkspaceLabels() {
  const ws = state.activeChat?.workspacePath || '';
  const shortName = ws ? ws.split(/[/\\]/).filter(Boolean).pop() || ws : 'Folder';
  $('#workspaceTopLabel').textContent = ws || 'Pilih folder kerja';
  $('#composerFolderLabel').textContent = shortName;
  const pathEl = $('#filesWorkspacePath');
  if (pathEl) {
    pathEl.textContent = ws || 'Pilih folder proyek...';
    pathEl.title = ws || 'Klik untuk memilih folder kerja proyek';
  }
}

function updateProposalBadge() {
  const pending = state.proposals.filter((p) => p.status === 'pending').length;
  const total = state.proposals.length;
  for (const sel of ['#pendingProposalBadge', '#inspectorToggleCount']) {
    const badge = $(sel);
    if (!badge) continue;
    badge.textContent = String(pending);
    badge.hidden = pending === 0;
  }
  const tabCount = $('#inspectorChangesCount');
  if (tabCount) {
    tabCount.textContent = String(pending > 0 ? pending : total);
    tabCount.hidden = total === 0;
    tabCount.classList.toggle('neutral', pending === 0);
  }
  updateBulkProposalBar();
  renderCanvasProposals();
  if (state.workspaceTreeItems.length > 0) {
    renderWorkspaceTreeList();
  }
}

function renderBulkProposalBarHtml(inCanvas = false) {
  const pending = state.proposals.filter((p) => p.status === 'pending');
  if (pending.length < 2) return '';
  const nonDeletes = pending.filter((p) => p.kind !== 'delete');
  const deleteCount = pending.length - nonDeletes.length;
  const note = deleteCount > 0 ? ` (${deleteCount} hapus perlu konfirmasi terpisah)` : '';
  const approveBtn = nonDeletes.length
    ? `<button type="button" class="btn btn-primary btn-sm" data-bulk-proposal="approve">Setujui Semua (${nonDeletes.length})</button>`
    : '';
  return `
    <span class="bulk-proposal-info">${pending.length} usulan perubahan menunggu${note}</span>
    <div class="bulk-proposal-actions">
      <button type="button" class="btn btn-outline btn-sm" data-bulk-proposal="reject">Tolak Semua</button>
      ${approveBtn}
    </div>
  `;
}

function updateBulkProposalBar() {
  const bar = $('#chatBulkProposalBar');
  if (!bar) return;
  const html = renderBulkProposalBarHtml(false);
  bar.innerHTML = html;
  bar.hidden = !html;
}

function syncStatusModePill() {
  const isPlan = state.agentMode === 'plan';
  const isAuto = !isPlan && state.autoApply;
  const pill = $('#statusModePill');
  if (pill) {
    pill.textContent = isPlan ? 'MODE: PLAN' : isAuto ? 'AUTO-TULIS' : 'MODE: ACT';
    pill.dataset.mode = isPlan ? 'plan' : isAuto ? 'auto' : 'act';
  }
  const box = $('#composerBox');
  if (box) {
    box.dataset.mode = state.agentMode;
    box.dataset.auto = String(isAuto);
  }
  const sendLbl = $('#sendBtnLabel');
  if (sendLbl) {
    sendLbl.textContent = isPlan ? 'Susun Rencana' : 'Jalankan';
  }
}

function setAgentMode(mode) {
  const next = mode === 'plan' ? 'plan' : 'act';
  state.agentMode = next;
  const isPlan = next === 'plan';
  $('#modePlanBtn').classList.toggle('active', isPlan);
  $('#modePlanBtn').setAttribute('aria-pressed', String(isPlan));
  $('#modeActBtn').classList.toggle('active', !isPlan);
  $('#modeActBtn').setAttribute('aria-pressed', String(!isPlan));
  syncAllSlidingPills();

  const autoBtn = $('#toggleAutoApplyBtn');
  autoBtn.disabled = isPlan;
  autoBtn.title = isPlan
    ? 'Nonaktif saat mode Plan (hanya baca)'
    : 'Terapkan edit, tulis, dan pindah file langsung ke folder kerja tanpa konfirmasi (hapus file dan perintah terminal tetap butuh persetujuan)';

  const input = $('#chatInput');
  input.placeholder = isPlan
    ? 'Mode Plan (hanya baca): minta Nori AI analisis folder atau sistem dan susun rencana kerja...'
    : 'Tulis tugas agent, rujuk file dengan @, atau minta analisis sistem...';

  syncStatusModePill();
}

// --- Chat History ---
function getChatTimeGroup(ts) {
  const d = new Date(Number(ts) || Date.now());
  const now = new Date();
  const startToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const startYesterday = startToday - 86400000;
  const startWeek = startToday - 6 * 86400000;
  const t = d.getTime();
  if (t >= startToday) return 'Hari Ini';
  if (t >= startYesterday) return 'Kemarin';
  if (t >= startWeek) return '7 Hari Terakhir';
  return 'Lebih Lama';
}

function getWorkspaceBasename(wsPath) {
  const clean = String(wsPath || '').replace(/[\\/]+$/, '');
  if (!clean) return '';
  const parts = clean.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] || clean;
}

function syncActiveHistoryStreaming() {
  const list = $('#historyList');
  if (!list) return;
  for (const row of list.querySelectorAll('.history-item')) {
    const isTarget = Boolean(state.streaming && row.dataset.chatRow === state.activeChatId);
    row.classList.toggle('is-streaming', isTarget);
    const bars = row.querySelector('.history-live-bars');
    if (bars) bars.hidden = !isTarget;
  }
}

function startInlineChatRename(chatId, rowEl) {
  const chat = state.chats.find((c) => c.id === chatId);
  if (!chat || !rowEl || rowEl.querySelector('.history-rename-input')) return;
  const titleEl = rowEl.querySelector('.history-title');
  if (!titleEl) return;

  const original = chat.title || 'Chat baru';
  const input = document.createElement('input');
  input.type = 'text';
  input.className = 'history-rename-input';
  input.value = original;
  input.maxLength = 120;
  input.setAttribute('aria-label', 'Judul sesi baru');
  titleEl.replaceWith(input);
  rowEl.classList.add('is-renaming');
  input.focus();
  input.select();

  let done = false;
  const finish = async (save) => {
    if (done) return;
    done = true;
    const nextTitle = input.value.trim();
    if (save && nextTitle && nextTitle !== original) {
      try {
        const updated = await apiJson(`/api/chats/${chatId}`, {
          method: 'PATCH',
          body: JSON.stringify({ title: nextTitle })
        });
        chat.title = updated.title;
        if (state.activeChatId === chatId) {
          state.activeChat = updated;
          $('#topbarTitle').textContent = updated.title;
        }
        showToast('Judul sesi diperbarui.', 'ok');
      } catch (err) {
        showToast(err.message, 'err');
      }
    }
    renderHistory({ animate: false });
  };

  input.addEventListener('click', (ev) => ev.stopPropagation());
  input.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter') {
      ev.preventDefault();
      finish(true);
    } else if (ev.key === 'Escape') {
      ev.preventDefault();
      finish(false);
    }
  });
  input.addEventListener('blur', () => finish(true));
}

function renderHistory({ animate = true } = {}) {
  $('#historyCount').textContent = String(state.chats.length);
  const list = $('#historyList');
  const query = $('#historySearchInput').value.trim();
  const clearBtn = $('#historySearchClearBtn');
  const metaEl = $('#historySearchMeta');
  if (clearBtn) clearBtn.hidden = query.length === 0;
  if (metaEl) {
    metaEl.hidden = query.length === 0;
    if (query.length > 0) metaEl.textContent = `${state.chats.length}`;
  }

  if (state.chats.length === 0) {
    list.innerHTML = `
      <div class="history-empty">
        <p class="history-empty-title">${query ? 'Tidak ada sesi yang cocok' : 'Belum ada riwayat sesi'}</p>
        <p class="history-empty-desc">${
          query
            ? 'Coba kata kunci lain atau bersihkan filter pencarian.'
            : 'Mulai sesi baru untuk mencatat percakapan dan perubahan proyek.'
        }</p>
        <button type="button" class="btn btn-outline btn-xs" ${query ? 'data-clear-history-search="1"' : 'data-create-chat-empty="1"'}>
          ${query ? 'Reset pencarian' : 'Buat sesi baru'}
        </button>
      </div>
    `;
    return;
  }

  const groupOrder = ['Hari Ini', 'Kemarin', '7 Hari Terakhir', 'Lebih Lama'];
  const groups = new Map(groupOrder.map((g) => [g, []]));
  for (const chat of state.chats) {
    const label = getChatTimeGroup(chat.updatedAt);
    groups.get(label).push(chat);
  }

  let rowIndex = 0;
  const parts = [];
  for (const label of groupOrder) {
    const items = groups.get(label);
    if (!items || items.length === 0) continue;
    parts.push(`
      <div class="history-group-head" role="presentation">
        <span class="history-group-label">${escapeHtml(label)}</span>
        <span class="history-group-count mono">${items.length}</span>
      </div>
    `);
    for (const chat of items) {
      const active = chat.id === state.activeChatId;
      const isStreamingHere = Boolean(active && state.streaming);
      const wsName = getWorkspaceBasename(chat.workspacePath);
      const msgCount = Number(chat.messageCount) || 0;
      const timeLabel = formatRelativeTime(chat.updatedAt);
      const metaSummary = msgCount > 0 ? `${timeLabel} · ${msgCount} pesan` : timeLabel;
      const animClass = animate ? 'history-enter' : '';
      const staggerIdx = Math.min(rowIndex++, 9);

      parts.push(`
        <div class="history-item ${active ? 'active' : ''} ${isStreamingHere ? 'is-streaming' : ''} ${animClass}" role="listitem" data-chat-row="${escapeHtml(chat.id)}" style="--row-i:${staggerIdx}">
          <button type="button" class="history-btn" data-chat-id="${escapeHtml(chat.id)}" ${active ? 'aria-current="true"' : ''}>
            <span class="history-row-top">
              <span class="history-title" title="${escapeHtml(chat.title)}">${escapeHtml(chat.title)}</span>
              <span class="live-bars history-live-bars" aria-label="Sedang berjalan" ${isStreamingHere ? '' : 'hidden'}><i></i><i></i><i></i></span>
            </span>
            <span class="history-meta-row">
              ${wsName ? `<span class="history-ws-tag mono" title="${escapeHtml(chat.workspacePath)}">${escapeHtml(wsName)}</span>` : ''}
              <span class="history-meta mono">${escapeHtml(metaSummary)}</span>
            </span>
          </button>
          <div class="history-actions">
            <button type="button" class="history-act-btn" data-rename-chat="${escapeHtml(chat.id)}" aria-label="Ubah judul ${escapeHtml(chat.title)}" title="Ubah judul">
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" aria-hidden="true">
                <path d="M4 20h4l10.5-10.5-4-4L4 16v4z" />
                <path d="M13.5 6.5l4 4" />
              </svg>
            </button>
            <button type="button" class="history-act-btn is-danger" data-delete-chat="${escapeHtml(chat.id)}" aria-label="Hapus percakapan ${escapeHtml(chat.title)}" title="Hapus sesi">
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" aria-hidden="true">
                <path d="M5 7h14M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3" />
              </svg>
            </button>
          </div>
        </div>
      `);
    }
  }

  list.innerHTML = parts.join('');
}

async function loadChats(search = '') {
  const data = await apiJson(`/api/chats${search ? `?q=${encodeURIComponent(search)}` : ''}`);
  state.chats = data.chats || [];
  renderHistory();
}

async function selectChat(chatId) {
  const data = await apiJson(`/api/chats/${chatId}`);
  const prevWs = state.activeChat?.workspacePath || '';
  state.activeChatId = chatId;
  state.activeChat = data.chat;
  state.messages = data.messages || [];
  state.proposals = data.proposals || [];
  state.liveCommandsMap.clear();
  state.contextUsage = data.contextUsage || { estimatedTokens: 0, ctxSize: 8192, percent: 0 };

  if ((data.chat.workspacePath || '') !== prevWs) {
    closeCanvasEditor();
  }

  $('#topbarTitle').textContent = data.chat.title;
  updateWorkspaceLabels();
  updateContextPill();
  updateProposalBadge();
  renderHistory({ animate: false });
  renderMessages();
  renderInspectorTerminal();
  if (state.inspectorOpen && state.inspectorTab === 'files') {
    loadWorkspaceTree();
  }
}

async function createAndSelectChat() {
  const chat = await apiJson('/api/chats', { method: 'POST', body: JSON.stringify({}) });
  await loadChats($('#historySearchInput').value.trim());
  await selectChat(chat.id);
  setActiveView('chat');
  $('#chatInput').focus();
}

// --- Proposal Diff Card ---
function renderProposalCardHtml(proposal, { collapsibleDone = false } = {}) {
  const isDelete = proposal.kind === 'delete';
  const isMove = proposal.kind === 'move';

  let statusText = isDelete ? 'Menunggu hapus' : 'Menunggu';
  if (proposal.status === 'approved') {
    if (isDelete) statusText = 'Dihapus';
    else if (isMove) statusText = proposal.autoApplied ? 'Auto-pindah' : 'Dipindahkan';
    else statusText = proposal.autoApplied ? 'Auto-tulis' : 'Diterapkan';
  } else if (proposal.status === 'rejected') {
    statusText = 'Ditolak';
  } else if (proposal.status === 'reverted') {
    statusText = 'Undo';
  }

  const jumpPath = isMove
    ? proposal.status === 'approved'
      ? proposal.toPath
      : proposal.path
    : isDelete && proposal.status === 'approved'
      ? ''
      : proposal.path;

  const titleLabel = isDelete
    ? `Hapus: ${escapeHtml(proposal.path)}`
    : isMove
      ? `${escapeHtml(proposal.path)} -> ${escapeHtml(proposal.toPath || '')}`
      : escapeHtml(proposal.path);

  const titleHtml = jumpPath
    ? `<button type="button" class="proposal-file-link mono" data-jump-file="${escapeHtml(jumpPath)}" title="Buka file di Inspector kanan">${titleLabel}</button>`
    : `<strong class="mono">${titleLabel}</strong>`;

  const statsHtml = isMove
    ? ''
    : isDelete
      ? proposal.diff?.removed
        ? `<span class="diff-stat-pill del mono">-${proposal.diff.removed}</span>`
        : ''
      : `<span class="diff-stat-group mono"><span class="diff-stat-pill add">+${proposal.diff?.added ?? 0}</span><span class="diff-stat-pill del">-${proposal.diff?.removed ?? 0}</span></span>`;

  const diffHtml = (proposal.diff?.lines || [])
    .map((line) => {
      const prefix = line.type === 'add' ? '+ ' : line.type === 'del' ? '- ' : line.type === 'gap' ? '' : '  ';
      return `<span class="diff-line ${line.type}">${escapeHtml(prefix + line.text)}</span>`;
    })
    .join('');

  const approveClass = isDelete ? 'btn btn-danger btn-sm' : 'btn btn-primary btn-sm';
  const approveLabel = isDelete ? 'Setujui &amp; Hapus' : isMove ? 'Setujui &amp; Pindahkan' : 'Setujui &amp; Simpan';

  if (collapsibleDone && proposal.status !== 'pending') {
    const openAttr = state.expandAllDiffs ? ' open' : '';
    const inlineUndo =
      proposal.status === 'approved' && proposal.canUndo !== false
        ? `<button type="button" class="btn btn-outline btn-xs" data-undo-proposal="${escapeHtml(proposal.id)}" title="Kembalikan isi file sebelum perubahan ini">Undo</button>`
        : '';
    return `
      <details class="proposal-card collapsible-proposal ${escapeHtml(proposal.status)}${isDelete ? ' kind-delete' : ''}" data-proposal-id="${escapeHtml(proposal.id)}"${openAttr}>
        <summary class="proposal-head proposal-summary">
          <div class="proposal-summary-main">
            <svg class="proposal-chevron" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" aria-hidden="true">
              <path d="M9 6l6 6-6 6" />
            </svg>
            ${titleHtml}
          </div>
          <div class="proposal-summary-meta">
            ${statsHtml}
            <span class="proposal-status-chip">${escapeHtml(statusText)}</span>
            ${inlineUndo}
          </div>
        </summary>
        <pre class="diff-view mono">${diffHtml || '<span class="diff-line ctx">(Tidak ada selisih baris)</span>'}</pre>
      </details>
    `;
  }

  let actionsHtml = '';
  if (proposal.status === 'pending') {
    actionsHtml = `<div class="proposal-actions">
        <button type="button" class="btn btn-outline btn-sm" data-reject-proposal="${escapeHtml(proposal.id)}">Tolak</button>
        <button type="button" class="${approveClass}" data-approve-proposal="${escapeHtml(proposal.id)}">${approveLabel}</button>
      </div>`;
  } else if (proposal.status === 'approved' && proposal.canUndo !== false) {
    actionsHtml = `<div class="proposal-actions">
        <button type="button" class="btn btn-outline btn-sm" data-undo-proposal="${escapeHtml(proposal.id)}">Kembalikan (Undo)</button>
      </div>`;
  }

  return `
    <div class="proposal-card ${escapeHtml(proposal.status)}${isDelete ? ' kind-delete' : ''}" data-proposal-id="${escapeHtml(proposal.id)}">
      <div class="proposal-head">
        <div class="proposal-summary-main">
          ${titleHtml}
          ${statsHtml}
        </div>
        <span class="proposal-status-chip">${escapeHtml(statusText)}</span>
      </div>
      <pre class="diff-view mono">${diffHtml || '<span class="diff-line ctx">(Tidak ada selisih baris)</span>'}</pre>
      ${actionsHtml}
    </div>
  `;
}

function renderCommandCardHtml(cmd) {
  const statusMap = {
    pending: 'Menunggu izin',
    running: 'Berjalan...',
    done: `Exit ${cmd.exitCode ?? 0}`,
    error: cmd.timedOut ? 'Timeout' : `Exit ${cmd.exitCode ?? -1}`,
    rejected: 'Ditolak',
    cancelled: 'Dibatalkan'
  };
  const statusText = statusMap[cmd.status] || cmd.status;
  const cwdLabel = cmd.relCwd && cmd.relCwd !== '.' ? cmd.relCwd : '.';
  const reasonHtml = cmd.reason ? `<p class="command-reason">${escapeHtml(cmd.reason)}</p>` : '';
  const outputHtml = cmd.output
    ? `<pre class="diff-view mono">${escapeHtml(cmd.output)}${cmd.truncated ? '\n...(output dipotong)' : ''}</pre>`
    : '';
  let actionsHtml = '';
  if (cmd.status === 'pending') {
    actionsHtml = `<div class="proposal-actions">
        <button type="button" class="btn btn-outline btn-sm" data-reject-command="${escapeHtml(cmd.id)}">Tolak</button>
        <button type="button" class="btn btn-primary btn-sm" data-approve-command="${escapeHtml(cmd.id)}">Jalankan</button>
      </div>`;
  } else if (cmd.output) {
    actionsHtml = `<div class="proposal-actions">
        <button type="button" class="btn btn-outline btn-xs" data-copy-cmd-output="${escapeHtml(cmd.id)}">Salin Output</button>
      </div>`;
  }

  return `
    <div class="command-card ${escapeHtml(cmd.status)}" data-command-id="${escapeHtml(cmd.id)}">
      <div class="proposal-head">
        <span class="cmd-cwd-chip mono" title="Direktori kerja perintah">${escapeHtml(cwdLabel)}</span>
        <span class="proposal-status-chip mono">${escapeHtml(statusText)}</span>
      </div>
      <div class="command-body">
        <code class="command-line mono"><span class="cmd-prompt">$</span> ${escapeHtml(cmd.command)}</code>
        ${reasonHtml}
      </div>
      ${outputHtml}
      ${actionsHtml}
    </div>
  `;
}

function renderToolTimelineHtml(events, { isLive = false } = {}) {
  if (!Array.isArray(events) || events.length === 0) return '';

  const counts = { baca: 0, telusuri: 0, ubah: 0, perintah: 0, sistem: 0, web: 0 };
  let runningEv = null;
  let runningIdx = 0;
  let hasError = false;

  events.forEach((ev, idx) => {
    if (ev.status === 'running') {
      runningEv = ev;
      runningIdx = idx + 1;
    }
    if (ev.status === 'error') hasError = true;
    if (ev.name === 'read_file') counts.baca++;
    else if (ev.name === 'list_files' || ev.name === 'search_files') counts.telusuri++;
    else if (['edit_file', 'propose_write_file', 'move_file', 'delete_file'].includes(ev.name)) counts.ubah++;
    else if (ev.name === 'run_command') counts.perintah++;
    else if (ev.name === 'get_system_info') counts.sistem++;
    else if (ev.name === 'web_search') counts.web++;
  });

  const breakdown = [];
  if (counts.baca) breakdown.push(`${counts.baca} baca`);
  if (counts.telusuri) breakdown.push(`${counts.telusuri} telusuri`);
  if (counts.ubah) breakdown.push(`${counts.ubah} ubah file`);
  if (counts.perintah) breakdown.push(`${counts.perintah} perintah`);
  if (counts.sistem) breakdown.push(`${counts.sistem} info sistem`);
  if (counts.web) breakdown.push(`${counts.web} web`);

  const summaryText = runningEv
    ? `Langkah ${runningIdx}/${events.length}: ${runningEv.label}`
    : `Aktivitas agent: ${events.length} langkah${breakdown.length ? ` (${breakdown.join(', ')})` : ''}`;

  const overallStatus = runningEv ? 'running' : hasError ? 'error' : 'done';
  const overallLabel = runningEv ? 'Berjalan' : hasError ? 'Ada error' : 'Selesai';
  const openAttr = isLive || hasError ? ' open' : '';
  const stateClass = runningEv ? ' has-running' : hasError ? ' has-error' : '';

  const stepsHtml = events
    .map((t) => {
      const stLabel = t.status === 'done' ? 'Selesai' : t.status === 'error' ? 'Gagal' : 'Berjalan';
      const jumpBtn =
        t.filePath && t.name !== 'delete_file'
          ? `<button type="button" class="step-jump-btn" data-jump-file="${escapeHtml(t.filePath)}" title="Buka ${escapeHtml(t.filePath)} di Inspector">Buka</button>`
          : '';
      return `
        <div class="activity-step ${escapeHtml(t.status)}">
          <div class="activity-step-main">
            <span class="activity-step-label">${escapeHtml(t.label)}</span>
            <span class="activity-step-detail mono">${escapeHtml(t.detail || '')}</span>
          </div>
          <div class="activity-step-actions">
            ${jumpBtn}
            <span class="tool-status-tag ${escapeHtml(t.status)}">${stLabel}</span>
          </div>
        </div>
      `;
    })
    .join('');

  return `
    <details class="activity-timeline${stateClass}"${openAttr}>
      <summary class="activity-summary">
        <span class="activity-summary-left">
          <svg class="activity-chevron" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
            <path d="M9 6l6 6-6 6" />
          </svg>
          <span class="activity-summary-text">${escapeHtml(summaryText)}</span>
        </span>
        <span class="tool-status-tag ${overallStatus}">${overallLabel}</span>
      </summary>
      <div class="activity-steps">${stepsHtml}</div>
    </details>
  `;
}

function jumpToFileInInspector(relPath) {
  if (!relPath) return;
  if (!state.activeChat?.workspacePath) {
    showToast('Folder kerja belum aktif untuk membuka file.', 'err');
    return;
  }
  setActiveView('chat');
  setInspectorTab('files');
  setInspectorOpen(true);
  openFileInCanvas(relPath);
}

function findCommandById(id) {
  if (state.liveCommandsMap.has(id)) return state.liveCommandsMap.get(id);
  for (let i = state.messages.length - 1; i >= 0; i--) {
    for (const ev of state.messages[i].toolEvents || []) {
      if (ev.commandMeta?.id === id) return ev.commandMeta;
    }
  }
  return null;
}

async function copyCommandOutput(id, triggerBtn) {
  const cmd = findCommandById(id);
  if (!cmd || !cmd.output) {
    showToast('Tidak ada output untuk disalin.');
    return;
  }
  await navigator.clipboard.writeText(cmd.output);
  flashCopiedButton(triggerBtn);
  showToast('Output perintah disalin ke clipboard.', 'ok');
}

// --- Chat Messages Rendering ---
function renderReadinessWelcome() {
  const rt = state.runtime;
  const hasModels = (state.modelsData?.local || []).some((m) => m.kind === 'model');
  const isReady = rt && (rt.state === 'running' || rt.state === 'external');

  let bannerClass = 'warn';
  let bannerTitle = 'Model lokal belum aktif';
  let bannerText = 'Buka menu Runtime & GPU untuk mengunduh model GGUF lalu nyalakan llama-server.';
  let bannerBtn = '<button type="button" class="btn btn-primary btn-sm" id="welcomeOpenRuntimeBtn">Buka Runtime &amp; GPU</button>';

  if (isReady) {
    bannerClass = 'ok';
    bannerTitle = `Siap digunakan (${rt.modelName || 'Model aktif'})`;
    bannerText = state.activeChat?.workspacePath
      ? `Folder kerja aktif: ${state.activeChat.workspacePath}`
      : 'Kamu bisa langsung mengobrol, atau pilih folder kerja agar AI dapat membaca dan menganalisis file lokal.';
    bannerBtn = !state.activeChat?.workspacePath
      ? '<button type="button" class="btn btn-outline btn-sm" id="welcomePickFolderBtn">Pilih Folder Kerja</button>'
      : '';
  } else if (hasModels) {
    bannerTitle = 'Model GGUF sudah tersedia, server belum menyala';
    bannerText = 'Nyalakan llama-server dengan konfigurasi aman untuk GPU 4 GB sebelum mulai bertanya.';
    bannerBtn = '<button type="button" class="btn btn-primary btn-sm" id="welcomeStartServerBtn">Nyalakan llama-server</button>';
  }

  return `
    <div class="welcome-panel">
      <div class="welcome-head">
        <span class="welcome-kicker mono">Nori AI Agentic Studio</span>
        <h2>Ruang kerja agent lokal siap menerima tugas</h2>
        <p>Gunakan mode Plan untuk membaca proyek dan menyusun rencana, lalu beralih ke Act untuk mengedit kode, menjalankan perintah dengan izin, dan Undo kapan saja.</p>
      </div>

      <div class="readiness-banner ${bannerClass}">
        <div class="readiness-copy">
          <strong>${escapeHtml(bannerTitle)}</strong>
          <span>${escapeHtml(bannerText)}</span>
        </div>
        ${bannerBtn}
      </div>

      <div class="mission-grid">
        <button type="button" class="mission-card" data-mission-mode="plan" data-prompt="Petakan arsitektur folder kerja ini, daftar file penting, dan alur datanya.">
          <div class="mission-card-head">
            <strong>Petakan arsitektur proyek</strong>
            <span class="mission-tag mono">PLAN</span>
          </div>
          <span class="mission-desc">Baca struktur folder secara read-only tanpa mengubah file</span>
        </button>
        <button type="button" class="mission-card" data-mission-mode="plan" data-prompt="Audit kode di folder kerja ini untuk mencari bug, celah keamanan, dan bagian yang bisa disederhanakan.">
          <div class="mission-card-head">
            <strong>Audit bug &amp; keamanan</strong>
            <span class="mission-tag mono">PLAN</span>
          </div>
          <span class="mission-desc">Cari simbol, baca baris kode terkait, dan susun rencana perbaikan</span>
        </button>
        <button type="button" class="mission-card" data-mission-mode="plan" data-prompt="Periksa kondisi sistem lokal (OS, CPU, RAM, GPU/VRAM, ruang disk, dan 10 proses RAM terbesar) lalu beri ringkasan singkat.">
          <div class="mission-card-head">
            <strong>Diagnostik sistem lokal</strong>
            <span class="mission-tag read mono">READ</span>
          </div>
          <span class="mission-desc">Jalankan tool get_system_info untuk melihat beban hardware real-time</span>
        </button>
        <button type="button" class="mission-card" data-mission-mode="act" data-prompt="Periksa file di folder kerja, jalankan test yang ada untuk memastikan baseline hijau, lalu tanyakan perubahan apa yang ingin saya buat.">
          <div class="mission-card-head">
            <strong>Cek baseline &amp; siap edit</strong>
            <span class="mission-tag mono">ACT</span>
          </div>
          <span class="mission-desc">Minta izin jalankan test di folder kerja lalu edit dengan diff &amp; Undo</span>
        </button>
      </div>
    </div>
  `;
}

function renderMessageItemHtml(msg, isLastAssistant) {
  if (msg.role === 'user') {
    const attachHtml = (msg.attachments || []).length
      ? `<div class="msg-attachments">${msg.attachments
          .map((a) =>
            a.type === 'image' && a.dataUrl
              ? `<img class="msg-attach-img" src="${escapeHtml(a.dataUrl)}" alt="${escapeHtml(a.name)}" width="140" height="100" />`
              : `<span class="msg-attach-chip mono">${escapeHtml(a.name)}</span>`
          )
          .join('')}</div>`
      : '';
    const timeStr = msg.createdAt ? formatRelativeTime(msg.createdAt) : '';
    return `
      <div class="msg-row user" data-msg-id="${escapeHtml(msg.id)}">
        <div class="task-card">
          <div class="task-card-head">
            <span>Tugas Anda</span>
            <span class="mono">${escapeHtml(timeStr)}</span>
          </div>
          ${attachHtml}
          <div class="task-card-body">${escapeHtml(msg.content)}</div>
        </div>
      </div>
    `;
  }

  const toolsHtml = renderToolTimelineHtml(msg.toolEvents || [], { isLive: false });

  const relatedProposals = (msg.toolEvents || [])
    .map((t) => t.proposalId && state.proposals.find((p) => p.id === t.proposalId))
    .filter(Boolean);
  const proposalsHtml = relatedProposals.map(renderProposalCardHtml).join('');

  const relatedCommands = (msg.toolEvents || []).map((t) => t.commandMeta).filter(Boolean);
  const commandsHtml = relatedCommands.map(renderCommandCardHtml).join('');

  const thinkingHtml = msg.thinking
    ? `<details class="thinking-box">
        <summary><span>Proses berpikir</span><span class="mono">${msg.thinking.length} karakter</span></summary>
        <div class="thinking-content">${escapeHtml(msg.thinking)}</div>
      </details>`
    : '';

  const speedText = msg.metrics?.tokensPerSec ? `<span class="mono">${msg.metrics.tokensPerSec} tok/s</span>` : '';
  const regenBtn = isLastAssistant
    ? '<button type="button" class="msg-action-btn" data-regen="1">Ulangi</button>'
    : '';
  const isPlanMsg = msg.metrics?.agentMode === 'plan';
  const modeTag = isPlanMsg ? '<span class="mode-tag">Mode Plan</span>' : '';
  const isInterrupted = Boolean(msg.metrics?.interrupted);
  const isTruncated = Boolean(msg.metrics?.truncatedByLength);
  const statusBannerHtml = isInterrupted
    ? `<div class="msg-status-banner ${msg.metrics?.interruptType === 'error' ? 'is-error' : 'is-warn'}" role="status">${escapeHtml(
        msg.metrics?.interruptType === 'error'
          ? msg.metrics?.interruptReason || 'Generasi terhenti karena gangguan koneksi atau model.'
          : 'Generasi dihentikan sebagian. Progres sebelumnya tetap tersimpan.'
      )}</div>`
    : isTruncated
      ? '<div class="msg-status-banner is-warn" role="status">Jawaban terpotong batas panjang output model. Klik Lanjutkan untuk meneruskan dari titik terakhir.</div>'
      : '';
  const execPlanBtn =
    isLastAssistant && isPlanMsg
      ? '<button type="button" class="msg-action-btn msg-action-accent" data-exec-plan="1">Setujui &amp; Lanjut (Act)</button>'
      : '';
  const continueBtn =
    isLastAssistant && (isInterrupted || isTruncated)
      ? '<button type="button" class="msg-action-btn msg-action-accent" data-continue-msg="1">Lanjutkan</button>'
      : '';
  const markdownHtml =
    msg.content || (!isInterrupted && !(msg.toolEvents && msg.toolEvents.length > 0))
      ? `<div class="msg-markdown">${renderMarkdown(msg.content)}</div>`
      : '';

  return `
    <div class="msg-row assistant" data-msg-id="${escapeHtml(msg.id)}">
      <div class="msg-assistant">
        <div class="msg-author-row">
          <img class="author-avatar" src="/nori-avatar.png" alt="" aria-hidden="true" width="24" height="24" />
          <span>Nori AI</span>
          ${modeTag}
        </div>
        ${toolsHtml}
        ${proposalsHtml}
        ${commandsHtml}
        ${thinkingHtml}
        ${markdownHtml}
        ${statusBannerHtml}
        <div class="msg-footer">
          <button type="button" class="msg-action-btn" data-copy-msg="${escapeHtml(msg.id)}">Salin</button>
          ${regenBtn}
          ${continueBtn}
          ${execPlanBtn}
          ${speedText}
        </div>
      </div>
    </div>
  `;
}

function renderMessages() {
  const col = $('#chatColumn');
  if (state.messages.length === 0) {
    col.innerHTML = renderReadinessWelcome();
    return;
  }
  let lastAssistantId = null;
  for (let i = state.messages.length - 1; i >= 0; i--) {
    if (state.messages[i].role === 'assistant') {
      lastAssistantId = state.messages[i].id;
      break;
    }
  }
  col.innerHTML = state.messages
    .map((m) => renderMessageItemHtml(m, m.id === lastAssistantId))
    .join('');
  scrollChatToBottom();
}

function scrollChatToBottom() {
  const scroller = $('#chatScroll');
  scroller.scrollTop = scroller.scrollHeight;
}

// --- Streaming Message Send ---
function setStreamingUi(isStreaming) {
  state.streaming = isStreaming;
  $('#sendBtn').disabled = isStreaming;
  $('#stopStreamBtn').hidden = !isStreaming;
  $('#compactBtn').disabled = isStreaming;
  const composer = $('#composerBox');
  if (composer) composer.dataset.streaming = isStreaming ? 'true' : 'false';
  $('.workbench-chat')?.classList.toggle('is-streaming', isStreaming);
  syncActiveHistoryStreaming();
  if (!isStreaming && $('#contextPill')) {
    delete $('#contextPill').dataset.compacting;
  }
}

async function sendMessage({ content, regenerate = false } = {}) {
  if (state.streaming) return;
  if (!state.activeChatId) {
    await createAndSelectChat();
  }

  const text = regenerate ? '' : String(content ?? $('#chatInput').value).trim();
  const attachmentsToSend = regenerate ? [] : [...state.attachments];
  if (!regenerate && !text && attachmentsToSend.length === 0) return;

  if (!regenerate) {
    $('#chatInput').value = '';
    autoResizeTextarea();
    state.attachments = [];
    renderAttachments();
  }

  setStreamingUi(true);
  const controller = new AbortController();
  state.streamAbort = controller;

  const col = $('#chatColumn');
  if (state.messages.length === 0 && !regenerate) {
    col.innerHTML = '';
  }

  // Create live assistant placeholder
  const liveEl = document.createElement('div');
  liveEl.className = 'msg-row assistant msg-enter';
  liveEl.innerHTML = `
    <div class="msg-assistant">
      <div class="msg-author-row">
        <img class="author-avatar" src="/nori-avatar.png" alt="" aria-hidden="true" width="24" height="24" />
        <span>Nori AI</span>
        <span class="live-status-pill" data-live-badge>
          <span class="live-bars" aria-hidden="true"><i></i><i></i><i></i></span>
          <span data-live-badge-text>Memproses</span>
        </span>
      </div>
      <div class="tool-list" data-live-tools></div>
      <div data-live-proposals></div>
      <div data-live-commands></div>
      <details class="thinking-box" data-live-think-box hidden>
        <summary><span>Proses berpikir</span><span class="mono" data-live-think-len>sedang menalar...</span></summary>
        <div class="thinking-content" data-live-think></div>
      </details>
      <div class="msg-markdown is-streaming is-waiting" data-live-content><p class="muted-text waiting-copy">Menunggu respons model</p></div>
    </div>
  `;
  const setLiveBadge = (label) => {
    const el = liveEl.querySelector('[data-live-badge-text]');
    if (el) el.textContent = label;
  };

  let liveThinking = '';
  let liveContent = '';
  const liveTools = new Map();
  const liveCommands = new Map();

  try {
    const res = await fetch(`/api/chats/${state.activeChatId}/message`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: controller.signal,
      body: JSON.stringify({
        content: text,
        attachments: attachmentsToSend,
        enableThinking: state.enableThinking,
        enableWeb: state.enableWeb,
        conciseMode: state.conciseMode,
        autoApply: state.agentMode === 'act' && state.autoApply,
        agentMode: state.agentMode,
        regenerate
      })
    });

    if (!res.ok) {
      const errData = await res.json().catch(() => ({}));
      throw new Error(errData.error || `Gagal mengirim pesan (HTTP ${res.status})`);
    }

    if (regenerate) {
      if (state.messages.length && state.messages[state.messages.length - 1].role === 'assistant') {
        state.messages.pop();
        renderMessages();
      }
      col.appendChild(liveEl);
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = '';

    const handleSseBlock = (block) => {
      let evName = 'message';
      let dataStr = '';
      for (const line of block.split('\n')) {
        if (line.startsWith('event:')) evName = line.slice(6).trim();
        else if (line.startsWith('data:')) dataStr += line.slice(5).trim();
      }
      if (!dataStr) return;
      let data;
      try {
        data = JSON.parse(dataStr);
      } catch {
        return;
      }

      if (evName === 'compacting') {
        setLiveBadge('Meringkas konteks');
        const pill = $('#contextPill');
        if (pill) pill.dataset.compacting = 'true';
      } else if (evName === 'chat_compacted') {
        state.messages = data.messages || [];
        if (data.contextUsage) {
          state.contextUsage = data.contextUsage;
          updateContextPill();
        }
        const pill = $('#contextPill');
        if (pill) {
          delete pill.dataset.compacting;
          pill.classList.remove('ctx-flash');
          void pill.offsetWidth;
          pill.classList.add('ctx-flash');
          setTimeout(() => pill.classList.remove('ctx-flash'), 820);
        }
        renderMessages();
        col.appendChild(liveEl);
        setLiveBadge('Memproses');
        showToast(
          `Konteks ${data.beforePercent}% diringkas otomatis ke ${data.contextUsage?.percent ?? 0}%.`,
          'ok'
        );
      } else if (evName === 'user_message') {
        state.messages.push(data);
        renderMessages();
        col.appendChild(liveEl);
        scrollChatToBottom();
      } else if (evName === 'chat_updated') {
        state.activeChat = data;
        $('#topbarTitle').textContent = data.title;
        loadChats($('#historySearchInput').value.trim());
      } else if (evName === 'tool_start' || evName === 'tool_done') {
        if (evName === 'tool_start') setLiveBadge('Menjalankan tool');
        liveTools.set(data.id, data);
        const toolsBox = liveEl.querySelector('[data-live-tools]');
        toolsBox.innerHTML = renderToolTimelineHtml(Array.from(liveTools.values()), { isLive: true });
        scrollChatToBottom();
      } else if (evName === 'proposal') {
        state.proposals.unshift(data);
        updateProposalBadge();
        const propBox = liveEl.querySelector('[data-live-proposals]');
        propBox.insertAdjacentHTML('beforeend', renderProposalCardHtml(data));
        propBox.lastElementChild?.classList.add('card-enter');
        if (data.status === 'approved' && state.inspectorOpen) {
          loadWorkspaceTree();
          if (state.canvasFilePath && (state.canvasFilePath === data.path || state.canvasFilePath === data.toPath)) {
            openFileInCanvas(data.kind === 'move' ? data.toPath : data.path);
          }
        }
        scrollChatToBottom();
      } else if (evName === 'command_request' || evName === 'command_update') {
        if (evName === 'command_request') setLiveBadge('Menunggu izin');
        liveCommands.set(data.id, data);
        state.liveCommandsMap.set(data.id, data);
        const cmdBox = liveEl.querySelector('[data-live-commands]');
        cmdBox.innerHTML = Array.from(liveCommands.values()).map(renderCommandCardHtml).join('');
        renderInspectorTerminal();
        scrollChatToBottom();
      } else if (evName === 'thinking') {
        setLiveBadge('Menalar');
        liveThinking += data.delta || '';
        const box = liveEl.querySelector('[data-live-think-box]');
        box.hidden = false;
        liveEl.querySelector('[data-live-think]').textContent = liveThinking;
        liveEl.querySelector('[data-live-think-len]').textContent = `${liveThinking.length} karakter`;
        scrollChatToBottom();
      } else if (evName === 'content_reset') {
        setLiveBadge('Memanggil tool');
        liveContent = data.content || '';
        const contentEl = liveEl.querySelector('[data-live-content]');
        if (liveContent) {
          contentEl.classList.remove('is-waiting');
          contentEl.innerHTML = renderMarkdown(liveContent);
        } else {
          contentEl.classList.add('is-waiting');
          contentEl.innerHTML = '<p class="muted-text waiting-copy">Memastikan pemanggilan tool...</p>';
        }
        scrollChatToBottom();
      } else if (evName === 'content') {
        setLiveBadge('Menulis');
        liveContent += data.delta || '';
        const contentEl = liveEl.querySelector('[data-live-content]');
        contentEl.classList.remove('is-waiting');
        contentEl.innerHTML = renderMarkdown(liveContent);
        scrollChatToBottom();
      } else if (evName === 'done') {
        state.messages.push(data.message);
        state.liveCommandsMap.clear();
        if (data.contextUsage) {
          state.contextUsage = data.contextUsage;
          updateContextPill();
        }
        renderMessages();
        renderInspectorTerminal();
        loadChats($('#historySearchInput').value.trim());
      } else if (evName === 'aborted') {
        showToast(data.message || 'Generasi dihentikan.');
        if (data.partialMessage) {
          state.messages.push(data.partialMessage);
          state.liveCommandsMap.clear();
          if (data.contextUsage) {
            state.contextUsage = data.contextUsage;
            updateContextPill();
          }
        }
        liveEl.remove();
        renderMessages();
        if (data.partialMessage) {
          renderInspectorTerminal();
          loadChats($('#historySearchInput').value.trim());
        }
      } else if (evName === 'error') {
        showToast(data.message || 'Terjadi kesalahan saat memanggil model.', 'err');
        if (data.partialMessage) {
          state.messages.push(data.partialMessage);
          state.liveCommandsMap.clear();
          if (data.contextUsage) {
            state.contextUsage = data.contextUsage;
            updateContextPill();
          }
        }
        liveEl.remove();
        renderMessages();
        if (data.partialMessage) {
          renderInspectorTerminal();
          loadChats($('#historySearchInput').value.trim());
        }
      }
    };

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true }).replace(/\r\n/g, '\n');
      let sep;
      while ((sep = buf.indexOf('\n\n')) !== -1) {
        const block = buf.slice(0, sep);
        buf = buf.slice(sep + 2);
        if (block.trim()) handleSseBlock(block);
      }
    }
    buf += decoder.decode().replace(/\r\n/g, '\n');
    if (buf.trim()) handleSseBlock(buf);
  } catch (err) {
    if (err.name !== 'AbortError') {
      showToast(err.message, 'err');
    }
    liveEl.remove();
    renderMessages();
  } finally {
    setStreamingUi(false);
    state.streamAbort = null;
  }
}

// --- Attachments ---
function renderAttachments() {
  const strip = $('#attachmentStrip');
  if (state.attachments.length === 0) {
    strip.hidden = true;
    strip.innerHTML = '';
    return;
  }
  strip.hidden = false;
  strip.innerHTML = state.attachments
    .map(
      (a, idx) => `
      <span class="attach-pill">
        <span class="mono">${escapeHtml(a.name)}</span>
        <button type="button" data-remove-attach="${idx}" aria-label="Hapus lampiran ${escapeHtml(a.name)}">x</button>
      </span>
    `
    )
    .join('');
}

async function handleFileAttachments(fileList) {
  for (const file of Array.from(fileList || [])) {
    if (file.size > 8 * 1024 * 1024) {
      showToast(`File ${file.name} terlalu besar (maksimal 8 MB).`, 'err');
      continue;
    }
    if (file.type.startsWith('image/')) {
      const dataUrl = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = reject;
        reader.readAsDataURL(file);
      });
      state.attachments.push({ type: 'image', name: file.name, dataUrl });
    } else {
      const content = await file.text();
      state.attachments.push({ type: 'text', name: file.name, content: content.slice(0, 20000) });
    }
  }
  renderAttachments();
}

// --- Studio Inspector: Files, Changes & Terminal ---
function getFileExtTag(filename) {
  const base = String(filename || '').split(/[/\\]/).pop() || '';
  const dot = base.lastIndexOf('.');
  if (dot <= 0 || dot === base.length - 1) return 'TXT';
  const ext = base.slice(dot + 1).toUpperCase();
  const aliases = {
    CS: 'C#',
    CSPROJ: 'NET',
    XAML: 'XAML',
    MJS: 'JS',
    CJS: 'JS',
    TSX: 'TSX',
    JSX: 'JSX',
    YAML: 'YML',
    MARKDOWN: 'MD',
    PS1: 'PS1'
  };
  return aliases[ext] || ext.slice(0, 4);
}

function getFileStatusMap() {
  const map = new Map();
  for (const p of state.proposals) {
    const paths = [p.path, p.toPath].filter(Boolean);
    for (const filePath of paths) {
      const prev = map.get(filePath);
      if (p.status === 'pending') {
        map.set(filePath, 'pending');
      } else if (p.status === 'approved' && prev !== 'pending') {
        map.set(filePath, 'approved');
      }
    }
  }
  return map;
}

function isHiddenByCollapsedAncestor(relPath) {
  if (state.collapsedDirs.size === 0) return false;
  const parts = String(relPath || '').split('/');
  let acc = '';
  for (let i = 0; i < parts.length - 1; i++) {
    acc = acc ? `${acc}/${parts[i]}` : parts[i];
    if (state.collapsedDirs.has(acc)) return true;
  }
  return false;
}

function renderWorkspaceTreeList() {
  const listEl = $('#filesTreeList');
  const query = ($('#filesFilterInput')?.value || '').trim().toLowerCase();
  const items = state.workspaceTreeItems || [];
  const totalFiles = items.filter((i) => i.type === 'file').length;
  const filesCountEl = $('#inspectorFilesCount');
  if (filesCountEl) {
    filesCountEl.textContent = String(totalFiles);
    filesCountEl.hidden = totalFiles === 0;
  }

  const matchMeta = $('#filesMatchMeta');
  if (items.length === 0) {
    if (matchMeta) matchMeta.hidden = true;
    return;
  }

  const statusMap = getFileStatusMap();
  const filtered = query
    ? items.filter((item) => item.type === 'file' && item.path.toLowerCase().includes(query))
    : items.filter((item) => !isHiddenByCollapsedAncestor(item.path));

  if (matchMeta) {
    if (query) {
      matchMeta.textContent = `${filtered.length}/${totalFiles}`;
      matchMeta.hidden = false;
    } else {
      matchMeta.textContent = `${totalFiles} file`;
      matchMeta.hidden = totalFiles === 0;
    }
  }

  if (filtered.length === 0) {
    listEl.innerHTML = `<div class="empty-block"><h3>Tidak ada file cocok</h3><p>Ubah kata kunci pencarian atau kosongkan untuk melihat semua file.</p></div>`;
    return;
  }

  listEl.innerHTML = filtered
    .map((item) => {
      const pad = query ? 8 : 8 + item.depth * 14;
      if (item.type === 'dir') {
        const collapsed = state.collapsedDirs.has(item.path);
        return `
          <button type="button" class="tree-dir-btn mono${collapsed ? ' collapsed' : ''}" style="padding-left:${pad}px" data-toggle-dir="${escapeHtml(item.path)}" aria-expanded="${!collapsed}">
            <svg class="tree-dir-chevron" width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" aria-hidden="true">
              <path d="M6 9l6 6 6-6" />
            </svg>
            <svg class="tree-dir-icon" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true">
              <path d="M3 6h6l2 2h10v11H3V6z" />
            </svg>
            <span class="tree-dir-name">${escapeHtml(item.name)}</span>
          </button>
        `;
      }
      const active = item.path === state.canvasFilePath;
      const extTag = getFileExtTag(item.name);
      const st = statusMap.get(item.path);
      const badgeHtml =
        st === 'pending'
          ? '<span class="tree-status-dot pending mono" title="Ada usulan edit menunggu persetujuan">P</span>'
          : st === 'approved'
            ? '<span class="tree-status-dot modified mono" title="File diubah pada sesi ini">M</span>'
            : '';
      const dirHint = query && item.path.includes('/') ? item.path.slice(0, item.path.lastIndexOf('/')) : '';
      return `
        <div class="tree-file-row${active ? ' active' : ''}">
          <button type="button" class="tree-row mono${active ? ' active' : ''}" style="padding-left:${pad}px" data-open-file="${escapeHtml(item.path)}" title="${escapeHtml(item.path)}">
            <span class="tree-ext-tag">${escapeHtml(extTag)}</span>
            <span class="tree-file-name">${escapeHtml(item.name)}</span>
            ${dirHint ? `<span class="tree-file-dir">${escapeHtml(dirHint)}</span>` : ''}
            ${badgeHtml}
          </button>
          <button type="button" class="tree-mention-btn mono" data-mention-file="${escapeHtml(item.path)}" aria-label="Sisipkan ${escapeHtml(item.path)} ke prompt" title="Sisipkan @${escapeHtml(item.path)} ke chat">@</button>
        </div>
      `;
    })
    .join('');
}

async function loadWorkspaceTree() {
  const dir = state.activeChat?.workspacePath || '';
  const listEl = $('#filesTreeList');
  const pathEl = $('#filesWorkspacePath');
  if (pathEl) {
    pathEl.textContent = dir || 'Pilih folder proyek...';
    pathEl.title = dir || 'Klik untuk memilih folder kerja proyek';
  }

  if (!dir) {
    state.workspaceTreeItems = [];
    if ($('#inspectorFilesCount')) $('#inspectorFilesCount').hidden = true;
    if ($('#filesMatchMeta')) $('#filesMatchMeta').hidden = true;
    listEl.innerHTML = `<div class="empty-block"><h3>Belum ada folder kerja</h3><p>Klik jalur folder di atas untuk memilih proyek dan menjelajahi file.</p></div>`;
    return;
  }

  listEl.innerHTML = '<p class="muted-text" style="padding: 12px;">Memuat daftar file...</p>';
  try {
    const data = await apiJson(`/api/workspace/tree?dir=${encodeURIComponent(dir)}`);
    state.workspaceTreeItems = data.items || [];
    if (state.workspaceTreeItems.length === 0) {
      if ($('#inspectorFilesCount')) $('#inspectorFilesCount').hidden = true;
      listEl.innerHTML = `<div class="empty-block"><h3>Folder kosong</h3><p>Tidak ditemukan file di folder ini.</p></div>`;
      return;
    }
    renderWorkspaceTreeList();
  } catch (err) {
    state.workspaceTreeItems = [];
    listEl.innerHTML = `<div class="empty-block"><h3>Gagal membaca folder</h3><p>${escapeHtml(err.message)}</p></div>`;
  }
}

function setEditorFocused(focused) {
  state.editorFocused = Boolean(focused);
  const split = $('#inspectorFilesSplit');
  const btn = $('#toggleFocusEditorBtn');
  if (split) split.classList.toggle('editor-focused', state.editorFocused);
  if (btn) {
    btn.classList.toggle('active', state.editorFocused);
    btn.setAttribute('aria-pressed', String(state.editorFocused));
    btn.title = state.editorFocused
      ? 'Tampilkan kembali daftar file'
      : 'Perluas editor (sembunyikan daftar file)';
  }
}

function closeCanvasEditor() {
  state.canvasFilePath = '';
  state.canvasDirty = false;
  setEditorFocused(false);
  const drawer = $('#inspectorEditorDrawer');
  const split = $('#inspectorFilesSplit');
  if (drawer) drawer.hidden = true;
  if (split) split.classList.remove('has-open-file');
  if ($('#saveCanvasBtn')) $('#saveCanvasBtn').disabled = true;
  if ($('#canvasDirtyTag')) $('#canvasDirtyTag').hidden = true;
  if ($('#canvasLangBadge')) $('#canvasLangBadge').hidden = true;
  $$('.tree-row[data-open-file], .tree-file-row').forEach((el) => el.classList.remove('active'));
}

function updateCodeEditorGutter(ta, gutterEl) {
  if (!ta || !gutterEl) return;
  const count = ta.value.split('\n').length;
  const nums = [];
  for (let i = 1; i <= count; i++) nums.push(String(i));
  gutterEl.textContent = nums.join('\n');
}

function updateEditorCursorPos(ta) {
  const el = $('#canvasCursorPos');
  if (!ta || !el) return;
  const pos = ta.selectionStart ?? 0;
  const before = ta.value.slice(0, pos);
  const line = before.split('\n').length;
  const col = pos - before.lastIndexOf('\n');
  el.textContent = `Baris ${line}, Kol ${col}`;
}

async function saveActiveCanvasFile() {
  const ta = $('#canvasTextarea');
  const dir = state.activeChat?.workspacePath || '';
  if (!ta || !dir || !state.canvasFilePath || !state.canvasDirty) return;
  try {
    await apiJson('/api/workspace/file', {
      method: 'PUT',
      body: JSON.stringify({ dir, path: state.canvasFilePath, content: ta.value })
    });
    state.canvasDirty = false;
    $('#saveCanvasBtn').disabled = true;
    if ($('#canvasDirtyTag')) $('#canvasDirtyTag').hidden = true;
    showToast(`File ${state.canvasFilePath} tersimpan.`, 'ok');
  } catch (err) {
    showToast(err.message, 'err');
  }
}

async function openFileInCanvas(relPath) {
  const dir = state.activeChat?.workspacePath || '';
  if (!dir) return;
  const drawer = $('#inspectorEditorDrawer');
  const split = $('#inspectorFilesSplit');
  const body = $('#canvasBody');
  if (drawer) drawer.hidden = false;
  if (split) split.classList.add('has-open-file');
  body.innerHTML = '<p class="muted-text" style="padding: 12px;">Membaca isi file...</p>';
  try {
    const file = await apiJson(
      `/api/workspace/file?dir=${encodeURIComponent(dir)}&path=${encodeURIComponent(relPath)}`
    );
    state.canvasFilePath = file.path;
    state.canvasDirty = false;
    const bread = file.path.split('/').join(' / ');
    const nameEl = $('#canvasFileName');
    nameEl.textContent = bread;
    nameEl.title = file.path;
    const langBadge = $('#canvasLangBadge');
    if (langBadge) {
      langBadge.textContent = getFileExtTag(file.path);
      langBadge.hidden = false;
    }
    const kb = file.charCount >= 1024 ? `${(file.charCount / 1024).toFixed(1)} KB` : `${file.charCount} B`;
    $('#canvasFileMeta').textContent = `${file.totalLines} baris · ${kb}`;
    $('#saveCanvasBtn').disabled = true;
    if ($('#canvasDirtyTag')) $('#canvasDirtyTag').hidden = true;

    body.innerHTML = `
      <div class="code-editor-wrap">
        <pre class="code-line-gutter mono" id="canvasLineGutter" aria-hidden="true"></pre>
        <label for="canvasTextarea" class="sr-only">Editor isi file ${escapeHtml(file.path)}</label>
        <textarea id="canvasTextarea" class="canvas-editor" spellcheck="false"></textarea>
      </div>
    `;
    const ta = $('#canvasTextarea');
    const gutter = $('#canvasLineGutter');
    ta.value = file.content;
    updateCodeEditorGutter(ta, gutter);
    updateEditorCursorPos(ta);
    ta.addEventListener('input', () => {
      state.canvasDirty = true;
      $('#saveCanvasBtn').disabled = false;
      if ($('#canvasDirtyTag')) $('#canvasDirtyTag').hidden = false;
      updateCodeEditorGutter(ta, gutter);
      updateEditorCursorPos(ta);
    });
    ta.addEventListener('click', () => updateEditorCursorPos(ta));
    ta.addEventListener('keyup', () => updateEditorCursorPos(ta));
    ta.addEventListener('scroll', () => {
      gutter.scrollTop = ta.scrollTop;
    });
    ta.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        saveActiveCanvasFile();
      }
    });

    $$('.tree-file-row').forEach((row) => {
      const btn = row.querySelector('[data-open-file]');
      const active = btn?.dataset.openFile === file.path;
      row.classList.toggle('active', active);
      btn?.classList.toggle('active', active);
    });

    const subhead = drawer?.querySelector('.editor-subhead');
    if (subhead) {
      subhead.classList.remove('editor-flash');
      void subhead.offsetWidth;
      subhead.classList.add('editor-flash');
    }
  } catch (err) {
    body.innerHTML = `<div class="empty-block"><h3>Tidak dapat membuka file</h3><p>${escapeHtml(err.message)}</p></div>`;
  }
}

function renderCanvasProposals() {
  const box = $('#canvasProposals');
  const summaryBar = $('#changesSummaryBar');
  const expandBtn = $('#toggleExpandDiffsBtn');
  if (!box) return;

  const totalProposals = state.proposals.length;
  const pendingCount = state.proposals.filter((p) => p.status === 'pending').length;
  const appliedCount = state.proposals.filter((p) => p.status === 'approved').length;
  const uniqueFiles = new Set(state.proposals.map((p) => p.path).filter(Boolean)).size;
  let totalAdded = 0;
  let totalRemoved = 0;
  for (const p of state.proposals) {
    totalAdded += p.diff?.added ?? 0;
    totalRemoved += p.diff?.removed ?? 0;
  }

  if (summaryBar) {
    if (totalProposals === 0) {
      summaryBar.hidden = true;
    } else {
      summaryBar.hidden = false;
      summaryBar.innerHTML = `
        <span>${uniqueFiles} file · ${totalProposals} riwayat</span>
        <span class="summary-metrics">
          <span class="diff-stat-pill add">+${totalAdded}</span>
          <span class="diff-stat-pill del">-${totalRemoved}</span>
          ${pendingCount > 0 ? `<span class="summary-warn">${pendingCount} menunggu</span>` : `<span>${appliedCount} aktif</span>`}
        </span>
      `;
    }
  }
  if (expandBtn) {
    expandBtn.hidden = totalProposals === 0 || pendingCount === totalProposals;
    expandBtn.textContent = state.expandAllDiffs ? 'Ciutkan Semua' : 'Buka Semua';
  }

  const filter = state.changesFilter || 'all';
  const filtered = state.proposals.filter((p) => {
    if (filter === 'pending') return p.status === 'pending';
    if (filter === 'applied') return p.status === 'approved' || p.status === 'reverted';
    return true;
  });
  const bulkHtml = renderBulkProposalBarHtml(true);
  const barWrap = bulkHtml ? `<div class="bulk-proposal-bar in-canvas">${bulkHtml}</div>` : '';
  if (filtered.length === 0) {
    const emptyMsg =
      totalProposals === 0
        ? 'Belum ada usulan atau perubahan file di percakapan ini. Gunakan mode Act untuk mengedit kode.'
        : 'Tidak ada perubahan dengan filter ini. Pilih filter Semua untuk melihat seluruh riwayat.';
    box.innerHTML = `${barWrap}<div class="empty-block"><h3>Belum ada perubahan</h3><p>${emptyMsg}</p></div>`;
    return;
  }
  box.innerHTML = barWrap + filtered.map((p) => renderProposalCardHtml(p, { collapsibleDone: true })).join('');
}

function renderInspectorTerminal() {
  const box = $('#inspectorTerminalList');
  const countEl = $('#inspectorTerminalCount');
  const summaryBar = $('#terminalSummaryBar');
  if (!box) return;

  const byId = new Map();
  for (const msg of state.messages) {
    for (const ev of msg.toolEvents || []) {
      if (ev.commandMeta?.id) byId.set(ev.commandMeta.id, ev.commandMeta);
    }
  }
  for (const [id, rec] of state.liveCommandsMap.entries()) {
    byId.set(id, rec);
  }
  const list = Array.from(byId.values()).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));

  const pendingCnt = list.filter((c) => c.status === 'pending' || c.status === 'running').length;
  const doneCnt = list.filter((c) => c.status === 'done').length;
  const errCnt = list.filter((c) => c.status === 'error' || c.status === 'rejected' || c.status === 'cancelled').length;

  for (const el of [countEl, $('#railTerminalBadge')]) {
    if (!el) continue;
    el.textContent = String(list.length);
    el.hidden = list.length === 0;
    el.classList.toggle('neutral', pendingCnt === 0);
  }

  if (summaryBar) {
    if (list.length === 0) {
      summaryBar.hidden = true;
    } else {
      summaryBar.hidden = false;
      summaryBar.innerHTML = `
        <span>${list.length} perintah</span>
        <span class="summary-metrics">
          ${doneCnt > 0 ? `<span class="diff-stat-pill add">${doneCnt} sukses</span>` : ''}
          ${errCnt > 0 ? `<span class="diff-stat-pill del">${errCnt} gagal</span>` : ''}
          ${pendingCnt > 0 ? `<span class="summary-warn">${pendingCnt} menunggu</span>` : ''}
        </span>
      `;
    }
  }

  const filter = state.terminalFilter || 'all';
  const filtered = list.filter((c) => {
    if (filter === 'pending') return c.status === 'pending' || c.status === 'running';
    if (filter === 'done') return c.status === 'done';
    if (filter === 'error') return c.status === 'error' || c.status === 'rejected' || c.status === 'cancelled';
    return true;
  });

  if (filtered.length === 0) {
    const emptyMsg =
      list.length === 0
        ? 'Pada mode Act, setiap perintah shell yang diajukan Nori AI (seperti npm test atau git status) beserta output-nya muncul di sini.'
        : 'Tidak ada perintah dengan status filter ini.';
    box.innerHTML = `<div class="empty-block"><h3>Belum ada perintah terminal</h3><p>${emptyMsg}</p></div>`;
    return;
  }

  box.innerHTML = filtered.map(renderCommandCardHtml).join('');
}

async function resolveAllProposals(action) {
  if (!state.activeChatId) return;
  try {
    const res = await apiJson(`/api/chats/${state.activeChatId}/proposals/resolve-all`, {
      method: 'POST',
      body: JSON.stringify({ action })
    });
    state.proposals = res.proposals || [];
    updateProposalBadge();
    if (!state.streaming) renderMessages();
    renderCanvasProposals();
    flashProposalCards(res.succeeded || []);

    if (action === 'approve') {
      const okCount = res.succeeded?.length || 0;
      const failCount = res.failed?.length || 0;
      const skipDel = res.skippedDeletes || 0;
      const parts = [`${okCount} perubahan disetujui dan disimpan.`];
      if (skipDel > 0) parts.push(`${skipDel} usulan hapus tetap menunggu persetujuan satu per satu.`);
      if (failCount > 0) parts.push(`${failCount} gagal diterapkan karena bentrok.`);
      showToast(parts.join(' '), failCount > 0 ? 'err' : 'ok');
      if (state.inspectorOpen) {
        loadWorkspaceTree();
        if (state.canvasFilePath) openFileInCanvas(state.canvasFilePath);
      }
    } else {
      showToast(`${res.succeeded?.length || 0} usulan perubahan ditolak.`);
    }
  } catch (err) {
    showToast(err.message, 'err');
  }
}

async function resolveProposal(id, action) {
  try {
    const updated = await apiJson(`/api/proposals/${id}/${action}`, { method: 'POST' });
    const idx = state.proposals.findIndex((p) => p.id === id);
    if (idx !== -1) state.proposals[idx] = updated;
    updateProposalBadge();
    if (state.streaming) {
      const liveCard = document.querySelector(`[data-live-proposals] [data-proposal-id="${CSS.escape(id)}"]`);
      if (liveCard) liveCard.outerHTML = renderProposalCardHtml(updated);
    } else {
      renderMessages();
    }
    renderCanvasProposals();
    flashProposalCards([id]);
    if (action === 'approve') {
      if (updated.kind === 'delete') showToast(`File ${updated.path} dihapus.`, 'ok');
      else if (updated.kind === 'move') showToast(`File dipindahkan ke ${updated.toPath}.`, 'ok');
      else showToast(`Perubahan disimpan ke ${updated.path}`, 'ok');

      if (state.inspectorOpen) {
        loadWorkspaceTree();
        if (state.canvasFilePath === updated.path) {
          if (updated.kind === 'delete') {
            closeCanvasEditor();
          } else if (updated.kind === 'move') {
            openFileInCanvas(updated.toPath);
          } else {
            openFileInCanvas(updated.path);
          }
        }
      }
    } else if (action === 'undo') {
      showToast(`Perubahan pada ${updated.path} berhasil dikembalikan.`, 'ok');
      if (state.inspectorOpen) {
        loadWorkspaceTree();
        if (updated.kind === 'move' && state.canvasFilePath === updated.toPath) {
          openFileInCanvas(updated.path);
        } else if (state.canvasFilePath === updated.path) {
          if (updated.isNewFile) {
            closeCanvasEditor();
          } else {
            openFileInCanvas(updated.path);
          }
        }
      }
    } else {
      showToast(`Usulan perubahan untuk ${updated.path} ditolak.`);
    }
  } catch (err) {
    showToast(err.message, 'err');
  }
}

async function resolveCommand(id, action, triggerBtn = null) {
  const card = triggerBtn?.closest('.command-card');
  if (card) {
    card.querySelectorAll('button').forEach((b) => {
      b.disabled = true;
    });
  }
  try {
    await apiJson(`/api/commands/${id}/${action}`, { method: 'POST' });
  } catch (err) {
    if (card) {
      card.querySelectorAll('button').forEach((b) => {
        b.disabled = false;
      });
    }
    showToast(err.message, 'err');
  }
}

// --- Runtime & Model Manager ---
function toggleProviderFields() {
  const isExt = $('#rtProviderSelect').value === 'external';
  $('#llamaFieldsGroup').hidden = isExt;
  $('#externalFieldsGroup').hidden = !isExt;
}

function populateRuntimeForm() {
  const s = state.settings;
  if (!s) return;
  $('#rtProviderSelect').value = s.provider || 'llama-server';
  $('#rtCtxSize').value = String(s.ctxSize || 8192);
  $('#rtGpuLayers').value = String(s.gpuLayers ?? 99);
  $('#rtCacheType').value = s.cacheTypeK || 'q8_0';
  $('#rtFlashAttn').value = s.flashAttn || 'on';
  $('#rtMmprojOffload').checked = Boolean(s.mmprojOffload);
  $('#extBaseUrl').value = s.externalBaseUrl || 'http://127.0.0.1:11434/v1';
  $('#extModel').value = s.externalModel || '';
  $('#extApiKey').value = s.externalApiKey || '';
  toggleProviderFields();
}

function renderModelsUi() {
  const data = state.modelsData;
  if (!data) return;
  $('#modelsDirLabel').textContent = data.modelsDir;

  const mainModels = data.local.filter((m) => m.kind === 'model');
  const mmprojModels = data.local.filter((m) => m.kind === 'mmproj');

  const modelSel = $('#rtModelSelect');
  modelSel.innerHTML =
    mainModels.length === 0
      ? '<option value="">Belum ada file model .gguf (unduh di bawah)</option>'
      : mainModels
          .map(
            (m) =>
              `<option value="${escapeHtml(m.path)}">${escapeHtml(m.name)} (${m.sizeGb} GB)</option>`
          )
          .join('');
  if (state.settings?.modelPath && mainModels.some((m) => m.path === state.settings.modelPath)) {
    modelSel.value = state.settings.modelPath;
  } else if (mainModels.length > 0) {
    modelSel.value = mainModels[0].path;
  }

  const mmSel = $('#rtMmprojSelect');
  mmSel.innerHTML =
    '<option value="">Nonaktif (hemat memori, khusus teks)</option>' +
    mmprojModels
      .map(
        (m) =>
          `<option value="${escapeHtml(m.path)}">${escapeHtml(m.name)} (${m.sizeGb} GB)</option>`
      )
      .join('');
  if (state.settings?.mmprojPath && mmprojModels.some((m) => m.path === state.settings.mmprojPath)) {
    mmSel.value = state.settings.mmprojPath;
  }

  const localBox = $('#localModelsList');
  if (data.local.length === 0) {
    localBox.innerHTML = `
      <div class="empty-block">
        <h3>Folder models/ masih kosong</h3>
        <p>Unduh salah satu varian GGUF di katalog bawah atau salin file .gguf milikmu ke folder ini.</p>
      </div>`;
  } else {
    localBox.innerHTML = data.local
      .map((m) => {
        const isSelected =
          (m.kind === 'model' && state.settings?.modelPath === m.path) ||
          (m.kind === 'mmproj' && state.settings?.mmprojPath === m.path);
        return `
          <div class="model-row">
            <div class="model-row-info">
              <strong class="mono">${escapeHtml(m.name)}</strong>
              <span class="model-row-meta">${m.sizeGb} GB · ${escapeHtml(m.fitLabel)}${isSelected ? ' · Terpilih' : ''}</span>
            </div>
            <div class="model-row-actions">
              <button type="button" class="btn btn-outline btn-sm" data-select-model="${escapeHtml(m.path)}" data-select-kind="${m.kind}">
                ${isSelected ? 'Terpilih' : 'Pilih'}
              </button>
              <button type="button" class="btn btn-ghost btn-sm" data-delete-model="${escapeHtml(m.name)}">Hapus</button>
            </div>
          </div>
        `;
      })
      .join('');
  }

  // Active downloads
  const dlBox = $('#activeDownloadsList');
  const activeDls = (data.downloads || []).filter((d) => d.status === 'downloading' || d.status === 'error');
  dlBox.innerHTML = activeDls
    .map((d) => {
      if (d.status === 'error') {
        return `<div class="model-row"><div class="model-row-info"><strong class="mono">${escapeHtml(d.filename)}</strong><span class="model-row-meta" style="color: var(--status-err)">Gagal: ${escapeHtml(d.error)}</span></div></div>`;
      }
      const speed = d.speedBps > 0 ? `${(d.speedBps / (1024 * 1024)).toFixed(1)} MB/s` : 'menghubungkan...';
      return `
        <div class="model-row">
          <div class="model-row-info">
            <strong class="mono">${escapeHtml(d.filename)}</strong>
            <span class="model-row-meta mono">${d.percent}% · ${formatBytes(d.downloadedBytes)} / ${formatBytes(d.totalBytes)} · ${speed}</span>
            <div class="meter-track" style="margin-top:6px"><div class="meter-fill" style="width:${d.percent}%"></div></div>
          </div>
          <div class="model-row-actions">
            <button type="button" class="btn btn-danger btn-sm" data-cancel-dl="${escapeHtml(d.filename)}">Batal</button>
          </div>
        </div>
      `;
    })
    .join('');

  // Curated catalog
  const catBox = $('#catalogModelsList');
  catBox.innerHTML = data.catalog
    .map((item) => {
      const downloading = (data.downloads || []).some(
        (d) => d.filename === item.filename && d.status === 'downloading'
      );
      const btnLabel = item.installed ? 'Sudah terunduh' : downloading ? 'Mengunduh...' : `Unduh (${item.sizeGb} GB)`;
      return `
        <div class="model-row">
          <div class="model-row-info">
            <strong>${escapeHtml(item.name)}</strong>
            <span class="model-row-meta">${escapeHtml(item.vramNote)}</span>
          </div>
          <div class="model-row-actions">
            <button
              type="button"
              class="btn ${item.installed ? 'btn-ghost' : 'btn-outline'} btn-sm"
              data-download-url="${escapeHtml(item.url)}"
              data-download-name="${escapeHtml(item.filename)}"
              ${item.installed || downloading ? 'disabled' : ''}
            >${btnLabel}</button>
          </div>
        </div>
      `;
    })
    .join('');
}

function collectRuntimeFormPatch() {
  const cacheType = $('#rtCacheType').value;
  return {
    provider: $('#rtProviderSelect').value,
    modelPath: $('#rtModelSelect').value,
    mmprojPath: $('#rtMmprojSelect').value,
    ctxSize: Number($('#rtCtxSize').value) || 8192,
    gpuLayers: Number($('#rtGpuLayers').value) ?? 99,
    cacheTypeK: cacheType,
    cacheTypeV: cacheType,
    flashAttn: $('#rtFlashAttn').value,
    mmprojOffload: $('#rtMmprojOffload').checked,
    externalBaseUrl: $('#extBaseUrl').value.trim(),
    externalModel: $('#extModel').value.trim(),
    externalApiKey: $('#extApiKey').value
  };
}

async function refreshRuntimeAndModels() {
  try {
    const [health, models] = await Promise.all([apiJson('/api/health'), apiJson('/api/models')]);
    state.runtime = health.runtime;
    state.gpu = health.gpu;
    state.settings = health.settings;
    state.modelsData = models;
    renderGpuAndRuntime();
    populateRuntimeForm();
    renderModelsUi();
    if (state.messages.length === 0) renderMessages();
  } catch (err) {
    showToast(err.message, 'err');
  }
}

// --- Settings Form ---
function syncWebSearchFieldsVisibility() {
  const provider = $('#setWebSearchProvider')?.value || 'auto';
  const needsKey = ['google-cse', 'serper', 'tavily', 'brave'].includes(provider);
  const needsCx = provider === 'google-cse';
  const needsUrl = provider === 'searxng';
  const row = $('#webSearchCredsRow');
  if (row) row.hidden = !(needsKey || needsCx || needsUrl);
  if ($('#webSearchApiKeyField')) $('#webSearchApiKeyField').hidden = !needsKey;
  if ($('#webSearchCxField')) $('#webSearchCxField').hidden = !needsCx;
  if ($('#webSearchBaseUrlField')) $('#webSearchBaseUrlField').hidden = !needsUrl;
}

function populateSettingsForm() {
  const s = state.settings;
  if (!s) return;
  $('#setDefaultWorkspace').value = s.defaultWorkspace || '';
  $('#setSystemPrompt').value = s.systemPrompt || '';
  $('#setTemperature').value = String(s.temperature ?? 0.6);
  $('#setMaxTokens').value = String(s.maxTokens ?? 4096);
  if ($('#setWebSearchProvider')) $('#setWebSearchProvider').value = s.webSearchProvider || 'auto';
  if ($('#setWebSearchApiKey')) $('#setWebSearchApiKey').value = s.webSearchApiKey || '';
  if ($('#setWebSearchCx')) $('#setWebSearchCx').value = s.webSearchCx || '';
  if ($('#setWebSearchBaseUrl')) $('#setWebSearchBaseUrl').value = s.webSearchBaseUrl || '';
  syncWebSearchFieldsVisibility();
}

// --- Modals (Memory & Workspace) ---
function openModal(modalId, triggerEl) {
  state.lastModalTrigger = triggerEl || document.activeElement;
  const el = $(modalId);
  el.hidden = false;
  const firstInput = el.querySelector('input, button');
  if (firstInput) firstInput.focus();
}

function closeModals() {
  const hadOpen =
    !$('#memoryModal').hidden || !$('#workspaceModal').hidden || !$('#commandPaletteModal').hidden;
  $('#memoryModal').hidden = true;
  $('#workspaceModal').hidden = true;
  $('#commandPaletteModal').hidden = true;
  if (hadOpen && state.lastModalTrigger) {
    state.lastModalTrigger.focus();
    state.lastModalTrigger = null;
  }
}

async function loadMemories() {
  const data = await apiJson('/api/memories');
  state.memories = data.memories || [];
  const box = $('#memoryList');
  if (state.memories.length === 0) {
    box.innerHTML = '<p class="muted-text">Belum ada catatan memori. Tambahkan preferensi di atas.</p>';
    return;
  }
  box.innerHTML = state.memories
    .map(
      (m) => `
      <div class="memory-item">
        <span>${escapeHtml(m.content)}</span>
        <button type="button" class="btn btn-ghost btn-sm" data-delete-memory="${escapeHtml(m.id)}">Hapus</button>
      </div>
    `
    )
    .join('');
}

function autoResizeTextarea() {
  const ta = $('#chatInput');
  ta.style.height = 'auto';
  ta.style.height = `${Math.min(180, Math.max(48, ta.scrollHeight))}px`;
}

// --- @ File Mention Popover & Ctrl+K Command Palette ---
function renderMentionList() {
  const box = $('#mentionList');
  const q = ($('#mentionSearchInput')?.value || '').trim().toLowerCase();
  const files = (state.workspaceTreeItems || []).filter((i) => i.type === 'file');
  if (!state.activeChat?.workspacePath) {
    box.innerHTML = '<p class="muted-text" style="padding: 10px;">Pilih folder kerja terlebih dahulu untuk menyisipkan file.</p>';
    return;
  }
  const matches = (q ? files.filter((f) => f.path.toLowerCase().includes(q)) : files).slice(0, 24);
  if (matches.length === 0) {
    box.innerHTML = '<p class="muted-text" style="padding: 10px;">Tidak ada file cocok.</p>';
    return;
  }
  box.innerHTML = matches
    .map((f) => `<button type="button" class="mention-item mono" data-insert-mention="${escapeHtml(f.path)}">@${escapeHtml(f.path)}</button>`)
    .join('');
}

async function openMentionPopover() {
  const pop = $('#mentionPopover');
  if (!pop) return;
  if (!pop.hidden) {
    closeMentionPopover();
    return;
  }
  if (state.activeChat?.workspacePath && state.workspaceTreeItems.length === 0) {
    await loadWorkspaceTree();
  }
  pop.hidden = false;
  $('#mentionSearchInput').value = '';
  renderMentionList();
  $('#mentionSearchInput').focus();
}

function closeMentionPopover() {
  const pop = $('#mentionPopover');
  if (pop) pop.hidden = true;
}

function insertFileMention(relPath) {
  const ta = $('#chatInput');
  const start = ta.selectionStart ?? ta.value.length;
  const end = ta.selectionEnd ?? ta.value.length;
  const snippet = `@${relPath} `;
  ta.value = ta.value.slice(0, start) + snippet + ta.value.slice(end);
  const pos = start + snippet.length;
  ta.setSelectionRange(pos, pos);
  autoResizeTextarea();
  closeMentionPopover();
  ta.focus();
}

function buildPaletteItems(query) {
  const q = String(query || '').trim().toLowerCase();
  const actions = [
    { group: 'Aksi Studio', label: 'Buat Sesi Chat Baru', meta: 'Sesi', run: () => createAndSelectChat() },
    { group: 'Aksi Studio', label: 'Beralih ke Mode Plan (Hanya Baca)', meta: 'Mode', run: () => setAgentMode('plan') },
    { group: 'Aksi Studio', label: 'Beralih ke Mode Act (Eksekusi)', meta: 'Mode', run: () => setAgentMode('act') },
    {
      group: 'Aksi Studio',
      label: state.autoApply ? 'Matikan Auto-tulis' : 'Aktifkan Auto-tulis (Tulis Langsung)',
      meta: 'Mode',
      run: () => {
        if (state.agentMode === 'plan') setAgentMode('act');
        $('#toggleAutoApplyBtn').click();
      }
    },
    {
      group: 'Aksi Studio',
      label: 'Pilih Folder Kerja Proyek',
      meta: 'Workspace',
      run: () => {
        $('#workspacePathInput').value = state.activeChat?.workspacePath || '';
        openModal('#workspaceModal');
      }
    },
    { group: 'Aksi Studio', label: 'Buka Inspector: Files', meta: 'Panel', run: () => { setActiveView('chat'); setInspectorTab('files'); setInspectorOpen(true); } },
    { group: 'Aksi Studio', label: 'Buka Inspector: Changes & Undo', meta: 'Panel', run: () => { setActiveView('chat'); setInspectorTab('changes'); setInspectorOpen(true); } },
    { group: 'Aksi Studio', label: 'Buka Inspector: Terminal', meta: 'Panel', run: () => { setActiveView('chat'); setInspectorTab('terminal'); setInspectorOpen(true); } },
    { group: 'Aksi Studio', label: 'Buka / Tutup Daftar Sesi', meta: 'Panel', run: () => setSessionsOpen(!state.sessionsOpen) },
    { group: 'Aksi Studio', label: 'Ringkas Konteks (Compact)', meta: 'Konteks', run: () => $('#compactBtn').click() },
    { group: 'Aksi Studio', label: 'Kelola Memori Persisten', meta: 'Memori', run: () => $('#memoryBtn').click() },
    { group: 'Aksi Studio', label: 'Buka Runtime & GPU', meta: 'Sistem', run: () => setActiveView('runtime') },
    { group: 'Aksi Studio', label: 'Buka Pengaturan', meta: 'Sistem', run: () => setActiveView('settings') },
    {
      group: 'Aksi Studio',
      label: 'Ganti Tema Gelap / Terang',
      meta: 'Tema',
      run: () => {
        const isDark = document.documentElement.getAttribute('data-theme') !== 'light';
        applyTheme(isDark ? 'light' : 'dark', true);
      }
    }
  ];

  const items = [];
  for (const act of actions) {
    if (!q || act.label.toLowerCase().includes(q) || act.meta.toLowerCase().includes(q)) {
      items.push(act);
    }
  }

  const files = (state.workspaceTreeItems || []).filter((i) => i.type === 'file');
  let fileHits = 0;
  for (const f of files) {
    if (fileHits >= 12) break;
    if (!q || f.path.toLowerCase().includes(q)) {
      fileHits++;
      items.push({
        group: 'File Proyek',
        label: f.path,
        meta: 'Buka',
        mono: true,
        run: () => jumpToFileInInspector(f.path)
      });
    }
  }

  let chatHits = 0;
  for (const c of state.chats || []) {
    if (chatHits >= 8) break;
    if (!q || c.title.toLowerCase().includes(q)) {
      chatHits++;
      items.push({
        group: 'Riwayat Sesi',
        label: c.title,
        meta: formatRelativeTime(c.updatedAt),
        run: () => {
          selectChat(c.id);
          setActiveView('chat');
        }
      });
    }
  }
  return items;
}

function renderCommandPalette() {
  const list = $('#cmdPaletteList');
  const q = $('#cmdPaletteInput').value;
  state.paletteItems = buildPaletteItems(q);
  if (state.paletteIndex >= state.paletteItems.length) state.paletteIndex = 0;

  if (state.paletteItems.length === 0) {
    list.innerHTML = '<div class="empty-block"><h3>Tidak ada hasil</h3><p>Coba kata kunci lain untuk file, sesi, atau aksi.</p></div>';
    return;
  }

  let lastGroup = '';
  const html = [];
  state.paletteItems.forEach((item, idx) => {
    if (item.group !== lastGroup) {
      lastGroup = item.group;
      html.push(`<div class="palette-group-title">${escapeHtml(item.group)}</div>`);
    }
    const sel = idx === state.paletteIndex ? ' selected' : '';
    html.push(`
      <button type="button" class="palette-item${sel}" role="option" aria-selected="${idx === state.paletteIndex}" data-palette-idx="${idx}">
        <span class="palette-item-main${item.mono ? ' mono' : ''}">${escapeHtml(item.label)}</span>
        <span class="palette-item-meta mono">${escapeHtml(item.meta || '')}</span>
      </button>
    `);
  });
  list.innerHTML = html.join('');
}

async function openCommandPalette(triggerEl = null) {
  state.lastModalTrigger = triggerEl || document.activeElement;
  if (state.activeChat?.workspacePath && state.workspaceTreeItems.length === 0) {
    loadWorkspaceTree().then(() => {
      if (!$('#commandPaletteModal').hidden) renderCommandPalette();
    });
  }
  $('#commandPaletteModal').hidden = false;
  const input = $('#cmdPaletteInput');
  input.value = '';
  state.paletteIndex = 0;
  renderCommandPalette();
  input.focus();
}

function executePaletteItem(idx) {
  const item = state.paletteItems[idx];
  if (!item) return;
  closeModals();
  item.run();
}

// --- Event Wiring ---
function bindEvents() {
  $('#collapseSidebarBtn').addEventListener('click', () => setSessionsOpen(false));
  $('#toggleSessionsBtn').addEventListener('click', () => setSessionsOpen(!state.sessionsOpen));

  $('#mobileMenuBtn').addEventListener('click', openMobileSidebar);
  $('#sidebarBackdrop').addEventListener('click', closeMobileSidebar);

  $$('.nav-item[data-view], .rail-btn[data-view]').forEach((btn) => {
    btn.addEventListener('click', () => setActiveView(btn.dataset.view));
  });

  const openInspectorAt = (tab) => {
    setActiveView('chat');
    if (state.inspectorOpen && state.inspectorTab === tab) {
      setInspectorOpen(false);
    } else {
      setInspectorTab(tab);
      setInspectorOpen(true);
    }
  };
  $('#railFilesBtn').addEventListener('click', () => openInspectorAt('files'));
  $('#railChangesBtn').addEventListener('click', () => openInspectorAt('changes'));
  $('#railTerminalBtn').addEventListener('click', () => openInspectorAt('terminal'));
  $('#railCommandBtn').addEventListener('click', (e) => openCommandPalette(e.currentTarget));
  $('#openCommandPaletteBtn').addEventListener('click', (e) => openCommandPalette(e.currentTarget));
  $('#statusPaletteBtn').addEventListener('click', (e) => openCommandPalette(e.currentTarget));
  $('#railThemeToggleBtn').addEventListener('click', () => {
    const isDark = document.documentElement.getAttribute('data-theme') !== 'light';
    applyTheme(isDark ? 'light' : 'dark', true);
  });

  $('#navFilesShortcutBtn').addEventListener('click', () => {
    const hasPending = state.proposals.some((p) => p.status === 'pending');
    setActiveView('chat');
    setInspectorTab(hasPending ? 'changes' : 'files');
    setInspectorOpen(true);
    closeMobileSidebar();
  });

  // Command Palette events
  $('#commandPaletteModal').addEventListener('click', (e) => {
    if (e.target.id === 'commandPaletteModal') closeModals();
  });
  $('#cmdPaletteInput').addEventListener('input', () => {
    state.paletteIndex = 0;
    renderCommandPalette();
  });
  $('#cmdPaletteInput').addEventListener('keydown', (e) => {
    const len = state.paletteItems.length;
    if (e.key === 'ArrowDown' && len > 0) {
      e.preventDefault();
      state.paletteIndex = (state.paletteIndex + 1) % len;
      renderCommandPalette();
    } else if (e.key === 'ArrowUp' && len > 0) {
      e.preventDefault();
      state.paletteIndex = (state.paletteIndex - 1 + len) % len;
      renderCommandPalette();
    } else if (e.key === 'Enter' && len > 0) {
      e.preventDefault();
      executePaletteItem(state.paletteIndex);
    }
  });
  $('#cmdPaletteList').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-palette-idx]');
    if (btn) executePaletteItem(Number(btn.dataset.paletteIdx));
  });

  // @ File Mention Popover events
  $('#mentionFileBtn').addEventListener('click', openMentionPopover);
  $('#closeMentionBtn').addEventListener('click', closeMentionPopover);
  $('#mentionSearchInput').addEventListener('input', renderMentionList);
  $('#mentionSearchInput').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      const first = $('#mentionList [data-insert-mention]');
      if (first) {
        e.preventDefault();
        insertFileMention(first.dataset.insertMention);
      }
    }
  });
  $('#mentionList').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-insert-mention]');
    if (btn) insertFileMention(btn.dataset.insertMention);
  });

  $('#toggleInspectorBtn').addEventListener('click', () => setInspectorOpen(!state.inspectorOpen));
  $('#closeInspectorBtn').addEventListener('click', () => setInspectorOpen(false));
  $('#inspectorBackdrop').addEventListener('click', () => setInspectorOpen(false));
  $('#expandInspectorBtn').addEventListener('click', () => {
    state.inspectorWide = !state.inspectorWide;
    syncInspectorUi();
  });

  $$('.inspector-tab[data-inspector-tab]').forEach((btn) => {
    btn.addEventListener('click', () => setInspectorTab(btn.dataset.inspectorTab));
  });

  $$('#changesFilterGroup .filter-chip').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.changesFilter = btn.dataset.changesFilter || 'all';
      $$('#changesFilterGroup .filter-chip').forEach((el) => {
        const active = el.dataset.changesFilter === state.changesFilter;
        el.classList.toggle('active', active);
        el.setAttribute('aria-pressed', String(active));
      });
      syncAllSlidingPills();
      renderCanvasProposals();
    });
  });

  $('#toggleExpandDiffsBtn').addEventListener('click', () => {
    state.expandAllDiffs = !state.expandAllDiffs;
    renderCanvasProposals();
  });

  $$('#terminalFilterGroup .filter-chip').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.terminalFilter = btn.dataset.terminalFilter || 'all';
      $$('#terminalFilterGroup .filter-chip').forEach((el) => {
        const active = el.dataset.terminalFilter === state.terminalFilter;
        el.classList.toggle('active', active);
        el.setAttribute('aria-pressed', String(active));
      });
      syncAllSlidingPills();
      renderInspectorTerminal();
    });
  });

  $('#filesFilterInput').addEventListener('input', renderWorkspaceTreeList);
  $('#toggleCollapseDirsBtn').addEventListener('click', () => {
    const dirs = (state.workspaceTreeItems || []).filter((i) => i.type === 'dir').map((i) => i.path);
    if (dirs.length === 0) return;
    if (state.collapsedDirs.size > 0) {
      state.collapsedDirs.clear();
      $('#toggleCollapseDirsBtn').title = 'Ciutkan semua folder';
    } else {
      dirs.forEach((d) => state.collapsedDirs.add(d));
      $('#toggleCollapseDirsBtn').title = 'Buka semua folder';
    }
    renderWorkspaceTreeList();
  });
  $('#toggleFocusEditorBtn').addEventListener('click', () => setEditorFocused(!state.editorFocused));
  $('#mentionOpenFileBtn').addEventListener('click', () => {
    if (state.canvasFilePath) insertFileMention(state.canvasFilePath);
  });
  $('#copyCanvasPathBtn').addEventListener('click', async () => {
    if (!state.canvasFilePath) return;
    await navigator.clipboard.writeText(state.canvasFilePath);
    const btn = $('#copyCanvasPathBtn');
    btn.classList.add('is-copied');
    setTimeout(() => btn.classList.remove('is-copied'), 1200);
    showToast(`Path ${state.canvasFilePath} disalin.`, 'ok');
  });
  $('#closeCanvasFileBtn').addEventListener('click', closeCanvasEditor);

  $('#inspectorTerminalList').addEventListener('click', (e) => {
    const copyBtn = e.target.closest('[data-copy-cmd-output]');
    if (copyBtn) {
      copyCommandOutput(copyBtn.dataset.copyCmdOutput, copyBtn);
      return;
    }
    const approveCmdBtn = e.target.closest('[data-approve-command]');
    if (approveCmdBtn) {
      resolveCommand(approveCmdBtn.dataset.approveCommand, 'approve', approveCmdBtn);
      return;
    }
    const rejectCmdBtn = e.target.closest('[data-reject-command]');
    if (rejectCmdBtn) {
      resolveCommand(rejectCmdBtn.dataset.rejectCommand, 'reject', rejectCmdBtn);
    }
  });

  // Drag and keyboard resize for desktop right Inspector
  const resizeHandle = $('#inspectorResizeHandle');
  const setInspectorWidth = (px) => {
    const clamped = Math.min(680, Math.max(320, Math.round(px)));
    state.inspectorWide = false;
    $('#workbenchSplit').style.setProperty('--inspector-width', `${clamped}px`);
    localStorage.setItem('nori_inspector_width', String(clamped));
    syncInspectorUi();
  };
  resizeHandle.addEventListener('pointerdown', (e) => {
    if (isOverlayInspectorViewport()) return;
    e.preventDefault();
    resizeHandle.classList.add('dragging');
    $('#workbenchSplit').classList.add('is-resizing');
    const onMove = (ev) => {
      const rect = $('#workbenchSplit').getBoundingClientRect();
      setInspectorWidth(rect.right - ev.clientX);
    };
    const onUp = () => {
      resizeHandle.classList.remove('dragging');
      $('#workbenchSplit').classList.remove('is-resizing');
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  });
  resizeHandle.addEventListener('keydown', (e) => {
    if (isOverlayInspectorViewport()) return;
    const current = parseInt(getComputedStyle($('#workbenchSplit')).getPropertyValue('--inspector-width'), 10) || 400;
    if (e.key === 'ArrowLeft') {
      e.preventDefault();
      setInspectorWidth(current + 24);
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      setInspectorWidth(current - 24);
    }
  });

  window.addEventListener('resize', () => {
    syncSessionsUi();
    syncInspectorUi();
    syncAllSlidingPills();
  });

  $('#newChatBtn').addEventListener('click', () => createAndSelectChat());

  $('#themeLightBtn').addEventListener('click', () => applyTheme('light', true));
  $('#themeDarkBtn').addEventListener('click', () => applyTheme('dark', true));

  let searchTimer = null;
  $('#historySearchInput').addEventListener('input', (e) => {
    const val = e.target.value.trim();
    const clearBtn = $('#historySearchClearBtn');
    if (clearBtn) clearBtn.hidden = val.length === 0;
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => loadChats(val), 180);
  });

  $('#historySearchClearBtn')?.addEventListener('click', () => {
    $('#historySearchInput').value = '';
    $('#historySearchInput').focus();
    loadChats('');
  });

  $('#historyList').addEventListener('click', async (e) => {
    if (e.target.closest('[data-clear-history-search]')) {
      $('#historySearchInput').value = '';
      $('#historySearchInput').focus();
      await loadChats('');
      return;
    }
    if (e.target.closest('[data-create-chat-empty]')) {
      await createAndSelectChat();
      return;
    }
    const renameBtn = e.target.closest('[data-rename-chat]');
    if (renameBtn) {
      const id = renameBtn.dataset.renameChat;
      const row = renameBtn.closest('.history-item');
      startInlineChatRename(id, row);
      return;
    }
    const delBtn = e.target.closest('[data-delete-chat]');
    if (delBtn) {
      const id = delBtn.dataset.deleteChat;
      const row = delBtn.closest('.history-item');
      try {
        if (row && !prefersReducedMotion()) {
          row.classList.add('is-removing');
          await new Promise((r) => setTimeout(r, 170));
        }
        await apiJson(`/api/chats/${id}`, { method: 'DELETE' });
        await loadChats($('#historySearchInput').value.trim());
        if (state.activeChatId === id) {
          if (state.chats.length > 0) await selectChat(state.chats[0].id);
          else await createAndSelectChat();
        }
        showToast('Percakapan dihapus.');
      } catch (err) {
        row?.classList.remove('is-removing');
        showToast(err.message, 'err');
      }
      return;
    }
    const itemBtn = e.target.closest('[data-chat-id]');
    if (itemBtn && !itemBtn.closest('.history-item.is-renaming')) {
      await selectChat(itemBtn.dataset.chatId);
      setActiveView('chat');
    }
  });

  // Topbar actions
  const openWsModal = (trigger) => {
    $('#workspacePathInput').value = state.activeChat?.workspacePath || '';
    openModal('#workspaceModal', trigger);
  };
  $('#workspacePickTopBtn').addEventListener('click', (e) => openWsModal(e.currentTarget));
  $('#composerFolderBtn').addEventListener('click', (e) => openWsModal(e.currentTarget));
  $('#pickWorkspaceFilesBtn').addEventListener('click', (e) => openWsModal(e.currentTarget));
  $('#composerModelBtn').addEventListener('click', () => setActiveView('runtime'));

  $('#memoryBtn').addEventListener('click', async (e) => {
    openModal('#memoryModal', e.currentTarget);
    await loadMemories();
  });
  $('#closeMemoryModalBtn').addEventListener('click', closeModals);
  $('#closeWorkspaceModalBtn').addEventListener('click', closeModals);
  $('#memoryModal').addEventListener('click', (e) => {
    if (e.target.id === 'memoryModal') closeModals();
  });
  $('#workspaceModal').addEventListener('click', (e) => {
    if (e.target.id === 'workspaceModal') closeModals();
  });

  document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      if ($('#commandPaletteModal').hidden) openCommandPalette();
      else closeModals();
      return;
    }
    if (e.key === 'Escape') {
      closeMentionPopover();
      closeModals();
      closeMobileSidebar();
      if (state.inspectorOpen && isOverlayInspectorViewport()) {
        setInspectorOpen(false, { persist: false });
      }
    }
  });

  $('#addMemoryForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const input = $('#newMemoryInput');
    const text = input.value.trim();
    if (!text) return;
    try {
      await apiJson('/api/memories', { method: 'POST', body: JSON.stringify({ content: text }) });
      input.value = '';
      await loadMemories();
      showToast('Memori disimpan.', 'ok');
    } catch (err) {
      showToast(err.message, 'err');
    }
  });

  $('#memoryList').addEventListener('click', async (e) => {
    const del = e.target.closest('[data-delete-memory]');
    if (!del) return;
    await apiJson(`/api/memories/${del.dataset.deleteMemory}`, { method: 'DELETE' });
    await loadMemories();
  });

  $('#browseFolderBtn').addEventListener('click', async () => {
    try {
      const res = await apiJson('/api/workspace/pick', { method: 'POST' });
      if (res.path) $('#workspacePathInput').value = res.path;
    } catch (err) {
      showToast(err.message, 'err');
    }
  });

  $('#workspaceForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!state.activeChatId) await createAndSelectChat();
    const wsPath = $('#workspacePathInput').value.trim();
    try {
      state.activeChat = await apiJson(`/api/chats/${state.activeChatId}`, {
        method: 'PATCH',
        body: JSON.stringify({ workspacePath: wsPath })
      });
      updateWorkspaceLabels();
      closeModals();
      showToast(wsPath ? `Folder kerja aktif: ${wsPath}` : 'Folder kerja dilepas.', 'ok');
      closeCanvasEditor();
      if (state.inspectorOpen) loadWorkspaceTree();
      if (state.messages.length === 0) renderMessages();
    } catch (err) {
      showToast(err.message, 'err');
    }
  });

  $('#clearWorkspaceBtn').addEventListener('click', () => {
    $('#workspacePathInput').value = '';
    $('#workspaceForm').requestSubmit();
  });

  $('#compactBtn').addEventListener('click', async () => {
    if (!state.activeChatId) return;
    const btn = $('#compactBtn');
    btn.disabled = true;
    btn.textContent = 'Meringkas...';
    try {
      const res = await apiJson(`/api/chats/${state.activeChatId}/compact`, { method: 'POST' });
      state.messages = res.messages;
      state.contextUsage = res.contextUsage;
      updateContextPill();
      renderMessages();
      showToast('Percakapan berhasil diringkas.', 'ok');
    } catch (err) {
      showToast(err.message, 'err');
    } finally {
      btn.disabled = false;
      btn.textContent = 'Compact';
    }
  });

  $('#exportChatBtn').addEventListener('click', () => {
    if (!state.activeChat || state.messages.length === 0) {
      showToast('Belum ada pesan untuk diekspor.');
      return;
    }
    const md = [
      `# ${state.activeChat.title}`,
      '',
      ...state.messages.map((m) => `## ${m.role === 'user' ? 'Pengguna' : 'Nori AI'}\n\n${m.content}\n`)
    ].join('\n');
    const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `${state.activeChat.title.replace(/[^a-zA-Z0-9_-]+/g, '-').slice(0, 40) || 'nori-chat'}.md`;
    a.click();
    URL.revokeObjectURL(a.href);
  });

  // Composer controls
  const bindToggle = (selector, prop) => {
    $(selector).addEventListener('click', (e) => {
      state[prop] = !state[prop];
      e.currentTarget.classList.toggle('active', state[prop]);
      e.currentTarget.setAttribute('aria-pressed', String(state[prop]));
    });
  };
  bindToggle('#toggleWebBtn', 'enableWeb');
  bindToggle('#toggleThinkBtn', 'enableThinking');
  bindToggle('#toggleConciseBtn', 'conciseMode');

  $$('.mode-btn[data-agent-mode]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const next = btn.dataset.agentMode;
      if (state.agentMode === next) return;
      setAgentMode(next);
      showToast(
        next === 'plan'
          ? 'Mode Plan aktif: agent hanya membaca dan menyusun rencana.'
          : 'Mode Act aktif: agent dapat mengusulkan/menerapkan perubahan dan perintah.'
      );
    });
  });

  $('#chatBulkProposalBar').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-bulk-proposal]');
    if (btn) resolveAllProposals(btn.dataset.bulkProposal);
  });

  $('#toggleAutoApplyBtn').addEventListener('click', (e) => {
    state.autoApply = !state.autoApply;
    e.currentTarget.classList.toggle('active', state.autoApply);
    e.currentTarget.setAttribute('aria-pressed', String(state.autoApply));
    syncStatusModePill();
    if (state.autoApply) {
      showToast(
        state.activeChat?.workspacePath
          ? 'Auto-tulis aktif: edit, tulis, dan pindah file langsung disimpan ke folder kerja (hapus file dan perintah terminal tetap butuh persetujuan).'
          : 'Auto-tulis aktif. Pilih folder kerja terlebih dahulu agar tool file bisa dijalankan.'
      );
    }
  });

  $('#attachBtn').addEventListener('click', () => $('#attachFileInput').click());
  $('#attachFileInput').addEventListener('change', (e) => {
    handleFileAttachments(e.target.files);
    e.target.value = '';
  });
  $('#attachmentStrip').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-remove-attach]');
    if (!btn) return;
    state.attachments.splice(Number(btn.dataset.removeAttach), 1);
    renderAttachments();
  });

  $('#chatInput').addEventListener('input', autoResizeTextarea);
  $('#chatInput').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      sendMessage();
    }
  });
  $('#sendBtn').addEventListener('click', () => sendMessage());
  $('#stopStreamBtn').addEventListener('click', async () => {
    if (state.streamAbort) state.streamAbort.abort();
    if (state.activeChatId) {
      await apiJson(`/api/chats/${state.activeChatId}/stop`, { method: 'POST' }).catch(() => {});
    }
  });

  // Delegated clicks inside chat column
  $('#chatColumn').addEventListener('click', async (e) => {
    const starter = e.target.closest('.starter-btn, .mission-card');
    if (starter) {
      if (starter.dataset.missionMode) {
        setAgentMode(starter.dataset.missionMode);
      }
      $('#chatInput').value = starter.dataset.prompt;
      autoResizeTextarea();
      $('#chatInput').focus();
      return;
    }
    if (e.target.closest('#welcomeOpenRuntimeBtn')) {
      setActiveView('runtime');
      return;
    }
    if (e.target.closest('#welcomePickFolderBtn')) {
      openWsModal(e.target.closest('#welcomePickFolderBtn'));
      return;
    }
    if (e.target.closest('#welcomeStartServerBtn')) {
      const btn = e.target.closest('#welcomeStartServerBtn');
      btn.disabled = true;
      btn.textContent = 'Memuat model...';
      try {
        state.runtime = await apiJson('/api/runtime/start', { method: 'POST', body: '{}' });
        renderGpuAndRuntime();
        renderMessages();
        showToast('llama-server aktif dan siap digunakan.', 'ok');
      } catch (err) {
        showToast(err.message, 'err');
        renderMessages();
      }
      return;
    }

    const copyCode = e.target.closest('.copy-code-btn');
    if (copyCode) {
      await navigator.clipboard.writeText(copyCode.dataset.code || '');
      flashCopiedButton(copyCode);
      showToast('Kode disalin ke clipboard.', 'ok');
      return;
    }

    const copyMsg = e.target.closest('[data-copy-msg]');
    if (copyMsg) {
      const found = state.messages.find((m) => m.id === copyMsg.dataset.copyMsg);
      if (found) {
        await navigator.clipboard.writeText(found.content);
        flashCopiedButton(copyMsg);
        showToast('Jawaban disalin ke clipboard.', 'ok');
      }
      return;
    }

    if (e.target.closest('[data-regen]')) {
      sendMessage({ regenerate: true });
      return;
    }

    if (e.target.closest('[data-exec-plan]')) {
      setAgentMode('act');
      sendMessage({
        content:
          'Rencana disetujui. Langsung eksekusi perubahan sekarang tanpa mengulang penjelasan rencana atau meminta saya mengetik lanjutkan.'
      });
      return;
    }

    if (e.target.closest('[data-continue-msg]')) {
      sendMessage({
        content:
          'Lanjutkan persis dari bagian terakhir yang terhenti atau terpotong tanpa mengulang bagian yang sudah selesai.'
      });
      return;
    }

    const jumpBtn = e.target.closest('[data-jump-file]');
    if (jumpBtn) {
      jumpToFileInInspector(jumpBtn.dataset.jumpFile);
      return;
    }
    const copyCmdBtn = e.target.closest('[data-copy-cmd-output]');
    if (copyCmdBtn) {
      copyCommandOutput(copyCmdBtn.dataset.copyCmdOutput, copyCmdBtn);
      return;
    }
    const approveBtn = e.target.closest('[data-approve-proposal]');
    if (approveBtn) {
      resolveProposal(approveBtn.dataset.approveProposal, 'approve');
      return;
    }
    const rejectBtn = e.target.closest('[data-reject-proposal]');
    if (rejectBtn) {
      resolveProposal(rejectBtn.dataset.rejectProposal, 'reject');
      return;
    }
    const undoBtn = e.target.closest('[data-undo-proposal]');
    if (undoBtn) {
      resolveProposal(undoBtn.dataset.undoProposal, 'undo');
      return;
    }
    const approveCmdBtn = e.target.closest('[data-approve-command]');
    if (approveCmdBtn) {
      resolveCommand(approveCmdBtn.dataset.approveCommand, 'approve', approveCmdBtn);
      return;
    }
    const rejectCmdBtn = e.target.closest('[data-reject-command]');
    if (rejectCmdBtn) {
      resolveCommand(rejectCmdBtn.dataset.rejectCommand, 'reject', rejectCmdBtn);
    }
  });

  // File & Canvas view events
  $('#refreshTreeBtn').addEventListener('click', loadWorkspaceTree);
  $('#filesTreeList').addEventListener('click', (e) => {
    const dirBtn = e.target.closest('[data-toggle-dir]');
    if (dirBtn) {
      const dirPath = dirBtn.dataset.toggleDir;
      if (state.collapsedDirs.has(dirPath)) state.collapsedDirs.delete(dirPath);
      else state.collapsedDirs.add(dirPath);
      renderWorkspaceTreeList();
      return;
    }
    const mentionBtn = e.target.closest('[data-mention-file]');
    if (mentionBtn) {
      insertFileMention(mentionBtn.dataset.mentionFile);
      return;
    }
    const row = e.target.closest('[data-open-file]');
    if (row) openFileInCanvas(row.dataset.openFile);
  });
  $('#saveCanvasBtn').addEventListener('click', saveActiveCanvasFile);
  $('#canvasProposals').addEventListener('click', (e) => {
    const jumpBtn = e.target.closest('[data-jump-file]');
    if (jumpBtn) {
      e.preventDefault();
      jumpToFileInInspector(jumpBtn.dataset.jumpFile);
      return;
    }
    const bulkBtn = e.target.closest('[data-bulk-proposal]');
    if (bulkBtn) {
      resolveAllProposals(bulkBtn.dataset.bulkProposal);
      return;
    }
    const approveBtn = e.target.closest('[data-approve-proposal]');
    if (approveBtn) {
      e.preventDefault();
      resolveProposal(approveBtn.dataset.approveProposal, 'approve');
      return;
    }
    const rejectBtn = e.target.closest('[data-reject-proposal]');
    if (rejectBtn) {
      e.preventDefault();
      resolveProposal(rejectBtn.dataset.rejectProposal, 'reject');
      return;
    }
    const undoBtn = e.target.closest('[data-undo-proposal]');
    if (undoBtn) {
      e.preventDefault();
      resolveProposal(undoBtn.dataset.undoProposal, 'undo');
    }
  });

  // Runtime & GPU view events
  $('#rtProviderSelect').addEventListener('change', toggleProviderFields);
  $('#applyGtx1650PresetBtn').addEventListener('click', async () => {
    $('#rtProviderSelect').value = 'llama-server';
    $('#rtCtxSize').value = '8192';
    $('#rtGpuLayers').value = '99';
    $('#rtCacheType').value = 'q8_0';
    $('#rtFlashAttn').value = 'on';
    $('#rtMmprojOffload').checked = false;
    toggleProviderFields();
    state.settings = await apiJson('/api/settings', {
      method: 'PUT',
      body: JSON.stringify(collectRuntimeFormPatch())
    });
    showToast('Preset GPU 4 GB diterapkan (8K ctx, Flash Attn ON, KV q8_0, mmproj di RAM).', 'ok');
  });

  $('#saveRuntimeConfigBtn').addEventListener('click', async () => {
    try {
      state.settings = await apiJson('/api/settings', {
        method: 'PUT',
        body: JSON.stringify(collectRuntimeFormPatch())
      });
      await refreshRuntimeAndModels();
      showToast('Konfigurasi runtime disimpan.', 'ok');
    } catch (err) {
      showToast(err.message, 'err');
    }
  });

  $('#startServerBtn').addEventListener('click', async () => {
    const patch = collectRuntimeFormPatch();
    $('#startServerBtn').disabled = true;
    $('#startServerBtn').textContent = 'Memuat model...';
    try {
      state.runtime = await apiJson('/api/runtime/start', {
        method: 'POST',
        body: JSON.stringify(patch)
      });
      await refreshRuntimeAndModels();
      showToast('llama-server berjalan dan siap melayani.', 'ok');
    } catch (err) {
      await refreshRuntimeAndModels();
      showToast(err.message, 'err');
    }
  });

  $('#stopServerBtn').addEventListener('click', async () => {
    try {
      state.runtime = await apiJson('/api/runtime/stop', { method: 'POST' });
      renderGpuAndRuntime();
      showToast('llama-server dihentikan.');
    } catch (err) {
      showToast(err.message, 'err');
    }
  });

  $('#testExternalBtn').addEventListener('click', async () => {
    const out = $('#extTestResult');
    out.textContent = 'Menguji koneksi...';
    try {
      const res = await apiJson('/api/runtime/test-external', {
        method: 'POST',
        body: JSON.stringify({
          baseUrl: $('#extBaseUrl').value.trim(),
          apiKey: $('#extApiKey').value
        })
      });
      out.textContent = `Terhubung (${res.models.length} model ditemukan).`;
      if (res.models.length > 0 && !$('#extModel').value.trim()) {
        $('#extModel').value = res.models[0];
      }
    } catch (err) {
      out.textContent = `Gagal: ${err.message}`;
    }
  });

  $('#refreshModelsBtn').addEventListener('click', refreshRuntimeAndModels);

  $('#localModelsList').addEventListener('click', async (e) => {
    const sel = e.target.closest('[data-select-model]');
    if (sel) {
      const patch =
        sel.dataset.selectKind === 'mmproj'
          ? { mmprojPath: sel.dataset.selectModel }
          : { modelPath: sel.dataset.selectModel };
      state.settings = await apiJson('/api/settings', { method: 'PUT', body: JSON.stringify(patch) });
      await refreshRuntimeAndModels();
      showToast('Model dipilih.', 'ok');
      return;
    }
    const del = e.target.closest('[data-delete-model]');
    if (del) {
      try {
        await apiJson(`/api/models/${encodeURIComponent(del.dataset.deleteModel)}`, {
          method: 'DELETE'
        });
        await refreshRuntimeAndModels();
        showToast('File model dihapus.');
      } catch (err) {
        showToast(err.message, 'err');
      }
    }
  });

  $('#catalogModelsList').addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-download-url]');
    if (!btn) return;
    try {
      await apiJson('/api/models/download', {
        method: 'POST',
        body: JSON.stringify({ url: btn.dataset.downloadUrl, filename: btn.dataset.downloadName })
      });
      showToast(`Mulai mengunduh ${btn.dataset.downloadName}`, 'ok');
      refreshRuntimeAndModels();
    } catch (err) {
      showToast(err.message, 'err');
    }
  });

  $('#activeDownloadsList').addEventListener('click', async (e) => {
    const cancel = e.target.closest('[data-cancel-dl]');
    if (!cancel) return;
    await apiJson('/api/models/download/cancel', {
      method: 'POST',
      body: JSON.stringify({ filename: cancel.dataset.cancelDl })
    });
    showToast('Unduhan dibatalkan.');
    refreshRuntimeAndModels();
  });

  $('#customDownloadForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const url = $('#customHfUrl').value.trim();
    if (!url) return;
    try {
      await apiJson('/api/models/download', { method: 'POST', body: JSON.stringify({ url }) });
      $('#customHfUrl').value = '';
      showToast('Unduhan model dimulai.', 'ok');
      refreshRuntimeAndModels();
    } catch (err) {
      showToast(err.message, 'err');
    }
  });

  $('#copyLogsBtn').addEventListener('click', async () => {
    await navigator.clipboard.writeText($('#runtimeLogsBox').textContent || '');
    showToast('Log disalin ke clipboard.', 'ok');
  });

  // Settings form
  $('#pickDefaultWorkspaceBtn').addEventListener('click', async () => {
    try {
      const res = await apiJson('/api/workspace/pick', { method: 'POST' });
      if (res.path) $('#setDefaultWorkspace').value = res.path;
    } catch (err) {
      showToast(err.message, 'err');
    }
  });

  $('#setWebSearchProvider')?.addEventListener('change', syncWebSearchFieldsVisibility);

  $('#settingsForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      state.settings = await apiJson('/api/settings', {
        method: 'PUT',
        body: JSON.stringify({
          defaultWorkspace: $('#setDefaultWorkspace').value.trim(),
          systemPrompt: $('#setSystemPrompt').value,
          temperature: Number($('#setTemperature').value) || 0.6,
          maxTokens: Number($('#setMaxTokens').value) || 4096,
          webSearchProvider: $('#setWebSearchProvider')?.value || 'auto',
          webSearchApiKey: $('#setWebSearchApiKey')?.value.trim() || '',
          webSearchCx: $('#setWebSearchCx')?.value.trim() || '',
          webSearchBaseUrl: $('#setWebSearchBaseUrl')?.value.trim() || ''
        })
      });
      showToast('Pengaturan disimpan.', 'ok');
    } catch (err) {
      showToast(err.message, 'err');
    }
  });
}

// --- Background Polling (GPU + Download Progress) ---
function startPolling() {
  if (state.pollTimer) clearInterval(state.pollTimer);
  state.pollTimer = setInterval(async () => {
    try {
      const health = await apiJson('/api/health');
      state.gpu = health.gpu;
      state.runtime = health.runtime;
      renderGpuAndRuntime();

      const hasActiveDl = (state.modelsData?.downloads || []).some((d) => d.status === 'downloading');
      if (state.view === 'runtime' || hasActiveDl) {
        state.modelsData = await apiJson('/api/models');
        renderModelsUi();
      }
    } catch {
      // Ignore transient poll glitches
    }
  }, 3000);
}

function setBootStatus(text) {
  const el = $('#bootStatusText');
  if (el) el.textContent = text;
}

function dismissBootSplash(startedAt) {
  const splash = $('#appBootSplash');
  const shell = $('#appShell');
  const inDesktopHost = Boolean(window.chrome?.webview);
  const minDwell = prefersReducedMotion() ? 0 : inDesktopHost ? 180 : 380;
  const elapsed = Date.now() - startedAt;
  const waitMs = Math.max(0, minDwell - elapsed);

  setTimeout(() => {
    if (shell) {
      shell.classList.remove('studio-entering');
      if (!prefersReducedMotion()) {
        shell.classList.add('studio-ready');
        setTimeout(() => shell.classList.remove('studio-ready'), 620);
      }
    }
    if (splash && !splash.hidden) {
      if (prefersReducedMotion()) {
        splash.hidden = true;
      } else {
        splash.classList.add('is-leaving');
        setTimeout(() => {
          splash.hidden = true;
          splash.classList.remove('is-leaving');
        }, 340);
      }
    }
    syncAllSlidingPills();
  }, waitMs);
}

// --- Init ---
async function init() {
  const bootStartedAt = Date.now();
  const savedTheme = localStorage.getItem('nori_theme');
  applyTheme(savedTheme || 'dark', false);

  const savedWidth = Number(localStorage.getItem('nori_inspector_width'));
  if (Number.isFinite(savedWidth) && savedWidth >= 320 && savedWidth <= 680) {
    $('#workbenchSplit').style.setProperty('--inspector-width', `${savedWidth}px`);
  }
  const savedOpen = localStorage.getItem('nori_inspector_open');
  if (savedOpen !== null && !isOverlayInspectorViewport()) {
    state.inspectorOpen = savedOpen === '1';
  }
  const savedSessions = localStorage.getItem('nori_sessions_open');
  if (savedSessions !== null && !isOverlaySessionsViewport()) {
    state.sessionsOpen = savedSessions === '1';
  }
  syncSessionsUi();
  syncInspectorUi();
  syncStatusModePill();

  bindEvents();
  initInteractiveEffects();

  try {
    setBootStatus('Menghubungkan mesin lokal...');
    const [health, models] = await Promise.all([apiJson('/api/health'), apiJson('/api/models')]);
    state.runtime = health.runtime;
    state.gpu = health.gpu;
    state.settings = health.settings;
    state.modelsData = models;

    if (!savedTheme && state.settings?.theme) {
      applyTheme(state.settings.theme, false);
    }

    renderGpuAndRuntime();
    populateRuntimeForm();
    renderModelsUi();

    setBootStatus('Memuat sesi dan workspace...');
    await loadChats();
    if (state.chats.length > 0) {
      await selectChat(state.chats[0].id);
    } else {
      await createAndSelectChat();
    }
    setBootStatus('Siap');
  } catch (err) {
    showToast(`Gagal memuat aplikasi: ${err.message}`, 'err');
  } finally {
    dismissBootSplash(bootStartedAt);
  }

  startPolling();
}

init();
