import { resolve } from 'node:path';
import { AzdoError, EXIT, usage, systemError } from './errors.mjs';
import { FIELDS, PR_LIMITS, executeCommand, branchRef, relativeApiUrl, timestamp } from './commands.mjs';
import { resolveContext } from './context.mjs';
import { createTransport } from './transport.mjs';
import { ISSUE_COMMANDS, ISSUE_FIELDS, validateIssue, executeIssueCommand, isIssueWrite } from './work-items.mjs';
import { BUILD_COMMANDS, BUILD_FIELDS, validateBuild, executeBuildCommand } from './builds.mjs';

const GLOBAL = {
  cwd: 'Local repository/body-file directory (default: current directory); alias -C.',
  remote: 'Git remote (default: origin, otherwise sole remote).',
  server: 'Trusted HTTPS server origin; overrides remote and AZURE_DEVOPS_SERVER.',
  collection: 'Collection path, including any virtual directory.',
  project: 'Project name/GUID; overrides remote project.',
  repo: 'Repository name/GUID or supported clone URL; overrides remote repository.',
  pat: 'Human-only explicit PAT; wins immediately. Exposed in history/argv/external launcher logs. Agents use AZURE_DEVOPS_PAT.',
  json: 'Comma-separated supported fields; selected objects/arrays as JSON.',
  field: 'One raw scalar path; no added newline. Use --json for arrays/objects.',
  help: 'Offline command help; alias -h.',
  fields: 'Offline supported output-field discovery.',
};
const COMMANDS = {
  ...ISSUE_COMMANDS,
  ...BUILD_COMMANDS,
  'auth status': { type: 'auth', args: '', flags: {}, description: 'Check prerequisites and intended-context authentication without showing credentials.', example: 'auth status --json curl,method,credentialSource,context' },
  'repo list': { type: 'repo', args: '', flags: {}, description: 'List all repositories in the resolved project.', example: 'repo list --project MyProject --json id,name,defaultBranch' },
  'repo view': { type: 'repo', args: '[name-or-GUID-or-clone-URL]', flags: {}, description: 'Read one repository, its live default branch, and resolved context.', example: 'repo view my-repo --json name,defaultBranch,context' },
  'pr list': { type: 'pr', args: '', flags: { head: 'Source branch/name or refs/heads/name.', base: 'Target branch/name or refs/heads/name.', state: 'active (default), completed, abandoned, all.', limit: 'Maximum results (default: 30); 0 retrieves all.' }, description: 'Find PRs with endpoint-specific paging. Branch filters are optional.', example: 'pr list --head feature/auth --base develop --state active --json pullRequestId,webUrl' },
  'pr view': { type: 'pr', args: '<id>', flags: {}, description: 'Read a full PR, including untruncated description. mergeStatus is not CI status.', example: 'pr view 42 --field description' },
  'pr create': { type: 'pr', args: '', flags: { title: 'Required nonempty title (maximum 400 UTF-16 code units).', head: 'Published source branch (default: selected local repository current branch).', base: 'Target branch (default: live server repository defaultBranch).', 'body-file': 'Required UTF-8 Markdown file, or - for piped stdin; relative to --cwd.', draft: 'Create a draft PR (default: false).' }, description: 'Create once after branch/duplicate preflight; never push/fork. Existing PR is reported without mutation. Success prints browser URL.', example: 'pr create --title "Document authentication" --head feature/auth --body-file body.md --draft' },
  'pr edit': { type: 'pr', args: '<id>', flags: { title: 'New nonempty title (maximum 400 UTF-16 code units).', 'body-file': 'New description from UTF-8 Markdown file or piped stdin (-).' }, description: 'Update title and/or description once, then read back and verify.', example: 'pr edit 42 --body-file body.md' },
  'pr threads': { type: 'threads', args: '<id>', flags: { author: 'Match individual comment author ID or uniqueName (not display name).', since: 'Inclusive comment publishedDate threshold: ISO timestamp with timezone.', 'include-system': 'Include system/unknown/code-change comments (default: human text only).', 'include-deleted': 'Include deleted threads/comments (default: excluded).' }, description: 'Read all discussion retaining thread/comment IDs and original/current file/line/iteration context.', example: 'pr threads 42 --author reviewer@example.com --since 2026-10-09T08:00:00Z --json id,comments,threadContext,pullRequestThreadContext' },
  'pr comment': { type: 'comment', args: '<id>', flags: { 'body-file': 'Required nonempty UTF-8 Markdown file or piped stdin (-).', thread: 'Existing thread ID for a reply; requires --parent.', parent: 'Verified existing parent comment ID; requires --thread.' }, description: 'Create an overview comment, or reply using both known thread and parent IDs; read back and verify.', example: 'pr comment 42 --thread 37 --parent 7 --body-file reply.md' },
  'pr checks': { type: 'checks', args: '<id>', flags: {}, description: 'Read PR statuses, current iteration, and policy evaluations. Empty/stale/inaccessible coverage is not all checks passed.', example: 'pr checks 42 --json summary,coverage,statuses,policies,problems' },
  api: { type: 'api', args: '<collection-relative-path>', flags: {}, description: 'GET-only, same-origin, collection-contained JSON escape hatch. Continuation metadata is exposed; no automatic generic paging.', example: 'api "MyProject/_apis/git/repositories?api-version=7.0" --json data,continuationToken' },
};
Object.assign(FIELDS, ISSUE_FIELDS, BUILD_FIELDS);
const BOOL = new Set(['help', 'fields', 'draft', 'include-system', 'include-deleted', 'comments', 'yes', 'remove-parent', 'unassign', 'if-unassigned']);

