const express = require('express');
const cors = require('cors');
const multer = require('multer');
const fs = require('fs');
const fsp = require('fs').promises;
const path = require('path');
const axios = require('axios');
const { spawn } = require('child_process');
const pdfParse = require('pdf-parse');
let playwright;
try {
  playwright = require('playwright');
} catch (err) {
  console.warn('Playwright not installed, falling back to Axios for URL fetches.');
}

function inferLanguageFromText(text, fallbackCode = 'en') {
  if (!text || typeof text !== 'string') return fallbackCode || 'en';
  const scriptDetectors = [
    { regex: /[\u0900-\u097F]/, code: 'hi' }, // Devanagari: Hindi, Marathi
    { regex: /[\u0980-\u09FF]/, code: 'bn' }, // Bengali
    { regex: /[\u0A00-\u0A7F]/, code: 'pa' }, // Gurmukhi (Punjabi)
    { regex: /[\u0A80-\u0AFF]/, code: 'gu' }, // Gujarati
    { regex: /[\u0B80-\u0BFF]/, code: 'ta' }, // Tamil
    { regex: /[\u0C00-\u0C7F]/, code: 'te' }, // Telugu
    { regex: /[\u0C80-\u0CFF]/, code: 'kn' }, // Kannada
    { regex: /[\u0D00-\u0D7F]/, code: 'ml' }  // Malayalam
  ];
  for (const detector of scriptDetectors) {
    if (detector.regex.test(text)) {
      return detector.code;
    }
  }
  return fallbackCode || 'en';
}
require('dotenv').config();

const app = express();
const port = process.env.PORT || 3000;

const DATA_DIR = path.join(__dirname, '..', 'data');
const AGENTS_FILE = path.join(DATA_DIR, 'agents.json');
const CONVERSATIONS_FILE = path.join(DATA_DIR, 'conversations.json');
const CALLS_FILE = path.join(DATA_DIR, 'calls.json');
const RAG_DIR = path.join(DATA_DIR, 'rag');
const TEMP_DIR = path.join(__dirname, '..', 'tmp');

const LANGUAGE_CODE_TO_NAME = {
  en: 'English',
  hi: 'Hindi',
  gu: 'Gujarati',
  ta: 'Tamil',
  te: 'Telugu',
  mr: 'Marathi',
  bn: 'Bengali',
  kn: 'Kannada',
  pa: 'Punjabi',
  ml: 'Malayalam'
};

const LANGUAGE_NAME_TO_CODE = Object.fromEntries(
  Object.entries(LANGUAGE_CODE_TO_NAME).map(([code, name]) => [name.toLowerCase(), code])
);

function getTtsBaseUrl() {
  return (process.env.TTS_API_URL || 'http://192.168.0.27:8000').replace(/\/$/, '');
}

let cachedTtsLanguages = null;
let cachedTtsLanguagesAt = 0;
const TTS_LANG_CACHE_TTL = 5 * 60 * 1000; // 5 minutes

async function fetchFastApiLanguages() {
  const fallback = Object.values(LANGUAGE_CODE_TO_NAME);
  const now = Date.now();
  if (cachedTtsLanguages && (now - cachedTtsLanguagesAt) < TTS_LANG_CACHE_TTL) {
    return cachedTtsLanguages;
  }
  try {
    const baseUrl = getTtsBaseUrl();
    const resp = await axios.get(baseUrl + '/languages', { timeout: 10000 });
    let langs = [];
    if (resp && resp.data) {
      if (Array.isArray(resp.data)) {
        langs = resp.data;
      } else if (Array.isArray(resp.data.languages)) {
        langs = resp.data.languages;
      }
    }
    if (!langs.length) {
      cachedTtsLanguages = fallback;
      cachedTtsLanguagesAt = now;
      return fallback;
    }
    cachedTtsLanguages = langs;
    cachedTtsLanguagesAt = now;
    return langs;
  } catch (err) {
    console.error('TTS languages load failed:', err.message || err);
    cachedTtsLanguages = fallback;
    cachedTtsLanguagesAt = now;
    return fallback;
  }
}

