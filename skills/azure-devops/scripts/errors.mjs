export const EXIT = Object.freeze({ failure: 1, usage: 2, auth: 3, permission: 4, notFound: 5, pending: 6, unknown: 7, verification: 8, incomplete: 9, checksFailed: 10 });

export class AzdoError extends Error {
  constructor(message, code = EXIT.failure, details = {}) {
    super(message);
    this.name = 'AzdoError';
    this.code = code;
    Object.assign(this, details);
  }
}

export function usage(message) {
  throw new AzdoError(message, EXIT.usage);
}

// Only fixed categories are public; native messages, paths, argv and arbitrary
// error codes can contain credentials or caller-authored content.
const SYSTEM_REASONS = Object.freeze({
  EACCES: 'local access denied', EPERM: 'local access denied',
  ENOENT: 'local file or executable missing', ENOTDIR: 'invalid local directory',
  EISDIR: 'expected a local file', ENOSPC: 'insufficient local disk space',
  EMFILE: 'too many open files', ENFILE: 'too many open files',
  EROFS: 'read-only filesystem', ENOEXEC: 'unsupported executable format',
  EPIPE: 'output pipe closed', EBADF: 'invalid file descriptor',
});

export function systemError(error, stage, action, code = EXIT.failure, details) {
  const nativeCode = typeof error?.code === 'string' ? error.code : '';
  const reason = Object.hasOwn(SYSTEM_REASONS, nativeCode) ? SYSTEM_REASONS[nativeCode] : 'unexpected local/runtime failure';
  return new AzdoError(`Operation failed during ${stage}: ${reason}. ${action}`, code, details);
}