export function help(command = '') {
  const invocation = args => `node "<skill-path>/scripts/azdo.mjs" ${args}`;
  const definition = COMMANDS[command];
  const entries = definition ? [[command, definition]] : Object.entries(COMMANDS).filter(([key]) => !command || key.startsWith(`${command} `));
  if (!entries.length) usage(`Unknown help topic ${command}; see --help.`);
  const lines = [`Usage: ${invocation(`${definition ? `${command} ${definition.args}` : `${command ? `${command} ` : ''}<command>`} [flags]`)}`, '', ...entries.map(([key, d]) => `${key}: ${d.description}`), '', 'Global flags:'];
  for (const [key, desc] of Object.entries(GLOBAL)) lines.push(`  --${key}${BOOL.has(key) ? '' : ' <value>'}  ${desc}`);
  if (definition) {
    lines.push('', 'Command flags:');
    for (const [key, desc] of Object.entries(definition.flags)) lines.push(`  --${key}${BOOL.has(key) ? '' : ' <value>'}  ${desc}`);
    lines.push('', `Output fields: ${FIELDS[definition.type].join(', ')}`, '', `Example: ${invocation(definition.example)}`);
  }
  lines.push('', 'Git is needed only for local inference. issue and build commands require project context, not a repository.', 'Run the bundled script directly with Node; no npm runner or package installation is required.', 'Auth: explicit --pat, otherwise Windows inbox curl Negotiate then AZURE_DEVOPS_PAT on final 401/unavailable SSPI. macOS/Linux: PAT.', 'Server trust: specify the intended HTTPS origin via --server or AZURE_DEVOPS_SERVER (inferred Git remotes are not trusted by default).', 'Noninteractive. UTF-8 BOM is removed. PR body line endings/content remain unchanged; conservative client cap of 4000 UTF-16 code units.', 'Issue Markdown is stored as escaped HTML preformatted source, not rendered Markdown; line endings normalize to LF. Native HTML is returned unchanged with bodyFormat=html. Use --body-format html when editing HTML bodies; server source rewriting produces exit 8.', 'Stdout is data only; stderr diagnostics. Writes are never automatically retried.', 'Exit codes: 0 success/no configured checks, 1 failure, 2 usage, 3 auth, 4 permission, 5 not found, 6 pending checks or build wait timeout, 7 unknown write outcome, 8 mutation succeeded/verification failed, 9 incomplete/unknown coverage, 10 failed checks or failed/canceled build.');
  return `${lines.join('\n')}\n`;
}

