import { AzdoError, EXIT, usage } from './errors.mjs';
import { apiUrl, bodyInput, collection, publicContext } from './commands.mjs';

const bodyFlags = { body: 'Inline body; mutually exclusive with --body-file.', 'body-file': 'UTF-8 body file or - for piped stdin; relative to --cwd.', 'body-format': 'markdown (default, stored as preformatted source) or html (native HTML).' };
const relationFlags = { parent: 'Parent work-item ID; refuses replacing a different parent.', 'blocked-by': 'Comma-separated predecessor work-item IDs; add native blocking links.', link: 'HTTPS spec/reference URL; add a native hyperlink.' };
const editFlags = { title: 'New nonempty title (maximum 255 UTF-16 code units).', ...bodyFlags, 'if-rev': 'Expected revision from issue view; required when replacing a body. Refuses stale input before any write.', state: 'Exact project workflow state name.', assignee: 'One account login/GUID or @me; deliberately replaces assignment.', 'if-unassigned': 'With --assignee, claim only if currently unassigned; atomic revision guard prevents concurrent claims.', unassign: 'Clear the current assignee.', 'add-label': 'Comma-separated tags to add.', 'remove-label': 'Comma-separated tags to remove.', ...relationFlags, 'remove-parent': 'Remove the existing parent link.', 'remove-blocked-by': 'Comma-separated predecessor IDs to unlink.', 'fields-file': 'UTF-8 JSON object of additional field reference names and values; dedicated fields use dedicated flags.' };
export const ISSUE_COMMANDS = {
  'issue types': { type: 'issueTypes', args: '', flags: {}, description: 'Discover project work-item types, fields, and categorized workflow states; no repository needed.', example: 'issue types --json name,states,fields' },
  'issue create': { type: 'issue', args: '', flags: { type: 'Required project work-item type; discover with issue types.', title: 'Required nonempty title (maximum 255 UTF-16 code units).', ...bodyFlags, label: 'Comma-separated tags (GitHub-style labels).', assignee: 'One account login/GUID or @me.', ...relationFlags, 'fields-file': editFlags['fields-file'] }, description: 'Create one Azure Boards work item, then verify it. Requires --type, --title and body input. Prints its browser URL.', example: 'issue create --type Issue --title "Implement export" --body-file ticket.md --label ready-for-agent --parent 42' },
  'issue view': { type: 'issue', args: '<id>', flags: { comments: 'Include all comments (also loaded when --json selects comments).' }, description: 'Read a work item with full body, fields and native relationships.', example: 'issue view 42 --json number,title,body,bodyFormat,labels,comments,blockedBy' },
  'issue list': { type: 'issue', args: '', flags: { state: 'open (default), closed or all, using project state categories.', type: 'Filter by project work-item type.', label: 'Comma-separated tags, all required; exact tag matches.', assignee: 'Filter by account login, @me, or none for unassigned.', parent: 'Only children of this work-item ID.', search: 'Title contains this text (not a WIQL expression).', limit: 'Maximum results (default: 30); 0 retrieves all using ID-keyset paging.' }, description: 'Find project work items, oldest ID first. Labels map to tags. --json comments hydrates all comments.', example: 'issue list --label ready-for-agent --state open --limit 0 --json number,title,body,labels,assignees,blockedBy' },
  'issue edit': { type: 'issue', args: '<id>', flags: editFlags, description: 'Atomically update fields/tags/relationships with a revision guard, then verify; never replay conflicts. Body replacement requires --if-rev from the prior read.', example: 'issue edit 42 --body-file ticket.md --if-rev 3' },
  'issue comment': { type: 'issueComment', args: '<id>', flags: bodyFlags, description: 'Add one work-item discussion comment, then read back and verify. No PR thread IDs.', example: 'issue comment 42 --body-file answer.md' },
  'issue comments': { type: 'issueComment', args: '<id>', flags: {}, description: 'Read all nondeleted comments, retaining IDs, authors and dates, with continuation-token paging.', example: 'issue comments 42 --json id,body,bodyFormat,createdBy,createdDate' },
  'issue close': { type: 'issue', args: '<id>', flags: { state: 'Exact Completed state; required if the type has multiple Completed states.' }, description: 'Set the unique Completed state (not Resolved/Removed); already closed is a no-op. Comment separately before closing.', example: 'issue close 42' },
  'issue reopen': { type: 'issue', args: '<id>', flags: { state: 'Exact Proposed/InProgress state; required if the default is ambiguous.' }, description: 'Reopen to the unique Proposed state, otherwise unique InProgress state. Already open is a no-op.', example: 'issue reopen 42 --state "To Do"' },
  'issue delete': { type: 'issue', args: '<id>', flags: { yes: 'Required confirmation; soft-delete only, never permanently destroy.' }, description: 'Move a verified project work item to the recycle bin and verify deletion. Requires --yes.', example: 'issue delete 42 --yes' },
};
export const ISSUE_FIELDS = {
  issue: ['id', 'number', 'title', 'body', 'bodyFormat', 'description', 'type', 'state', 'status', 'labels', 'assignees', 'parent', 'children', 'blockedBy', 'blocks', 'relations', 'fields', 'comments', 'rev', 'createdBy', 'createdDate', 'changedDate', 'url', 'webUrl', 'apiUrl', 'context', 'deleted'],
  issueTypes: ['name', 'referenceName', 'description', 'isDisabled', 'states', 'fields'],
  issueComment: ['id', 'workItemId', 'body', 'bodyFormat', 'text', 'createdBy', 'createdDate', 'modifiedDate', 'version', 'url', 'context'],
};
export const isIssueWrite = command => ['issue create', 'issue edit', 'issue comment', 'issue close', 'issue reopen', 'issue delete'].includes(command);
const positiveId = value => /^[1-9]\d*$/.test(String(value)) && Number.isSafeInteger(Number(value)) && Number(value) <= 2147483647;
const csv = value => value === undefined ? [] : value.split(',').map(x => x.trim());

