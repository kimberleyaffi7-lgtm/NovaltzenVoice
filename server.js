import express from 'express';
import cors from 'cors';
import dotenv from 'dotenv';
import fs from 'fs';
import path from 'path';
import { createServer } from 'http';
import { WebSocketServer, WebSocket } from 'ws';
import { createClient } from '@deepgram/sdk';

dotenv.config();

const PORT = process.env.PORT || 3000;
const DEEPGRAM_API_KEY = process.env.DEEPGRAM_API_KEY;
const ADMIN_EMAIL = process.env.ADMIN_EMAIL || 'admin@voice.ai';
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'AdminPass123!';
const JWT_SECRET = process.env.JWT_SECRET || 'supersecret';
const LLM_API_KEY = process.env.LLM_API_KEY || '';

const deepgram = createClient(DEEPGRAM_API_KEY || 'placeholder_key_configure_in_env');
const app = express();
app.use(cors());
app.use(express.json());
app.use(express.static('public'));

const dataDir = path.join(process.cwd(), 'data');
if (!fs.existsSync(dataDir)) {
    fs.mkdirSync(dataDir, { recursive: true });
}

const CLIENTS_FILE = path.join(dataDir, 'clients.json');
const LOGS_FILE = path.join(dataDir, 'logs.json');
const PROMPTS_FILE = path.join(dataDir, 'prompts.json');
const GUARDRAILS_FILE = path.join(dataDir, 'guardrails.json');
const GATEWAY_FILE = path.join(dataDir, 'gateway.json');
const CACHE_FILE = path.join(dataDir, 'cache.json');

// Generic JSON DB Helpers
function readJsonFile(filePath, fallback = []) {
    try {
        if (!fs.existsSync(filePath)) return fallback;
        const data = fs.readFileSync(filePath, 'utf8');
        return JSON.parse(data);
    } catch (e) {
        console.error(`Error reading ${filePath}`, e);
        return fallback;
    }
}

function writeJsonFile(filePath, data) {
    try {
        const dir = path.dirname(filePath);
        if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(filePath, JSON.stringify(data, null, 2));
    } catch (e) {
        console.error(`Error writing ${filePath}`, e);
    }
}

const getClients = () => readJsonFile(CLIENTS_FILE, []);
const saveClients = (data) => writeJsonFile(CLIENTS_FILE, data);
const getLogs = () => readJsonFile(LOGS_FILE, []);
const saveLogs = (data) => writeJsonFile(LOGS_FILE, data);
const getPrompts = () => readJsonFile(PROMPTS_FILE, []);
const savePrompts = (data) => writeJsonFile(PROMPTS_FILE, data);
const getGuardrails = () => readJsonFile(GUARDRAILS_FILE, []);
const saveGuardrails = (data) => writeJsonFile(GUARDRAILS_FILE, data);
const getGateway = () => readJsonFile(GATEWAY_FILE, { providers: [], settings: {} });
const saveGateway = (data) => writeJsonFile(GATEWAY_FILE, data);
const getCache = () => readJsonFile(CACHE_FILE, []);
const saveCache = (data) => writeJsonFile(CACHE_FILE, data);

// Client Management
function findClient(clientId) {
    const clients = getClients();
    let client = clients.find(c => c.id === clientId);
    if (!client) {
        client = {
            id: clientId || `client_${Date.now()}_${Math.floor(Math.random()*1000)}`,
            name: 'Default Client',
            domain: '*',
            status: 'active',
            requestsCount: 0,
            usageSeconds: 0,
            quotaLimit: 3600,
            ttsModel: 'aura-stella-en',
            llmModel: 'gpt-3.5-turbo',
            systemPrompt: 'You are a helpful AI assistant.',
            vadSensitivity: 0.5,
            endpointingMs: 300,
            utteranceEndMs: 1000,
            createdAt: new Date().toISOString(),
            lastUsedAt: new Date().toISOString()
        };
        clients.push(client);
        saveClients(clients);
    }
    return client;
}

function recordClientUsage(clientId, seconds) {
    const clients = getClients();
    const client = clients.find(c => c.id === clientId);
    if (client) {
        client.usageSeconds = (client.usageSeconds || 0) + seconds;
        client.requestsCount = (client.requestsCount || 0) + 1;
        client.lastUsedAt = new Date().toISOString();
        saveClients(clients);
    }
}

// Audit Logging Engine
function recordAuditLog(entry) {
    const logs = getLogs();
    const newEntry = {
        id: `log_${Date.now()}_${Math.floor(Math.random() * 10000)}`,
        timestamp: new Date().toISOString(),
        ...entry
    };
    logs.unshift(newEntry);
    if (logs.length > 2000) logs.length = 2000;
    saveLogs(logs);
}

// Active Sessions Tracker
const activeSessions = new Map();

// Telemetry Tracker
const telemetryData = { ttfbSamples: [], latencySamples: [], chatLatencySamples: [] };
function recordTelemetry(type, value, clientId) {
    const sample = { value, clientId, timestamp: Date.now() };
    let arr;
    if (type === 'tts') arr = telemetryData.latencySamples;
    else if (type === 'chat') arr = telemetryData.chatLatencySamples;
    else if (type === 'ttfb') arr = telemetryData.ttfbSamples;
    
    if (arr) {
        arr.push(sample);
        if (arr.length > 200) arr.shift();
    }
}

