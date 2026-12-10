#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const EXIT = Object.freeze({ ok: 0, failure: 1, usage: 2, auth: 3, timeout: 6, failed: 10 });

const BOOL_FLAGS = new Set(['help', 'cloud', 'onprem', 'json']);
const VALUE_FLAGS = new Set([
  'build-id', 'branch', 'commit', 'pipeline', 'definition',
  'org', 'project', 'server', 'collection', 'cwd', 'azdo',
  'octopus-task', 'octopus-project', 'octopus-env', 'octopus-space',
  'interval', 'timeout', 'discover-timeout', 'since',
]);
const CLOUD_ONLY_FLAGS = ['pipeline', 'org'];
const ONPREM_ONLY_FLAGS = ['definition', 'server', 'collection', 'cwd', 'azdo'];
const POSITIVE_INT = /^[1-9]\d*$/;
const OCTOPUS_TASK_ID = /^ServerTasks-\d+$/i;
const SAFE_WIN_CMD_ARG = /^[^&|<>^%!\r\n"]+$/;
const MAX_TRANSIENT_ERRORS = 3;

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const DEFAULT_AZDO = resolve(SCRIPT_DIR, '../../azure-devops/scripts/azdo.mjs');

export function help() {
  return `Usage: node "<skill-path>/scripts/wait.mjs" [flags]

Wait for Azure DevOps (cloud or on-premises) builds and/or Octopus Deploy tasks.
Supports standalone waits and chained ADO build -> Octopus deployment waits.

Azure DevOps flags:
  --cloud                   Wait on Azure DevOps Services via az pipelines runs
  --onprem                  Wait on Azure DevOps Server via azure-devops azdo.mjs
  --build-id <id>           Existing build/run ID to wait for
  --branch <name>           Discover a newly queued build on this branch (e.g. main)
  --commit <sha>            Optional commit SHA prefix to match during --branch discovery
  --pipeline <id>           Optional Azure Cloud pipeline ID for --branch discovery
  --definition <id>         Optional Azure On-Prem build definition ID for --branch discovery
  --org <url>               Azure DevOps Cloud organization URL (optional if az defaults set)
  --project <name>          Azure DevOps project name (cloud or on-prem)
  --server <url>            On-prem Azure DevOps Server origin (overrides git remote)
  --collection <name>       On-prem collection name (overrides git remote)
  --cwd <dir>               Repository directory for on-prem context inference
  --azdo <path>             Explicit path to azure-devops/scripts/azdo.mjs

Octopus Deploy flags:
  --octopus-task <id>       Existing Octopus task ID (e.g. ServerTasks-12345)
  --octopus-project <name>  Octopus project name/ID (discovers task via octopus task list)
  --octopus-env <name>      Optional Octopus environment filter for task discovery
  --octopus-space <name>    Optional Octopus space name/ID

Timing & output flags:
  --interval <sec>          Poll interval in seconds (default: 15; range: 1-300)
  --timeout <sec>           Total wait timeout in seconds (default: 1800; range: 1-86400)
  --discover-timeout <sec>  Max seconds to wait for a build or Octopus task to appear (default: 90)
  --since <iso>             Lower bound timestamp (ISO-8601) for discovery (default: start - 60s)
  --json                    Print structured JSON result to stdout
  --help, -h                Show this help offline

Exit codes:
  0   All awaited stages succeeded (or completed partiallySucceeded with issues)
  1   Runtime, CLI, or transport failure
  2   Usage or input error
  3   Authentication error
  6   Timed out while build or deployment was still pending/not yet queued
  10  Build or deployment failed (failed, canceled, TimedOut)
`;
}

class WaitError extends Error {
  constructor(message, code = EXIT.failure) {
    super(message);
    this.code = code;
  }
}

function usage(message) {
  throw new WaitError(`${message} See --help.`, EXIT.usage);
}

function parsePositiveInt(value, name, min, max) {
  if (!POSITIVE_INT.test(String(value))) usage(`--${name} must be an integer from ${min} to ${max}.`);
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n < min || n > max) usage(`--${name} must be an integer from ${min} to ${max}.`);
  return n;
}