if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}
if (!fs.existsSync(TEMP_DIR)) {
  fs.mkdirSync(TEMP_DIR, { recursive: true });
}
if (!fs.existsSync(RAG_DIR)) {
  fs.mkdirSync(RAG_DIR, { recursive: true });
}
if (!fs.existsSync(AGENTS_FILE)) {
  fs.writeFileSync(AGENTS_FILE, '[]', 'utf8');
}
if (!fs.existsSync(CONVERSATIONS_FILE)) {
  fs.writeFileSync(CONVERSATIONS_FILE, '{}', 'utf8');
}
if (!fs.existsSync(CALLS_FILE)) {
  fs.writeFileSync(CALLS_FILE, '[]', 'utf8');
}

app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, '..', 'public')));

const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, TEMP_DIR),
  filename: (req, file, cb) => {
    const unique = Date.now() + '-' + Math.round(Math.random() * 1e9);
    cb(null, unique + path.extname(file.originalname || '.webm'));
  }
});
const upload = multer({ storage });

async function readAgents() {
  const raw = await fsp.readFile(AGENTS_FILE, 'utf8');
  return JSON.parse(raw || '[]');
}

async function writeAgents(agents) {
  await fsp.writeFile(AGENTS_FILE, JSON.stringify(agents, null, 2), 'utf8');
}

async function readConversations() {
  const raw = await fsp.readFile(CONVERSATIONS_FILE, 'utf8');
  return JSON.parse(raw || '{}');
}

async function writeConversations(convos) {
  await fsp.writeFile(CONVERSATIONS_FILE, JSON.stringify(convos, null, 2), 'utf8');
}

async function readCalls() {
  const raw = await fsp.readFile(CALLS_FILE, 'utf8');
  return JSON.parse(raw || '[]');
}

async function writeCalls(calls) {
  await fsp.writeFile(CALLS_FILE, JSON.stringify(calls, null, 2), 'utf8');
}

async function appendCall(entry) {
  const calls = await readCalls();
  calls.push(entry);
  await writeCalls(calls);
}

async function appendConversation(agentId, role, text) {
  const convos = await readConversations();
  if (!convos[agentId]) convos[agentId] = [];
  convos[agentId].push({ role, text, timestamp: Date.now() });
  await writeConversations(convos);
}

async function getRecentMessages(agentId, limit = 6) {
  const convos = await readConversations();
  const all = convos[agentId] || [];
  const recent = all.slice(-limit);
  return recent.map(m => ({ role: m.role, content: m.text }));
}

const NOT_FOUND_MESSAGES = {
  te: 'నేను ఇచ్చిన పత్రాలలో ఈ సమాచారాన్ని కనుగొనలేకపోయాను.',
  hi: 'मुझे दिए गए दस्तावेज़ों में यह जानकारी नहीं मिली।',
  gu: 'મને આપેલ દસ્તાવેજોમાં આ માહિતી મળી નથી.',
  ta: 'வழங்கப்பட்ட ஆவணங்களில் இந்த தகவலை கண்டுபிடிக்க முடியவில்லை.',
  mr: 'मला दिलेल्या दस्तऐवजांमध्ये ही माहिती सापडली नाही.',
  bn: 'প্রদত্ত নথিতে আমি এই তথ্য খুঁজে পাইনি।',
  kn: 'ನನಗೆ ನೀಡಿದ ದಾಖಲೆಗಳಲ್ಲಿ ಈ ಮಾಹಿತಿಯನ್ನು ಕಂಡುಹಿಡಿಯಲು ಸಾಧ್ಯವಾಗಲಿಲ್ಲ.',
  pa: 'ਮੈਨੂੰ ਦਿੱਤੇ ਦਸਤਾਵੇਜ਼ਾਂ ਵਿੱਚ ਇਹ ਜਾਣਕਾਰੀ ਨਹੀਂ ਮਿਲੀ।',
  ml: 'നല്‍കിയ രേഖകളില്‍ ഈ വിവരം കണ്ടെത്താന്‍ കഴിഞ്ഞില്ല.'
};