// Token Store
const activeTokens = new Set();

// Semantic Cache Helpers
function getCacheKey(text) {
    return text.toLowerCase().trim().replace(/[^a-z0-9 ]/g, '').substring(0, 100);
}

function checkCache(queryText) {
    const cache = getCache();
    const hash = getCacheKey(queryText);
    const entry = cache.find(c => c.queryHash === hash);
    if (entry) {
        entry.hitCount = (entry.hitCount || 0) + 1;
        entry.lastUsedAt = new Date().toISOString();
        saveCache(cache);
        return { hit: true, response: entry.response };
    }
    return { hit: false };
}

function writeCache(queryText, response, clientId) {
    const cache = getCache();
    const hash = getCacheKey(queryText);
    const entry = cache.find(c => c.queryHash === hash);
    if (entry) {
        entry.response = response;
        entry.hitCount = (entry.hitCount || 0) + 1;
        entry.lastUsedAt = new Date().toISOString();
    } else {
        cache.push({
            queryHash: hash,
            response,
            hitCount: 1,
            lastUsedAt: new Date().toISOString(),
            clientId,
            queryText
        });
    }
    saveCache(cache);
}

// Guardrails Evaluation
function evaluateGuardrails(text) {
    const guardrails = getGuardrails();
    for (const rule of guardrails) {
        if (rule.enabled && rule.pattern) {
            try {
                const regex = new RegExp(rule.pattern, 'i');
                if (regex.test(text)) {
                    return { passed: false, rule: rule.name };
                }
            } catch (e) {
                console.error('Invalid regex in guardrail', rule.pattern);
            }
        }
    }
    return { passed: true };
}

// Static Routes
app.get('/', (req, res) => res.sendFile(path.join(process.cwd(), 'public', 'index.html')));
app.get('/login', (req, res) => res.sendFile(path.join(process.cwd(), 'public', 'admin-react.html')));
app.get('/admin', (req, res) => res.sendFile(path.join(process.cwd(), 'public', 'admin-react.html')));
app.get('/admin.html', (req, res) => res.sendFile(path.join(process.cwd(), 'public', 'admin-react.html')));
app.get('/voice-widget.js', (req, res) => res.sendFile(path.join(process.cwd(), 'public', 'voice-widget.js')));

// Auth Routes
app.post('/api/auth/login', (req, res) => {
    const { email, password } = req.body;
    if (email === ADMIN_EMAIL && password === ADMIN_PASSWORD) {
        const token = `tok_${Date.now()}_${Math.random().toString(36).substring(2)}`;
        activeTokens.add(token);
        recordAuditLog({ event: 'LOGIN_SUCCESS', route: '/api/auth/login', statusCode: 200, ip: req.ip });
        res.json({ token, user: { email } });
    } else {
        recordAuditLog({ event: 'LOGIN_FAILED', route: '/api/auth/login', statusCode: 401, ip: req.ip });
        res.status(401).json({ error: 'Invalid credentials' });
    }
});

app.post('/api/auth/google', (req, res) => {
    const { email, name, picture } = req.body;
    const token = `tok_${Date.now()}_${Math.random().toString(36).substring(2)}`;
    activeTokens.add(token);
    recordAuditLog({ event: 'GOOGLE_OAUTH_LOGIN', route: '/api/auth/google', statusCode: 200, ip: req.ip, details: email });
    res.json({ token, user: { email, name, picture } });
});

app.get('/api/auth/me', (req, res) => {
    const authHeader = req.headers.authorization;
    if (authHeader && authHeader.startsWith('Bearer ')) {
        const token = authHeader.split(' ')[1];
        if (activeTokens.has(token)) {
            return res.json({ user: { email: ADMIN_EMAIL } });
        }
    }
    res.status(401).json({ error: 'Unauthorized' });
});

// Middleware for admin auth
const requireAuth = (req, res, next) => {
    const authHeader = req.headers.authorization;
    if (authHeader && authHeader.startsWith('Bearer ')) {
        const token = authHeader.split(' ')[1];
        if (activeTokens.has(token)) return next();
    }
    res.status(401).json({ error: 'Unauthorized' });
};