export function parse(argv) {
  const positional = [], options = Object.create(null);
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token === '--') { positional.push(...argv.slice(i + 1)); break; }
    if (!token.startsWith('-')) { positional.push(token); continue; }
    const alias = { '-C': '--cwd', '-h': '--help' }[token] ?? token;
    if (!alias.startsWith('--')) usage('Unknown short option; see --help.');
    const equal = alias.indexOf('=');
    const key = alias.slice(2, equal < 0 ? undefined : equal);
    if (Object.hasOwn(options, key)) usage(`Duplicate --${key}; see --help.`);
    if (BOOL.has(key)) {
      if (equal >= 0) usage(`--${key} does not accept a value; see --help.`);
      options[key] = true;
    } else {
      const value = equal >= 0 ? alias.slice(equal + 1) : argv[++i];
      if (value === undefined || value === '' || (equal < 0 && value.startsWith('-') && !(['body-file', 'fields-file'].includes(key) && value === '-'))) usage(`--${key} requires a value; see --help.`);
      options[key] = value;
    }
  }
  const group = positional.shift() ?? '';
  let command = group;
  if (['pr', 'repo', 'auth', 'issue', 'build'].includes(group)) command = `${group}${positional.length ? ` ${positional.shift()}` : ''}`;
  const definition = COMMANDS[command];
  if (!definition) {
    if ((!command || ['pr', 'repo', 'auth', 'issue', 'build'].includes(command)) && (options.help || !positional.length)) return { help: help(command), options };
    usage('Unknown command; see --help.');
  }
  const allowed = { ...GLOBAL, ...definition.flags };
  for (const key of Object.keys(options)) if (!Object.hasOwn(allowed, key)) usage(`Unsupported --${key} for ${command}; see ${command} --help.`);
  if (options.help) return { help: help(command), options };
  if (options.fields) return { help: `${FIELDS[definition.type].join('\n')}\n`, options };
  if (options.json && options.field) usage(`Choose --json or --field; see ${command} --help.`);
  if (options.field && ['repo list', 'pr list', 'pr threads'].includes(command)) usage(`--field cannot extract from a list. Use --json <fields>; see ${command} --help.`);
  if (options.json) for (const field of options.json.split(',')) if (!FIELDS[definition.type].includes(field)) usage(`Unknown JSON field ${field}; see ${command} --fields.`);
  if (options.field && (!/^[A-Za-z_][\w]*(\.[A-Za-z_][\w]*)*$/.test(options.field) || !FIELDS[definition.type].includes(options.field.split('.')[0]))) usage(`Unknown scalar field path; see ${command} --fields.`);
  if (command.startsWith('issue ')) {
    validateIssue(command, options, positional);
    return { command, options, args: positional, type: definition.type };
  }
  if (command.startsWith('build ')) {
    validateBuild(command, options, positional);
    return { command, options, args: positional, type: definition.type };
  }
  if (['pr create', 'pr edit', 'pr comment'].includes(command) && options.field) {
    const scalars = command === 'pr comment' ? ['pullRequestId', 'threadId', 'webUrl', 'comment.id', 'comment.content', 'comment.parentCommentId'] : ['pullRequestId', 'title', 'description', 'status', 'isDraft', 'sourceRefName', 'targetRefName', 'webUrl', 'apiUrl'];
    if (!scalars.includes(options.field)) usage(`Write output requires a guaranteed scalar field; choose --json for structured or optional fields; see ${command} --help.`);
  }
  if (definition.args === '<id>') {
    if (positional.length !== 1 || !/^[1-9]\d*$/.test(positional[0]) || !Number.isSafeInteger(Number(positional[0]))) usage(`${command} requires one positive PR ID; see ${command} --help.`);
  } else if (command === 'api') {
    if (positional.length !== 1) usage('api requires one relative path; see api --help.');
  } else if (command === 'repo view') {
    if (positional.length > 1 || (positional.length && options.repo)) usage('Select one repository with positional argument or --repo; see repo view --help.');
    if (positional.length) options.repo = positional[0];
  } else if (positional.length) usage(`Unexpected positional input; see ${command} --help.`);
  if (options.state && !['active', 'completed', 'abandoned', 'all'].includes(options.state)) usage('Invalid --state; see pr list --help.');
  if (options.limit !== undefined && (!/^\d+$/.test(options.limit) || !Number.isSafeInteger(Number(options.limit)))) usage('--limit must be a nonnegative integer; see pr list --help.');
  if (options.since && !timestamp(options.since)) usage('--since requires a valid ISO calendar timestamp with timezone; see pr threads --help.');
  if (options.title !== undefined && (!options.title.trim() || options.title.length > PR_LIMITS.title)) usage(`--title must contain 1–400 UTF-16 code units; see ${command} --help.`);
  for (const flag of ['head', 'base']) if (options[flag]) branchRef(options[flag]);
  if (command === 'pr create' && (!options.title || !options['body-file'])) usage('pr create requires --title and --body-file; see pr create --help.');
  if (command === 'pr edit' && options.title === undefined && options['body-file'] === undefined) usage('pr edit requires --title and/or --body-file; see pr edit --help.');
  if (command === 'pr comment') {
    if (!options['body-file']) usage('pr comment requires --body-file; see pr comment --help.');
    if (!!options.thread !== !!options.parent) usage('Replies require both --thread and --parent; see pr comment --help.');
    for (const key of ['thread', 'parent']) if (options[key] && (!/^[1-9]\d*$/.test(options[key]) || !Number.isSafeInteger(Number(options[key])))) usage(`--${key} requires a positive ID; see pr comment --help.`);
  }
  return { command, options, args: positional, type: definition.type };
}

