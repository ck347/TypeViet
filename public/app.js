const sessionId = crypto.randomUUID ? crypto.randomUUID() : `sess-${Date.now()}`;

const els = {
  statLatency: document.getElementById('stat-latency'),
  statIpc: document.getElementById('stat-ipc'),
  statLm: document.getElementById('stat-lm'),
  statLru: document.getElementById('stat-lru'),
  editorSurface: document.getElementById('editor-surface'),
  committedText: document.getElementById('committed-text'),
  compositionBuffer: document.getElementById('composition-buffer'),
  placeholder: document.getElementById('editor-placeholder'),
  rawBufferDisplay: document.getElementById('raw-buffer-display'),
  candidateFocusLabel: document.getElementById('candidate-focus-label'),
  candidateList: document.getElementById('candidate-list'),
  toggleSpaceMode: document.getElementById('toggle-space-mode'),
  toggleTelexForce: document.getElementById('toggle-telex-force'),
  btnAccentStyle: document.getElementById('btn-accent-style'),
  accentStyleBadge: document.getElementById('accent-style-badge'),
  btnRawMode: document.getElementById('btn-raw-mode'),
  rawBadge: document.getElementById('raw-badge'),
  btnCommit: document.getElementById('btn-commit'),
  btnClear: document.getElementById('btn-clear'),
  btnResetLru: document.getElementById('btn-reset-lru'),
  batchInput: document.getElementById('batch-input'),
  batchOutput: document.getElementById('batch-output'),
  batchLatency: document.getElementById('batch-latency'),
  tokenTable: document.getElementById('token-table'),
};

let currentState = null;
let presetTimer = null;

async function apiPost(url, payload) {
  const t0 = performance.now();
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ sessionId, ...payload }),
  });
  const data = await res.json();
  const ipcMs = performance.now() - t0;
  return { data, ipcMs };
}

function renderImeState(state, ipcMs = null) {
  currentState = state;

  els.committedText.textContent = state.committedText;
  els.rawBufferDisplay.textContent = state.rawBuffer || '(empty)';
  els.placeholder.classList.toggle(
    'hidden',
    Boolean(state.committedText || state.rawBuffer)
  );

  els.statLatency.textContent = `${state.lastLatencyMs.toFixed(2)} ms`;
  if (ipcMs !== null) {
    els.statIpc.textContent = `${ipcMs.toFixed(2)} ms`;
  }
  const lruTotal =
    (state.userDictStats?.unigrams ?? 0) + (state.userDictStats?.bigrams ?? 0);
  els.statLru.textContent = String(lruTotal);

  els.rawBadge.textContent = state.rawMode ? 'ON' : 'OFF';
  els.rawBadge.className = `badge ${state.rawMode ? 'on' : 'off'}`;
  els.toggleSpaceMode.checked = Boolean(state.decodeOnSpace);
  els.toggleTelexForce.checked = state.telexForce !== false;
  const isTrad = state.accentStyle === 'traditional';
  els.accentStyleBadge.textContent = isTrad ? 'Traditional (hòa)' : 'Modern (hoà)';
  els.accentStyleBadge.className = `badge ${isTrad ? 'on' : 'off'}`;

  // Render pre-edit composition buffer with clickable word spans
  els.compositionBuffer.innerHTML = '';
  if (state.rawBuffer) {
    // Reconstruct composition preserving spaces/punctuation between words
    const words = state.words ?? [];
    if (words.length === 0) {
      const span = document.createElement('span');
      span.className = 'comp-word raw-mode';
      span.textContent = state.preEditText;
      els.compositionBuffer.appendChild(span);
    } else {
      // Walk rawBuffer & match tokens or simply render preEditText split cleanly via word boundaries
      // Better: match each word's raw positions from rawBuffer using the same word offsets
      const raw = state.rawBuffer;
      let cursor = 0;
      const wordRe = /(?:https?:\/\/\S+|\S+@\S+|[A-Za-z0-9_]+(?:[._-][A-Za-z0-9_]+)+|[A-Za-zÀ-ỹ]+)/gu;
      let wPtr = 0;
      let match;
      while ((match = wordRe.exec(raw)) !== null) {
        if (match.index > cursor) {
          els.compositionBuffer.appendChild(
            document.createTextNode(raw.slice(cursor, match.index))
          );
        }
        const rawTok = match[0];
        const isPureLetters = /^[A-Za-zÀ-ỹ]+$/u.test(rawTok);
        const hasMixedCamel = /[a-z][A-Z]/.test(rawTok);

        if (isPureLetters && !hasMixedCamel && wPtr < words.length) {
          const w = words[wPtr++];
          const span = document.createElement('span');
          span.className = 'comp-word';
          if (state.rawMode) span.classList.add('raw-mode');
          else if (w.pending) span.classList.add('pending');
          else if (w.pinned) span.classList.add('pinned');
          else if (w.telexForced) span.classList.add('telex-forced');
          if (w.wordIndex === state.focusedWordIndex) span.classList.add('focused');

          span.textContent = w.chosen;
          span.title = `${w.raw} → ${w.chosen}${w.pinned ? ' (pinned)' : w.telexForced ? ' (Telex forced)' : ''}`;
          span.addEventListener('click', (e) => {
            e.stopPropagation();
            focusWord(w.wordIndex);
            els.editorSurface.focus();
          });
          els.compositionBuffer.appendChild(span);
        } else {
          els.compositionBuffer.appendChild(document.createTextNode(rawTok));
        }
        cursor = match.index + rawTok.length;
      }
      if (cursor < raw.length) {
        els.compositionBuffer.appendChild(document.createTextNode(raw.slice(cursor)));
      }
    }
  }

  renderCandidates(state);
}