// ----------------------------------------------------
// DEEPGRAM AURA VOICE CATALOG & PREVIEW ENDPOINTS
// ----------------------------------------------------
const DEEPGRAM_VOICES = [
  { id: 'aura-stella-en', name: 'Stella', gender: 'Female', accent: 'American', style: 'Calm & Professional', sampleText: 'Hello! I am Stella, your calm and articulate AI voice assistant.' },
  { id: 'aura-asteria-en', name: 'Asteria', gender: 'Female', accent: 'American', style: 'Warm & Conversational', sampleText: 'Hi there! I am Asteria, here to help answer your questions naturally.' },
  { id: 'aura-luna-en', name: 'Luna', gender: 'Female', accent: 'American', style: 'Upbeat & Energetic', sampleText: 'Hey! I am Luna, ready to assist you with enthusiasm today!' },
  { id: 'aura-athena-en', name: 'Athena', gender: 'Female', accent: 'American', style: 'Executive & Clear', sampleText: 'Greetings. I am Athena, providing clear and structured guidance.' },
  { id: 'aura-hera-en', name: 'Hera', gender: 'Female', accent: 'American', style: 'Expressive & Confident', sampleText: 'Hello! I am Hera, delivering confident and engaging communication.' },
  { id: 'aura-orion-en', name: 'Orion', gender: 'Male', accent: 'American', style: 'Authoritative & Clear', sampleText: 'Hello. I am Orion, your authoritative AI voice assistant.' },
  { id: 'aura-arcas-en', name: 'Arcas', gender: 'Male', accent: 'American', style: 'Deep & Resonant', sampleText: 'Welcome. I am Arcas, providing deep and reassuring guidance.' },
  { id: 'aura-perseus-en', name: 'Perseus', gender: 'Male', accent: 'American', style: 'Friendly & Casual', sampleText: 'Hey! I am Perseus, glad to help you out today.' },
  { id: 'aura-angus-en', name: 'Angus', gender: 'Male', accent: 'Irish / British', style: 'Classic & Natural', sampleText: 'Greetings! I am Angus, happy to assist you today.' },
  { id: 'aura-orpheus-en', name: 'Orpheus', gender: 'Male', accent: 'American', style: 'Conversational', sampleText: 'Hello there. I am Orpheus, ready to chat and solve your queries.' }
];

// GET /api/admin/voices - Catalog of all Deepgram Aura voices
app.get('/api/admin/voices', (req, res) => {
  res.json({ voices: DEEPGRAM_VOICES });
});

// POST /api/admin/voices/preview - Live audio preview for any selected Deepgram voice
app.post('/api/admin/voices/preview', async (req, res) => {
  const { model = 'aura-stella-en', text } = req.body || {};
  const voice = DEEPGRAM_VOICES.find(v => v.id === model) || DEEPGRAM_VOICES[0];
  const sampleText = text || voice.sampleText;

  try {
    const response = await deepgram.speak.request(
      { text: sampleText },
      { model: voice.id, encoding: 'mp3' }
    );
    const stream = await response.getStream();
    if (!stream) throw new Error('No audio stream returned');

    res.set({ 'Content-Type': 'audio/mp3', 'Transfer-Encoding': 'chunked' });
    const reader = stream.getReader();
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      res.write(value);
    }
    res.end();
  } catch (err) {
    console.error('[Voice Preview Error]', err);
    res.status(500).json({ error: 'Failed to generate voice preview' });
  }
});

// Health
app.get('/health', (req, res) => {
    res.json({
        status: 'ok',
        service: 'voice-ai-control-plane',
        timestamp: new Date().toISOString(),
        hasApiKey: !!DEEPGRAM_API_KEY,
        activeSessionsCount: activeSessions.size
    });
});

// Client Management APIs
app.get('/api/admin/clients', requireAuth, (req, res) => {
    const clients = getClients();
    const metrics = {
        total: clients.length,
        active: clients.filter(c => c.status === 'active').length,
        blocked: clients.filter(c => c.status === 'blocked').length,
        banned: clients.filter(c => c.status === 'banned').length,
        totalRequests: clients.reduce((acc, c) => acc + (c.requestsCount || 0), 0),
        totalSeconds: clients.reduce((acc, c) => acc + (c.usageSeconds || 0), 0)
    };
    res.json({ clients, metrics });
});

app.post('/api/admin/clients', (req, res) => {
    const clients = getClients();
    const newClient = {
        id: `client_${Date.now().toString(36)}_${Math.random().toString(36).substring(2)}`,
        name: req.body.name || 'New Client',
        domain: req.body.domain || '*',
        status: 'active',
        requestsCount: 0,
        usageSeconds: 0,
        quotaLimit: req.body.quotaLimit || 5000,
        ttsModel: req.body.ttsModel || 'aura-stella-en',
        llmModel: req.body.llmModel || 'auto',
        systemPrompt: req.body.systemPrompt || 'You are a helpful AI voice assistant.',
        vadSensitivity: req.body.vadSensitivity !== undefined ? req.body.vadSensitivity : 0.5,
        endpointingMs: req.body.endpointingMs || 300,
        utteranceEndMs: req.body.utteranceEndMs || 1000,
        createdAt: new Date().toISOString(),
        lastUsedAt: new Date().toISOString()
    };
    clients.push(newClient);
    saveClients(clients);
    recordAuditLog({ clientId: newClient.id, event: 'CLIENT_REGISTERED', route: '/api/admin/clients', statusCode: 201, details: `Registered client ${newClient.name} (${newClient.domain})` });
    res.json(newClient);
});