export function output(result, parsed) {
  const data = result.data, o = parsed.options;
  if (o.field) {
    if (Array.isArray(data)) usage('--field requires a single object; use --json <fields> for lists.');
    const value = o.field.split('.').reduce((obj, key) => obj && Object.hasOwn(obj, key) ? obj[key] : undefined, data);
    if (value === undefined || value === null || typeof value === 'object') usage('Field is missing/null or not a scalar; use --json for objects/arrays/null values.');
    return String(value);
  }
  if (o.json) {
    const fields = o.json.split(',');
    const select = obj => Object.fromEntries(fields.map(key => [key, obj[key] ?? null]));
    return `${JSON.stringify(Array.isArray(data) ? data.map(select) : select(data), null, 2)}\n`;
  }
  // Human-readable structured output retains discussion/check detail, not a lossy table.
  if (result.issueCreation) return `${data.webUrl}\n`;
  if (result.creation) return data.existing ? `Existing PR (not created): ${data.webUrl}\n` : `${data.webUrl}\n`;
  if (parsed.type === 'pr' && !Array.isArray(data)) return `PR ${data.pullRequestId}: ${data.title}\n${data.webUrl}\n${data.status}; draft=${data.isDraft}; mergeStatus=${data.mergeStatus ?? 'unknown'} (not checks)\n${data.sourceRefName} -> ${data.targetRefName}\n\n${data.description ?? ''}\n`;
  return `${JSON.stringify(data, null, 2)}\n`;
}