export function parseArgs(argv) {
  const options = Object.create(null);
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    const normalized = token === '-h' ? '--help' : token;
    if (!normalized.startsWith('--')) usage(`Unexpected positional argument "${token}".`);
    const eq = normalized.indexOf('=');
    const key = normalized.slice(2, eq < 0 ? undefined : eq);
    if (Object.hasOwn(options, key)) usage(`Duplicate flag --${key}.`);
    if (BOOL_FLAGS.has(key)) {
      if (eq >= 0) usage(`--${key} does not accept a value.`);
      options[key] = true;
    } else if (VALUE_FLAGS.has(key)) {
      const value = eq >= 0 ? normalized.slice(eq + 1) : argv[++i];
      if (value === undefined || value === '' || (eq < 0 && value.startsWith('--'))) usage(`--${key} requires a value.`);
      options[key] = value;
    } else {
      usage(`Unknown flag --${key}.`);
    }
  }
  if (options.help) return { help: true, options };

  if (options.cloud && options.onprem) usage('Choose either --cloud or --onprem, not both.');
  const hasAdo = Boolean(options.cloud || options.onprem);
  const hasOctopus = Boolean(options['octopus-task'] || options['octopus-project']);
  if (!hasAdo && !hasOctopus) usage('Specify --cloud, --onprem, --octopus-task, or --octopus-project.');

  if (!options.cloud) {
    for (const f of CLOUD_ONLY_FLAGS) if (options[f] !== undefined) usage(`--${f} requires --cloud.`);
  }
  if (!options.onprem) {
    for (const f of ONPREM_ONLY_FLAGS) if (options[f] !== undefined) usage(`--${f} requires --onprem.`);
  }

  if (hasAdo) {
    if (options['build-id'] && options.branch) usage('Choose either --build-id or --branch, not both.');
    if (!options['build-id'] && !options.branch) usage('Azure DevOps wait requires --build-id or --branch.');
    if (options['build-id']) parsePositiveInt(options['build-id'], 'build-id', 1, 2147483647);
    if (options.pipeline) parsePositiveInt(options.pipeline, 'pipeline', 1, 2147483647);
    if (options.definition) parsePositiveInt(options.definition, 'definition', 1, 2147483647);
    if (options.commit && !/^[0-9a-f]{4,40}$/i.test(options.commit)) usage('--commit must be a 4-40 char hex SHA.');
  } else if (options['build-id'] || options.branch || options.commit || options.project) {
    usage('Specify --cloud or --onprem when passing Azure DevOps flags.');
  }

  if (options['octopus-task'] && options['octopus-project']) usage('Choose either --octopus-task or --octopus-project, not both.');
  if (options['octopus-task'] && !OCTOPUS_TASK_ID.test(options['octopus-task'])) usage('--octopus-task must match ServerTasks-<number>.');
  if ((options['octopus-env'] || options['octopus-space']) && !hasOctopus) usage('--octopus-env/--octopus-space require --octopus-task or --octopus-project.');

  const interval = options.interval ? parsePositiveInt(options.interval, 'interval', 1, 300) : 15;
  const timeout = options.timeout ? parsePositiveInt(options.timeout, 'timeout', 1, 86400) : 1800;
  const discoverTimeout = options['discover-timeout'] ? parsePositiveInt(options['discover-timeout'], 'discover-timeout', 1, 3600) : 90;
  let sinceMs = null;
  if (options.since) {
    sinceMs = Date.parse(options.since);
    if (!Number.isFinite(sinceMs)) usage('--since must be a valid ISO-8601 timestamp.');
  }

  return { help: false, options, hasAdo, hasOctopus, interval, timeout, discoverTimeout, sinceMs };
}

function buildRedactor(env = process.env) {
  const secrets = [env.AZURE_DEVOPS_PAT, env.AZURE_DEVOPS_EXT_PAT, env.OCTOPUS_API_KEY, env.OCTOPUS_CLI_API_KEY]
    .filter(s => typeof s === 'string' && s.length > 0)
    .flatMap(s => [s, encodeURIComponent(s), Buffer.from(`:${s}`).toString('base64')]);
  return text => secrets.reduce((acc, s) => acc.split(s).join('[REDACTED]'), String(text));
}

function defaultSleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

export function buildWinCmdLine(cmd, args) {
  const quoted = [cmd, ...args].map(a => {
    const s = String(a);
    if (!SAFE_WIN_CMD_ARG.test(s)) throw new WaitError(`Unsafe character in Windows CLI argument.`, EXIT.usage);
    return /\s/.test(s) ? `"${s}"` : s;
  });
  return quoted.join(' ');
}