app.patch('/api/admin/clients/:id', (req, res) => {
    const clients = getClients();
    const idx = clients.findIndex(c => c.id === req.params.id);
    if (idx !== -1) {
        clients[idx] = { ...clients[idx], ...req.body };
        saveClients(clients);
        recordAuditLog({ clientId: req.params.id, event: 'CLIENT_UPDATED', route: `/api/admin/clients/${req.params.id}`, statusCode: 200, details: `Updated client ${clients[idx].name} configuration` });
        res.json(clients[idx]);
    } else {
        res.status(404).json({ error: 'Not found' });
    }
});

app.delete('/api/admin/clients/:id', (req, res) => {
    const clients = getClients();
    const filtered = clients.filter(c => c.id !== req.params.id);
    saveClients(filtered);
    recordAuditLog({ clientId: req.params.id, event: 'CLIENT_DELETED', route: `/api/admin/clients/${req.params.id}`, statusCode: 200, details: `Deleted client ${req.params.id}` });
    res.json({ success: true });
});

// Audit Logs API
app.get('/api/admin/logs', (req, res) => {
    res.json({ logs: getLogs() });
});

// Live Sessions API
app.get('/api/admin/sessions', (req, res) => {
    const sessions = Array.from(activeSessions.entries()).map(([id, s]) => ({
        sessionId: id,
        clientId: s.clientId,
        clientName: s.clientName,
        startTime: s.startTime,
        transcript: s.transcript,
        status: s.status,
        lastActivity: s.lastActivity
    }));
    res.json(sessions);
});

app.post('/api/admin/sessions/:id/terminate', (req, res) => {
    const session = activeSessions.get(req.params.id);
    if (session) {
        session.status = 'terminated';
        if (session.ws && session.ws.readyState === WebSocket.OPEN) {
            session.ws.close();
        }
        recordAuditLog({ clientId: session.clientId, event: 'SESSION_TERMINATED_ADMIN', route: `/api/admin/sessions/${req.params.id}/terminate`, statusCode: 200, details: `Admin terminated call session ${req.params.id}` });
        res.json({ success: true });
    } else {
        res.status(404).json({ error: 'Session not found' });
    }
});

// Prompt Registry APIs
app.get('/api/admin/prompts', (req, res) => {
    res.json(getPrompts());
});

app.post('/api/admin/prompts', (req, res) => {
    const prompts = getPrompts();
    const newPrompt = {
        id: `prompt_${Date.now()}`,
        name: req.body.name,
        version: 1,
        content: req.body.content,
        clientIds: req.body.clientIds || [],
        isGlobal: req.body.isGlobal || false,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
    };
    prompts.push(newPrompt);
    savePrompts(prompts);
    recordAuditLog({ event: 'PROMPT_CREATED', route: '/api/admin/prompts', statusCode: 201, details: `Created prompt template ${newPrompt.name}` });
    res.json(newPrompt);
});

app.patch('/api/admin/prompts/:id', (req, res) => {
    const prompts = getPrompts();
    const prompt = prompts.find(p => p.id === req.params.id);
    if (prompt) {
        if (req.body.content && req.body.content !== prompt.content) {
            prompt.version += 1;
        }
        Object.assign(prompt, req.body, { updatedAt: new Date().toISOString() });
        savePrompts(prompts);
        recordAuditLog({ event: 'PROMPT_UPDATED', route: `/api/admin/prompts/${req.params.id}`, statusCode: 200, details: `Updated prompt template ${prompt.name} to v${prompt.version}` });
        res.json(prompt);
    } else {
        res.status(404).json({ error: 'Not found' });
    }
});

app.post('/api/admin/prompts/:id/deploy', (req, res) => {
    const prompts = getPrompts();
    const prompt = prompts.find(p => p.id === req.params.id);
    if (!prompt) return res.status(404).json({ error: 'Not found' });

    const targetClients = req.body.clientIds || [];
    const clients = getClients();
    let updatedCount = 0;

    clients.forEach(client => {
        if (targetClients.includes('*') || targetClients.includes(client.id)) {
            client.systemPrompt = prompt.content;
            updatedCount++;
        }
    });

    saveClients(clients);
    recordAuditLog({ event: 'PROMPT_DEPLOYED', route: '/api/admin/prompts/deploy', details: `Deployed ${prompt.name} v${prompt.version} to ${updatedCount} clients`, statusCode: 200 });
    res.json({ success: true, updatedCount });
});

// AI Gateway APIs
app.get('/api/admin/gateway', (req, res) => {
    res.json(getGateway());
});

app.patch('/api/admin/gateway', (req, res) => {
    const gateway = getGateway();
    if (req.body.providers) gateway.providers = req.body.providers;
    if (req.body.settings) gateway.settings = { ...gateway.settings, ...req.body.settings };
    if (req.body.defaultModel) gateway.defaultModel = req.body.defaultModel;
    if (req.body.fallbackEnabled !== undefined) gateway.fallbackEnabled = req.body.fallbackEnabled;
    if (req.body.semanticCacheEnabled !== undefined) gateway.semanticCacheEnabled = req.body.semanticCacheEnabled;
    
    saveGateway(gateway);
    recordAuditLog({ event: 'GATEWAY_UPDATED', route: '/api/admin/gateway', statusCode: 200, details: 'Updated LLM provider routing & fallback configuration' });
    res.json(gateway);
});

