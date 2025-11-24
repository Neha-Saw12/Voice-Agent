const agentSelect = document.getElementById('agent-select');
const refreshAgentsBtn = document.getElementById('refresh-agents');
const createAgentBtn = document.getElementById('create-agent');
const agentNameInput = document.getElementById('agent-name');
const agentPromptInput = document.getElementById('agent-prompt');
const agentVoiceInput = document.getElementById('agent-voice');
const agentLangInput = document.getElementById('agent-lang');
const recordingStatus = document.getElementById('recording-status');
const notificationsEl = document.getElementById('notifications');
const playbackEl = document.getElementById('playback');
const activeAgentLabel = document.getElementById('active-agent-label');
const chatHistoryEl = document.getElementById('chat-history');
const chatInputEl = document.getElementById('chat-input');
const sendTextBtn = document.getElementById('send-text');
const startRecordingBtn = document.getElementById('start-recording');
const stopRecordingBtn = document.getElementById('stop-recording');
const navAgents = document.getElementById('nav-agents');
const navRag = document.getElementById('nav-rag');
const navVoices = document.getElementById('nav-voices');
const navSettings = document.getElementById('nav-settings');
const agentPane = document.getElementById('agent-pane');
const ragPane = document.getElementById('rag-pane');
const voicesPane = document.getElementById('voices-pane');
const settingsPane = document.getElementById('settings-pane');
const ragFileInput = document.getElementById('rag-file');
const ragUploadBtn = document.getElementById('rag-upload-btn');
const ragUrlInput = document.getElementById('rag-url');
const ragUrlBtn = document.getElementById('rag-url-btn');

console.log('RAG UI wired:', {
  hasFileInput: !!ragFileInput,
  hasUploadBtn: !!ragUploadBtn
});
const ragDocList = document.getElementById('rag-doc-list');
const ragEmptyNote = document.getElementById('rag-empty-note');

let mediaRecorder = null;
let recordedChunks = [];
let agentsCache = [];
let currentAgentLanguage = null;
let voiceLoopActive = false;
let loopRestartTimer = null;
let currentAudioUrl = null;

function scheduleAutoResume(delay = 250) {
  if (!voiceLoopActive) return;
  if (loopRestartTimer) {
    clearTimeout(loopRestartTimer);
    loopRestartTimer = null;
  }
  loopRestartTimer = setTimeout(() => {
    loopRestartTimer = null;
    if (!voiceLoopActive) return;
    if (mediaRecorder && mediaRecorder.state === 'recording') return;
    startRecording();
  }, delay);
}

async function loadTtsLanguages() {
  try {
    const res = await fetch('/api/tts/languages');
    if (!res.ok) throw new Error('Failed to load TTS languages');
    const payload = await res.json();
    const langs = Array.isArray(payload)
      ? payload
      : (payload && Array.isArray(payload.languages) ? payload.languages : []);

    if (!agentLangInput) return;

    agentLangInput.innerHTML = '';
    if (!langs.length) {
      const opt = document.createElement('option');
      opt.value = '';
      opt.textContent = 'Languages unavailable';
      opt.disabled = true;
      opt.selected = true;
      agentLangInput.appendChild(opt);
      return;
    }

    langs.forEach(lang => {
      const opt = document.createElement('option');
      opt.value = lang;
      opt.textContent = lang;
      agentLangInput.appendChild(opt);
    });
    if (currentAgentLanguage) {
      const match = Array.from(agentLangInput.options).find(opt => opt.value === currentAgentLanguage);
      if (match) match.selected = true;
      else agentLangInput.options[0].selected = true;
    } else {
      agentLangInput.options[0].selected = true;
    }

  } catch (e) {
    console.log('TTS languages load failed:', e.message || e);
  }
}