function renderCandidates(state) {
  const words = state.words ?? [];
  const focused = words.find((w) => w.wordIndex === state.focusedWordIndex);

  if (!focused || state.rawMode) {
    els.candidateFocusLabel.textContent = state.rawMode
      ? 'Raw ASCII mode active (press Esc to resume decoding)'
      : 'Candidates';
    els.candidateList.innerHTML =
      '<span class="empty-candidates">Type a sentence to inspect disambiguation candidates.</span>';
    return;
  }

  els.candidateFocusLabel.textContent = `Word #${focused.wordIndex + 1}: "${focused.raw}" → "${focused.chosen}"${focused.telexForced ? ' (Telex forced)' : ''}`;
  els.candidateList.innerHTML = '';

  focused.candidates.slice(0, 7).forEach((cand, idx) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'cand-btn';
    if (cand.form === focused.chosen) btn.classList.add('active');

    const num = document.createElement('span');
    num.className = 'cand-idx';
    num.textContent = String(idx + 1);

    const word = document.createElement('span');
    word.textContent = cand.form;

    const score = document.createElement('span');
    score.className = 'cand-score';
    score.textContent = cand.score.toFixed(1);

    btn.append(num, word, score);
    btn.addEventListener('click', () => {
      selectCandidate(focused.wordIndex, cand.form);
      els.editorSurface.focus();
    });
    els.candidateList.appendChild(btn);
  });
}

async function sendKey(key, extra = {}) {
  const { data, ipcMs } = await apiPost('/api/ime/key', { key, ...extra });
  renderImeState(data, ipcMs);
}

async function focusWord(wordIndex) {
  const { data, ipcMs } = await apiPost('/api/ime/focus', { wordIndex });
  renderImeState(data, ipcMs);
}

async function selectCandidate(wordIndex, candidate) {
  const { data, ipcMs } = await apiPost('/api/ime/select', {
    wordIndex,
    candidate,
  });
  renderImeState(data, ipcMs);
}

els.editorSurface.addEventListener('keydown', async (e) => {
  // Support Alt+1..7 to pick candidate without blocking typing digits
  if (e.altKey && /^[1-7]$/.test(e.key) && currentState) {
    e.preventDefault();
    const idx = Number(e.key) - 1;
    if (currentState.focusedWordIndex >= 0) {
      await selectCandidate(currentState.focusedWordIndex, idx);
    }
    return;
  }

  if (e.ctrlKey || e.metaKey || e.altKey) return;

  if (
    e.key === ' ' ||
    e.key === 'Tab' ||
    e.key === 'Backspace' ||
    e.key === 'Enter' ||
    e.key === 'Escape'
  ) {
    e.preventDefault();
    if (presetTimer) {
      clearInterval(presetTimer);
      presetTimer = null;
    }
    await sendKey(e.key, { appendNewlineOnEnter: true });
    return;
  }

  if (e.key.length === 1) {
    e.preventDefault();
    if (presetTimer) {
      clearInterval(presetTimer);
      presetTimer = null;
    }
    await sendKey(e.key);
  }
});