// POST /api/admin/gateway/ping - AI Ping & Health Check for an LLM provider
app.post('/api/admin/gateway/ping', async (req, res) => {
    const { providerId } = req.body || {};
    const gateway = getGateway();
    const provider = gateway.providers.find(p => p.id === providerId);

    if (!provider) {
        return res.status(404).json({ error: 'Provider not found' });
    }

    const apiKey = process.env[provider.apiKeyEnv] || LLM_API_KEY;
    const baseUrl = provider.baseUrl.endsWith('/v1') ? provider.baseUrl : `${provider.baseUrl.replace(/\/+$/, '')}/v1`;
    const startTime = Date.now();

    try {
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 6000);

        const response = await fetch(`${baseUrl}/models`, {
            headers: apiKey ? { 'Authorization': `Bearer ${apiKey}` } : {},
            signal: controller.signal
        });
        clearTimeout(timeout);

        const latencyMs = Date.now() - startTime;
        const isOnline = response.status >= 200 && response.status < 500;
        const statusStr = isOnline ? (latencyMs < 1000 ? 'Online' : 'Degraded') : 'Offline';

        recordAuditLog({
            event: 'LLM_PROVIDER_PINGED',
            route: '/api/admin/gateway/ping',
            statusCode: response.status,
            latencyMs,
            details: `Pinged ${provider.name}: ${statusStr} (${latencyMs}ms)`
        });

        res.json({
            providerId,
            name: provider.name,
            status: statusStr,
            latencyMs,
            statusCode: response.status,
            timestamp: new Date().toISOString()
        });
    } catch (err) {
        const latencyMs = Date.now() - startTime;
        recordAuditLog({
            event: 'LLM_PROVIDER_PING_FAILED',
            route: '/api/admin/gateway/ping',
            statusCode: 504,
            latencyMs,
            details: `Ping failed for ${provider.name}: ${err?.message || 'Timeout'}`
        });

        res.json({
            providerId,
            name: provider.name,
            status: 'Offline',
            latencyMs,
            error: err?.message || 'Connection timeout',
            timestamp: new Date().toISOString()
        });
    }
});

// POST /api/admin/gateway/models - Dynamically fetch & acquire available models for a provider
app.post('/api/admin/gateway/models', async (req, res) => {
    const { providerId } = req.body || {};
    const gateway = getGateway();
    const idx = gateway.providers.findIndex(p => p.id === providerId);

    if (idx === -1) {
        return res.status(404).json({ error: 'Provider not found' });
    }

    const provider = gateway.providers[idx];
    const apiKey = process.env[provider.apiKeyEnv] || LLM_API_KEY;
    const baseUrl = provider.baseUrl.endsWith('/v1') ? provider.baseUrl : `${provider.baseUrl.replace(/\/+$/, '')}/v1`;

    try {
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 10000);

        const response = await fetch(`${baseUrl}/models`, {
            headers: apiKey ? { 'Authorization': `Bearer ${apiKey}` } : {},
            signal: controller.signal
        });
        clearTimeout(timeout);

        if (!response.ok) {
            throw new Error(`HTTP ${response.status} ${response.statusText}`);
        }

        const data = await response.json();
        let acquiredModels = [];

        if (Array.isArray(data.data)) {
            acquiredModels = data.data.map(m => m.id).slice(0, 15);
        } else if (Array.isArray(data.models)) {
            acquiredModels = data.models.map(m => m.id || m.name || m).slice(0, 15);
        } else if (Array.isArray(data)) {
            acquiredModels = data.map(m => m.id || m.name || m).slice(0, 15);
        }

        if (acquiredModels.length === 0) {
            acquiredModels = provider.models;
        } else {
            if (provider.models.includes('auto') && !acquiredModels.includes('auto')) {
                acquiredModels.unshift('auto');
            }
        }

        gateway.providers[idx].models = acquiredModels;
        saveGateway(gateway);

        recordAuditLog({
            event: 'LLM_MODELS_ACQUIRED',
            route: '/api/admin/gateway/models',
            statusCode: 200,
            details: `Acquired ${acquiredModels.length} models for ${provider.name}`
        });

        res.json({
            success: true,
            providerId,
            name: provider.name,
            models: acquiredModels,
            acquiredCount: acquiredModels.length
        });
    } catch (err) {
        console.warn(`[Acquire Models Error] ${provider.name}:`, err?.message);
        res.status(500).json({
            error: `Failed to acquire models from ${provider.name}`,
            details: err?.message || 'Connection failed',
            currentModels: provider.models
        });
    }
});

// Guardrails APIs
app.get('/api/admin/guardrails', (req, res) => {
    res.json(getGuardrails());
});

