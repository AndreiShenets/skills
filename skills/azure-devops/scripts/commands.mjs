import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { AzdoError, EXIT, usage } from './errors.mjs';
import { matchesLocalRepository } from './context.mjs';

// 100 records is below refs' documented 1000 maximum and keeps read batches small.
const PAGE_SIZE = 100;
// Conservative client-side legacy Azure Repos bounds prevent oversized writes.
// They are not a live-discovered Server schema; v1 does not probe limits with writes.
export const PR_LIMITS = Object.freeze({ title: 400, description: 4000 });
const encode = encodeURIComponent;
export const FIELDS = {
  auth: ['curl', 'curlVersion', 'integratedAvailable', 'method', 'credentialSource', 'authenticated', 'problem', 'context'],
  repo: ['id', 'name', 'defaultBranch', 'project', 'webUrl', 'apiUrl', 'sshUrl', 'remoteUrl', 'context'],
  pr: ['pullRequestId', 'title', 'description', 'status', 'isDraft', 'sourceRefName', 'targetRefName', 'mergeStatus', 'creationDate', 'closedDate', 'createdBy', 'repository', 'webUrl', 'apiUrl', 'context', 'existing'],
  threads: ['id', 'status', 'isDeleted', 'publishedDate', 'lastUpdatedDate', 'comments', 'threadContext', 'pullRequestThreadContext', 'properties'],
  comment: ['pullRequestId', 'threadId', 'comment', 'webUrl', 'context'],
  checks: ['pullRequestId', 'summary', 'coverage', 'latestIteration', 'sourceCommit', 'statuses', 'policies', 'problems', 'webUrl', 'context'],
  api: ['data', 'continuationToken', 'apiUrl'],
};

export function publicContext(c) {
  return { server: c.origin, collection: c.collection, project: c.project, repository: c.repo, cwd: c.cwd, remote: c.remote, trustSource: c.trustSource };
}

export function apiUrl(c, path, query = {}, version = '7.0') {
  const url = new URL(`${c.projectUrl}/_apis/${path}`);
  url.searchParams.set('api-version', version);
  for (const [key, value] of Object.entries(query)) if (value !== undefined) url.searchParams.set(key, String(value));
  return url.href;
}