function formatDuration(ms) {
  const totalSec = Math.floor(ms / 1000);
  const s = totalSec % 60;
  const m = Math.floor(totalSec / 60) % 60;
  const h = Math.floor(totalSec / 3600);
  if (h > 0) return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function formatStartTime(ts) {
  if (!ts) return '';
  const d = new Date(ts);
  return d.toLocaleString();
}

async function loadCalls() {
  const body = document.getElementById('calls-body');
  if (!body) return;
  body.innerHTML = '';
  try {
    const res = await fetch('/api/calls');
    if (!res.ok) throw new Error('Failed to load calls');
    const calls = await res.json();
    (Array.isArray(calls) ? calls : []).forEach(call => {
      const tr = document.createElement('tr');
      const tdStart = document.createElement('td');
      const tdDur = document.createElement('td');
      const tdAgent = document.createElement('td');
      const tdId = document.createElement('td');
      const tdSummary = document.createElement('td');
      tdStart.textContent = formatStartTime(call.startTime);
      tdDur.textContent = formatDuration(call.durationMs || 0);
      tdAgent.textContent = call.agentName || '';
      tdId.textContent = call.id || '';
      tdSummary.textContent = call.summary || '';
      [tdStart, tdDur, tdAgent, tdId, tdSummary].forEach(td => {
        td.style.padding = '4px 6px';
        td.style.borderBottom = '1px solid #111827';
      });
      tr.appendChild(tdStart);
      tr.appendChild(tdDur);
      tr.appendChild(tdAgent);
      tr.appendChild(tdId);
      tr.appendChild(tdSummary);
      body.appendChild(tr);
    });
  } catch (e) {
    console.log('Failed to load calls:', e.message || e);
  }
}

function showToast(type, message) {
  const el = document.createElement('div');
  el.className = 'toast ' + (type === 'error' ? 'error' : 'success');
  el.textContent = message;
  notificationsEl.appendChild(el);
  setTimeout(() => {
    el.remove();
  }, 4000);
}

async function loadAgents() {
  try {
    const res = await fetch('/api/agents');
    if (!res.ok) throw new Error('Failed to load agents');
    const agents = await res.json();
    agentsCache = Array.isArray(agents) ? agents : [];
    agentSelect.innerHTML = '';
    if (!agentsCache.length) {
      const opt = document.createElement('option');
      opt.value = '';
      opt.textContent = 'No agents yet';
      agentSelect.appendChild(opt);
      return;
    }
    const seen = new Set();
    const uniqueAgents = [];
    for (const a of agentsCache) {
      const key = `${a.name || ''}|${a.language || ''}`;
      if (seen.has(key)) continue;
      seen.add(key);
      uniqueAgents.push(a);
    }

    for (const a of uniqueAgents) {
      const opt = document.createElement('option');
      opt.value = a.id;
      opt.textContent = a.name || '';
      agentSelect.appendChild(opt);
    }
    const first = uniqueAgents[0];
    if (first) {
      activeAgentLabel.textContent = first.name;
      currentAgentLanguage = first.language || null;
      loadTtsLanguages();
    }
  } catch (err) {
    showToast('error', err.message || 'Failed to load agents');
  }
}

function setNav(active) {
  [navAgents, navRag, navVoices, navSettings].forEach(n => {
    if (!n) return;
    if (n.id === active) n.classList.add('active');
    else n.classList.remove('active');
  });
  if (active === 'nav-agents') {
    agentPane.style.display = '';
    ragPane.style.display = 'none';
    voicesPane.style.display = 'none';
    settingsPane.style.display = 'none';
  } else if (active === 'nav-rag') {
    agentPane.style.display = 'none';
    ragPane.style.display = '';
    voicesPane.style.display = 'none';
    settingsPane.style.display = 'none';
  } else if (active === 'nav-voices') {
    agentPane.style.display = 'none';
    ragPane.style.display = 'none';
    voicesPane.style.display = '';
    settingsPane.style.display = 'none';
  } else if (active === 'nav-settings') {
    agentPane.style.display = 'none';
    ragPane.style.display = 'none';
    voicesPane.style.display = 'none';
    settingsPane.style.display = '';
  }
}

refreshAgentsBtn.addEventListener('click', () => {
  loadAgents();
});

if (navAgents && navRag) {
  navAgents.addEventListener('click', () => setNav('nav-agents'));
  navRag.addEventListener('click', () => setNav('nav-rag'));
}

if (navVoices) {
  navVoices.addEventListener('click', () => setNav('nav-voices'));
}

if (navSettings) {
  navSettings.addEventListener('click', () => {
    setNav('nav-settings');
    loadCalls();
  });
}

if (ragUrlBtn) {
  ragUrlBtn.addEventListener('click', async () => {
    const urlInput = ragUrlInput && ragUrlInput.value.trim();
    if (!urlInput) {
      showToast('error', 'Enter a website URL');
      return;
    }
    const agentId = agentSelect && agentSelect.value;
    if (!agentId) {
      showToast('error', 'Select an agent before adding a URL');
      return;
    }
    try {
      const res = await fetch('/api/rag/url', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: urlInput, agentId })
      });
      if (!res.ok) {
        const e = await res.json().catch(() => ({}));
        throw new Error(e.error || 'Failed to add URL');
      }
      showToast('success', 'Website added');
      ragUrlInput.value = '';
      loadRagDocs();
    } catch (err) {
      showToast('error', err.message || 'Failed to add URL');
    }
  });
}