export function validateIssue(command, o, args) {
  const hint = `see ${command} --help.`;
  if (ISSUE_COMMANDS[command].args === '<id>') {
    if (args.length !== 1 || !positiveId(args[0])) usage(`One positive work-item ID is required; ${hint}`);
  } else if (args.length) usage(`Unexpected positional input; ${hint}`);
  if (o.field && ['issue list', 'issue types', 'issue comments'].includes(command)) usage(`--field cannot extract from a list. Use --json <fields>; ${hint}`);
  if (o.field && isIssueWrite(command)) {
    const fields = command === 'issue comment' ? ['id', 'workItemId', 'body', 'bodyFormat', 'text', 'url'] : ['id', 'number', 'title', 'body', 'bodyFormat', 'description', 'type', 'state', 'status', 'rev', 'url', 'webUrl', 'apiUrl', 'deleted'];
    if (!fields.includes(o.field)) usage(`Write output requires a guaranteed scalar field; choose --json for structured fields; ${hint}`);
  }
  if (o.title !== undefined && (!o.title.trim() || o.title.length > 255 || /[\x00-\x1f]/.test(o.title))) usage(`--title must contain 1–255 UTF-16 code units on one line; ${hint}`);
  if (o.body !== undefined && o['body-file'] !== undefined) usage(`Choose --body or --body-file; ${hint}`);
  if (o['body-format'] && !['markdown', 'html'].includes(o['body-format'])) usage(`--body-format must be markdown or html; ${hint}`);
  const hasBody = o.body !== undefined || o['body-file'] !== undefined;
  if (o['fields-file'] === '-' && o['body-file'] === '-') usage(`Only one input may consume stdin; ${hint}`);
  if (command === 'issue edit' && hasBody && !o['if-rev']) usage(`Body replacement requires --if-rev from issue view; ${hint}`);
  if (o['if-rev'] !== undefined && !positiveId(o['if-rev'])) usage(`--if-rev requires a positive revision; ${hint}`);
  if (o['if-unassigned'] && !o.assignee) usage(`--if-unassigned requires --assignee; ${hint}`);
  if (o['body-format'] && !hasBody) usage(`--body-format requires body input; ${hint}`);
  if (command === 'issue create' && (!o.type?.trim() || !o.title || !hasBody)) usage(`issue create requires --type, --title and --body-file or --body; ${hint}`);
  if (command === 'issue comment' && !hasBody) usage(`A comment body is required; ${hint}`);
  if (command === 'issue edit' && !Object.keys(editFlags).some(key => !['body-format', 'if-rev', 'if-unassigned'].includes(key) && o[key] !== undefined)) usage(`No changes supplied; ${hint}`);
  if (command === 'issue delete' && !o.yes) usage(`Soft deletion requires --yes; ${hint}`);
  if (command === 'issue list' && o.state && !['open', 'closed', 'all'].includes(o.state)) usage(`--state must be open, closed or all; ${hint}`);
  if (o.limit !== undefined && (!/^\d+$/.test(o.limit) || !Number.isSafeInteger(Number(o.limit)))) usage(`--limit must be a nonnegative integer; ${hint}`);
  if (o.parent && !positiveId(o.parent)) usage(`--parent requires a positive work-item ID; ${hint}`);
  for (const key of ['blocked-by', 'remove-blocked-by']) if (o[key] !== undefined && csv(o[key]).some(id => !positiveId(id))) usage(`--${key} requires comma-separated positive work-item IDs; ${hint}`);
  for (const key of ['label', 'add-label', 'remove-label']) if (o[key] !== undefined && csv(o[key]).some(tag => !tag || /[;\r\n\x00]/.test(tag))) usage(`--${key} requires nonempty comma-separated tags without semicolons; ${hint}`);
  for (const [left, right] of [['assignee', 'unassign'], ['parent', 'remove-parent']]) if (o[left] !== undefined && o[right]) usage(`Choose --${left} or --${right}; ${hint}`);
  for (const key of ['type', 'state', 'assignee', 'search']) if (o[key] !== undefined && (!o[key].trim() || /[\x00-\x1f]/.test(o[key]))) usage(`--${key} must be nonempty text without control characters; ${hint}`);
  if (o.assignee && command !== 'issue list' && (o.assignee.toLowerCase() === 'none' || /\s/.test(o.assignee))) usage(`Use an account login/GUID or @me, not a display name; use --unassign to clear assignment; ${hint}`);
  for (const [left, right] of [['add-label', 'remove-label'], ['blocked-by', 'remove-blocked-by']]) if (csv(o[left]).some(value => csv(o[right]).some(other => other.toLowerCase() === value.toLowerCase()))) usage(`Conflicting --${left} and --${right}; ${hint}`);
  if (o.link !== undefined) {
    let url;
    try { url = new URL(o.link); } catch { usage(`--link requires an HTTPS URL; ${hint}`); }
    if (url.protocol !== 'https:' || url.username || url.password || /[\x00-\x20]/.test(o.link)) usage(`--link requires HTTPS without credentials or whitespace; ${hint}`);
  }
}

