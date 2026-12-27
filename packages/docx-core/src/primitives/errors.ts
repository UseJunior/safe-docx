export type SafeDocxErrorCode =
  | 'FILE_NOT_FOUND'
  | 'INVALID_FILE_TYPE'
  | 'FILE_READ_ERROR'
  | 'INVALID_ARGUMENT'
  | 'PERMISSION_DENIED'
  | 'SESSION_NOT_FOUND'
  | 'SESSION_EXPIRED'
  | 'INVALID_SESSION_ID'
  | 'UNSUPPORTED_EDIT'
  | 'UNSAFE_CONTAINER_BOUNDARY'
  | 'REFERENCE_IN_REPLACEMENT_RANGE'
  | 'DATA_BOUND_CONTENT_CONTROL'
  | 'UNSUPPORTED_CONFORMANCE_CLASS'
  | 'REPLACE_POSTCONDITION_FAILED'
  | 'EMPTY_NUMBERED_PARAGRAPH'
  | 'EDIT_FAILED'
  | 'SAVE_ERROR';

export class SafeDocxError extends Error {
  readonly code: SafeDocxErrorCode;
  readonly hint?: string;
  readonly detail?: unknown;

  constructor(code: SafeDocxErrorCode, message: string, hint?: string, detail?: unknown) {
    super(message);
    this.code = code;
    this.hint = hint;
    this.detail = detail;
  }
}
