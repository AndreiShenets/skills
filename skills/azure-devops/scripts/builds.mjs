import { AzdoError, EXIT, usage } from './errors.mjs';
import { apiUrl, branchRef, publicContext } from './commands.mjs';

const positiveId = value => /^[1-9]\d*$/.test(String(value)) && Number.isSafeInteger(Number(value)) && Number(value) <= 2147483647;
const positiveInt = (value, min, max) => /^[1-9]\d*$/.test(String(value)) && Number.isSafeInteger(Number(value)) && Number(value) >= min && Number(value) <= max;
const MAX_TRANSIENT_POLL_ERRORS = 3;

export const BUILD_COMMANDS = {
  'build list': {
    type: 'build',
    args: '',
    flags: {
      branch: 'Filter by source branch name or refs/heads/name.',
      definition: 'Filter by build definition ID.',
      limit: 'Maximum results (default: 10; range: 1–100).',
    },
    description: 'List recent project builds, newest first; no repository required.',
    example: 'build list --branch develop --limit 5 --json id,buildNumber,status,result,webUrl',
  },
  'build show': {
    type: 'build',
    args: '<id>',
    flags: {},
    description: 'Read one project build by ID, including status, result, source branch/commit, and URL.',
    example: 'build show 12345 --json id,buildNumber,status,result,webUrl',
  },
  'build wait': {
    type: 'build',
    args: '<id>',
    flags: {
      interval: 'Poll interval in seconds (default: 15; range: 1–300).',
      timeout: 'Maximum wait time in seconds (default: 1800; range: 1–86400).',
    },
    description: 'Poll one project build until completed or timeout. Exits 0 on succeeded/partiallySucceeded, 10 on failed/canceled, 6 on timeout.',
    example: 'build wait 12345 --interval 15 --timeout 1800 --json id,buildNumber,status,result,webUrl',
  },
};

export const BUILD_FIELDS = {
  build: ['id', 'buildNumber', 'status', 'result', 'definition', 'sourceBranch', 'sourceVersion', 'queueTime', 'startTime', 'finishTime', 'durationSeconds', 'webUrl', 'apiUrl', 'context'],
};

export function validateBuild(command, o, args) {
  const hint = `see ${command} --help.`;
  if (BUILD_COMMANDS[command].args === '<id>') {
    if (args.length !== 1 || !positiveId(args[0])) usage(`One positive build ID is required; ${hint}`);
  } else if (args.length) usage(`Unexpected positional input; ${hint}`);
  if (o.field && command === 'build list') usage(`--field cannot extract from a list. Use --json <fields>; ${hint}`);
  if (o.branch !== undefined) branchRef(o.branch);
  if (o.definition !== undefined && !positiveId(o.definition)) usage(`--definition requires a positive definition ID; ${hint}`);
  if (o.limit !== undefined && !positiveInt(o.limit, 1, 100)) usage(`--limit must be an integer from 1 to 100; ${hint}`);
  if (o.interval !== undefined && !positiveInt(o.interval, 1, 300)) usage(`--interval must be an integer from 1 to 300 seconds; ${hint}`);
  if (o.timeout !== undefined && !positiveInt(o.timeout, 1, 86400)) usage(`--timeout must be an integer from 1 to 86400 seconds; ${hint}`);
}

function durationSeconds(startTime, finishTime) {
  if (!startTime || !finishTime) return null;
  const start = Date.parse(startTime), finish = Date.parse(finishTime);
  return Number.isFinite(start) && Number.isFinite(finish) && finish >= start ? Math.round((finish - start) / 1000) : null;
}

function buildOutput(b, c) {
  const id = b?.id;
  if (!Number.isInteger(id)) throw new AzdoError('Build response did not identify a build ID.', EXIT.incomplete);
  return {
    id,
    buildNumber: b.buildNumber ?? null,
    status: b.status ?? null,
    result: b.result ?? null,
    definition: b.definition ? { id: b.definition.id ?? null, name: b.definition.name ?? null } : null,
    sourceBranch: b.sourceBranch ?? null,
    sourceVersion: b.sourceVersion ?? null,
    queueTime: b.queueTime ?? null,
    startTime: b.startTime ?? null,
    finishTime: b.finishTime ?? null,
    durationSeconds: durationSeconds(b.startTime, b.finishTime),
    webUrl: b._links?.web?.href ?? `${c.projectUrl}/_build/results?buildId=${id}`,
    apiUrl: b.url ?? apiUrl(c, `build/builds/${id}`),
    context: publicContext(c),
  };
}

function defaultSleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

export async function executeBuildCommand(parsed, c, transport, { diagnostic = () => {}, sleep = defaultSleep, now = () => Date.now() } = {}) {
  const { command, options: o, args } = parsed;
  if (command === 'build list') {
    const query = {
      '$top': Number(o.limit ?? 10),
      queryOrder: 'queueTimeDescending',
      branchName: o.branch ? branchRef(o.branch) : undefined,
      definitions: o.definition,
    };
    const response = await transport.authenticate(apiUrl(c, 'build/builds', query));
    // Builds API returns x-ms-continuationtoken whenever more than $top builds exist;
    // build list intentionally returns only the top N newest builds.
    const items = Array.isArray(response.data) ? response.data : response.data?.value;
    if (!Array.isArray(items)) throw new AzdoError('Builds returned an unsupported collection contract.', EXIT.incomplete);
    return { data: items.map(b => buildOutput(b, c)) };
  }

  const id = Number(args[0]);
  const url = apiUrl(c, `build/builds/${id}`);
  const timeoutMs = Number(o.timeout ?? 1800) * 1000;
  const deadline = now() + timeoutMs;

  const first = await transport.authenticate(url);
  let build = buildOutput(first.data, c);
  if (build.id !== id) throw new AzdoError(`Server returned build ${build.id} instead of ${id}.`, EXIT.incomplete);
  if (command === 'build show') return { data: build };

  const intervalMs = Number(o.interval ?? 15) * 1000;
  let lastStatus = build.status;
  let lastBuildNumber = build.buildNumber;
  let consecutiveErrors = 0;

  if (build.status !== 'completed') diagnostic(`Build ${build.id} (${build.buildNumber ?? 'n/a'}): status=${build.status ?? 'unknown'}.`);
  while (build.status !== 'completed') {
    const remaining = deadline - now();
    if (remaining <= 0) {
      diagnostic(`Build ${build.id} timed out after ${Math.round(timeoutMs / 1000)}s while status=${build.status ?? 'unknown'}.`);
      return { data: build, exitCode: EXIT.pending };
    }
    await sleep(Math.min(intervalMs, remaining));
    if (deadline - now() <= 0) {
      diagnostic(`Build ${build.id} timed out after ${Math.round(timeoutMs / 1000)}s while status=${build.status ?? 'unknown'}.`);
      return { data: build, exitCode: EXIT.pending };
    }
    try {
      const next = buildOutput((await transport.request('GET', url)).data, c);
      if (next.id !== id) throw new AzdoError(`Server returned build ${next.id} instead of ${id}.`, EXIT.incomplete);
      build = next;
      consecutiveErrors = 0;
      if (build.status !== lastStatus || (build.buildNumber && build.buildNumber !== lastBuildNumber)) {
        lastStatus = build.status;
        lastBuildNumber = build.buildNumber;
        diagnostic(`Build ${build.id} (${build.buildNumber ?? 'n/a'}): status=${build.status ?? 'unknown'}${build.result ? `, result=${build.result}` : ''}.`);
      }
    } catch (error) {
      if (!(error instanceof AzdoError) || ![EXIT.failure, EXIT.unknown].includes(error.code) || ++consecutiveErrors > MAX_TRANSIENT_POLL_ERRORS) throw error;
      diagnostic(`Transient poll error (${consecutiveErrors}/${MAX_TRANSIENT_POLL_ERRORS}): ${error.message}`);
    }
  }
  const succeeded = build.result === 'succeeded' || build.result === 'partiallySucceeded';
  return { data: build, exitCode: succeeded ? 0 : EXIT.checksFailed };
}