els.toggleSpaceMode.addEventListener('change', async () => {
  const { data, ipcMs } = await apiPost('/api/ime/mode', {
    decodeOnSpace: els.toggleSpaceMode.checked,
  });
  renderImeState(data, ipcMs);
  els.editorSurface.focus();
});

els.toggleTelexForce.addEventListener('change', async () => {
  const { data, ipcMs } = await apiPost('/api/ime/mode', {
    telexForce: els.toggleTelexForce.checked,
  });
  renderImeState(data, ipcMs);
  await runBatchDecode();
  els.editorSurface.focus();
});

els.btnAccentStyle.addEventListener('click', async () => {
  const nextStyle =
    currentState?.accentStyle === 'traditional' ? 'modern' : 'traditional';
  const { data, ipcMs } = await apiPost('/api/ime/mode', {
    accentStyle: nextStyle,
  });
  renderImeState(data, ipcMs);
  await runBatchDecode();
  els.editorSurface.focus();
});

els.btnRawMode.addEventListener('click', async () => {
  const nextRaw = !(currentState?.rawMode ?? false);
  const { data, ipcMs } = await apiPost('/api/ime/mode', { rawMode: nextRaw });
  renderImeState(data, ipcMs);
  els.editorSurface.focus();
});

els.btnCommit.addEventListener('click', async () => {
  const { data, ipcMs } = await apiPost('/api/ime/commit', {});
  renderImeState(data, ipcMs);
  els.editorSurface.focus();
});

els.btnClear.addEventListener('click', async () => {
  if (presetTimer) {
    clearInterval(presetTimer);
    presetTimer = null;
  }
  const { data, ipcMs } = await apiPost('/api/ime/reset', {});
  renderImeState(data, ipcMs);
  els.editorSurface.focus();
});

els.btnResetLru.addEventListener('click', async () => {
  await apiPost('/api/user-dict/reset', {});
  const { data, ipcMs } = await apiPost('/api/ime/mode', {});
  renderImeState(data, ipcMs);
});

// Simulated live typing for presets so the dynamic buffer update is visible
document.querySelectorAll('.chip').forEach((chip) => {
  chip.addEventListener('click', async () => {
    const text = chip.getAttribute('data-text') || '';
    if (presetTimer) clearInterval(presetTimer);
    await apiPost('/api/ime/reset', {});
    els.editorSurface.focus();

    let i = 0;
    const full = `${text} `;
    presetTimer = setInterval(async () => {
      if (i >= full.length) {
        clearInterval(presetTimer);
        presetTimer = null;
        return;
      }
      const ch = full[i++];
      await sendKey(ch);
    }, 38);
  });
});

// Batch Decoder & Token Inspector
let batchDebounce = null;
async function runBatchDecode() {
  const text = els.batchInput.value;
  const { data } = await apiPost('/api/decode', {
    text,
    decodeTrailing: true,
    accentStyle: currentState?.accentStyle ?? 'modern',
    telexForce: els.toggleTelexForce?.checked ?? true,
  });

  els.batchOutput.textContent = data.decoded;
  els.batchLatency.textContent = `${data.latencyMs.toFixed(3)} ms`;

  els.tokenTable.innerHTML = '';
  for (const w of data.words) {
    const row = document.createElement('div');
    row.className = 'token-row';

    const raw = document.createElement('span');
    raw.className = 'token-raw';
    raw.textContent = w.raw;

    const chosen = document.createElement('span');
    chosen.className = 'token-chosen';
    chosen.textContent = w.chosen;

    const cands = document.createElement('span');
    cands.className = 'token-cands';
    cands.textContent = w.candidates
      .slice(0, 4)
      .map((c) => `${c.form} (${c.score.toFixed(1)})`)
      .join(' · ');

    row.append(raw, chosen, cands);
    els.tokenTable.appendChild(row);
  }
}

els.batchInput.addEventListener('input', () => {
  clearTimeout(batchDebounce);
  batchDebounce = setTimeout(runBatchDecode, 60);
});

async function init() {
  const statsRes = await fetch('/api/stats');
  const stats = await statsRes.json();
  els.statLm.textContent = `${stats.lm.asciiKeys} keys / ${stats.lm.bigrams + stats.lm.trigrams} n-grams`;

  const { data, ipcMs } = await apiPost('/api/ime/mode', { decodeOnSpace: true });
  renderImeState(data, ipcMs);
  await runBatchDecode();
}

init();