app.post('/api/admin/guardrails', (req, res) => {
    const guardrails = getGuardrails();
    const rule = {
        id: `guard_${Date.now()}`,
        name: req.body.name,
        type: req.body.type,
        pattern: req.body.pattern,
        description: req.body.description,
        enabled: req.body.enabled !== false,
        createdAt: new Date().toISOString()
    };
    guardrails.push(rule);
    saveGuardrails(guardrails);
    recordAuditLog({ event: 'GUARDRAIL_CREATED', route: '/api/admin/guardrails', statusCode: 201, details: `Created guardrail rule ${rule.name}` });
    res.json(rule);
});

app.patch('/api/admin/guardrails/:id', (req, res) => {
    const guardrails = getGuardrails();
    const idx = guardrails.findIndex(g => g.id === req.params.id);
    if (idx !== -1) {
        guardrails[idx] = { ...guardrails[idx], ...req.body };
        saveGuardrails(guardrails);
        recordAuditLog({ event: 'GUARDRAIL_UPDATED', route: `/api/admin/guardrails/${req.params.id}`, statusCode: 200, details: `Updated guardrail rule ${guardrails[idx].name}` });
        res.json(guardrails[idx]);
    } else {
        res.status(404).json({ error: 'Not found' });
    }
});

app.delete('/api/admin/guardrails/:id', (req, res) => {
    const guardrails = getGuardrails();
    const rule = guardrails.find(g => g.id === req.params.id);
    saveGuardrails(guardrails.filter(g => g.id !== req.params.id));
    recordAuditLog({ event: 'GUARDRAIL_DELETED', route: `/api/admin/guardrails/${req.params.id}`, statusCode: 200, details: `Deleted guardrail rule ${rule?.name || req.params.id}` });
    res.json({ success: true });
});

// VAD Settings Endpoint
app.post('/api/admin/vad', (req, res) => {
    const { vadSensitivity, endpointingMs, utteranceEndMs } = req.body || {};
    const clients = getClients();
    clients.forEach(c => {
        if (vadSensitivity !== undefined) c.vadSensitivity = parseFloat(vadSensitivity);
        if (endpointingMs !== undefined) c.endpointingMs = parseInt(endpointingMs);
        if (utteranceEndMs !== undefined) c.utteranceEndMs = parseInt(utteranceEndMs);
    });
    saveClients(clients);
    recordAuditLog({ event: 'VAD_SETTINGS_UPDATED', route: '/api/admin/vad', statusCode: 200, details: `Updated global VAD sensitivity ${vadSensitivity}, endpointing ${endpointingMs}ms` });
    res.json({ success: true });
});

// Semantic Cache APIs
app.get('/api/admin/cache', requireAuth, (req, res) => {
    res.json(getCache());
});

app.delete('/api/admin/cache', requireAuth, (req, res) => {
    saveCache([]);
    res.json({ success: true });
});

// Voice Telemetry API
const percentile = (arr, p) => {
    if (arr.length === 0) return 0;
    const sorted = [...arr].sort((a, b) => a.value - b.value);
    const pos = (sorted.length - 1) * p;
    const base = Math.floor(pos);
    const rest = pos - base;
    if (sorted[base + 1] !== undefined) {
        return sorted[base].value + rest * (sorted[base + 1].value - sorted[base].value);
    } else {
        return sorted[base].value;
    }
};

const getStats = (samples) => {
    if (samples.length === 0) return { avg: 0, p95: 0, p99: 0, samples: [] };
    const sum = samples.reduce((a, b) => a + b.value, 0);
    return {
        avg: sum / samples.length,
        p95: percentile(samples, 0.95),
        p99: percentile(samples, 0.99),
        samples: samples.slice(-20)
    };
};

app.get('/api/admin/telemetry', requireAuth, (req, res) => {
    res.json({
        ttfb: getStats(telemetryData.ttfbSamples),
        chatLatency: getStats(telemetryData.chatLatencySamples),
        ttsLatency: getStats(telemetryData.latencySamples)
    });
});

// TTS Endpoint
app.post('/api/tts', async (req, res) => {
    const startTime = Date.now();
    const { text, clientId } = req.body;
    const client = findClient(clientId);
    
    if (client.status !== 'active') {
        return res.status(403).json({ error: 'Client not active' });
    }
    
    const requestedModel = req.body.model || client.ttsModel || 'aura-stella-en';
    
    try {
        const response = await deepgram.speak.request(
            { text },
            { model: requestedModel, encoding: 'mp3' }
        );
        
        const stream = await response.getStream();
        if (!stream) throw new Error('No stream returned');
        
        const ttfbMs = Date.now() - startTime;
        recordTelemetry('ttfb', ttfbMs, clientId);
        
        res.set({
            'Content-Type': 'audio/mp3',
            'Transfer-Encoding': 'chunked'
        });
        
        const reader = stream.getReader();
        let bytesGenerated = 0;
        
        while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            bytesGenerated += value.length;
            res.write(value);
        }
        res.end();
        
        const latencyMs = Date.now() - startTime;
        recordTelemetry('tts', latencyMs, clientId);
        
        recordAuditLog({
            clientId,
            event: 'TTS_GENERATED',
            route: '/api/tts',
            statusCode: 200,
            latencyMs,
            ttfbMs,
            details: `Audio bytes: ${bytesGenerated}`
        });
        
        recordClientUsage(clientId, Math.ceil(latencyMs / 1000));
    } catch (err) {
        console.error('TTS error', err);
        res.status(500).json({ error: 'TTS failed' });
    }
});