const encode = encodeURIComponent;
const same = (a, b) => typeof a === 'string' && typeof b === 'string' && a.toLowerCase() === b.toLowerCase();
const quote = value => `'${String(value).replaceAll("'", "''")}'`;
const terminal = category => ['Completed', 'Removed'].includes(category);
const relationTypes = { parent: 'System.LinkTypes.Hierarchy-Reverse', children: 'System.LinkTypes.Hierarchy-Forward', blockedBy: 'System.LinkTypes.Dependency-Reverse', blocks: 'System.LinkTypes.Dependency-Forward' };

// Server 7.0 stores HTML. Preserve Markdown source without a partial renderer or
// hidden metadata; only a whole, text-only pre element uses this convention.
export function encodeBody(body, format = 'markdown') {
  if (format === 'html') return body;
  const escaped = body.replace(/\r\n?/g, '\n').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
  return `<pre>${escaped}</pre>`;
}

export function decodeBody(html) {
  const match = /^<pre>([^<]*)<\/pre>$/i.exec(html);
  if (!match) return { body: html, bodyFormat: html ? 'html' : 'markdown' };
  const entities = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0' };
  const body = match[1].replace(/&(#\d+|#x[\da-f]+|amp|lt|gt|quot|apos|nbsp);/gi, (entity, key) => {
    if (!key.startsWith('#')) return entities[key.toLowerCase()];
    const code = key[1].toLowerCase() === 'x' ? parseInt(key.slice(2), 16) : Number(key.slice(1));
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : entity;
  });
  return { body, bodyFormat: 'markdown' };
}

function relationId(relation, c) {
  let url;
  try { url = new URL(relation.url); } catch { return null; }
  if (url.origin !== c.origin || !url.pathname.toLowerCase().startsWith(new URL(`${c.collectionUrl}/`).pathname.toLowerCase())) return null;
  const id = /\/_apis\/wit\/workitems\/([1-9]\d*)$/i.exec(url.pathname)?.[1];
  return positiveId(id) ? Number(id) : null;
}

async function verifiedWrite(transport, diagnostic, method, url, body, verify, reconcile, options) {
  let response;
  try { response = await transport.request(method, url, body, options); }
  catch (error) {
    if (error.code !== EXIT.unknown) throw error;
    diagnostic('Unknown work-item write outcome. No replay; attempting read-only reconciliation.');
    let detail = 'Read-only reconciliation unavailable.';
    try { detail = await reconcile(); } catch { /* Preserve the original uncertainty. */ }
    throw new AzdoError(`Unknown write outcome. ${detail} Inspect the server before any deliberate follow-up; do not automatically repeat the write.`, EXIT.unknown);
  }
  try { return await verify(response.data); }
  catch (error) {
    const identity = positiveId(response.data?.id) ? ` Result ID: ${response.data.id}.` : '';
    throw new AzdoError(`Mutation succeeded, but work-item verification failed.${identity} ${error instanceof AzdoError ? error.message : 'Read-back unavailable.'} Inspect the result; do not automatically repeat the write.`, EXIT.verification);
  }
}

