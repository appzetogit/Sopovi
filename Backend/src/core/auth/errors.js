export class ValidationError extends Error {
    /** `data` (optional) is sent back as the response's `data`, for machine-readable details. */
    constructor(message, data) {
        super(message);
        this.name = 'ValidationError';
        this.statusCode = 400;
        if (data !== undefined) this.data = data;
    }
}

export class AuthError extends Error {
    constructor(message) {
        super(message);
        this.name = 'AuthError';
        this.statusCode = 401;
    }
}

export class ForbiddenError extends Error {
    constructor(message) {
        super(message);
        this.name = 'ForbiddenError';
        this.statusCode = 403;
    }
}


export class NotFoundError extends Error {
    constructor(message) {
        super(message);
        this.name = 'NotFoundError';
        this.statusCode = 404;
    }
}


/** A feature that depends on something not set up on this server (e.g. SMTP). */
export class ServiceUnavailableError extends Error {
    constructor(message) {
        super(message);
        this.name = 'ServiceUnavailableError';
        this.statusCode = 503;
    }
}

/** Too many wrong attempts: the account is locked for a while. */
export class LockedError extends Error {
    constructor(message, data) {
        super(message);
        this.name = 'LockedError';
        this.statusCode = 423;
        if (data !== undefined) this.data = data;
    }
}

/** Another company's service (a courier, a gateway) did not answer. */
export class BadGatewayError extends Error {
    constructor(message) {
        super(message);
        this.name = 'BadGatewayError';
        this.statusCode = 502;
    }
}
