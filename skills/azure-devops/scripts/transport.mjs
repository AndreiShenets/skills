import { spawn } from 'node:child_process';
import { access, chmod, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { rmSync, writeSync } from 'node:fs';
import { constants } from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { AzdoError, EXIT, usage, systemError } from './errors.mjs';

// curl 7.61 is a conservative TLS-1.3-era baseline; actual TLS support is
// backend-dependent. Keep curl's normal certificate checks and TLS negotiation.
const MIN_CURL = [7, 61, 0];
const MUTATIONS = new Set(['POST', 'PATCH', 'PUT', 'DELETE']);
// These failures precede HTTP submission, but only when no response was received.
const NOT_SENT = new Set([5, 6, 7, 35, 51, 58, 60, 77, 83, 90, 91]);
const activeChildren = new Set();
const activeCleanups = new Set();
const activeMutations = new Set();
const signalHandlers = new Map();

function registerSignalCleanup(cleanup) {
  activeCleanups.add(cleanup);
  // Do not override an embedding application's signal handling. For the CLI's
  // default signals, stop curl, remove private artifacts, then preserve exit intent.
  for (const [signal, code] of [['SIGINT', 130], ['SIGTERM', 143]]) {
    if (signalHandlers.has(signal) || process.listenerCount(signal)) continue;
    const handler = () => {
      const unknown = activeMutations.size > 0;
      for (const child of activeChildren) { try { child.kill(); } catch { /* best effort */ } }
      for (const remove of activeCleanups) remove();
      if (unknown) { try { writeSync(2, 'Interrupted during possible write submission; outcome unknown. Reconcile read-only before another write.\n'); } catch { /* Preserve exit 7 even with a closed diagnostic pipe. */ } }
      process.exit(unknown ? EXIT.unknown : code);
    };
    signalHandlers.set(signal, handler);
    process.on(signal, handler);
  }
  return () => {
    activeCleanups.delete(cleanup);
    if (activeCleanups.size) return;
    for (const [signal, handler] of signalHandlers) process.removeListener(signal, handler);
    signalHandlers.clear();
  };
}

function validateUrl(value, origin) {
  let url;
  try { url = new URL(value); } catch { usage('Transport requires a valid absolute HTTPS URL.'); }
  const text = String(value);
  const authority = /^[a-z][a-z\d+.-]*:\/\/([^/?#]*)/i.exec(text.trim())?.[1];
  if (url.protocol !== 'https:' || url.username || url.password || text.includes('#') || authority?.includes('@')) {
    usage('Transport requires HTTPS without URL credentials or fragments.');
  }
  if (origin && url.origin !== origin) usage('Transport refuses a URL outside the resolved server origin.');
  return url;
}

function cleanEnv(env, secrets) {
  const tokens = secrets.filter(value => typeof value === 'string' && value.length > 0);
  const encoded = tokens.map(value => Buffer.from(`:${value}`).toString('base64'));
  return Object.fromEntries(Object.entries(env).filter(([key, value]) =>
    key.toUpperCase() !== 'AZURE_DEVOPS_PAT' &&
    ![...tokens, ...encoded].some(secret => String(value).includes(secret))));
}

async function resolveCurl(env, platform) {
  if (platform === 'win32') {
    const root = Object.entries(env).find(([key]) => key.toLowerCase() === 'systemroot')?.[1];
    if (!root || !path.win32.isAbsolute(root)) {
      throw new AzdoError('Windows inbox curl is unavailable: SystemRoot must identify the Windows directory. A PAT cannot replace curl.');
    }
    return path.win32.join(root, 'System32', 'curl.exe');
  }
  for (const directory of (env.PATH ?? '').split(path.delimiter).filter(Boolean)) {
    if (!path.isAbsolute(directory)) continue;
    const candidate = path.resolve(directory, 'curl');
    try {
      await access(candidate, constants.X_OK);
      if ((await stat(candidate)).isFile()) return candidate;
    } catch { /* Try the next installed executable, never a shell alias. */ }
  }
  throw new AzdoError('curl is missing from PATH. Provision curl >= 7.61 with HTTPS and SSL support externally; a PAT cannot replace curl.');
}

// Never collect stderr: it can contain URLs, authentication details, or bodies.
function runCurl(spawnImpl, executable, args, env, input = '', capture = false) {
  return new Promise(resolve => {
    let child;
    let stdout = '';
    let settled = false;
    let timer;
    const finish = result => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      activeChildren.delete(child);
      resolve({ ...result, stdout });
    };
    try {
      child = spawnImpl(executable, args, {
        shell: false, windowsHide: true, env, stdio: ['pipe', capture ? 'pipe' : 'ignore', 'ignore'],
      });
    } catch (error) { finish({ error, notStarted: true }); return; }
    activeChildren.add(child);
    child.on('error', error => finish({ error }));
    child.on('close', (code, signal) => finish({ code, signal }));
    if (capture) child.stdout?.on('data', chunk => { stdout = (stdout + chunk.toString()).slice(0, 16384); });
    child.stdin?.on('error', () => { /* EPIPE accompanies a process failure; close determines its outcome. */ });
    // curl has its own 60s timeout; this watchdog also bounds a broken executable.
    timer = setTimeout(() => {
      child.kill();
      finish({ code: null, signal: 'timeout' });
    }, 65000);
    timer.unref?.();
    child.stdin?.end(input);
  });
}

function parseHeaders(text) {
  let final;
  for (const block of text.split(/\r?\n\r?\n/)) {
    const lines = block.split(/\r?\n/);
    const match = /^HTTP\/(?:\d+(?:\.\d+)?)\s+(\d{3})(?:\s|$)/i.exec(lines[0]);
    if (!match) continue;
    const headers = {};
    for (const line of lines.slice(1)) {
      const separator = line.indexOf(':');
      if (separator <= 0) continue;
      const key = line.slice(0, separator).toLowerCase().trim();
      const value = line.slice(separator + 1).trim();
      headers[key] = headers[key] ? `${headers[key]}, ${value}` : value;
    }
    final = { status: Number(match[1]), headers };
  }
  return final;
}

function authMessage(method, host) {
  return `${method === 'windows' ? 'Windows integrated' : 'PAT'} authentication failed or is unavailable for ${host}. ` +
    'Update the host-specific Windows Credential Manager entry for Windows authentication, or externally provision AZURE_DEVOPS_PAT for PAT authentication. ' +
    'Repositories/PRs require Code read or Code read/write; work items require Work Items read or Work Items read/write, within the credential owner’s permissions.';
}

function httpAction(status) {
  switch (status) {
    case 400: case 422:
      return 'Server rejected the input. Check arguments and body input against the operation --help; for api, also check the endpoint API version.';
    case 404: case 410:
      return 'Check --server/--collection/--project/--repo and the requested IDs or API path. Use repo list or repo view to confirm repository context; use pr view or issue view for IDs.';
    case 409: case 412:
      return 'Read the current PR/branch state or work-item revision before adjusting the authorized request; do not repeat an unchanged write.';
    case 405: case 406: case 413: case 415:
      return 'Check the supported operation, input size/format and endpoint API version against operation --help; do not bypass the CLI with manual writes.';
    case 429:
      return 'Request was throttled. Wait before a deliberate retry of a read; do not automatically repeat writes.';
    default:
      return status >= 500 ? 'Check server/proxy availability before a later deliberate read; do not change credentials or disable TLS verification.'
        : 'Check the operation --help and server compatibility; do not automatically repeat writes.';
  }
}

/**
 * One curl transport, with a read-only authentication preflight and pinned auth.
 * spawnImpl uses node:child_process.spawn's signature (including stdin/events).
 * tempRoot is an existing parent directory; each request owns a private child.
 */
export async function createTransport({ origin, pat, env = process.env, platform = process.platform, spawnImpl = spawn, tempRoot = tmpdir(), removeImpl = rm }) {
  const server = validateUrl(origin);
  const explicitPat = pat !== undefined;
  if (explicitPat && (typeof pat !== 'string' || !pat.length)) usage('--pat must be nonempty.');
  const environmentPat = Object.entries(env).find(([key]) => key.toUpperCase() === 'AZURE_DEVOPS_PAT')?.[1];
  const secrets = [pat, environmentPat];
  const childEnv = cleanEnv(env, secrets);
  const curl = await resolveCurl(env, platform);
  const versionResult = await runCurl(spawnImpl, curl, ['--disable', '--version'], childEnv, '', true);
  if (versionResult.error || versionResult.code !== 0) {
    throw new AzdoError('Selected curl is missing or could not run. Provision a compatible curl externally; a PAT cannot repair the transport.');
  }
  const version = /^curl (\d+)\.(\d+)\.(\d+)/m.exec(versionResult.stdout);
  const features = /^Features:\s*(.*)$/mi.exec(versionResult.stdout)?.[1].split(/\s+/) ?? [];
  const protocols = /^Protocols:\s*(.*)$/mi.exec(versionResult.stdout)?.[1].split(/\s+/) ?? [];
  const supportedVersion = version && MIN_CURL.some((minimum, index) =>
    Number(version[index + 1]) > minimum && MIN_CURL.slice(0, index).every((n, i) => Number(version[i + 1]) === n)) ||
    version && MIN_CURL.every((n, i) => Number(version[i + 1]) === n);
  if (!supportedVersion || !features.includes('SSL') || !protocols.includes('https')) {
    throw new AzdoError('curl >= 7.61 with HTTPS and SSL support is required. Provision a compatible transport externally; do not disable TLS verification.');
  }
  const integratedAvailable = platform === 'win32' && features.includes('SSPI') && features.includes('SPNEGO');
  let selected = explicitPat ? { method: 'pat', token: pat, source: '--pat' }
    : integratedAvailable ? { method: 'windows', source: 'Windows default credentials' }
      : { method: 'pat', token: environmentPat, source: 'AZURE_DEVOPS_PAT' };
  let pinned;
  const info = { curl, curlVersion: version.slice(1).join('.'), integratedAvailable,
    method: selected.method, credentialSource: selected.source };

  async function request(method, url, body, { contentType = 'application/json', readOnlyQuery = false } = {}, auth) {
    const target = validateUrl(url, server.origin);
    method = String(method).toUpperCase();
    if (!['GET', 'HEAD', 'POST', 'PATCH', 'PUT', 'DELETE', 'OPTIONS'].includes(method)) usage('Unsupported HTTP method.');
    if (!['application/json', 'application/json-patch+json'].includes(contentType)) usage('Unsupported JSON content type.');
    if (readOnlyQuery && (method !== 'POST' || !/\/_apis\/wit\/wiql$/i.test(target.pathname))) usage('Semantic read mode is restricted to the WIQL query endpoint.');
    const mutation = MUTATIONS.has(method) && !readOnlyQuery;
    const credential = auth ?? pinned;
    if (!credential) throw new AzdoError('Authenticate with a read-only preflight before making requests.', EXIT.auth);
    if (!['windows', 'pat'].includes(credential.method) || credential.method === 'windows' && !integratedAvailable ||
        credential.method === 'pat' && (typeof credential.token !== 'string' || !credential.token.length)) {
      throw new AzdoError(authMessage(credential.method, server.host), EXIT.auth);
    }
    // Serialize before creating files or submitting any request.
    let json;
    if (body !== undefined) {
      try { json = JSON.stringify(body); } catch { usage('Request body must be JSON serializable.'); }
      if (json === undefined) usage('Request body must be JSON serializable.');
    }
    const fileAction = 'Check temporary-directory availability, permissions and free space. Request was not sent.';
    let directory;
    try { directory = await mkdtemp(path.join(tempRoot, 'azdo-')); }
    catch (error) { throw systemError(error, 'private HTTP file preparation', fileAction, EXIT.failure, mutation ? { outcome: 'not-sent' } : undefined); }
    const cleanup = () => { try { rmSync(directory, { recursive: true, force: true }); } catch { /* best effort on process exit */ } };
    const releaseSignalCleanup = registerSignalCleanup(cleanup);
    process.once('exit', cleanup);
    let primaryError, submissionStarted = false;
    try {
      if (platform !== 'win32') await chmod(directory, 0o700);
      const headerFile = path.join(directory, 'headers');
      const responseFile = path.join(directory, 'response');
      await writeFile(headerFile, '', { mode: 0o600 });
      await writeFile(responseFile, '', { mode: 0o600 });
      // No --location: redirects are errors, never a credential-routing decision.
      // Bound connect and total time to prevent unattended agent sessions hanging.
      const args = ['--disable', '--silent', '--globoff', '--proto', '=https', '--connect-timeout', '15', '--max-time', '60',
        '--request', method, '--dump-header', headerFile, '--output', responseFile, '--header', 'Accept: application/json'];
      let config = '';
      if (credential.method === 'windows') args.push('--negotiate', '--user', ':');
      else {
        // Base64 is not a secret escape; keep even the encoded value off argv/disk.
        config = `header = "Authorization: Basic ${Buffer.from(`:${credential.token}`).toString('base64')}"\n`;
        args.push('--config', '-');
      }
      if (json !== undefined) {
        const requestFile = path.join(directory, 'request');
        await writeFile(requestFile, json, { mode: 0o600 });
        args.push('--header', `Content-Type: ${contentType}`, '--data-binary', `@${requestFile}`);
      }
      args.push('--url', target.href);
      if (mutation) activeMutations.add(directory);
      submissionStarted = true;
      const result = await runCurl(spawnImpl, curl, args, cleanEnv(childEnv, [credential.token]), config);
      let headersText;
      let responseText;
      try {
        headersText = await readFile(headerFile, 'latin1');
        responseText = await readFile(responseFile, 'utf8');
      } catch (error) {
        throw systemError(error, 'private HTTP response reading',
          `Check temporary-directory access.${mutation ? ' Write outcome is unknown; reconcile read-only and do not automatically repeat the write.' : ''}`,
          mutation ? EXIT.unknown : EXIT.failure, mutation ? { outcome: 'unknown' } : undefined);
      }
      const response = parseHeaders(headersText);
      if (result.error || result.code !== 0 || result.signal) {
        const spawnFailure = result.notStarted || result.error && ['ENOENT', 'EACCES', 'ENOEXEC'].includes(result.error.code);
        const definitelyNotSent = (spawnFailure || NOT_SENT.has(result.code)) && !response && !responseText;
        if (mutation && !definitelyNotSent) {
          throw new AzdoError(`Request to ${server.host} failed after possible submission; unknown outcome. Do not repeat the write without read-only reconciliation.`,
            EXIT.unknown, { outcome: 'unknown', ...(response ? { status: response.status } : {}) });
        }
        if (spawnFailure && definitelyNotSent) {
          throw systemError(result.error, 'curl process startup', 'Check the selected curl executable and permissions; request a compatible curl externally. Request was not sent.',
            EXIT.failure, mutation ? { outcome: 'not-sent' } : undefined);
        }
        throw new AzdoError(`curl could not complete the request to ${server.host}. Check DNS, connectivity, proxy settings and corporate CA trust; never disable TLS verification.`,
          EXIT.failure, { outcome: mutation ? 'not-sent' : undefined, ...(response ? { status: response.status } : {}) });
      }
      if (!response || response.status < 200) {
        throw new AzdoError(`No final HTTP response from ${server.host}${mutation ? '; unknown write outcome' : ''}.`,
          mutation ? EXIT.unknown : EXIT.failure, mutation ? { outcome: 'unknown' } : {});
      }
      if (response.status < 200 || response.status >= 300) {
        const status = response.status;
        if (mutation && (status >= 500 || status === 408)) {
          throw new AzdoError(`HTTP ${status} from ${server.host}; unknown write outcome. Reconcile with read-only requests before another write.`, EXIT.unknown, { status, outcome: 'unknown' });
        }
        const code = status === 401 ? EXIT.auth : status === 403 ? EXIT.permission : status === 404 ? EXIT.notFound : EXIT.failure;
        const message = status === 401 ? authMessage(credential.method, server.host)
          : status === 403 ? `${credential.method === 'windows' ? 'Windows integrated' : 'PAT'} access denied (HTTP 403) for ${server.host}. Check Code read/read-write for repositories/PRs or Work Items read/read-write and actual area permissions for work items; do not rotate credentials or bypass policy.`
          : status >= 300 && status < 400 ? `HTTP ${status} redirect refused for ${server.host}. Resolve the intended HTTPS server context explicitly.`
            : `HTTP ${status} from ${server.host}. ${httpAction(status)}`;
        throw new AzdoError(message, code, { status });
      }
      let data = null;
      if (responseText.trim()) {
        try { data = JSON.parse(responseText.replace(/^\uFEFF/, '')); } catch {
          throw new AzdoError(`HTTP ${response.status} from ${server.host} did not contain valid JSON${mutation ? '; mutation succeeded but requires read-back verification before another write' : ''}.`,
            mutation ? EXIT.verification : EXIT.failure, { status: response.status, ...(mutation ? { outcome: 'succeeded-unverified' } : {}) });
        }
      }
      return { ...response, data };
    } catch (error) {
      primaryError = error instanceof AzdoError ? error : systemError(error,
        submissionStarted ? 'HTTP request processing' : 'private HTTP file preparation',
        submissionStarted ? mutation ? 'Write outcome is unknown; reconcile read-only and do not automatically repeat the write.'
          : 'Check curl and temporary-directory access; use auth status with the same context for diagnostics.' : fileAction,
        mutation && submissionStarted ? EXIT.unknown : EXIT.failure,
        mutation ? { outcome: submissionStarted ? 'unknown' : 'not-sent' } : undefined);
      throw primaryError;
    } finally {
      try { await removeImpl(directory, { recursive: true, force: true }); }
      catch {
        cleanup();
        if (!primaryError) throw new AzdoError(`${mutation ? 'Mutation succeeded' : 'Request completed'}, but private response-file cleanup failed. Check the temporary directory; do not repeat a write automatically.`, mutation ? EXIT.verification : EXIT.failure);
      } finally {
        activeMutations.delete(directory);
        releaseSignalCleanup();
        process.removeListener('exit', cleanup);
      }
    }
  }

  async function authenticate(url) {
    // Repeated status checks use the pinned method too; never switch mid-operation.
    if (pinned) return request('GET', url);
    let response;
    try { response = await request('GET', url, undefined, {}, selected); } catch (error) {
      if (selected.method !== 'windows' || error.code !== EXIT.auth || error.status !== 401 || !environmentPat) throw error;
      selected = { method: 'pat', token: environmentPat, source: 'AZURE_DEVOPS_PAT' };
      info.method = selected.method;
      info.credentialSource = selected.source;
      response = await request('GET', url, undefined, {}, selected);
    }
    pinned = selected;
    info.method = pinned.method;
    info.credentialSource = pinned.source;
    return response;
  }
  return { info, request, authenticate };
}