export async function run(argv, deps = {}) {
  const write = deps.stdout ?? (text => process.stdout.write(text));
  const report = deps.stderr ?? (text => process.stderr.write(`${text}\n`));
  const secrets = [process.env.AZURE_DEVOPS_PAT];
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--pat') secrets.push(argv[i + 1]);
    else if (argv[i].startsWith('--pat=')) secrets.push(argv[i].slice(6));
  }
  const redactions = secrets.filter(s => typeof s === 'string' && s.length).flatMap(s => [s, encodeURIComponent(s), Buffer.from(`:${s}`).toString('base64')]);
  const diagnostic = text => {
    try { report(redactions.reduce((result, secret) => result.split(secret).join('[REDACTED]'), String(text))); }
    catch { /* A closed diagnostic stream must not change the operation outcome. */ }
  };
  let stage = 'argument parsing', action = 'See --help for supported operations and flags.';
  let writeCommand = false, mutationSucceeded = false;
  try {
    const parsed = parse(argv);
    if (parsed.help) {
      stage = 'output delivery';
      action = 'Check the output destination or pipe.';
      write(parsed.help); return 0;
    }
    if (Number((deps.nodeVersion ?? process.versions.node).split('.')[0]) < 20) throw new AzdoError('Node.js >=20 is required. Ask your administrator to provide a supported runtime.');
    writeCommand = ['pr create', 'pr edit', 'pr comment'].includes(parsed.command) || isIssueWrite(parsed.command);
    stage = 'context resolution';
    action = 'Check --cwd or provide --server/--collection/--project/--repo; see --help.';
    const requireRepository = !parsed.command.startsWith('issue ') && !parsed.command.startsWith('build ') && !['repo list', 'api', 'auth status'].includes(parsed.command);
    const context = await (deps.resolveContext ?? resolveContext)(parsed.options, { requireRepository });
    if (!context.repo && requireRepository) usage(`A repository is required; see ${parsed.command} --help.`);
    if (parsed.command === 'api') relativeApiUrl(context, parsed.args[0]);
    stage = 'transport initialization';
    action = 'Check local curl availability and temporary-directory access; request missing tools externally.';
    const transport = await (deps.createTransport ?? createTransport)({ origin: context.origin, pat: parsed.options.pat });
    diagnostic(`Context: ${context.origin}/${context.collection}/${context.project}${context.repo && !parsed.command.startsWith('issue ') && !parsed.command.startsWith('build ') ? ` / ${context.repo}` : ''}; trust=${context.trustSource}.`);
    stage = 'command execution';
    action = `Use ${parsed.command} --help for inputs and auth status with the same context for diagnostics.`;
    const execute = parsed.command.startsWith('issue ') ? executeIssueCommand : parsed.command.startsWith('build ') ? executeBuildCommand : executeCommand;
    const result = await execute(parsed, { ...context, cwd: resolve(context.cwd) }, transport, { stdin: deps.stdin, diagnostic, sleep: deps.sleep, now: deps.now });
    mutationSucceeded = writeCommand && result.data.existing !== true && !result.noMutation;
    stage = 'output delivery';
    action = 'Check the output destination or pipe; use --json or --field for supported output.';
    let formatted;
    try { formatted = output(result, parsed); }
    catch (error) {
      if (writeCommand && result.data.existing !== true && !result.noMutation) throw new AzdoError('Mutation succeeded, but requested output could not be produced. Read the result before considering another write.', EXIT.verification);
      throw error;
    }
    write(formatted);
    return result.exitCode ?? 0;
  } catch (error) {
    // No raw native exceptions: they may contain command args, bodies or tokens.
    if (!(error instanceof AzdoError)) {
      const code = mutationSucceeded ? EXIT.verification : writeCommand && stage === 'command execution' ? EXIT.unknown : EXIT.failure;
      const followUp = mutationSucceeded ? 'Mutation succeeded, but output failed. Read the result; do not automatically repeat the write.'
        : code === EXIT.unknown ? 'Write outcome is unknown. Reconcile with read-only PR queries or issue view/list in the original context; do not automatically repeat the write.' : action;
      error = systemError(error, stage, followUp, code);
    }
    diagnostic(error.message);
    return error.code;
  }
}
