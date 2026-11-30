import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import Anthropic from '@anthropic-ai/sdk';
import { z } from 'zod/v4';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';
import { homePath } from '../home.js';
import { readJson } from '../util.js';

/**
 * One way to ask an AI for a JSON answer, whichever AI the owner uses:
 *
 *   anthropic  Claude through an Anthropic API key (ANTHROPIC_API_KEY). Default model claude-opus-5-5.
 *   assimilis  Any model Assimilis can run, through its local OpenAI-style endpoint: your Google Antigravity login
 *              ("@antigravity:gemini-4-argon-high", "@antigravity:claude-opus-5-5-high"), your ChatGPT plan through
 *              Hermes ("@openai-codex:..."), or "auto". Needs Assimilis running on this machine.
 *   codex      Your ChatGPT subscription through OpenAI's Codex CLI (`npm i -g @openai/codex`, then `codex login`).
 *
 * Every answer is checked against the same schema before anything uses it.
 */
export const PROVIDERS = ['anthropic', 'assimilis', 'codex'];
export function aiSettings() {
  const cfg = readJson(homePath('config.json'), {})?.ai || {};
  const provider = PROVIDERS.includes(cfg.provider) ? cfg.provider : (process.env.QUANTGENT_AI_PROVIDER || 'anthropic');
  const model = cfg.model || process.env.QUANTGENT_AI_MODEL || { anthropic: 'claude-opus-5-5', assimilis: '@antigravity:gemini-4-argon-high', codex: '' }[provider];
  return { provider, model };
}