function normalizeLanguage(value) {
  const fallback = { code: 'en', name: 'English' };
  if (!value) return fallback;
  const trimmed = value.trim();
  if (!trimmed) return fallback;
  const lower = trimmed.toLowerCase();
  if (LANGUAGE_CODE_TO_NAME[lower]) {
    return { code: lower, name: LANGUAGE_CODE_TO_NAME[lower] };
  }
  if (LANGUAGE_NAME_TO_CODE[lower]) {
    const code = LANGUAGE_NAME_TO_CODE[lower];
    return { code, name: LANGUAGE_CODE_TO_NAME[code] || trimmed };
  }
  return fallback;
}

async function fetchHtmlWithPlaywright(targetUrl) {
  if (!playwright || !playwright.chromium) {
    const resp = await axios.get(targetUrl, { timeout: 45000 });
    return typeof resp.data === 'string' ? resp.data : JSON.stringify(resp.data);
  }

  let browser;
  try {
    browser = await playwright.chromium.launch({ headless: true });
    const context = await browser.newContext({ ignoreHTTPSErrors: true });
    const page = await context.newPage();
    await page.goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: 45000 });
    await page.waitForTimeout(1000);
    return await page.content();
  } finally {
    if (browser) {
      await browser.close();
    }
  }
}

async function buildRagContext(question, agentId) {
  const pythonCmd = process.env.PYTHON_CMD || 'python';
  const scriptPath = path.join(__dirname, '..', 'rag_search.py');
  const baseDir = agentId ? path.join(RAG_DIR, agentId) : RAG_DIR;
  const args = [scriptPath, question, baseDir, '10'];
  try {
    const { stdout } = await runCommand(pythonCmd, args, { timeoutMs: 120000 });
    let parsed;
    try {
      parsed = JSON.parse(stdout);
    } catch (e) {
      return '';
    }
    if (!parsed || parsed.ok !== true || !Array.isArray(parsed.results) || !parsed.results.length) {
      return '';
    }
    let combined = '';
    for (const r of parsed.results) {
      const file = r.file || 'document';
      const text = r.text || '';
      if (!text) continue;
      combined += `\n[From ${file}]\n${text}\n`;
    }
    return combined.trim();
  } catch (err) {
    return '';
  }
}

app.get('/api/agents', async (req, res) => {
  try {
    const agents = await readAgents();
    res.json(agents);
  } catch (err) {
    res.status(500).json({ error: 'Failed to read agents' });
  }
});

app.get('/api/calls', async (req, res) => {
  try {
    const calls = await readCalls();
    // newest first
    calls.sort((a, b) => (b.startTime || 0) - (a.startTime || 0));
    res.json(calls);
  } catch (err) {
    res.status(500).json({ error: 'Failed to read calls' });
  }
});

app.get('/api/calls/:id', async (req, res) => {
  try {
    const calls = await readCalls();
    const call = calls.find(c => c.id === req.params.id);
    if (!call) return res.status(404).json({ error: 'Call not found' });
    res.json(call);
  } catch (err) {
    res.status(500).json({ error: 'Failed to read call' });
  }
});

app.post('/api/agents', async (req, res) => {
  try {
    const { name, prompt, voiceStyle, language } = req.body || {};
    if (!name || !prompt) {
      return res.status(400).json({ error: 'name and prompt are required' });
    }
    const agents = await readAgents();
    const id = Date.now().toString();
    const agent = { id, name, prompt, voiceStyle: voiceStyle || 'default', language: language || 'en' };
    agents.push(agent);
    await writeAgents(agents);
    res.json(agent);
  } catch (err) {
    res.status(500).json({ error: 'Failed to create agent' });
  }
});