export function relativeApiUrl(c, path) {
  if (!path || /[\\\s#@]/.test(path) || path.startsWith('/') || /^[a-z][\w+.-]*:/i.test(path)) usage('api requires a collection-relative path; see api --help.');
  const pathname = path.split('?')[0];
  let decoded;
  try { decoded = decodeURIComponent(pathname); } catch { usage('api path has malformed encoding.'); }
  if (decoded.includes('%') || decoded.includes('\\') || decoded.includes('//') || decoded.split('/').some(x => x === '.' || x === '..') || /[\x00-\x20]/.test(decoded)) usage('api path traversal or ambiguous encoding is not supported.');
  const url = new URL(path, `${c.collectionUrl}/`);
  if (url.origin !== c.origin || !url.pathname.startsWith(new URL(`${c.collectionUrl}/`).pathname) || url.username || url.password) usage('api path must stay inside the resolved HTTPS collection.');
  if (!url.searchParams.has('api-version')) url.searchParams.set('api-version', '7.0');
  return url.href;
}

export function collection(response, label) {
  if (response.headers?.['x-ms-continuationtoken']) throw new AzdoError(`${label} returned unexpected continuation metadata; coverage is incomplete. Use api with its endpoint-specific paging contract.`, EXIT.incomplete);
  const data = response.data;
  if (Array.isArray(data)) return data;
  if (!Array.isArray(data?.value)) throw new AzdoError(`${label} returned an unsupported collection contract.`, EXIT.incomplete);
  return data.value;
}

export async function offsetPages(get, url, limit = 0, identity = x => x.id) {
  const all = [], seen = new Set(), pageSignatures = new Set();
  let skip = 0;
  for (;;) {
    const top = limit ? Math.min(PAGE_SIZE, limit - all.length) : PAGE_SIZE;
    const next = new URL(url);
    next.searchParams.set('$top', String(top));
    next.searchParams.set('$skip', String(skip));
    const page = collection(await get(next.href), 'Paged endpoint');
    if (!page.length) return all;
    const signature = JSON.stringify(page.map(identity));
    if (pageSignatures.has(signature)) throw new AzdoError('Server repeated a page; collection coverage is incomplete.', EXIT.incomplete);
    pageSignatures.add(signature);
    for (const item of page) {
      const id = identity(item);
      if (!seen.has(id)) { seen.add(id); all.push(item); }
    }
    skip += page.length;
    if (limit && all.length >= limit) return all.slice(0, limit);
    // Keep going after a short page: Server may clamp requested page size.
  }
}

export async function refs(get, c, repoId, branch) {
  const all = [], tokens = new Set();
  let token;
  do {
    const response = await get(apiUrl(c, `git/repositories/${encode(repoId)}/refs`, { filter: branch.replace(/^refs\//, ''), '$top': PAGE_SIZE, continuationToken: token }));
    const page = Array.isArray(response.data) ? response.data : response.data?.value;
    if (!Array.isArray(page)) throw new AzdoError('Refs returned an unsupported collection contract.', EXIT.incomplete);
    all.push(...page);
    token = response.headers?.['x-ms-continuationtoken'];
    if (token && tokens.has(token)) throw new AzdoError('Refs repeated a continuation token.', EXIT.incomplete);
    if (token) tokens.add(token);
  } while (token);
  return all;
}

export function branchRef(value) {
  if (!value || value.startsWith('-') || /[\s~^:?*\[\\\x00-\x1f]/.test(value) || value.includes('..') || value.includes('@{') || value.endsWith('/') || value.endsWith('.') || value.includes('//') || value.split('/').some(x => x.startsWith('.') || x.endsWith('.lock')) || (value.startsWith('refs/') && !value.startsWith('refs/heads/'))) usage('A branch must be a valid branch name or refs/heads/name; see pr --help.');
  return value.startsWith('refs/heads/') ? value : `refs/heads/${value}`;
}

export async function bodyInput(file, cwd, stdin = process.stdin) {
  let bytes;
  try {
    if (file === '-') {
      if (stdin.isTTY) usage('--body-file - requires piped UTF-8 stdin; execution is noninteractive.');
      const chunks = [];
      for await (const chunk of stdin) chunks.push(Buffer.from(chunk));
      bytes = Buffer.concat(chunks);
    } else bytes = await readFile(resolve(cwd, file));
  } catch (error) {
    if (error instanceof AzdoError) throw error;
    usage('Cannot read --body-file; provide a readable UTF-8 file.');
  }
  try {
    // Strip a UTF-8 BOM, otherwise preserve content including CRLF and final newline.
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch { usage('--body-file must contain valid UTF-8, not UTF-16 or a legacy code page.'); }
}

export function timestamp(value) {
  if (typeof value !== 'string') return null;
  const m = /^(\d{4})-(\d\d)-(\d\d)T(\d\d):(\d\d):(\d\d)(?:\.(\d+))?(Z|[+-]\d\d:\d\d)$/.exec(value);
  if (!m) return null;
  const [year, month, day, hour, minute, second] = m.slice(1, 7).map(Number);
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  if (month < 1 || month > 12 || day < 1 || day > days[month - 1] || hour > 23 || minute > 59 || second > 59) return null;
  const whole = Date.parse(`${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}${m[8]}`);
  return Number.isFinite(whole) ? { seconds: whole / 1000, fraction: m[7] ?? '' } : null;
}

function atOrAfter(value, threshold) {
  const actual = timestamp(value);
  if (!actual) return false;
  if (actual.seconds !== threshold.seconds) return actual.seconds > threshold.seconds;
  const precision = Math.max(actual.fraction.length, threshold.fraction.length);
  return actual.fraction.padEnd(precision, '0') >= threshold.fraction.padEnd(precision, '0');
}

export function filterThreads(threads, options) {
  const since = options.since ? timestamp(options.since) : null;
  if (options.since && !since) usage('--since requires a valid ISO calendar timestamp with timezone.');
  return threads.filter(t => options['include-deleted'] || !t.isDeleted).map(t => ({ ...t, comments: (t.comments ?? []).filter(comment => {
    if (!options['include-deleted'] && comment.isDeleted) return false;
    if (!options['include-system'] && !['text', 1].includes(comment.commentType)) return false;
    if (options.author && ![comment.author?.id, comment.author?.uniqueName].some(x => x?.toLowerCase() === options.author.toLowerCase())) return false;
    return since === null || atOrAfter(comment.publishedDate, since);
  }) })).filter(t => t.comments.length);
}

function repoOutput(r, c) {
  const webUrl = `${c.projectUrl}/_git/${encode(r.name)}`;
  return { ...r, webUrl, apiUrl: r.url ?? apiUrl(c, `git/repositories/${encode(r.id)}`), context: publicContext(c) };
}

function prOutput(pr, c, repo) {
  return { ...pr, description: pr.description ?? '', isDraft: pr.isDraft ?? false, webUrl: `${c.projectUrl}/_git/${encode(repo.name)}/pullrequest/${pr.pullRequestId}`, apiUrl: pr.url ?? apiUrl(c, `git/repositories/${encode(repo.id)}/pullRequests/${pr.pullRequestId}`), context: publicContext(c) };
}

function assertOwned(pr, repo, id) {
  if (String(pr?.pullRequestId) !== String(id) || pr?.repository?.id?.toLowerCase() !== repo.id.toLowerCase()) throw new AzdoError('PR identity/repository does not match the selected context.', EXIT.usage);
}

export function summarizeChecks(statuses, policies, latestIteration, problems) {
  const currentStatuses = statuses.map(s => ({ ...s, currentness: !Number.isInteger(s.iterationId) || !latestIteration ? 'unknown' : s.iterationId === latestIteration ? 'current' : 'stale', blocking: null }));
  const currentPolicies = policies.map(p => ({ ...p, blocking: p.configuration?.isBlocking ?? null, currentness: p.context?.isExpired === true ? 'stale' : 'server-evaluation' }));
  const byContext = new Map(), ambiguousContexts = new Set();
  const contextKey = s => `${s.context?.genre ?? ''}/${s.context?.name ?? s.id}`;
  for (const s of currentStatuses) {
    const key = contextKey(s);
    const previous = byContext.get(key);
    if (!previous) { byContext.set(key, s); continue; }
    const date = s.updatedDate ?? s.creationDate, previousDate = previous.updatedDate ?? previous.creationDate;
    const time = timestamp(date), previousTime = timestamp(previousDate);
    if (!time || !previousTime) { ambiguousContexts.add(key); continue; }
    if (atOrAfter(date, previousTime)) {
      if (atOrAfter(previousDate, time) && s.state !== previous.state) ambiguousContexts.add(key);
      byContext.set(key, s);
    }
  }
  const applicablePolicies = currentPolicies.filter(p => p.configuration?.isEnabled !== false && !p.configuration?.isDeleted && p.status !== 'notApplicable');
  const effective = [...byContext.values()].map(s => ambiguousContexts.has(contextKey(s)) ? { ...s, currentness: 'unknown' } : s);
  const failed = effective.some(s => s.currentness === 'current' && ['failed', 'error'].includes(s.state)) || applicablePolicies.some(p => p.currentness !== 'stale' && ['rejected', 'broken'].includes(p.status));
  const pending = effective.some(s => s.currentness === 'current' && s.state === 'pending') || applicablePolicies.some(p => p.currentness !== 'stale' && ['queued', 'running'].includes(p.status));
  const unknown = problems.length || effective.some(s => s.currentness !== 'current' || !['succeeded', 'failed', 'error', 'pending', 'notApplicable'].includes(s.state)) || applicablePolicies.some(p => p.currentness === 'stale' || !['approved', 'rejected', 'broken', 'queued', 'running'].includes(p.status) || p.blocking === null);
  const summary = failed ? 'failed' : unknown ? 'unknown' : pending ? 'pending' : !effective.length && !applicablePolicies.length ? 'no-configured-checks' : 'passed';
  return { summary, coverage: unknown ? 'incomplete' : 'complete', statuses: currentStatuses.map(s => ambiguousContexts.has(contextKey(s)) ? { ...s, recency: 'unknown' } : s), policies: currentPolicies };
}

export async function executeCommand(parsed, c, transport, { stdin = process.stdin, diagnostic = () => {} } = {}) {
  const { command, options: o, args } = parsed;
  const get = url => transport.request('GET', url);
  const preflight = apiUrl(c, `git/repositories${c.repo && command !== 'repo list' ? `/${encode(c.repo)}` : ''}`);
  let checked;
  try { checked = await transport.authenticate(preflight); }
  catch (error) {
    if (command !== 'auth status' || !(error instanceof AzdoError)) throw error;
    diagnostic(error.message);
    return { data: { ...transport.info, authenticated: false, problem: error.message, context: publicContext(c) }, exitCode: error.code };
  }
  if (command === 'auth status') return { data: { ...transport.info, authenticated: true, context: publicContext(c) } };
  if (command === 'api') {
    const url = relativeApiUrl(c, args[0]);
    const response = await get(url);
    return { data: { data: response.data, continuationToken: response.headers?.['x-ms-continuationtoken'] ?? null, apiUrl: url } };
  }
  if (command === 'repo list') return { data: collection(checked, 'Repositories').map(r => repoOutput(r, c)) };
  const repo = checked.data;
  if (!repo?.id || !repo?.name || !repo?.project?.id) throw new AzdoError('Repository preflight returned an unsupported identity contract.', EXIT.incomplete);
  if (![repo.id, repo.name].some(value => typeof value === 'string' && value.toLowerCase() === c.repo.toLowerCase())) usage('Server resolved a different repository. No mutation submitted.');
  if (repo.project.name && c.project.toLowerCase() !== repo.project.name.toLowerCase() && c.project.toLowerCase() !== repo.project.id.toLowerCase()) usage('Server resolved a different project. No mutation submitted.');
  if (command === 'repo view') return { data: repoOutput(repo, c) };
  const prPath = `git/repositories/${encode(repo.id)}/pullRequests`;
  const list = async (head, base, state = 'active', limit = 0) => {
    const items = await offsetPages(get, apiUrl(c, prPath, { 'searchCriteria.sourceRefName': head, 'searchCriteria.targetRefName': base, 'searchCriteria.status': state }), limit, x => x.pullRequestId);
    return items.map(pr => prOutput(pr, c, repo));
  };
  if (command === 'pr list') {
    let items = await list(o.head && branchRef(o.head), o.base && branchRef(o.base), o.state ?? 'active', Number(o.limit ?? 30));
    // List descriptions are truncated by the API; hydrate only when requested.
    if (o.json?.split(',').includes('description')) {
      const full = [];
      for (const p of items) {
        const detail = (await get(apiUrl(c, `${prPath}/${p.pullRequestId}`))).data;
        assertOwned(detail, repo, p.pullRequestId);
        full.push(prOutput(detail, c, repo));
      }
      items = full;
    }
    return { data: items };
  }
  const readPr = async id => {
    const p = (await get(apiUrl(c, `${prPath}/${id}`))).data;
    assertOwned(p, repo, id);
    return prOutput(p, c, repo);
  };
  const threads = async id => collection(await get(apiUrl(c, `${prPath}/${id}/threads`)), 'PR threads');
  const mutate = async (method, url, body, verify, reconcile) => {
    let response;
    try { response = await transport.request(method, url, body); }
    catch (error) {
      if (error.code !== EXIT.unknown) throw error;
      diagnostic('Unknown write outcome. The request will not be replayed. Attempting read-only reconciliation.');
      let detail = 'Read-only reconciliation unavailable.';
      try { detail = await reconcile(); } catch { /* Preserve uncertainty, not a secondary read error. */ }
      throw new AzdoError(`Unknown write outcome. ${detail} Inspect the server and obtain deliberate follow-up before another write.`, EXIT.unknown);
    }
    try { return await verify(response.data); }
    catch (error) { throw new AzdoError(`Mutation succeeded, but read-back verification failed. ${error instanceof AzdoError ? error.message : 'Could not confirm the intended content.'} Inspect the result; do not automatically repeat the write.`, EXIT.verification); }
  };
  if (command === 'pr create') {
    let head = o.head;
    if (!head) {
      const inferred = c.inferred;
      const sameLocation = inferred && inferred.origin === c.origin && inferred.collection.toLowerCase() === c.collection.toLowerCase() && [repo.project.name, repo.project.id].some(p => p?.toLowerCase() === inferred.project.toLowerCase());
      let sameRepo = matchesLocalRepository(c, repo);
      if (sameLocation && !sameRepo) {
        const local = (await get(apiUrl(c, `git/repositories/${encode(inferred.repo)}`))).data;
        sameRepo = local.id?.toLowerCase() === repo.id.toLowerCase();
      }
      if (!sameRepo || !c.localBranch) usage('Cannot infer --head from this local repository. Pass an explicit published source branch; see pr create --help.');
      head = c.localBranch;
    }
    head = branchRef(head);
    const base = branchRef(o.base ?? repo.defaultBranch);
    if (head === base) usage('Source and target branches must differ.');
    if (!(await refs(get, c, repo.id, head)).some(r => r.name === head)) throw new AzdoError('Source branch is unpublished or absent in the selected server repository. Publish it deliberately using normal Git tools; no push was performed.', EXIT.notFound);
    if (!(await refs(get, c, repo.id, base)).some(r => r.name === base)) throw new AzdoError('Target branch does not exist in the selected repository.', EXIT.notFound);
    const existing = await list(head, base);
    if (existing.length) { diagnostic('An active PR already exists; no write submitted.'); return { data: { ...await readPr(existing[0].pullRequestId), existing: true }, creation: true }; }
    const description = await bodyInput(o['body-file'], c.cwd, stdin);
    if (description.length > PR_LIMITS.description) usage('PR description exceeds the conservative client cap of 4000 UTF-16 code units.');
    const body = { title: o.title, description, sourceRefName: head, targetRefName: base, isDraft: !!o.draft };
    const data = await mutate('POST', apiUrl(c, prPath), body, async result => {
      if (!Number.isInteger(result?.pullRequestId)) throw new AzdoError('Creation response did not identify the PR.');
      const p = await readPr(result.pullRequestId);
      if (Object.entries(body).some(([key, value]) => p[key] !== value)) throw new AzdoError(`PR ${result.pullRequestId} content differs from submitted fields.`);
      return p;
    }, async () => {
      const matches = await list(head, base);
      return matches.length ? `Possible existing result(s): ${matches.map(p => p.webUrl).join(', ')}; identity/content must be checked.` : 'No matching active PR is visible yet; this does not prove the write failed.';
    });
    return { data, creation: true };
  }
  const id = Number(args[0]);
  const pr = await readPr(id);
  if (command === 'pr view') return { data: pr };
  if (command === 'pr threads') return { data: filterThreads(await threads(id), o) };
  if (command === 'pr edit') {
    const body = {};
    if (o.title !== undefined) body.title = o.title;
    if (o['body-file'] !== undefined) {
      body.description = await bodyInput(o['body-file'], c.cwd, stdin);
      if (body.description.length > PR_LIMITS.description) usage('PR description exceeds the conservative client cap of 4000 UTF-16 code units.');
    }
    return { data: await mutate('PATCH', apiUrl(c, `${prPath}/${id}`), body, async () => {
      const updated = await readPr(id);
      if (Object.entries(body).some(([key, value]) => updated[key] !== value)) throw new AzdoError(`PR ${id} content differs from submitted fields.`);
      return updated;
    }, async () => {
      const updated = await readPr(id);
      return Object.entries(body).every(([key, value]) => updated[key] === value) ? `PR ${id} now matches intended fields; attribution to this request remains uncertain.` : `PR ${id} does not currently match intended fields.`;
    }) };
  }
  if (command === 'pr comment') {
    const content = await bodyInput(o['body-file'], c.cwd, stdin);
    if (!content.trim()) usage('Comment body must not be empty.');
    const threadId = o.thread && Number(o.thread), parentId = o.parent && Number(o.parent);
    let before = [];
    if (threadId) {
      const thread = (await threads(id)).find(t => t.id === threadId);
      if (!thread || thread.isDeleted || !(thread.comments ?? []).some(x => x.id === parentId && !x.isDeleted)) throw new AzdoError('Reply thread/parent does not belong to this PR, or is deleted. No write submitted.', EXIT.notFound);
      before = (thread.comments ?? []).map(x => x.id);
    }
    const body = threadId ? { content, parentCommentId: parentId, commentType: 1 } : { comments: [{ content, parentCommentId: 0, commentType: 1 }], status: 1 };
    const url = apiUrl(c, `${prPath}/${id}/threads${threadId ? `/${threadId}/comments` : ''}`);
    return { data: await mutate('POST', url, body, async result => {
      const tid = threadId ?? result?.id;
      const cid = threadId ? result?.id : result?.comments?.[0]?.id;
      if (!Number.isInteger(tid) || !Number.isInteger(cid)) throw new AzdoError('Comment response did not identify its thread/comment.');
      const thread = (await threads(id)).find(t => t.id === tid);
      const comment = thread?.comments?.find(x => x.id === cid);
      if (!comment || comment.isDeleted || comment.content !== content || (comment.parentCommentId ?? 0) !== (parentId ?? 0)) throw new AzdoError(`Thread ${tid}, comment ${cid} differs from submitted content/parent.`);
      return { pullRequestId: id, threadId: tid, comment: { ...comment, parentCommentId: comment.parentCommentId ?? 0 }, webUrl: pr.webUrl, context: publicContext(c) };
    }, async () => {
      const matches = (await threads(id)).filter(t => !threadId || t.id === threadId).flatMap(t => (t.comments ?? []).filter(x => x.content === content && !before.includes(x.id)).map(x => `thread ${t.id}/comment ${x.id}`));
      return matches.length ? `Possible matching content: ${matches.join(', ')}; identical text is not proof of request identity.` : 'No matching content is visible yet; this does not prove the write failed.';
    }) };
  }
  if (command === 'pr checks') {
    const problems = [];
    const optionalRead = async (url, label, paged = false) => {
      try { return paged ? await offsetPages(get, url, 0, x => x.evaluationId) : collection(await get(url), label); }
      catch (error) { problems.push({ endpoint: label, status: error.status ?? null, message: error instanceof AzdoError ? error.message : 'Read failed.' }); return []; }
    };
    const iterations = await optionalRead(apiUrl(c, `${prPath}/${id}/iterations`), 'iterations');
    const latestIteration = iterations.length ? Math.max(...iterations.map(x => x.id)) : null;
    const statuses = await optionalRead(apiUrl(c, `${prPath}/${id}/statuses`), 'statuses');
    const policies = await optionalRead(apiUrl(c, 'policy/evaluations', { artifactId: `vstfs:///CodeReview/CodeReviewId/${repo.project.id}/${id}`, includeNotApplicable: true }, '7.0-preview.1'), 'policies', true);
    const data = { pullRequestId: id, ...summarizeChecks(statuses, policies, latestIteration, problems), latestIteration, sourceCommit: pr.lastMergeSourceCommit?.commitId ?? null, problems, webUrl: pr.webUrl, context: publicContext(c) };
    return { data, exitCode: { failed: EXIT.checksFailed, pending: EXIT.pending, unknown: EXIT.incomplete }[data.summary] ?? 0 };
  }
  usage('Unsupported command; see --help.');
}