function defaultExec(cmd, args, { cwd, winShell = false, timeoutMs } = {}) {
  return new Promise(resolveExec => {
    let executable = cmd;
    let spawnArgs = args;
    if (winShell && process.platform === 'win32') {
      try {
        const line = buildWinCmdLine(`${cmd}.cmd`, args);
        executable = process.env.ComSpec || 'cmd.exe';
        spawnArgs = ['/d', '/s', '/c', line];
      } catch (err) {
        resolveExec({ code: err.code ?? EXIT.usage, stdout: '', stderr: err.message, timedOut: false });
        return;
      }
    }
    const child = spawn(executable, spawnArgs, {
      cwd,
      shell: false,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let timer = null;
    if (timeoutMs && timeoutMs > 0) {
      timer = setTimeout(() => {
        timedOut = true;
        try { child.kill(); } catch { /* ignore */ }
      }, timeoutMs);
    }
    child.stdout.on('data', chunk => { stdout += chunk.toString('utf8'); });
    child.stderr.on('data', chunk => { stderr += chunk.toString('utf8'); });
    child.on('error', err => {
      if (timer) clearTimeout(timer);
      resolveExec({ code: err.code === 'ENOENT' ? 127 : EXIT.failure, stdout, stderr: err.code === 'ENOENT' ? `Executable not found: ${cmd}` : err.message, timedOut });
    });
    child.on('close', code => {
      if (timer) clearTimeout(timer);
      const notFoundWin = winShell && process.platform === 'win32' && /is not recognized as an internal or external command/i.test(stderr);
      resolveExec({ code: notFoundWin ? 127 : (code ?? EXIT.failure), stdout, stderr, timedOut });
    });
  });
}

function parseJson(text, label) {
  const trimmed = text.trim();
  if (!trimmed) throw new WaitError(`${label} returned empty output.`, EXIT.failure);
  try {
    return JSON.parse(trimmed);
  } catch {
    throw new WaitError(`${label} returned non-JSON output.`, EXIT.failure);
  }
}

/**
 * Parse either a single JSON value or the last JSON object/array from multi-document stdout
 * (e.g. `octopus task wait --output-format json` emits an initial JSON object and a final JSON object).
 */
export function parseLastJson(text) {
  const trimmed = text.trim();
  if (!trimmed) return null;
  try { return JSON.parse(trimmed); } catch { /* scan for multiple JSON documents */ }

  const docs = [];
  let i = 0;
  while (i < trimmed.length) {
    while (i < trimmed.length && /\s/.test(trimmed[i])) i++;
    if (i >= trimmed.length) break;
    const open = trimmed[i];
    if (open !== '{' && open !== '[') {
      const nl = trimmed.indexOf('\n', i);
      i = nl < 0 ? trimmed.length : nl + 1;
      continue;
    }
    let depth = 0;
    let inString = false;
    let escaped = false;
    const start = i;
    for (; i < trimmed.length; i++) {
      const ch = trimmed[i];
      if (inString) {
        if (escaped) escaped = false;
        else if (ch === '\\') escaped = true;
        else if (ch === '"') inString = false;
      } else if (ch === '"') {
        inString = true;
      } else if (ch === '{' || ch === '[') {
        depth++;
      } else if (ch === '}' || ch === ']') {
        depth--;
        if (depth === 0) {
          const slice = trimmed.slice(start, i + 1);
          try { docs.push(JSON.parse(slice)); } catch { /* skip malformed block */ }
          i++;
          break;
        }
      }
    }
    if (depth !== 0) break;
  }
  return docs.length ? docs[docs.length - 1] : null;
}

function firstDiagnosticLine(stderr, stdout = '') {
  const lines = `${stderr}\n${stdout}`.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  const nonWarning = lines.find(l => !/^WARNING:/i.test(l));
  return nonWarning ?? lines[0] ?? '';
}

function looksLikeAuthError(stderr) {
  return /\b(401|unauthorized|az login|invalid api key|authentication failed|failed to authenticate|api key.*required)\b/i.test(stderr);
}

function durationSec(start, finish) {
  if (!start || !finish) return null;
  const s = Date.parse(start), f = Date.parse(finish);
  return Number.isFinite(s) && Number.isFinite(f) && f >= s ? Math.round((f - s) / 1000) : null;
}

function normalizeBranch(branch) {
  return branch.startsWith('refs/heads/') ? branch : `refs/heads/${branch}`;
}

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function deriveAdoWebUrl(raw) {
  if (raw.webUrl) return raw.webUrl;
  if (raw._links?.web?.href) return raw._links.web.href;
  if (typeof raw.url === 'string' && raw.id != null) {
    const idx = raw.url.indexOf('/_apis/');
    if (idx > 0) return `${raw.url.slice(0, idx)}/_build/results?buildId=${raw.id}`;
  }
  return null;
}

function normalizeAdoBuild(raw, provider) {
  const startTime = raw.startTime ?? null;
  const finishTime = raw.finishTime ?? null;
  return {
    provider,
    id: raw.id ?? null,
    buildNumber: raw.buildNumber ?? null,
    status: raw.status ?? null,
    result: raw.result ?? null,
    definition: raw.definition?.name ?? raw.definition?.id ?? null,
    sourceBranch: raw.sourceBranch ?? null,
    sourceVersion: raw.sourceVersion ?? null,
    queueTime: raw.queueTime ?? null,
    startTime,
    finishTime,
    durationSeconds: raw.durationSeconds ?? durationSec(startTime, finishTime),
    webUrl: deriveAdoWebUrl(raw),
  };
}

function matchesBuildDiscovery(b, { branch, commit, sinceMs, explicitSince }) {
  if (branch) {
    if (!b.sourceBranch || b.sourceBranch.toLowerCase() !== normalizeBranch(branch).toLowerCase()) return false;
  }
  if (commit) {
    if (!b.sourceVersion || !b.sourceVersion.toLowerCase().startsWith(commit.toLowerCase())) return false;
    if (!explicitSince) return true;
  }
  const qTime = Date.parse(b.queueTime ?? b.startTime ?? '');
  if (!Number.isFinite(qTime)) return false;
  return qTime >= sinceMs;
}

async function runAz(args, exec, timeoutMs) {
  const fullArgs = [...args, '--only-show-errors'];
  const res = await exec('az', fullArgs, { winShell: true, timeoutMs });
  if (res.timedOut) throw new WaitError('Azure CLI command timed out.', EXIT.timeout);
  if (res.code === 127) throw new WaitError('Azure CLI (az) is not installed or not on PATH.', EXIT.failure);
  if (res.code !== 0) {
    const code = looksLikeAuthError(res.stderr) ? EXIT.auth : EXIT.failure;
    throw new WaitError(`az ${args.slice(0, 3).join(' ')} failed: ${firstDiagnosticLine(res.stderr, res.stdout) || `exit ${res.code}`}`, code);
  }
  return parseJson(res.stdout, 'az pipelines');
}

async function discoverCloudBuild(parsed, sinceMs, deadline, { exec, sleep, now, log }) {
  const { options: o, interval, discoverTimeout } = parsed;
  const discoverDeadline = Math.min(deadline, now() + discoverTimeout * 1000);
  const args = ['pipelines', 'runs', 'list', '--branch', normalizeBranch(o.branch), '--query-order', 'QueueTimeDesc', '--top', '10', '--output', 'json'];
  if (o.pipeline) args.push('--pipeline-ids', o.pipeline);
  if (o.org) args.push('--organization', o.org);
  if (o.project) args.push('--project', o.project);

  log(`Waiting up to ${discoverTimeout}s for Azure Cloud build on ${o.branch}${o.commit ? ` (${o.commit})` : ''}...`);
  let errors = 0;
  for (;;) {
    const remaining = discoverDeadline - now();
    if (remaining <= 0) return null;
    try {
      const list = await runAz(args, exec, remaining);
      errors = 0;
      const match = (Array.isArray(list) ? list : []).find(b => matchesBuildDiscovery(b, {
        branch: o.branch, commit: o.commit, sinceMs, explicitSince: parsed.sinceMs !== null,
      }));
      if (match?.id) {
        log(`Found Azure Cloud build #${match.id} (${match.buildNumber ?? 'n/a'}).`);
        return String(match.id);
      }
    } catch (err) {
      if (err.code === EXIT.timeout) return null;
      if (err.code === EXIT.auth || ++errors > MAX_TRANSIENT_ERRORS) throw err;
      log(`Transient az discovery error (${errors}/${MAX_TRANSIENT_ERRORS}): ${err.message}`);
    }
    const left = discoverDeadline - now();
    if (left <= 0) return null;
    await sleep(Math.min(interval * 1000, left));
  }
}

async function waitCloudBuild(parsed, startTimeMs, deadline, deps) {
  const { options: o, interval, sinceMs } = parsed;
  const { exec, sleep, now, log } = deps;
  let buildId = o['build-id'];
  if (!buildId) {
    buildId = await discoverCloudBuild(parsed, sinceMs ?? (startTimeMs - 60_000), deadline, deps);
    if (!buildId) {
      return {
        exitCode: EXIT.timeout,
        stage: { provider: 'azure-cloud', id: null, status: 'notFound', result: null, webUrl: null },
      };
    }
  }

  const args = ['pipelines', 'runs', 'show', '--id', String(buildId), '--output', 'json'];
  if (o.org) args.push('--organization', o.org);
  if (o.project) args.push('--project', o.project);

  let latest = null;
  let lastStatus = null;
  let lastBuildNumber = null;
  let errors = 0;
  for (;;) {
    const remaining = deadline - now();
    if (remaining <= 0) {
      log(`Azure Cloud build #${buildId} timed out while status=${latest?.status ?? 'unknown'}.`);
      return { exitCode: EXIT.timeout, stage: latest ?? { provider: 'azure-cloud', id: Number(buildId), status: 'unknown', result: null, webUrl: null } };
    }
    try {
      latest = normalizeAdoBuild(await runAz(args, exec, remaining), 'azure-cloud');
      errors = 0;
      if (latest.status !== lastStatus || (latest.buildNumber && latest.buildNumber !== lastBuildNumber)) {
        lastStatus = latest.status;
        lastBuildNumber = latest.buildNumber;
        log(`Azure Cloud build #${latest.id} (${latest.buildNumber ?? 'n/a'}): status=${latest.status ?? 'unknown'}${latest.result ? `, result=${latest.result}` : ''}.`);
      }
      if (latest.status === 'completed') {
        const ok = latest.result === 'succeeded' || latest.result === 'partiallySucceeded';
        return { exitCode: ok ? EXIT.ok : EXIT.failed, stage: latest };
      }
    } catch (err) {
      if (err.code === EXIT.timeout) {
        log(`Azure Cloud build #${buildId} timed out while status=${latest?.status ?? 'unknown'}.`);
        return { exitCode: EXIT.timeout, stage: latest ?? { provider: 'azure-cloud', id: Number(buildId), status: 'unknown', result: null, webUrl: null } };
      }
      if (err.code === EXIT.auth || ++errors > MAX_TRANSIENT_ERRORS) throw err;
      log(`Transient az poll error (${errors}/${MAX_TRANSIENT_ERRORS}): ${err.message}`);
    }
    const left = deadline - now();
    if (left <= 0) {
      log(`Azure Cloud build #${buildId} timed out while status=${latest?.status ?? 'unknown'}.`);
      return { exitCode: EXIT.timeout, stage: latest ?? { provider: 'azure-cloud', id: Number(buildId), status: 'unknown', result: null, webUrl: null } };
    }
    await sleep(Math.min(interval * 1000, left));
  }
}

function azdoContextArgs(o) {
  const args = [];
  if (o.cwd) args.push('--cwd', o.cwd);
  if (o.server) args.push('--server', o.server);
  if (o.collection) args.push('--collection', o.collection);
  if (o.project) args.push('--project', o.project);
  return args;
}

function resolveAzdoScript(o, exists = existsSync) {
  const path = o.azdo ? resolve(o.azdo) : DEFAULT_AZDO;
  if (!exists(path)) throw new WaitError(`azdo.mjs not found at ${path}. Pass --azdo <path> or install azure-devops beside this skill.`, EXIT.failure);
  return path;
}

async function discoverOnPremBuild(parsed, azdoPath, sinceMs, deadline, { exec, sleep, now, log }) {
  const { options: o, interval, discoverTimeout } = parsed;
  const discoverDeadline = Math.min(deadline, now() + discoverTimeout * 1000);
  const args = [azdoPath, 'build', 'list', '--branch', o.branch, '--limit', '10', ...azdoContextArgs(o), '--json', 'id,buildNumber,status,result,sourceBranch,sourceVersion,queueTime,startTime'];
  if (o.definition) args.push('--definition', o.definition);

  log(`Waiting up to ${discoverTimeout}s for Azure On-Prem build on ${o.branch}${o.commit ? ` (${o.commit})` : ''}...`);
  let errors = 0;
  for (;;) {
    const remaining = discoverDeadline - now();
    if (remaining <= 0) return null;
    const res = await exec(process.execPath, args, { timeoutMs: remaining });
    if (res.timedOut) return null;
    if (res.code === 0) {
      errors = 0;
      const list = parseJson(res.stdout, 'azdo build list');
      const match = (Array.isArray(list) ? list : []).find(b => matchesBuildDiscovery(b, {
        branch: o.branch, commit: o.commit, sinceMs, explicitSince: parsed.sinceMs !== null,
      }));
      if (match?.id) {
        log(`Found Azure On-Prem build #${match.id} (${match.buildNumber ?? 'n/a'}).`);
        return String(match.id);
      }
    } else if ([EXIT.usage, EXIT.auth, 4, 5].includes(res.code) || ++errors > MAX_TRANSIENT_ERRORS) {
      throw new WaitError(`azdo build list failed (exit ${res.code}): ${res.stderr.trim().split('\n').at(-1) || 'unknown error'}`, res.code === EXIT.auth ? EXIT.auth : EXIT.failure);
    } else {
      log(`Transient azdo discovery error (${errors}/${MAX_TRANSIENT_ERRORS}): ${res.stderr.trim().split('\n').at(-1) || `exit ${res.code}`}`);
    }
    const left = discoverDeadline - now();
    if (left <= 0) return null;
    await sleep(Math.min(interval * 1000, left));
  }
}

async function waitOnPremBuild(parsed, startTimeMs, deadline, deps) {
  const { options: o, interval, sinceMs } = parsed;
  const { exec, now, exists } = deps;
  const azdoPath = resolveAzdoScript(o, exists);

  let buildId = o['build-id'];
  if (!buildId) {
    buildId = await discoverOnPremBuild(parsed, azdoPath, sinceMs ?? (startTimeMs - 60_000), deadline, deps);
    if (!buildId) {
      return {
        exitCode: EXIT.timeout,
        stage: { provider: 'azure-onprem', id: null, status: 'notFound', result: null, webUrl: null },
      };
    }
  }

  const remainingMs = deadline - now();
  if (remainingMs <= 0) {
    return { exitCode: EXIT.timeout, stage: { provider: 'azure-onprem', id: Number(buildId), status: 'unknown', result: null, webUrl: null } };
  }
  const remainingSec = Math.max(1, Math.ceil(remainingMs / 1000));
  const args = [azdoPath, 'build', 'wait', String(buildId), '--interval', String(interval), '--timeout', String(remainingSec), ...azdoContextArgs(o), '--json', 'id,buildNumber,status,result,definition,sourceBranch,sourceVersion,queueTime,startTime,finishTime,durationSeconds,webUrl'];
  const res = await exec(process.execPath, args, { timeoutMs: remainingMs + 10_000 });
  if (res.timedOut) {
    return { exitCode: EXIT.timeout, stage: { provider: 'azure-onprem', id: Number(buildId), status: 'unknown', result: null, webUrl: null } };
  }
  if ([0, EXIT.timeout, EXIT.failed].includes(res.code)) {
    const raw = parseJson(res.stdout, 'azdo build wait');
    const stage = normalizeAdoBuild(raw, 'azure-onprem');
    const exitCode = res.code === EXIT.failed && stage.result === 'partiallySucceeded' ? EXIT.ok : res.code;
    return { exitCode, stage };
  }
  const code = res.code === EXIT.auth ? EXIT.auth : res.code === EXIT.usage ? EXIT.usage : EXIT.failure;
  throw new WaitError(`azdo build wait failed (exit ${res.code}): ${res.stderr.trim().split('\n').at(-1) || 'unknown error'}`, code);
}

function octoField(obj, ...names) {
  for (const name of names) {
    if (obj && obj[name] !== undefined && obj[name] !== null) return obj[name];
  }
  return null;
}

function parseOrigin(raw) {
  if (!raw || typeof raw !== 'string') return '';
  try {
    const u = new URL(raw.trim());
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return '';
    return u.origin;
  } catch {
    return '';
  }
}

function safeOctopusOrigin(env = process.env) {
  return parseOrigin(env.OCTOPUS_SERVER_URL || env.OCTOPUS_URL || env.OCTOPUS_HOST || '');
}

async function resolveOctopusWebContext(o, exec, env = process.env) {
  let origin = safeOctopusOrigin(env);
  if (!origin) {
    try {
      const res = await exec('octopus', ['config', 'get', 'url', '--no-prompt'], { timeoutMs: 10_000 });
      if (res.code === 0) origin = parseOrigin(res.stdout.split(/\r?\n/).find(l => l.trim()));
    } catch { /* best-effort */ }
  }
  if (!origin) return { origin: '', spaceId: null };

  const spaceArg = o['octopus-space'] || env.OCTOPUS_SPACE || '';
  if (/^Spaces-\d+$/i.test(spaceArg)) return { origin, spaceId: spaceArg };

  let spaceId = null;
  try {
    const res = await exec('octopus', ['space', 'list', '--output-format', 'json', '--no-prompt'], { timeoutMs: 10_000 });
    if (res.code === 0) {
      const parsed = parseLastJson(res.stdout);
      const spaces = Array.isArray(parsed) ? parsed : (Array.isArray(parsed?.Items) ? parsed.Items : []);
      if (spaceArg) {
        const lower = spaceArg.toLowerCase();
        const found = spaces.find(s =>
          String(octoField(s, 'Name', 'name') ?? '').toLowerCase() === lower ||
          String(octoField(s, 'Id', 'ID', 'id') ?? '').toLowerCase() === lower,
        );
        spaceId = octoField(found, 'Id', 'ID', 'id');
      } else if (spaces.length === 1) {
        spaceId = octoField(spaces[0], 'Id', 'ID', 'id');
      }
    }
  } catch { /* best-effort */ }
  return { origin, spaceId };
}

function normalizeOctopusTask(raw, fallbackId = null, webCtx = null) {
  const id = octoField(raw, 'ID', 'Id', 'id') ?? fallbackId;
  const startTime = octoField(raw, 'StartTime', 'startTime');
  const completedTime = octoField(raw, 'CompletedTime', 'completedTime');
  const queueTime = octoField(raw, 'QueueTime', 'queueTime');
  const spaceId = octoField(raw, 'SpaceId', 'spaceId') ?? webCtx?.spaceId ?? null;
  const links = octoField(raw, 'Links', 'links');
  const origin = webCtx?.origin ?? safeOctopusOrigin();
  const webUrl = links?.Web
    ? (links.Web.startsWith('http') ? links.Web : (origin ? `${origin}${links.Web}` : null))
    : (origin && spaceId && id ? `${origin}/app#/${spaceId}/tasks/${id}` : null);
  const task = {
    provider: 'octopus',
    id,
    description: octoField(raw, 'Description', 'description'),
    state: octoField(raw, 'State', 'state'),
    startTime,
    completedTime,
    durationSeconds: durationSec(startTime, completedTime),
    webUrl,
  };
  if (queueTime !== null) task.queueTime = queueTime;
  return task;
}

function mergeNonNull(base, overlay) {
  const merged = { ...base };
  for (const [k, v] of Object.entries(overlay)) {
    if (v !== null && v !== undefined) merged[k] = v;
  }
  return merged;
}

const OCTOPUS_TERMINAL = new Set(['Success', 'Failed', 'Canceled', 'TimedOut']);

async function listOctopusTasks(o, exec, timeoutMs) {
  const args = ['task', 'list', '--project', o['octopus-project'], '--limit', '20', '--output-format', 'json', '--no-prompt'];
  if (o['octopus-env']) args.push('--environment', o['octopus-env']);
  if (o['octopus-space']) args.push('--space', o['octopus-space']);
  const res = await exec('octopus', args, { timeoutMs });
  if (res.timedOut) throw new WaitError('octopus task list timed out.', EXIT.timeout);
  if (res.code === 127) throw new WaitError('Octopus CLI (octopus) is not installed or not on PATH.', EXIT.failure);
  if (res.code !== 0) {
    const code = looksLikeAuthError(res.stderr) ? EXIT.auth : EXIT.failure;
    throw new WaitError(`octopus task list failed: ${firstDiagnosticLine(res.stderr, res.stdout) || `exit ${res.code}`}`, code);
  }
  const parsed = parseJson(res.stdout, 'octopus task list');
  return Array.isArray(parsed) ? parsed : (Array.isArray(parsed?.Items) ? parsed.Items : []);
}

function matchesBuildNumber(description, buildNumber) {
  if (!description || !buildNumber) return false;
  const re = new RegExp(`(^|[^A-Za-z0-9._-])${escapeRegex(buildNumber)}(?=$|[^A-Za-z0-9._-])`);
  return re.test(description);
}

export function pickOctopusTask(tasks, { sinceMs, buildNumber, chained = false, webCtx = null }) {
  const normalized = tasks.map(t => normalizeOctopusTask(t, null, webCtx)).filter(t => t.id);
  if (!normalized.length) return null;

  // 1. Exact buildNumber match on word boundary wins (even if already completed).
  if (buildNumber) {
    const byBuild = normalized.find(t => matchesBuildNumber(t.description, buildNumber));
    if (byBuild) return byBuild;
  }

  // 2. Otherwise require a usable timestamp >= sinceMs (never accept undated historical tasks).
  const recent = normalized.filter(t => {
    const ts = Date.parse(t.queueTime ?? t.startTime ?? '');
    return Number.isFinite(ts) && ts >= sinceMs;
  });
  if (!recent.length) return null;

  // 3. Prefer an active (non-terminal) task.
  const active = recent.find(t => t.state && !OCTOPUS_TERMINAL.has(t.state));
  if (active) return active;

  // 4. For terminal tasks: in chained mode only accept if it completed after sinceMs (rules out stale deploys).
  if (chained) {
    return recent.find(t => {
      const done = Date.parse(t.completedTime ?? t.startTime ?? '');
      return Number.isFinite(done) && done >= sinceMs;
    }) ?? null;
  }
  return recent[0];
}

async function discoverOctopusTask(parsed, sinceMs, buildNumber, chained, webCtx, deadline, { exec, sleep, now, log }) {
  const { options: o, interval, discoverTimeout } = parsed;
  const discoverDeadline = Math.min(deadline, now() + discoverTimeout * 1000);
  log(`Waiting up to ${discoverTimeout}s for Octopus task in project "${o['octopus-project']}"${o['octopus-env'] ? ` (${o['octopus-env']})` : ''}...`);
  let errors = 0;
  for (;;) {
    const remaining = discoverDeadline - now();
    if (remaining <= 0) return null;
    try {
      const tasks = await listOctopusTasks(o, exec, remaining);
      errors = 0;
      const match = pickOctopusTask(tasks, { sinceMs, buildNumber, chained, webCtx });
      if (match) {
        log(`Found Octopus task ${match.id}: state=${match.state ?? 'unknown'}${match.description ? ` (${match.description})` : ''}.`);
        return match;
      }
    } catch (err) {
      if (err.code === EXIT.timeout) return null;
      if (err.code === EXIT.auth || ++errors > MAX_TRANSIENT_ERRORS) throw err;
      log(`Transient octopus discovery error (${errors}/${MAX_TRANSIENT_ERRORS}): ${err.message}`);
    }
    const left = discoverDeadline - now();
    if (left <= 0) return null;
    await sleep(Math.min(interval * 1000, left));
  }
}

async function waitOctopus(parsed, adoStage, startTimeMs, deadline, deps) {
  const { options: o, interval, sinceMs } = parsed;
  const { exec, now, log, env } = deps;
  const webCtx = await resolveOctopusWebContext(o, exec, env);

  let taskId = o['octopus-task'] ?? null;
  let discovered = null;
  if (!taskId) {
    const adoAnchor = adoStage?.startTime ? Date.parse(adoStage.startTime) : (adoStage?.queueTime ? Date.parse(adoStage.queueTime) : NaN);
    const anchorMs = sinceMs ?? (Number.isFinite(adoAnchor) ? adoAnchor : startTimeMs - 60_000);
    discovered = await discoverOctopusTask(parsed, anchorMs, adoStage?.buildNumber ?? null, Boolean(adoStage), webCtx, deadline, deps);
    if (!discovered) {
      return {
        exitCode: EXIT.timeout,
        stage: { provider: 'octopus', id: null, state: 'NotFound', description: null, webUrl: null },
      };
    }
    taskId = discovered.id;
    if (OCTOPUS_TERMINAL.has(discovered.state)) {
      return { exitCode: discovered.state === 'Success' ? EXIT.ok : EXIT.failed, stage: discovered };
    }
  }

  const remainingMs = deadline - now();
  if (remainingMs <= 0) {
    return { exitCode: EXIT.timeout, stage: discovered ?? { provider: 'octopus', id: taskId, state: 'Unknown', description: null, webUrl: null } };
  }
  const remainingSec = Math.max(1, Math.ceil(remainingMs / 1000));
  const args = ['task', 'wait', taskId, '--timeout', String(remainingSec), '--poll-interval', String(interval), '--output-format', 'json', '--no-prompt'];
  if (o['octopus-space']) args.push('--space', o['octopus-space']);
  log(`Waiting on Octopus task ${taskId} (timeout ${remainingSec}s)...`);
  const res = await exec('octopus', args, { timeoutMs: remainingMs + 10_000 });
  if (res.code === 127) throw new WaitError('Octopus CLI (octopus) is not installed or not on PATH.', EXIT.failure);

  let task = discovered ?? { provider: 'octopus', id: taskId, state: null, description: null, webUrl: webCtx.origin && webCtx.spaceId ? `${webCtx.origin}/app#/${webCtx.spaceId}/tasks/${taskId}` : null };
  const parsedOut = parseLastJson(res.stdout);
  if (parsedOut && typeof parsedOut === 'object') {
    const item = Array.isArray(parsedOut) ? parsedOut[parsedOut.length - 1] : parsedOut;
    if (item && typeof item === 'object') task = mergeNonNull(task, normalizeOctopusTask(item, taskId, webCtx));
  }

  if (res.timedOut) {
    return { exitCode: EXIT.timeout, stage: task };
  }
  if (res.code === 0) {
    if (!task.state) task.state = 'Success';
    return { exitCode: task.state === 'Success' ? EXIT.ok : EXIT.failed, stage: task };
  }
  if (looksLikeAuthError(res.stderr)) {
    throw new WaitError(`octopus task wait auth failed: ${firstDiagnosticLine(res.stderr, res.stdout)}`, EXIT.auth);
  }
  if (task.state && OCTOPUS_TERMINAL.has(task.state)) {
    return { exitCode: task.state === 'Success' ? EXIT.ok : EXIT.failed, stage: task };
  }
  if (/\b(timeout|timed out)\b/i.test(res.stderr)) {
    return { exitCode: EXIT.timeout, stage: task };
  }
  throw new WaitError(`octopus task wait failed (exit ${res.code}): ${firstDiagnosticLine(res.stderr, res.stdout) || 'unknown error'}`, EXIT.failure);
}

function formatSummary(summary) {
  const lines = [];
  if (summary.ado) {
    const a = summary.ado;
    const dur = a.durationSeconds != null ? ` (${a.durationSeconds}s)` : '';
    lines.push(`ADO [${a.provider}]: build #${a.id ?? 'n/a'}${a.buildNumber ? ` (${a.buildNumber})` : ''} status=${a.status ?? 'unknown'} result=${a.result ?? 'none'}${dur}${a.webUrl ? ` ${a.webUrl}` : ''}`);
  }
  if (summary.octopus) {
    const o = summary.octopus;
    const dur = o.durationSeconds != null ? ` (${o.durationSeconds}s)` : '';
    lines.push(`Octopus: task ${o.id ?? 'n/a'} state=${o.state ?? 'unknown'}${dur}${o.webUrl ? ` ${o.webUrl}` : ''}`);
  }
  lines.push(`Overall: ${summary.outcome}${summary.timedOutStage ? ` (${summary.timedOutStage})` : ''}`);
  return `${lines.join('\n')}\n`;
}

export async function run(argv, deps = {}) {
  const stdout = deps.stdout ?? (text => process.stdout.write(text));
  const rawStderr = deps.stderr ?? (text => process.stderr.write(`${text}\n`));
  const redact = buildRedactor(deps.env ?? process.env);
  const stderr = text => rawStderr(redact(text));
  const exec = deps.exec ?? defaultExec;
  const sleep = deps.sleep ?? defaultSleep;
  const now = deps.now ?? (() => Date.now());
  const exists = deps.exists ?? existsSync;
  const log = msg => stderr(msg);

  try {
    const parsed = parseArgs(argv);
    if (parsed.help) {
      stdout(help());
      return EXIT.ok;
    }

    const env = deps.env ?? process.env;
    const startTimeMs = now();
    const deadline = startTimeMs + parsed.timeout * 1000;
    const summary = { outcome: 'succeeded', exitCode: EXIT.ok, timedOutStage: null, ado: null, octopus: null };
    let exitCode = EXIT.ok;

    if (parsed.hasAdo) {
      const adoResult = parsed.options.cloud
        ? await waitCloudBuild(parsed, startTimeMs, deadline, { exec, sleep, now, log, exists })
        : await waitOnPremBuild(parsed, startTimeMs, deadline, { exec, sleep, now, log, exists });
      summary.ado = adoResult.stage;
      exitCode = adoResult.exitCode;
      summary.exitCode = exitCode;
      if (exitCode !== EXIT.ok) {
        summary.outcome = exitCode === EXIT.timeout ? 'timedOut' : 'failed';
        if (exitCode === EXIT.timeout) summary.timedOutStage = 'ado';
        stdout(parsed.options.json ? `${JSON.stringify(summary, null, 2)}\n` : formatSummary(summary));
        return exitCode;
      }
      if (summary.ado?.result === 'partiallySucceeded') {
        summary.outcome = 'succeededWithIssues';
      }
    }

    if (parsed.hasOctopus) {
      const octoResult = await waitOctopus(parsed, summary.ado, startTimeMs, deadline, { exec, sleep, now, log, exists, env });
      summary.octopus = octoResult.stage;
      exitCode = octoResult.exitCode;
      summary.exitCode = exitCode;
      if (exitCode !== EXIT.ok) {
        summary.outcome = exitCode === EXIT.timeout ? 'timedOut' : 'failed';
        if (exitCode === EXIT.timeout) summary.timedOutStage = 'octopus';
      }
    }

    stdout(parsed.options.json ? `${JSON.stringify(summary, null, 2)}\n` : formatSummary(summary));
    return exitCode;
  } catch (err) {
    const code = err instanceof WaitError ? err.code : EXIT.failure;
    stderr(err instanceof WaitError ? err.message : `Unexpected error: ${err?.message ?? err}`);
    return code;
  }
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (isMain) {
  run(process.argv.slice(2)).then(code => { process.exitCode = code; });
}