app.put('/api/agents/:id', async (req, res) => {
  try {
    const { id } = req.params;
    const { name, prompt, voiceStyle, language } = req.body || {};
    const agents = await readAgents();
    const idx = agents.findIndex(a => a.id === id);
    if (idx === -1) return res.status(404).json({ error: 'Agent not found' });
    agents[idx] = {
      ...agents[idx],
      ...(name ? { name } : {}),
      ...(prompt ? { prompt } : {}),
      ...(voiceStyle ? { voiceStyle } : {}),
      ...(language ? { language } : {})
    };
    await writeAgents(agents);
    res.json(agents[idx]);
  } catch (err) {
    res.status(500).json({ error: 'Failed to update agent' });
  }
});

app.delete('/api/agents/:id', async (req, res) => {
  try {
    const { id } = req.params;
    const agents = await readAgents();
    const next = agents.filter(a => a.id !== id);
    if (next.length === agents.length) {
      return res.status(404).json({ error: 'Agent not found' });
    }
    await writeAgents(next);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: 'Failed to delete agent' });
  }
});

function runCommand(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, options);
    let stdout = '';
    let stderr = '';
    const timeoutMs = options.timeoutMs || 120000;
    const timer = setTimeout(() => {
      stderr += `\nCommand timed out after ${timeoutMs}ms`;
      try {
        child.kill('SIGKILL');
      } catch (e) {}
    }, timeoutMs);
    child.stdout.on('data', d => { stdout += d.toString(); });
    child.stderr.on('data', d => { stderr += d.toString(); });
    child.on('close', code => {
      clearTimeout(timer);
      if (code === 0) resolve({ stdout, stderr });
      else reject(new Error(stderr || `Command failed: ${command} ${args.join(' ')}`));
    });
  });
}

async function transcribeWithWhisper(audioPath, language) {
  const pythonCmd = process.env.PYTHON_CMD || 'python';
  const scriptPath = path.join(__dirname, '..', 'stt_faster_whisper.py');
  const args = [scriptPath, audioPath, language || ''];
  const { stdout } = await runCommand(pythonCmd, args, { timeoutMs: 120000 });
  let parsed;
  try {
    parsed = JSON.parse(stdout);
  } catch (e) {
    throw new Error('Failed to parse STT output: ' + e.message);
  }
  if (!parsed || typeof parsed.text !== 'string') {
    throw new Error('STT returned no text');
  }
  return parsed.text.trim();
}

async function chatWithOllama(agentPrompt, userText, historyMessages, ragContext, language) {
  const model = process.env.OLLAMA_MODEL || 'llama3.2:latest';
  const url = process.env.OLLAMA_URL || 'http://localhost:11434/api/chat';
  const messages = [];
  const langInfo = normalizeLanguage(language);
  const langName = langInfo.name;
  const langCode = langInfo.code;
  const langInstruction = langName
    ? `\nAll of your output must be entirely in "${langName}". Translate the document content as needed and do not reply in any other language.`
    : '';
  const notFoundMessage = NOT_FOUND_MESSAGES[langCode] || 'I could not find this in the provided documents.';

  if (ragContext) {
    const systemPrompt = (agentPrompt || '') + '\n\nYou are a retrieval-augmented QA assistant. You must answer the user question using only the provided document context. Do not use outside knowledge. Prefer to quote exact sentences or bullet points from the document whenever possible, rather than summarizing loosely. If the user asks about testimonials, quotes, or examples, list the relevant passages verbatim from the document context. Regardless of the source language, translate or restate the relevant content entirely in the requested language (' + langName + ') so the user never receives an English-only response. Never claim you cannot answer because the context is in English—translate it instead.\nIf the answer is not clearly contained in the context, respond exactly: "' + notFoundMessage + '".' + langInstruction;
    messages.push({ role: 'system', content: systemPrompt });
    messages.push({ role: 'system', content: 'Document context:\n' + ragContext });
    messages.push({
      role: 'user',
      content: 'Using only the document context above, answer this question. Prefer quoting exact sentences or bullet points from the document, especially if the question is about testimonials, quotes, or specific sections. You MUST deliver the entire answer in ' + langName + ', translating the document content if necessary. Do not invent new facts. If the answer is not clearly present, respond exactly: "' + notFoundMessage + '".\n\nQuestion: ' + userText
    });
  } else {
    const systemPrompt = (agentPrompt || '') + langInstruction;
    messages.push({ role: 'system', content: systemPrompt });
    if (Array.isArray(historyMessages) && historyMessages.length) {
      messages.push(...historyMessages);
    }
    messages.push({ role: 'user', content: userText });
  }
  const resp = await axios.post(url, { model, messages, stream: false });
  const data = resp.data;
  if (data && data.message && data.message.content) {
    return data.message.content.trim();
  }
  if (data && data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content) {
    return data.choices[0].message.content.trim();
  }
  return JSON.stringify(data);
}