// Only the fixed WIQL endpoint uses POST for a semantic read. No generic writes.
async function query(transport, c, conditions, top) {
  let response;
  try {
    response = await transport.request('POST', apiUrl(c, 'wit/wiql', { '$top': top }), { query: `SELECT [System.Id] FROM WorkItems WHERE ${conditions.join(' AND ')} ORDER BY [System.Id] ASC` }, { readOnlyQuery: true });
  } catch (error) {
    if ([EXIT.unknown, EXIT.verification].includes(error.code)) throw new AzdoError('Work-item query retrieval failed; WIQL is read-only and no work item was changed.', EXIT.incomplete);
    throw error;
  }
  if (response.headers?.['x-ms-continuationtoken'] || !Array.isArray(response.data?.workItems)) throw new AzdoError('WIQL returned an unsupported or incomplete flat result.', EXIT.incomplete);
  const ids = response.data.workItems.map(item => item.id);
  if (ids.some((id, index) => !positiveId(id) || index && id <= ids[index - 1])) throw new AzdoError('WIQL IDs are invalid, duplicated or out of order; coverage is incomplete.', EXIT.incomplete);
  return ids;
}

export async function executeIssueCommand(parsed, c, transport, { stdin = process.stdin, diagnostic = () => {} } = {}) {
  const { command, options: o, args } = parsed;
  // Unlike Git operations, Boards never needs repository access to authenticate.
  const project = (await transport.authenticate(`${c.collectionUrl}/_apis/projects/${encode(c.project)}?api-version=7.0`)).data;
  if (!project?.id || !project?.name || ![project.name, project.id].some(value => same(value, c.project))) usage('Project preflight identity does not match the selected context. No mutation submitted.');
  c = { ...c, project: project.name, repo: null, projectUrl: `${c.collectionUrl}/${encode(project.name)}` };
  const get = url => transport.request('GET', url);
  const types = collection(await get(apiUrl(c, 'wit/workitemtypes')), 'Work-item types').map(type => ({ name: type.name, referenceName: type.referenceName, description: type.description, isDisabled: type.isDisabled ?? false, states: type.states, fields: type.fields ?? type.fieldInstances ?? [] }));
  if (types.some(type => typeof type.name !== 'string' || !Array.isArray(type.states) || type.states.some(state => !state.name || !['Proposed', 'InProgress', 'Resolved', 'Completed', 'Removed'].includes(state.category)))) throw new AzdoError('Work-item types/states returned an unsupported contract.', EXIT.incomplete);
  if (command === 'issue types') return { data: types };
  const getType = name => {
    const type = types.find(type => same(type.name, name));
    if (!type) usage('Unknown project work-item type; see issue types --help.');
    return type;
  };
  const assertItem = (item, id, revision) => {
    if (item?.id !== Number(id) || !same(item.fields?.['System.TeamProject'], project.name)) usage('Work-item identity/project does not match the selected context. No mutation submitted.');
    if (!Number.isSafeInteger(item.rev) || item.rev <= 0) throw new AzdoError('Work-item revision is missing or invalid.', EXIT.incomplete);
    if (revision !== undefined && item.rev !== revision) throw new AzdoError('Returned work-item revision does not match the written snapshot.', EXIT.incomplete);
    if ((item.relations ?? []).some(relation => Object.values(relationTypes).includes(relation.rel) && relationId(relation, c) === null)) throw new AzdoError('A parent/child/blocking relationship could not be mapped inside the selected collection; coverage is incomplete.', EXIT.incomplete);
    return item;
  };
  const read = async (id, revision) => {
    const path = `wit/workitems/${id}${revision === undefined ? '' : `/revisions/${revision}`}`;
    return assertItem((await get(apiUrl(c, path, { '$expand': 'relations' }))).data, id, revision);
  };
  const readMany = async ids => {
    let response;
    try { response = await get(apiUrl(c, 'wit/workitems', { ids: ids.join(','), '$expand': 'relations' })); }
    catch (error) { if (error.code === EXIT.notFound) throw new AzdoError('Query results disappeared during hydration; coverage is incomplete.', EXIT.incomplete); throw error; }
    const items = collection(response, 'Work-item details'), byId = new Map(items.map(item => [item.id, item]));
    if (items.length !== ids.length || byId.size !== ids.length || ids.some(id => !byId.has(id))) throw new AzdoError('Work-item detail batch omitted or duplicated query results; coverage is incomplete.', EXIT.incomplete);
    return ids.map(id => assertItem(byId.get(id), id));
  };
  const stateOf = item => {
    const state = getType(item.fields['System.WorkItemType']).states.find(state => state.name === item.fields['System.State']);
    if (!state) throw new AzdoError('Work-item state has no known category; refresh schema before changing it.', EXIT.incomplete);
    return state;
  };
  const itemOutput = item => {
    const f = item.fields, relations = item.relations ?? [];
    const related = name => relations.filter(relation => relation.rel === relationTypes[name]).map(relation => relationId(relation, c)).filter(id => id !== null);
    const webUrl = `${c.projectUrl}/_workitems/edit/${item.id}`;
    return { id: item.id, number: item.id, title: f['System.Title'], ...decodeBody(f['System.Description'] ?? ''), description: f['System.Description'] ?? '', type: f['System.WorkItemType'], state: f['System.State'], status: terminal(stateOf(item).category) ? 'closed' : 'open', labels: (f['System.Tags'] ?? '').split(';').map(tag => tag.trim()).filter(Boolean).map(name => ({ name })), assignees: f['System.AssignedTo'] ? [f['System.AssignedTo']] : [], parent: related('parent')[0] ?? null, children: related('children'), blockedBy: related('blockedBy'), blocks: related('blocks'), relations, fields: f, comments: null, rev: item.rev, createdBy: f['System.CreatedBy'] ?? null, createdDate: f['System.CreatedDate'] ?? null, changedDate: f['System.ChangedDate'] ?? null, url: webUrl, webUrl, apiUrl: apiUrl(c, `wit/workitems/${item.id}`), context: publicContext(c), deleted: false };
  };
  const comments = async id => {
    const all = [], seen = new Set(), tokens = new Set();
    let token;
    do {
      const response = await get(apiUrl(c, `wit/workitems/${id}/comments`, { '$top': 100, continuationToken: token, order: 'asc' }, '7.0-preview.3'));
      const data = response.data;
      if (!Array.isArray(data?.comments)) throw new AzdoError('Comments returned an unsupported contract.', EXIT.incomplete);
      for (const comment of data.comments) {
        const cid = comment.id ?? comment.commentId;
        if (!positiveId(cid) || comment.workItemId !== Number(id)) throw new AzdoError('Comment identity/work-item does not match.', EXIT.incomplete);
        if (!comment.isDeleted && !seen.has(cid)) { seen.add(cid); all.push({ ...comment, id: cid, ...decodeBody(comment.text ?? ''), context: publicContext(c) }); }
      }
      token = data.continuationToken ?? response.headers?.['x-ms-continuationtoken'];
      if (data.nextPage && !token) throw new AzdoError('Comments advertised another page without a continuation token.', EXIT.incomplete);
      if (token && tokens.has(String(token))) throw new AzdoError('Comments repeated a continuation token.', EXIT.incomplete);
      if (token) tokens.add(String(token));
    } while (token);
    return all;
  };
  const assignee = async value => {
    const guid = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;
    if (value === '@me') value = (await get(`${c.collectionUrl}/_apis/connectionData?api-version=7.0-preview.1`)).data?.authenticatedUser?.id;
    else if (!guid.test(value)) return value;
    if (!guid.test(value ?? '')) throw new AzdoError('Current-user identity could not be resolved. Supply an explicit account login.', EXIT.incomplete);
    // Server rejects a bare identity GUID in AssignedTo; resolve its qualified
    // account instead of relying on ambiguous display names or account aliases.
    const identities = collection(await get(`${c.collectionUrl}/_apis/identities?identityIds=${encode(value)}&queryMembership=None&api-version=7.0`), 'Assignee identity');
    const identity = identities.length === 1 && identities[0];
    if (!identity || !same(identity.id, value) || identity.isContainer || identity.isActive === false) throw new AzdoError('Assignee identity did not resolve to one matching active user. Supply an explicit account login.', EXIT.incomplete);
    const property = name => identity.properties?.[name]?.$value;
    const domain = property('Domain'), account = property('Account'), mail = property('Mail');
    const login = domain && account ? `${domain}\\${account}` : mail || account;
    if (typeof login !== 'string' || !login || /[\s\x00-\x1f]/.test(login) || !/[\\@]/.test(login)) throw new AzdoError('Assignee identity has no qualified account login. Supply an explicit account login.', EXIT.incomplete);
    return login;
  };
  const wantsComments = o.comments || o.json?.split(',').includes('comments');
  const withComments = async item => ({ ...itemOutput(item), comments: wantsComments ? await comments(item.id) : null });
  const bodyText = async () => o.body ?? await bodyInput(o['body-file'], c.cwd, stdin);
  const write = (method, path, body, verify, reconcile, patch = false) => verifiedWrite(transport, diagnostic, method, apiUrl(c, path), body, verify, reconcile, patch ? { contentType: 'application/json-patch+json' } : undefined);

  if (command === 'issue list') {
    const conditions = ['[System.TeamProject] = @project'];
    const selectedTypes = o.type ? [getType(o.type)] : types;
    if (o.type) conditions.push(`[System.WorkItemType] = ${quote(selectedTypes[0].name)}`);
    if ((o.state ?? 'open') !== 'all') {
      const closed = o.state === 'closed';
      const states = selectedTypes.map(type => {
        const names = type.states.filter(state => terminal(state.category) === closed).map(state => quote(state.name));
        return names.length ? `([System.WorkItemType] = ${quote(type.name)} AND [System.State] IN (${names.join(', ')}))` : null;
      }).filter(Boolean);
      if (!states.length) return { data: [] };
      conditions.push(`(${states.join(' OR ')})`);
    }
    for (const label of csv(o.label)) conditions.push(`[System.Tags] CONTAINS ${quote(label)}`);
    if (o.parent) conditions.push(`[System.Parent] = ${Number(o.parent)}`);
    if (o.search) conditions.push(`[System.Title] CONTAINS ${quote(o.search)}`);
    if (o.assignee) conditions.push(`[System.AssignedTo] = ${o.assignee === '@me' ? '@Me' : quote(o.assignee === 'none' ? '' : o.assignee)}`);
    const all = [], limit = Number(o.limit ?? 30);
    let after = 0;
    for (;;) {
      const ids = await query(transport, c, [...conditions, `[System.Id] > ${after}`], 100);
      if (!ids.length) break;
      if (ids[0] <= after) throw new AzdoError('WIQL repeated an ID page; coverage is incomplete.', EXIT.incomplete);
      after = ids.at(-1);
      for (const item of await readMany(ids)) {
        const id = item.id;
        const data = itemOutput(item);
        // WIQL CONTAINS may match substrings. Enforce whole-tag semantics locally.
        if (csv(o.label).some(label => !data.labels.some(tag => same(tag.name, label)))) continue;
        if (o.parent && data.parent !== Number(o.parent)) continue;
        all.push(wantsComments ? { ...data, comments: await comments(id) } : data);
        if (limit && all.length >= limit) return { data: all };
      }
    }
    return { data: all };
  }

  const additionalFields = async () => {
    if (!o['fields-file']) return {};
    let fields;
    try { fields = JSON.parse(await bodyInput(o['fields-file'], c.cwd, stdin)); }
    catch (error) { if (error instanceof AzdoError) throw error; usage('--fields-file must contain a UTF-8 JSON object.'); }
    if (!fields || Array.isArray(fields) || typeof fields !== 'object') usage('--fields-file requires a JSON object.');
    const dedicated = ['System.Id', 'System.Rev', 'System.TeamProject', 'System.WorkItemType', 'System.Parent', 'System.Title', 'System.Description', 'System.State', 'System.Tags', 'System.AssignedTo', 'System.History'];
    for (const [name, value] of Object.entries(fields)) {
      if (!/^[A-Za-z][\w.]*$/.test(name) || dedicated.some(field => same(field, name)) || value !== null && !['string', 'number', 'boolean'].includes(typeof value)) usage('--fields-file requires field reference names and primitive values; use dedicated flags for title/body/state/tags/assignee/type.');
    }
    return fields;
  };
  const desiredFields = async creating => {
    const fields = await additionalFields();
    if (o.title !== undefined) fields['System.Title'] = o.title;
    if (o.body !== undefined || o['body-file'] !== undefined) fields['System.Description'] = encodeBody(await bodyText(), o['body-format'] ?? 'markdown');
    if (o.state !== undefined) fields['System.State'] = o.state;
    if (o.assignee !== undefined) fields['System.AssignedTo'] = await assignee(o.assignee);
    if (o.unassign) fields['System.AssignedTo'] = '';
    if (creating && o.label !== undefined) fields['System.Tags'] = [...new Map(csv(o.label).map(tag => [tag.toLowerCase(), tag])).values()].join('; ');
    return fields;
  };
  // This Server merges System.Tags on add, even when the field already exists.
  // Replace the existing tag set so --remove-label actually removes labels.
  const fieldPatch = (fields, existing) => Object.entries(fields).map(([name, value]) => ({ op: name === 'System.Tags' && existing?.fields[name] !== undefined ? 'replace' : 'add', path: `/fields/${name}`, value }));
  const matchesFields = (item, fields) => Object.entries(fields).every(([name, expected]) => {
    const actual = item.fields[name];
    if (name === 'System.Description') return decodeBody(actual ?? '').body === decodeBody(expected).body && decodeBody(actual ?? '').bodyFormat === decodeBody(expected).bodyFormat;
    if (name === 'System.AssignedTo') return expected === '' ? !actual : same(actual?.id, expected) || same(actual?.uniqueName, expected);
    if (name === 'System.Tags') {
      const tags = value => (value ?? '').split(';').map(tag => tag.trim().toLowerCase()).filter(Boolean).sort();
      return JSON.stringify(tags(actual)) === JSON.stringify(tags(expected));
    }
    return (actual ?? null) === expected;
  });
  const relationChanges = async (item, id) => {
    const before = item?.relations ?? [], remove = [], add = [];
    const has = (rel, target) => before.some(relation => relation.rel === rel && relationId(relation, c) === target);
    const addItem = async (rel, target) => {
      if (target === id) usage('A work item cannot link to itself.');
      await read(target); // Reject cross-project or missing targets before any write.
      if (!has(rel, target)) add.push({ rel, url: `${c.collectionUrl}/_apis/wit/workitems/${target}` });
    };
    if (o.parent) {
      const parents = before.filter(relation => relation.rel === relationTypes.parent);
      if (parents.length && !has(relationTypes.parent, Number(o.parent))) usage('A different parent already exists. Remove it deliberately before setting another parent.');
      await addItem(relationTypes.parent, Number(o.parent));
    }
    for (const target of new Set(csv(o['blocked-by']).map(Number))) await addItem(relationTypes.blockedBy, target);
    for (let index = 0; index < before.length; index++) {
      const relation = before[index];
      if (o['remove-parent'] && relation.rel === relationTypes.parent || relation.rel === relationTypes.blockedBy && csv(o['remove-blocked-by']).map(Number).includes(relationId(relation, c))) remove.push(index);
    }
    if (o.link && !before.some(relation => relation.rel === 'Hyperlink' && relation.url === o.link)) add.push({ rel: 'Hyperlink', url: o.link });
    const patch = [...remove.sort((a, b) => b - a).map(index => ({ op: 'remove', path: `/relations/${index}` })), ...add.map(value => ({ op: 'add', path: '/relations/-', value }))];
    const matches = updated => {
      const relations = updated.relations ?? [];
      const contains = expected => relations.some(relation => relation.rel === expected.rel && (expected.rel === 'Hyperlink' ? relation.url === expected.url : relationId(relation, c) === relationId(expected, c)));
      return add.every(contains) && remove.every(index => !contains(before[index]));
    };
    return { patch, matches };
  };
  if (command === 'issue create') {
    const type = getType(o.type);
    if (type.isDisabled) usage('Selected work-item type is disabled.');
    const fields = await desiredFields(true), relations = await relationChanges(null, null);
    const data = await write('POST', `wit/workitems/$${encode(type.name)}`, [...fieldPatch(fields), ...relations.patch], async result => {
      if (!positiveId(result?.id)) throw new AzdoError('Creation response did not identify the work item.');
      // Include ID in all verification failures so cleanup can still target it.
      if (!positiveId(result.rev)) throw new AzdoError(`Work item ${result.id} response has no written revision.`);
      const item = await read(result.id, result.rev);
      if (item.fields['System.WorkItemType'] !== type.name || !matchesFields(item, fields) || !relations.matches(item)) throw new AzdoError(`Work item ${result.id} differs from intended fields/relationships.`);
      return withComments(item);
    }, async () => {
      const ids = await query(transport, c, ['[System.TeamProject] = @project', `[System.Title] = ${quote(o.title)}`, `[System.WorkItemType] = ${quote(type.name)}`], 100);
      return ids.length ? `Possible result IDs: ${ids.join(', ')}; identical titles do not prove request identity.` : 'No result visible yet; this does not prove the write failed.';
    }, true);
    return { data, issueCreation: true };
  }

  const id = Number(args[0]), item = await read(id);
  if (o['if-rev'] && Number(o['if-rev']) !== item.rev) usage(`Revision conflict: work item ${id} is now revision ${item.rev}. Read and merge the latest content; no mutation submitted.`);
  if (o['if-unassigned'] && item.fields['System.AssignedTo']) usage('Work item is already assigned. No claim submitted; choose an unclaimed ticket.');
  if (command === 'issue view') return { data: await withComments(item) };
  if (command === 'issue comments') return { data: await comments(id) };
  if (command === 'issue comment') {
    const body = await bodyText();
    if (!body.trim()) usage('Comment body must not be empty.');
    const text = encodeBody(body, o['body-format'] ?? 'markdown');
    const before = new Set((await comments(id)).map(comment => comment.id));
    const url = apiUrl(c, `wit/workitems/${id}/comments`, {}, '7.0-preview.3');
    return { data: await verifiedWrite(transport, diagnostic, 'POST', url, { text }, async result => {
      const cid = result?.id ?? result?.commentId;
      const actual = (await comments(id)).find(comment => comment.id === cid);
      if (!actual || actual.body !== decodeBody(text).body || actual.bodyFormat !== decodeBody(text).bodyFormat) throw new AzdoError(`Work item ${id}, comment ${cid ?? 'unknown'} differs from submitted content.`);
      return actual;
    }, async () => {
      const possible = (await comments(id)).filter(comment => !before.has(comment.id) && comment.body === decodeBody(text).body && comment.bodyFormat === decodeBody(text).bodyFormat);
      return possible.length ? `Possible comment IDs: ${possible.map(comment => comment.id).join(', ')}; attribution remains uncertain.` : 'No matching comment visible yet; this does not prove the write failed.';
    }) };
  }
  if (command === 'issue delete') {
    const verifyMissing = async () => {
      try { await read(id); } catch (error) { if (error.code === EXIT.notFound) return true; throw error; }
      return false;
    };
    return { data: await write('DELETE', `wit/workitems/${id}`, undefined, async () => {
      if (!await verifyMissing()) throw new AzdoError(`Work item ${id} is still visible.`);
      return { ...itemOutput(item), deleted: true };
    }, async () => await verifyMissing() ? `Work item ${id} is no longer visible; verify its recycle-bin entry.` : `Work item ${id} remains visible.`) };
  }
  let fields = await desiredFields(false);
  if (['issue close', 'issue reopen'].includes(command)) {
    const type = getType(item.fields['System.WorkItemType']), current = stateOf(item), closing = command === 'issue close';
    if (!o.state && (closing ? terminal(current.category) : !terminal(current.category))) return { data: await withComments(item), noMutation: true };
    const proposed = type.states.filter(state => state.category === 'Proposed');
    const candidates = closing ? type.states.filter(state => state.category === 'Completed') : proposed.length ? proposed : type.states.filter(state => state.category === 'InProgress');
    const selected = o.state ? type.states.find(state => state.name === o.state) : candidates.length === 1 ? candidates[0] : null;
    if (!selected || (closing ? selected.category !== 'Completed' : !['Proposed', 'InProgress'].includes(selected.category))) usage(`No unambiguous ${closing ? 'Completed' : 'Proposed/InProgress'} target. Supply --state using issue types; see ${command} --help.`);
    fields = { 'System.State': selected.name };
  }
  if (o.state && !getType(item.fields['System.WorkItemType']).states.some(state => state.name === fields['System.State'])) usage('Unknown workflow state; see issue types --help.');
  if (o['add-label'] !== undefined || o['remove-label'] !== undefined) {
    const tags = itemOutput(item).labels.map(label => label.name).filter(tag => !csv(o['remove-label']).some(remove => same(tag, remove)));
    for (const tag of csv(o['add-label'])) if (!tags.some(existing => same(existing, tag))) tags.push(tag);
    fields['System.Tags'] = tags.join('; ');
  }
  const relations = await relationChanges(item, id);
  if (matchesFields(item, fields) && !relations.patch.length) return { data: await withComments(item), noMutation: true };
  const patch = [{ op: 'test', path: '/rev', value: item.rev }, ...fieldPatch(fields, item), ...relations.patch];
  try {
    return { data: await write('PATCH', `wit/workitems/${id}`, patch, async result => {
      if (result?.id !== id || !positiveId(result.rev)) throw new AzdoError(`Work item ${id} response has no matching written revision.`);
      const updated = await read(id, result.rev);
      if (!matchesFields(updated, fields) || !relations.matches(updated)) throw new AzdoError(`Work item ${id} differs from intended fields/relationships.`);
      return withComments(updated);
    }, async () => {
      const updated = await read(id);
      return matchesFields(updated, fields) && relations.matches(updated) ? `Work item ${id} matches intended fields; attribution remains uncertain.` : `Work item ${id} does not currently match intended content.`;
    }, true) };
  } catch (error) {
    if ([400, 409, 412].includes(error.status)) {
      let latest;
      try { latest = await read(id); } catch { /* Keep the original rejection if follow-up is unavailable. */ }
      if (latest && latest.rev !== item.rev) throw new AzdoError(`Revision conflict: work item ${id} changed from revision ${item.rev} to ${latest.rev}. Request was rejected; read and merge the latest content before a deliberate retry.`, EXIT.failure, { status: error.status });
    }
    throw error;
  }
}
