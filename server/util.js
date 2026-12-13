export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export function parse(schema, data) {
  const out = schema.safeParse(data ?? {});
  if (out.success) return out.data;
  const issue = out.error.issues[0];
  throw new HttpError(400, `${issue.path.join('.') || 'input'}: ${issue.message}`);
}

// Small in-memory limiter. Use a shared store if you run more than one server.
export function limit(max, windowMs = 15 * 60_000) {
  const hits = new Map();
  return (req, _res, next) => {
    const now = Date.now();
    const entry = hits.get(req.ip);
    if (!entry || now > entry.reset) hits.set(req.ip, { n: 1, reset: now + windowMs });
    else if (++entry.n > max) throw new HttpError(429, 'Too many tries. Wait a few minutes.');
    next();
  };
}