async function ttsWithFastApi(text, language) {
  const langInfo = normalizeLanguage(language);
  const baseUrl = getTtsBaseUrl();
  const url = baseUrl + '/tts';
  const payload = {
    text: text || '',
    language: langInfo.name,
    format: 'wav'
  };
  try {
    const resp = await axios.post(url, payload, { timeout: 120000, responseType: 'arraybuffer' });
    const contentType = (resp.headers && resp.headers['content-type']) ? resp.headers['content-type'].toLowerCase() : '';

    if (contentType.includes('audio')) {
      return Buffer.from(resp.data);
    }

    let parsed;
    try {
      const textPayload = Buffer.from(resp.data).toString('utf8');
      parsed = JSON.parse(textPayload);
    } catch (jsonErr) {
      console.error('FastAPI TTS JSON parse failed:', jsonErr);
      throw new Error('TTS API returned invalid payload');
    }

    if (parsed && parsed.audio) {
      return Buffer.from(parsed.audio, 'base64');
    }

    if (parsed && parsed.file) {
      const filePath = String(parsed.file);
      const normalized = filePath.startsWith('http') ? filePath : `${baseUrl}/${filePath.replace(/^\/+/, '')}`;
      const audioResp = await axios.get(normalized, { responseType: 'arraybuffer', timeout: 120000 });
      return Buffer.from(audioResp.data);
    }

    console.error('FastAPI TTS response missing audio', parsed);
    throw new Error('TTS API returned no audio');
  } catch (err) {
    console.error('FastAPI TTS failed:', err.message || err);
    throw err;
  }
}

app.get('/api/rag/docs', async (req, res) => {
  try {
    const agentId = req.query.agentId;
    const baseDir = agentId ? path.join(RAG_DIR, agentId) : RAG_DIR;
    let files = [];
    try {
      files = await fsp.readdir(baseDir);
    } catch (e) {
      // If directory does not exist yet, just return empty list
      return res.json([]);
    }
    const ragFiles = files.filter(name => name.toLowerCase().endsWith('.rag.json'));
    res.json(ragFiles.map(name => ({ name })));
  } catch (err) {
    res.status(500).json({ error: 'Failed to list documents' });
  }
});

app.get('/api/tts/languages', async (req, res) => {
  const langs = await fetchFastApiLanguages();
  res.json(langs);
});

const ragStorage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, RAG_DIR),
  filename: (req, file, cb) => {
    const originalName = file.originalname || 'uploaded';
    const ext = path.extname(originalName) || '';
    const base = path.basename(originalName, ext) || 'uploaded';
    const safeBase = base.replace(/[^a-z0-9_\-.]/gi, '_');
    const finalName = safeBase + ext;
    cb(null, finalName);
  }
});

const ragUpload = multer({ storage: ragStorage });