createAgentBtn.addEventListener('click', async () => {
  try {
    const name = agentNameInput.value.trim();
    const prompt = agentPromptInput.value.trim();
    const voiceStyle = agentVoiceInput.value.trim();
    const language = agentLangInput.value.trim() || 'en';
    if (!name || !prompt) {
      showToast('error', 'Name and prompt are required');
      return;
    }
    const res = await fetch('/api/agents', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, prompt, voiceStyle, language })
    });
    if (!res.ok) {
      const e = await res.json().catch(() => ({}));
      throw new Error(e.error || 'Failed to create agent');
    }
    await loadAgents();
    showToast('success', 'Agent saved');
  } catch (err) {
    showToast('error', err.message || 'Failed to save agent');
  }
});

agentSelect.addEventListener('change', () => {
  const selected = agentSelect.options[agentSelect.selectedIndex];
  if (selected && selected.value) {
    activeAgentLabel.textContent = selected.textContent;
    const agentId = selected.value;
    const agent = agentsCache.find(a => a.id === agentId);
    if (agent) {
      if (agentNameInput) agentNameInput.value = agent.name || '';
      if (agentLangInput) agentLangInput.value = agent.language || 'en';
      if (agentVoiceInput) agentVoiceInput.value = agent.voiceStyle || '';
      if (agentPromptInput) agentPromptInput.value = agent.prompt || '';
    }
  } else {
    activeAgentLabel.textContent = 'No agent selected';
  }
});

function appendMessage(role, text) {
  const div = document.createElement('div');
  div.className = 'msg ' + (role === 'user' ? 'msg-user' : 'msg-agent');
  const strong = document.createElement('span');
  strong.className = 'msg-role';
  strong.textContent = role === 'user' ? 'You:' : 'Agent:';
  const span = document.createElement('span');
  span.textContent = text;
  div.appendChild(strong);
  div.appendChild(span);
  chatHistoryEl.appendChild(div);
  chatHistoryEl.scrollTop = chatHistoryEl.scrollHeight;
}

async function sendTextMessage() {
  const agentId = agentSelect.value;
  if (!agentId) {
    showToast('error', 'Select an agent first');
    return;
  }
  const text = chatInputEl.value.trim();
  if (!text) return;
  chatInputEl.value = '';
  appendMessage('user', text);
  try {
    const res = await fetch('/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ agentId, text })
    });
    if (!res.ok) {
      const e = await res.json().catch(() => ({}));
      throw new Error(e.error || 'Chat failed');
    }
    const data = await res.json();
    if (data && data.responseText) {
      appendMessage('agent', data.responseText);
    }
  } catch (err) {
    showToast('error', err.message || 'Chat failed');
  }
}

sendTextBtn.addEventListener('click', sendTextMessage);
chatInputEl.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault();
    sendTextMessage();
  }
});

async function startRecording() {
  const agentId = agentSelect.value;
  if (!agentId) {
    showToast('error', 'Select an agent first');
    return;
  }
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    recordedChunks = [];
    mediaRecorder = new MediaRecorder(stream, { mimeType: 'audio/webm' });
    mediaRecorder.ondataavailable = (e) => {
      if (e.data.size > 0) recordedChunks.push(e.data);
    };
    mediaRecorder.onstop = () => {
      stream.getTracks().forEach(t => t.stop());
      sendRecording(agentId).catch(err => {
        showToast('error', err.message || 'Failed to send audio');
      });
    };
    mediaRecorder.start();
    startRecordingBtn.disabled = true;
    stopRecordingBtn.disabled = false;
    recordingStatus.textContent = 'Recording';
  } catch (err) {
    showToast('error', 'Microphone access denied or unavailable');
  }
}