// Chat Endpoint
app.post('/api/chat', async (req, res) => {
    const startTime = Date.now();
    const { message, clientId } = req.body;
    
    // 1. Client gatekeeping
    const client = findClient(clientId);
    if (client.status !== 'active') {
        return res.status(403).json({ error: 'Client not active' });
    }
    if (client.usageSeconds >= client.quotaLimit) {
        return res.status(402).json({ error: 'Quota exceeded' });
    }

    // 2. Semantic Cache
    const cacheResult = checkCache(message);
    if (cacheResult.hit) {
        recordAuditLog({ clientId, event: 'CACHE_HIT', route: '/api/chat', statusCode: 200, userPrompt: message });
        return res.json({ reply: cacheResult.response, cached: true, latencyMs: Date.now() - startTime, clientStatus: client.status });
    }

    // 3. Evaluate Guardrails (User)
    const userGuard = evaluateGuardrails(message);
    if (!userGuard.passed) {
        recordAuditLog({ clientId, event: 'GUARDRAIL_BLOCKED', route: '/api/chat', statusCode: 400, details: userGuard.rule, userPrompt: message });
        return res.status(400).json({ error: `Message blocked by rule: ${userGuard.rule}` });
    }

    // 4 & 5. Call LLM Gateway
    let reply = 'I am unable to process that right now.';
    let modelUsed = 'unknown';
    let ttfbMs = 0;
    
    try {
        const gateway = getGateway();
        const providers = gateway.providers.filter(p => p.enabled).sort((a, b) => a.priority - b.priority);
        const systemPrompt = client.systemPrompt || 'You are a helpful, friendly AI voice assistant. Keep responses brief (1-3 sentences).';
        
        // Real LLM Gateway: iterate providers by priority
        const llmStartTime = Date.now();
        let llmSuccess = false;

        for (const provider of providers) {
            const apiKey = process.env[provider.apiKeyEnv] || LLM_API_KEY;
            if (!apiKey) continue;

            const providerModels = provider.models && provider.models.length > 0 ? provider.models : [client.llmModel || 'auto', 'DeepSeek-V4-Flash'];
            const baseUrl = provider.baseUrl.endsWith('/v1') ? provider.baseUrl : `${provider.baseUrl.replace(/\/+$/, '')}/v1`;

            for (const targetModel of providerModels) {
                try {
                    const controller = new AbortController();
                    const timeout = setTimeout(() => controller.abort(), provider.timeoutMs || 30000);

                    const response = await fetch(`${baseUrl}/chat/completions`, {
                        method: 'POST',
                        headers: { 'Authorization': `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
                        body: JSON.stringify({
                            model: targetModel,
                            messages: [
                                { role: 'system', content: systemPrompt },
                                { role: 'user', content: message }
                            ],
                            max_tokens: 200
                        }),
                        signal: controller.signal
                    });
                    clearTimeout(timeout);

                    ttfbMs = Date.now() - llmStartTime;
                    recordTelemetry('ttfb', ttfbMs, clientId);

                    const data = await response.json();
                    if (data.choices?.[0]?.message?.content) {
                        reply = data.choices[0].message.content;
                        modelUsed = targetModel;
                        llmSuccess = true;
                        break;
                    }
                } catch (providerErr) {
                    console.warn(`[LLM ${provider.name} (${targetModel})] Error:`, providerErr?.message);
                }
            }
            if (llmSuccess) break;
        }

        // Direct fallback if no gateway providers worked
        if (!llmSuccess && LLM_API_KEY) {
            const rawBaseUrl = process.env.LLM_BASE_URL || 'https://api.hcnsec.cn/v1';
            const baseUrl = rawBaseUrl.endsWith('/v1') ? rawBaseUrl : `${rawBaseUrl.replace(/\/+$/, '')}/v1`;
            const fallbackModel = client.llmModel || process.env.LLM_MODEL || 'DeepSeek-V4-Flash';
            try {
                const response = await fetch(`${baseUrl}/chat/completions`, {
                    method: 'POST',
                    headers: { 'Authorization': `Bearer ${LLM_API_KEY}`, 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        model: fallbackModel,
                        messages: [
                            { role: 'system', content: systemPrompt },
                            { role: 'user', content: message }
                        ],
                        max_tokens: 200
                    })
                });
                ttfbMs = Date.now() - llmStartTime;
                const data = await response.json();
                if (data.choices?.[0]?.message?.content) {
                    reply = data.choices[0].message.content;
                    modelUsed = fallbackModel;
                }
            } catch (fallbackErr) {
                console.warn('[LLM Fallback Error]', fallbackErr?.message);
            }
        }
    } catch (e) {
        console.error('LLM error', e);
    }

    // 7. Evaluate Guardrails (AI)
    const aiGuard = evaluateGuardrails(reply);
    if (!aiGuard.passed) {
        reply = "My response was sanitized due to safety rules.";
    }

    // 8. Write Cache
    writeCache(message, reply, clientId);
    
    const latencyMs = Date.now() - startTime;
    const tokenEstimate = Math.ceil((message.length + reply.length) / 4); // rough estimate
    
    // 9. Telemetry
    recordTelemetry('chat', latencyMs, clientId);
    
    // 10. Audit log
    recordAuditLog({
        clientId,
        event: 'CHAT_COMPLETED',
        route: '/api/chat',
        statusCode: 200,
        userPrompt: message,
        aiResponse: reply,
        modelUsed,
        tokenEstimate,
        ttfbMs,
        latencyMs
    });
    
    // 11. Client Usage
    recordClientUsage(clientId, Math.ceil(latencyMs / 1000));
    
    // 12. Return
    res.json({ reply, modelUsed, latencyMs, cached: false, clientStatus: client.status });
});

// WebSocket Handler setup
const server = createServer(app);
const wss = new WebSocketServer({ server, path: '/api/ws' });

wss.on('connection', (ws, req) => {
    const url = new URL(req.url, `http://${req.headers.host}`);
    const clientId = url.searchParams.get('clientId') || 'client_default';
    
    const client = findClient(clientId);
    if (!client || client.status === 'banned') {
        recordAuditLog({ clientId, event: 'WS_REJECTED_BANNED', route: '/api/ws', statusCode: 403, details: 'Account Banned' });
        ws.send(JSON.stringify({ type: 'error', error: 'Account Banned: Access denied by administrator.' }));
        ws.close(1008, 'Account Banned');
        return;
    }
    if (client.status === 'blocked') {
        recordAuditLog({ clientId, event: 'WS_REJECTED_BLOCKED', route: '/api/ws', statusCode: 403, details: 'Account Suspended' });
        ws.send(JSON.stringify({ type: 'error', error: 'Account Suspended: Contact administrator.' }));
        ws.close(1008, 'Account Suspended');
        return;
    }

    const sessionId = `sess_${Date.now()}_${Math.floor(Math.random()*10000)}`;
    const sessionInfo = {
        clientId: client.id,
        clientName: client.name,
        startTime: new Date().toISOString(),
        transcript: [],
        status: 'active',
        lastActivity: new Date().toISOString(),
        ws
    };
    activeSessions.set(sessionId, sessionInfo);

    let dgConnection = null;
    let isDgOpen = false;
    const audioQueue = [];

    try {
        dgConnection = deepgram.listen.live({
            model: 'nova-2',
            language: 'en-US',
            smart_format: true,
            punctuate: true,
            interim_results: true,
            encoding: 'linear16',
            sample_rate: 16000,
            vad_events: true,
            endpointing: client.endpointingMs || 300,
            utterance_end_ms: client.utteranceEndMs || 1000
        });

        dgConnection.on('open', () => {
            isDgOpen = true;
            if (ws.readyState === WebSocket.OPEN) {
                ws.send(JSON.stringify({ type: 'status', message: `Connected to Voice AI (${client.name})` }));
            }
            // Flush queued audio packets
            while (audioQueue.length > 0) {
                const chunk = audioQueue.shift();
                try { dgConnection.send(chunk); } catch (e) {}
            }
        });

        dgConnection.on('Results', (data) => {
            const text = data.channel?.alternatives?.[0]?.transcript;
            if (text && text.trim()) {
                sessionInfo.transcript.push({ text, timestamp: new Date().toISOString() });
                sessionInfo.lastActivity = new Date().toISOString();
            }
            if (ws.readyState === WebSocket.OPEN) {
                ws.send(JSON.stringify({ type: 'transcript', data }));
            }
        });

        dgConnection.on('error', (err) => {
            console.error('[WS] Deepgram error:', err);
            if (ws.readyState === WebSocket.OPEN) {
                ws.send(JSON.stringify({ type: 'error', error: err?.message || 'Deepgram Connection Error' }));
            }
        });

        ws.on('message', (msg) => {
            if (isDgOpen && dgConnection && dgConnection.getReadyState() === 1) {
                try { dgConnection.send(msg); } catch (e) {}
            } else {
                audioQueue.push(msg);
                if (audioQueue.length > 100) audioQueue.shift();
            }
        });

        ws.on('close', () => {
            const durationMs = Date.now() - new Date(sessionInfo.startTime).getTime();
            recordAuditLog({
                clientId: client.id,
                event: 'WS_SESSION_ENDED',
                route: '/api/ws',
                statusCode: 200,
                details: `Session duration: ${durationMs}ms`
            });
            sessionInfo.status = 'terminated';
            activeSessions.delete(sessionId);
            if (dgConnection) {
                try { dgConnection.finish(); } catch (e) {}
            }
        });

    } catch (e) {
        console.error('[WS] Deepgram setup error:', e);
        ws.close(1011, 'Internal error');
    }
});

// Server Listen
server.listen(PORT, () => {
    console.log(`Voice AI Control Plane started on port ${PORT}`);
    console.log(`Health: http://localhost:${PORT}/health`);
    console.log(`Admin: http://localhost:${PORT}/admin`);
});