app.post('/api/rag/upload', ragUpload.single('file'), async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ error: 'file is required' });
    }
    const agentId = req.body.agentId;
    const storedPath = req.file.path || path.join(RAG_DIR, req.file.filename);
    console.log('RAG upload received:', req.file.originalname, '->', storedPath);
    // Run indexing synchronously so we know if it succeeded
    const pythonCmd = process.env.PYTHON_CMD || 'python';
    const scriptPath = path.join(__dirname, '..', 'rag_index.py');
    const indexDir = agentId ? path.join(RAG_DIR, agentId) : RAG_DIR;
    if (!fs.existsSync(indexDir)) {
      fs.mkdirSync(indexDir, { recursive: true });
    }
    // Clear existing RAG indices for this agent so only the latest upload is used
    try {
      const existing = await fsp.readdir(indexDir);
      await Promise.all(existing.filter(name => name.toLowerCase().endsWith('.rag.json')).map(name => {
        return fsp.unlink(path.join(indexDir, name)).catch(() => {});
      }));
    } catch (e) {}
    try {
      const { stdout, stderr } = await runCommand(pythonCmd, [scriptPath, storedPath, indexDir], { timeoutMs: 300000 });
      if (stderr) {
        console.error('RAG index stderr:', stderr);
      }
      let parsed;
      try {
        parsed = JSON.parse(stdout);
      } catch (e) {
        console.error('RAG index parse error:', e.message, 'stdout:', stdout);
      }
      if (!parsed || parsed.ok !== true) {
        return res.status(500).json({ error: 'Indexing failed', details: (parsed && parsed.error) || 'Unknown indexing error' });
      }
    } catch (e) {
      console.error('RAG indexing failed:', e.message || e);
      return res.status(500).json({ error: 'Indexing failed', details: e.message || String(e) });
    }

    res.json({ name: req.file.originalname, storedAs: req.file.filename });
  } catch (err) {
    res.status(500).json({ error: 'Failed to upload document', details: err.message });
  }
});

app.post('/api/rag/url', async (req, res) => {
  try {
    const { url, agentId } = req.body || {};
    if (!url) {
      return res.status(400).json({ error: 'url is required' });
    }
    const safeName = url.replace(/[^a-z0-9_\-.]/gi, '_').slice(0, 80) || 'webpage';
    const tempHtmlPath = path.join(TEMP_DIR, safeName + '.html');

    try {
      const html = await fetchHtmlWithPlaywright(url);
      await fsp.writeFile(tempHtmlPath, html, 'utf8');
    } catch (e) {
      return res.status(500).json({ error: 'Failed to fetch URL', details: e.message || String(e) });
    }

    const pythonCmd = process.env.PYTHON_CMD || 'python';
    const scriptPath = path.join(__dirname, '..', 'rag_index.py');
    const indexDir = agentId ? path.join(RAG_DIR, agentId) : RAG_DIR;
    if (!fs.existsSync(indexDir)) {
      fs.mkdirSync(indexDir, { recursive: true });
    }
    // Clear existing RAG indices for this agent so only the latest URL/doc is used
    try {
      const existing = await fsp.readdir(indexDir);
      await Promise.all(existing.filter(name => name.toLowerCase().endsWith('.rag.json')).map(name => {
        return fsp.unlink(path.join(indexDir, name)).catch(() => {});
      }));
    } catch (e) {}
    try {
      const { stdout, stderr } = await runCommand(pythonCmd, [scriptPath, tempHtmlPath, indexDir], { timeoutMs: 300000 });
      if (stderr) {
        console.error('RAG index stderr (url):', stderr);
      }
      let parsed;
      try {
        parsed = JSON.parse(stdout);
      } catch (e) {
        console.error('RAG index parse error (url):', e.message, 'stdout:', stdout);
      }
      if (!parsed || parsed.ok !== true) {
        return res.status(500).json({ error: 'Indexing failed', details: (parsed && parsed.error) || 'Unknown indexing error' });
      }
    } catch (e) {
      console.error('RAG URL indexing failed:', e.message || e);
      return res.status(500).json({ error: 'Indexing failed', details: e.message || String(e) });
    } finally {
      try { await fsp.unlink(tempHtmlPath); } catch (e) {}
    }

    res.json({ name: url, storedAs: safeName + '.html' });
  } catch (err) {
    res.status(500).json({ error: 'Failed to add URL document', details: err.message });
  }
});