function stopRecording() {
  if (mediaRecorder && mediaRecorder.state !== 'inactive') {
    mediaRecorder.stop();
  }
  startRecordingBtn.disabled = false;
  stopRecordingBtn.disabled = true;
  recordingStatus.textContent = 'Processing';
}

async function sendRecording(agentId) {
  if (!recordedChunks.length) {
    recordingStatus.textContent = 'Idle';
    return;
  }
  const blob = new Blob(recordedChunks, { type: 'audio/webm' });
  const form = new FormData();
  form.append('audio', blob, 'recording.webm');
  form.append('agentId', agentId);

  try {
    const res = await fetch('/api/converse', {
      method: 'POST',
      body: form
    });

    if (!res.ok) {
      const e = await res.json().catch(() => ({}));
      throw new Error(e.error || 'Conversation failed');
    }
    const data = await res.json().catch(() => ({}));
    if (data.userText) {
      appendMessage('user', data.userText);
    }
    if (data.responseText) {
      appendMessage('agent', data.responseText);
    }
    if (data.audioBase64) {
      const audioBytes = Uint8Array.from(atob(data.audioBase64), c => c.charCodeAt(0));
      const blob = new Blob([audioBytes.buffer], { type: 'audio/wav' });
      const url = URL.createObjectURL(blob);
      playbackEl.src = url;
      playbackEl.style.display = 'block';
      playbackEl.play().catch(() => {});
      showToast('success', 'Response ready');
    } else if (data.responseText) {
      showToast('success', 'Received text response');
    } else {
      showToast('error', 'Empty response from agent');
    }
  } catch (err) {
    showToast('error', err.message || 'Conversation failed');
  } finally {
    recordingStatus.textContent = 'Idle';
  }
}

startRecordingBtn.addEventListener('click', startRecording);
stopRecordingBtn.addEventListener('click', stopRecording);

loadAgents();
loadTtsLanguages();

async function loadRagDocs() {
  try {
    const agentId = agentSelect && agentSelect.value;
    const url = agentId ? ('/api/rag/docs?agentId=' + encodeURIComponent(agentId)) : '/api/rag/docs';
    const res = await fetch(url);
    if (!res.ok) throw new Error('Failed to load documents');
    const docs = await res.json();
    ragDocList.innerHTML = '';
    if (!docs.length) {
      if (ragEmptyNote) ragEmptyNote.style.display = '';
      return;
    }
    if (ragEmptyNote) ragEmptyNote.style.display = 'none';
    docs.forEach(d => {
      const li = document.createElement('li');
      li.textContent = d.name || d.storedAs || String(d);
      ragDocList.appendChild(li);
    });
  } catch (err) {
    showToast('error', err.message || 'Failed to load documents');
  }
}

if (ragUploadBtn) {
  ragUploadBtn.addEventListener('click', async () => {
    console.log('RAG upload button clicked');
    const file = ragFileInput && ragFileInput.files && ragFileInput.files[0];
    if (!file) {
      showToast('error', 'Choose a file to upload');
      return;
    }
    const agentId = agentSelect && agentSelect.value;
    if (!agentId) {
      showToast('error', 'Select an agent before uploading documents');
      return;
    }
    const formData = new FormData();
    formData.append('file', file);
    formData.append('agentId', agentId);
    try {
      console.log('Sending /api/rag/upload request');
      const res = await fetch('/api/rag/upload', {
        method: 'POST',
        body: formData
      });
      if (!res.ok) {
        const e = await res.json().catch(() => ({}));
        throw new Error(e.error || 'Upload failed');
      }
      showToast('success', 'Document uploaded');
      ragFileInput.value = '';
      loadRagDocs();
    } catch (err) {
      showToast('error', err.message || 'Upload failed');
    }
  });
}

loadRagDocs();

document.querySelectorAll('.tab').forEach(tab => {
  tab.addEventListener('click', () => {
    const target = tab.getAttribute('data-tab');
    document.querySelectorAll('.tab').forEach(t => t.classList.remove('active'));
    document.querySelectorAll('.tab-panel').forEach(panel => panel.classList.remove('active'));
    tab.classList.add('active');
    const panel = document.getElementById('tab-' + target);
    if (panel) panel.classList.add('active');
  });
});