/** Pull the first JSON object out of a model's text (models wrap JSON in prose or code fences). */
export function extractJson(text) {
  const s = String(text || '').replace(/```(?:json)?/g, '');
  const start = s.indexOf('{');
  if (start < 0) throw new Error('no JSON in the reply');
  let depth = 0, inStr = false, esc = false;
  for (let i = start; i < s.length; i++) {
    const ch = s[i];
    if (inStr) { if (esc) esc = false; else if (ch === '\\') esc = true; else if (ch === '"') inStr = false; continue; }
    if (ch === '"') inStr = true; else if (ch === '{') depth++; else if (ch === '}' && --depth === 0) return JSON.parse(s.slice(start, i + 1));
  }
  throw new Error('unfinished JSON in the reply');
}

/** JSON Schema for strict structured output: every object closed and every key required (nullable instead of optional). */
export function strictSchema(schema) {
  const js = z.toJSONSchema(schema);
  const walk = (n) => {
    if (!n || typeof n !== 'object') return;
    if (n.type === 'object' && n.properties) { n.additionalProperties = false; n.required = Object.keys(n.properties); }
    for (const v of Object.values(n)) if (v && typeof v === 'object') walk(v);
  };
  walk(js);
  delete js.$schema;
  return js;
}

const schemaHint = (schema) => `Reply with ONLY one JSON object, no prose, matching this JSON Schema:\n${JSON.stringify(strictSchema(schema))}`;

async function viaAnthropic({ system, user, schema, model, client }) {
  const anthropic = client || new Anthropic();
  const ask = (m) => anthropic.messages.parse({ model: m, max_tokens: 16000, output_config: { effort: 'medium', format: zodOutputFormat(schema) }, system, messages: [{ role: 'user', content: user }] });
  let res = await ask(model);
  if (res.stop_reason === 'refusal' && model !== 'claude-opus-4-8') res = await ask('claude-opus-4-8'); // declined: one retry on the fallback model
  if (res.stop_reason === 'refusal') throw new Error('The AI declined this request.');
  if (!res.parsed_output) throw new Error(`The AI reply could not be read (stop: ${res.stop_reason}).`);
  return { data: res.parsed_output, model: res.model };
}

export function assimilisEndpoint() {
  const base = (process.env.ASSIMILIS_PROVIDER_BASE_URL || `http://127.0.0.1:${process.env.ASSIMILIS_PORT || 8787}/api/public/assimilis/v1`).replace(/\/$/, '');
  let key = (process.env.ASSIMILIS_PROVIDER_KEY || '').trim();
  if (!key) {
    const file = process.env.ASSIMILIS_PROVIDER_KEY_FILE || path.join(os.homedir(), '.assimilis', 'webui', 'assimilis-provider-key.json');
    try { key = JSON.parse(fs.readFileSync(file, 'utf8')).key || ''; } catch { /* not found */ }
  }
  return { base, key };
}
async function viaAssimilis({ system, user, schema, model, fetch: f = globalThis.fetch }) {
  const { base, key } = assimilisEndpoint();
  if (!key) throw new Error('Assimilis provider key not found. Run Assimilis on this machine, or set ASSIMILIS_PROVIDER_KEY.');
  const call = async (messages) => {
    let res;
    try { res = await f(`${base}/chat/completions`, { method: 'POST', headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' }, body: JSON.stringify({ model, messages, stream: false }), signal: AbortSignal.timeout(300_000) }); }
    catch (e) { throw new Error(`Assimilis is not reachable at ${base} (${e.message}). Is it running?`); }
    const j = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`Assimilis: ${j.error?.message || `HTTP ${res.status}`}`);
    return { text: j.choices?.[0]?.message?.content || '', model: j.model || model };
  };
  const messages = [{ role: 'system', content: `${system}\n\n${schemaHint(schema)}` }, { role: 'user', content: user }];
  let r = await call(messages);
  for (let attempt = 0; attempt < 2; attempt++) {
    try { return { data: schema.parse(extractJson(r.text)), model: r.model }; }
    catch (e) {
      if (attempt) throw new Error(`The AI reply did not match the expected format: ${e.message.slice(0, 160)}`);
      r = await call([...messages, { role: 'assistant', content: r.text }, { role: 'user', content: `That was not valid. ${schemaHint(schema)}` }]);
    }
  }
}

async function viaCodex({ system, user, schema, model, bin = process.env.CODEX_BIN || 'codex', timeoutMs = 300_000 }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qg-codex-'));
  const schemaFile = path.join(dir, 'schema.json'), outFile = path.join(dir, 'out.json');
  fs.writeFileSync(schemaFile, JSON.stringify(strictSchema(schema)));
  const args = ['exec', '--skip-git-repo-check', '--ephemeral', '--sandbox', 'read-only', '--color', 'never', '--output-schema', schemaFile, '-o', outFile, '-C', dir];
  if (model) args.push('-m', model);
  args.push('-');
  try {
    await new Promise((resolve, reject) => {
      const p = spawn(bin, args, { stdio: ['pipe', 'ignore', 'pipe'], shell: process.platform === 'win32' });
      let err = '';
      const timer = setTimeout(() => { p.kill(); reject(new Error('Codex took too long.')); }, timeoutMs);
      p.stderr.on('data', (d) => { err += d; if (err.length > 4000) err = err.slice(-4000); });
      p.on('error', (e) => { clearTimeout(timer); reject(new Error(e.code === 'ENOENT' ? 'Codex CLI not found. Install it (npm i -g @openai/codex) and run `codex login` with your ChatGPT account.' : e.message)); });
      p.on('close', (code) => { clearTimeout(timer); code === 0 ? resolve() : reject(new Error(/login|auth/i.test(err) ? 'Codex is not logged in: run `codex login`.' : `Codex failed (exit ${code}): ${err.trim().split('\n').slice(-2).join(' ')}`)); });
      p.stdin.end(`${system}\n\n${user}\n\nAnswer with the JSON object only.`);
    });
    const text = fs.readFileSync(outFile, 'utf8');
    return { data: schema.parse(extractJson(text)), model: model || 'codex default (ChatGPT plan)' };
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

/** Ask the configured AI. Returns { data, model, provider }. Throws with a plain-language message. */
export async function askJSON({ system, user, schema, provider, model, deps = {} }) {
  const s = aiSettings();
  const p = provider || s.provider, m = model || s.model;
  try {
    if (p === 'anthropic') return { ...(await viaAnthropic({ system, user, schema, model: m || 'claude-opus-5-5', client: deps.anthropic })), provider: p };
    if (p === 'assimilis') return { ...(await viaAssimilis({ system, user, schema, model: m || 'auto', fetch: deps.fetch })), provider: p };
    if (p === 'codex') return { ...(await viaCodex({ system, user, schema, model: m, bin: deps.codexBin })), provider: p };
  } catch (e) {
    if (e instanceof Anthropic.AuthenticationError) throw new Error('The Anthropic API key is missing or was rejected (Settings -> AI).');
    if (e instanceof Anthropic.RateLimitError) throw new Error('The AI is rate-limited right now; try again in a minute.');
    if (e instanceof Anthropic.APIError) throw new Error(`AI request failed (${e.status}): ${e.message}`);
    if (/apiKey|API key|authentication/i.test(e.message) && p === 'anthropic') throw new Error('The Anthropic API key is missing (Settings -> AI), or choose Antigravity / ChatGPT instead.');
    throw e;
  }
  throw new Error(`Unknown AI provider "${p}". Choose one of: ${PROVIDERS.join(', ')}.`);
}

/** Models the provider offers (Assimilis lists them; the others take a typed name). */
export async function listModels(provider, { fetch: f = globalThis.fetch } = {}) {
  if (provider === 'assimilis') {
    const { base, key } = assimilisEndpoint();
    const res = await f(`${base}/models`, { headers: { authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(10000) });
    const j = await res.json();
    return (j.data || []).map((m) => m.id).filter((id) => /antigravity|openai-codex|anthropic|auto/i.test(id)).slice(0, 80);
  }
  if (provider === 'anthropic') return ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-fable-5-2'];
  return [];
}