app.post('/api/chat', async (req, res) => {
  try {
    const { agentId, text } = req.body || {};
    if (!agentId || !text) {
      return res.status(400).json({ error: 'agentId and text are required' });
    }
    const agents = await readAgents();
    const agent = agents.find(a => a.id === agentId);
    if (!agent) {
      return res.status(404).json({ error: 'Agent not found' });
    }

    const startedAt = Date.now();

    const [history, ragContext] = await Promise.all([
      getRecentMessages(agentId, 6),
      buildRagContext(text, agentId)
    ]);

    const detectedLanguage = inferLanguageFromText(text, agent.language);
    const responseText = await chatWithOllama(agent.prompt, text, history, ragContext, detectedLanguage);

    await appendConversation(agentId, 'user', text);
    await appendConversation(agentId, 'assistant', responseText);

    const durationMs = Date.now() - startedAt;
    const callEntry = {
      id: Date.now().toString(),
      type: 'text',
      agentId: agent.id,
      agentName: agent.name,
      startTime: startedAt,
      durationMs,
      requestText: text,
      responseText,
      language: detectedLanguage,
      summary: (responseText || '').slice(0, 200)
    };
    await appendCall(callEntry);

    res.json({ responseText, ragUsed: !!ragContext });
  } catch (err) {
    console.error('Chat failed:', err.message);
    res.status(500).json({ error: 'Chat failed', details: err.message });
  }
});

app.post('/api/converse', upload.single('audio'), async (req, res) => {
  const cleanup = async (paths) => {
    await Promise.all(paths.map(async p => {
      if (!p) return;
      try { await fsp.unlink(p); } catch (e) {}
    }));
  };

  let audioPath;

  try {
    const agentId = req.body.agentId;
    if (!agentId) {
      return res.status(400).json({ error: 'agentId is required' });
    }
    if (!req.file) {
      return res.status(400).json({ error: 'audio file is required' });
    }
    audioPath = req.file.path;
    const agents = await readAgents();
    const agent = agents.find(a => a.id === agentId);
    if (!agent) {
      return res.status(404).json({ error: 'Agent not found' });
    }

    const startedAt = Date.now();

    const userText = await transcribeWithWhisper(audioPath, agent.language);
    if (!userText) {
      return res.status(500).json({ error: 'Transcription failed' });
    }

    const [history, ragContext] = await Promise.all([
      getRecentMessages(agentId, 6),
      buildRagContext(userText, agentId)
    ]);

    const detectedLanguage = inferLanguageFromText(userText, agent.language);
    const responseText = await chatWithOllama(agent.prompt, userText, history, ragContext, detectedLanguage);

    await appendConversation(agentId, 'user', userText);
    await appendConversation(agentId, 'assistant', responseText);

    let audioBase64 = null;
    try {
      const audioBuffer = await ttsWithFastApi(responseText, detectedLanguage);
      audioBase64 = audioBuffer.toString('base64');
    } catch (e) {
      console.error('TTS failed:', e.message || e);
    }

    await cleanup([audioPath]);

    const durationMs = Date.now() - startedAt;
    const callEntry = {
      id: Date.now().toString(),
      type: 'voice',
      agentId: agent.id,
      agentName: agent.name,
      startTime: startedAt,
      durationMs,
      requestText: userText,
      responseText,
      language: detectedLanguage,
      summary: (responseText || '').slice(0, 200)
    };
    await appendCall(callEntry);

    return res.json({ userText, responseText, ragUsed: !!ragContext, audioBase64 });
  } catch (err) {
    console.error('Conversation failed:', err.message);
    await cleanup([audioPath]);
    res.status(500).json({ error: 'Conversation failed', details: err.message });
  }
});

app.listen(port, () => {
  console.log(`Server listening on http://localhost:${port}`);
});
