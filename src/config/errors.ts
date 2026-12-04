export interface GuildPulseErrorOptions {
  cause?: unknown;
  details?: Record<string, unknown>;
}

export class GuildPulseError extends Error {
  readonly userMessage: string;
  readonly code: string;
  readonly httpLikeStatus: number;
  readonly details?: Record<string, unknown>;

  constructor(
    userMessage: string,
    code = 'GUILDPULSE_ERROR',
    httpLikeStatus = 400,
    options?: GuildPulseErrorOptions,
  ) {
    super(
      userMessage,
      options?.cause !== undefined ? { cause: options.cause } : undefined,
    );
    this.name = new.target.name;
    this.userMessage = userMessage;
    this.code = code;
    this.httpLikeStatus = httpLikeStatus;
    this.details = options?.details;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export class ConfigError extends GuildPulseError {
  constructor(
    userMessage: string,
    code = 'CONFIG_ERROR',
    httpLikeStatus = 500,
    options?: GuildPulseErrorOptions,
  ) {
    super(userMessage, code, httpLikeStatus, options);
  }
}

export class ValidationError extends GuildPulseError {
  constructor(
    userMessage: string,
    code = 'VALIDATION_ERROR',
    httpLikeStatus = 400,
    options?: GuildPulseErrorOptions,
  ) {
    super(userMessage, code, httpLikeStatus, options);
  }
}

export class GuildOnlyError extends GuildPulseError {
  constructor(
    userMessage = 'This action can only be used inside a Discord server.',
    code = 'GUILD_ONLY',
    httpLikeStatus = 400,
    options?: GuildPulseErrorOptions,
  ) {
    super(userMessage, code, httpLikeStatus, options);
  }
}

export class PermissionDeniedError extends GuildPulseError {
  constructor(
    userMessage = 'You do not have permission to perform this action.',
    code = 'PERMISSION_DENIED',
    httpLikeStatus = 403,
    options?: GuildPulseErrorOptions,
  ) {
    super(userMessage, code, httpLikeStatus, options);
  }
}

export class HierarchyError extends GuildPulseError {
  constructor(
    userMessage = 'Role hierarchy prevents performing this action.',
    code = 'HIERARCHY_ERROR',
    httpLikeStatus = 403,
    options?: GuildPulseErrorOptions,
  ) {
    super(userMessage, code, httpLikeStatus, options);
  }
}

export class StateError extends GuildPulseError {
  constructor(
    userMessage: string,
    code = 'STATE_ERROR',
    httpLikeStatus = 409,
    options?: GuildPulseErrorOptions,
  ) {
    super(userMessage, code, httpLikeStatus, options);
  }
}

export class NotFoundError extends GuildPulseError {
  constructor(
    userMessage: string,
    code = 'NOT_FOUND',
    httpLikeStatus = 404,
    options?: GuildPulseErrorOptions,
  ) {
    super(userMessage, code, httpLikeStatus, options);
  }
}

export class LimitError extends GuildPulseError {
  constructor(
    userMessage: string,
    code = 'LIMIT_EXCEEDED',
    httpLikeStatus = 429,
    options?: GuildPulseErrorOptions,
  ) {
    super(userMessage, code, httpLikeStatus, options);
  }
}
