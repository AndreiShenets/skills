import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { resolve } from 'node:path';
import { AzdoError, EXIT, usage } from './errors.mjs';

const execFileAsync = promisify(execFile);
const CONTROLS = /[\u0000-\u001f\u007f-\u009f]/u;

async function runGit(args, cwd) {
  const { stdout } = await execFileAsync('git', args, { cwd, shell: false, encoding: 'utf8' });
  return stdout;
}

function text(value, label) {
  if (typeof value !== 'string' || !value || value !== value.trim() || CONTROLS.test(value)) {
    usage(`Invalid ${label}: use a nonempty value without surrounding whitespace or control characters.`);
  }
  return value;
}

function segment(value, label, decode = true) {
  text(value, label);
  let result;
  try { result = decode ? decodeURIComponent(value) : value; }
  catch { usage(`Invalid percent encoding in ${label}.`); }
  text(result, label);
  if (result === '.' || result === '..' || /[/\\?#]/u.test(result)) {
    usage(`Invalid ${label}: path traversal and path/query separators are not allowed.`);
  }
  return result;
}

function collectionPath(value) {
  text(value, '--collection');
  const stripped = value.replace(/^\//u, '').replace(/\/$/u, '');
  return stripped.split('/').map(part => segment(part, '--collection')).join('/');
}

/** Encode already-decoded path segments, retaining collection-path separators. */
export function encodePath(value) {
  return value.split('/').map(part => encodeURIComponent(segment(part, 'path', false))).join('/');
}

function parseUrl(value, label, protocols) {
  text(value, label);
  // Check the raw input before URL can normalize away dot segments or backslashes.
  if (/[\\?#]/u.test(value)) usage(`Invalid ${label}: queries, fragments and backslashes are not supported.`);
  const match = value.match(/^([a-z]+):\/\/([^/]+)(\/.*)?$/iu);
  if (!match) usage(`Invalid ${label}: expected a supported absolute clone URL.`);
  let url;
  try { url = new URL(value); }
  catch { usage(`Invalid ${label}: expected a valid URL.`); }
  if (!protocols.includes(url.protocol) || !url.hostname || url.password ||
      (url.protocol === 'https:' && match[2].includes('@'))) {
    usage(`Invalid ${label}: use HTTPS without credentials, or a supported SSH clone URL.`);
  }
  if (url.username) segment(url.username, 'SSH username');
  const path = match[3] ?? '';
  const parts = path.replace(/^\//u, '').replace(/\/$/u, '').split('/');
  if (path && path !== '/') parts.forEach(part => segment(part, label));
  return { url, path, parts };
}

function serverOrigin(value, label = '--server') {
  const { url, path } = parseUrl(value, label, ['https:']);
  if (path && path !== '/') usage(`Invalid ${label}: provide only an HTTPS origin; put paths in --collection.`);
  return url.origin;
}

function cloneContext(value, trustedServer) {
  let parsed;
  if (/^[a-z]+:\/\//iu.test(value)) {
    parsed = parseUrl(value, 'repository URL', ['https:', 'ssh:']);
  } else {
    // Supported scp format: [user@]host:collection/project/_git/repository.
    text(value, 'repository URL');
    const match = value.match(/^(?:([^@/:]+)@)?([^@/:]+):(.+)$/u);
    if (!match) usage('Unsupported repository remote: use an HTTPS/SSH Azure DevOps clone URL or explicit context.');
    parsed = parseUrl(`ssh://${match[1] ? `${match[1]}@` : ''}${match[2]}/${match[3]}`, 'repository URL', ['ssh:']);
  }
  const { url, parts } = parsed;
  if (parts.length < 4 || parts.at(-2) !== '_git') {
    usage('Unsupported repository URL: expected collection/project/_git/repository (collection may contain multiple path segments).');
  }
  const decoded = parts.map(part => segment(part, 'repository URL'));
  let origin = null;
  if (url.protocol === 'https:') origin = url.origin;
  // Never infer an HTTP port or HTTPS origin from an SSH remote; only associate
  // the trusted HTTPS origin when the hostnames match.
  else if (!trustedServer) {
    usage('Unknown SSH-to-HTTPS mapping: supply --server or AZURE_DEVOPS_SERVER with the intended HTTPS origin.');
  } else if (new URL(trustedServer).hostname.toLowerCase() === url.hostname.toLowerCase()) {
    origin = trustedServer;
  }
  return {
    origin,
    collection: decoded.slice(0, -3).join('/'),
    project: decoded.at(-3),
    repo: decoded.at(-1),
  };
}

function isRepositoryUrl(value) {
  return /^[a-z]+:\/\//iu.test(value) || /@[^/]+:/u.test(value) || /^[^/:]+:.+\/_git\//u.test(value);
}

/** Resolve offline context; git is an injectable async (argumentArray, cwd) => stdout seam. */
export async function resolveContext(options = {}, { env = process.env, git = runGit, requireRepository = true } = {}) {
  const cwd = resolve(options.cwd === undefined ? process.cwd() : text(options.cwd, '--cwd'));
  const explicitServer = options.server === undefined ? null : serverOrigin(options.server);
  const envServer = !explicitServer && env.AZURE_DEVOPS_SERVER ? serverOrigin(env.AZURE_DEVOPS_SERVER, 'AZURE_DEVOPS_SERVER') : null;
  const trustedServer = explicitServer || envServer;
  const explicit = {
    origin: explicitServer,
    collection: options.collection === undefined ? null : collectionPath(options.collection),
    project: options.project === undefined ? null : segment(options.project, '--project'),
    repo: options.repo === undefined ? null : text(options.repo, '--repo'),
  };
  let repositoryUrl = null;
  if (explicit.repo !== null) {
    if (isRepositoryUrl(explicit.repo)) {
      repositoryUrl = cloneContext(explicit.repo, trustedServer);
      for (const key of ['origin', 'collection', 'project']) {
        if (explicit[key] !== null && repositoryUrl[key] !== null && explicit[key] !== repositoryUrl[key]) {
          usage(`Repository URL contradicts explicit --${key === 'origin' ? 'server' : key}.`);
        }
      }
      explicit.repo = repositoryUrl.repo;
    } else explicit.repo = segment(explicit.repo, '--repo');
  }
  const completeExplicit = Boolean(
    (explicit.origin || repositoryUrl?.origin || envServer) &&
    (explicit.collection || repositoryUrl?.collection) &&
    (explicit.project || repositoryUrl?.project) && (explicit.repo || !requireRepository),
  );

  let remote = options.remote === undefined ? null : text(options.remote, '--remote');
  if (remote?.startsWith('-')) usage('Invalid --remote: a remote name cannot start with a dash.');
  let inferred = null;
  let localBranch = null;
  try {
    const remotes = (await git(['remote'], cwd)).trim().split(/\r?\n/u).filter(Boolean);
    if (remote && !remotes.includes(remote)) usage(`Git remote '${remote}' does not exist in the selected --cwd.`);
    if (!remote) {
      if (remotes.includes('origin')) remote = 'origin';
      else if (remotes.length === 1) remote = remotes[0];
      else if (remotes.length > 1 && !completeExplicit) usage('Ambiguous Git remotes: select one with --remote or provide complete explicit context.');
    }
    if (remote) {
      const clone = (await git(['remote', 'get-url', '--', remote], cwd)).trim();
      try { inferred = cloneContext(clone, trustedServer); }
      catch (error) { if (!completeExplicit || options.remote !== undefined) throw error; }
    }
    try {
      const branch = (await git(['symbolic-ref', '--quiet', '--short', 'HEAD'], cwd)).trim();
      if (branch) localBranch = text(branch, 'local branch');
    } catch { /* Detached HEAD or no usable branch: never assume a default branch. */ }
  } catch (error) {
    if (error instanceof AzdoError) throw error;
    if (options.remote !== undefined || !completeExplicit) {
      throw new AzdoError(error.code === 'ENOENT'
        ? 'Git is unavailable. Provide complete --server/--collection/--project/--repo context without --remote, or request externally provisioned Git; do not install it automatically.'
        : 'Cannot read Git context in the selected --cwd. Choose a local repository or provide complete explicit context.', EXIT.usage);
    }
  }

  const origin = explicit.origin || repositoryUrl?.origin || (completeExplicit && options.remote === undefined ? envServer : inferred?.origin || envServer);
  const collection = explicit.collection || repositoryUrl?.collection || inferred?.collection;
  const project = explicit.project || repositoryUrl?.project || inferred?.project;
  const repo = explicit.repo || inferred?.repo;
  const missing = Object.entries({ server: origin, collection, project, ...(requireRepository ? { repo } : {}) }).filter(([, value]) => !value).map(([key]) => `--${key}`);
  if (missing.length) usage(`Missing Azure DevOps context: supply ${missing.join(', ')} or select a supported local Git remote.`);
  let trustSource;
  if (explicitServer) trustSource = '--server';
  else if (envServer === origin) trustSource = 'AZURE_DEVOPS_SERVER';
  else usage('Untrusted inferred server: supply --server or AZURE_DEVOPS_SERVER with the intended HTTPS origin (a PAT alone does not establish trust).');

  const collectionUrl = `${origin}/${encodePath(collection)}`;
  return { origin, collection, project, repo, cwd, remote, localBranch, inferred, trustSource,
    collectionUrl, projectUrl: `${collectionUrl}/${encodePath(project)}` };
}

/** Match names or a live name/GUID pair before using the local branch for a resolved repository. */
export function matchesLocalRepository(context, liveRepository) {
  const local = context.inferred;
  if (!local || local.origin !== context.origin || local.collection.toLowerCase() !== context.collection.toLowerCase()) return false;
  const same = (left, right) => typeof left === 'string' && typeof right === 'string' && left.toLowerCase() === right.toLowerCase();
  const liveProject = liveRepository?.project;
  if (liveProject) {
    const projectNames = [liveProject.name, liveProject.id];
    if (!projectNames.some(name => same(local.project, name)) ||
        !projectNames.some(name => same(context.project, name))) return false;
  } else if (!same(local.project, context.project)) return false;
  if (!liveRepository) return same(local.repo, context.repo);
  return [liveRepository.name, liveRepository.id].some(name => same(context.repo, name)) &&
    [liveRepository.name, liveRepository.id].some(name => same(local.repo, name));
}
