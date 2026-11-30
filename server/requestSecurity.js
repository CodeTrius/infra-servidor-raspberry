import { Buffer } from 'node:buffer';

export class PublicRequestError extends Error {
  constructor(statusCode, publicMessage) {
    super(publicMessage);
    this.name = 'PublicRequestError';
    this.statusCode = statusCode;
    this.publicMessage = publicMessage;
  }
}

const getHeader = (request, name) => {
  if (typeof request.headers?.get === 'function') {
    return request.headers.get(name) || '';
  }

  const directValue = request.headers?.[name];
  if (Array.isArray(directValue)) return directValue[0] || '';
  return directValue || '';
};

const parseBodyValue = (body) => {
  if (body == null || body === '') return {};
  if (Buffer.isBuffer(body)) return JSON.parse(body.toString('utf8'));
  if (typeof body === 'string') return JSON.parse(body);
  if (typeof body === 'object') return body;
  throw new SyntaxError('Unsupported request body.');
};

export const readJsonBody = async (request, { maxBytes = 24 * 1024 } = {}) => {
  const contentLength = Number.parseInt(getHeader(request, 'content-length') || '0', 10);
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    throw new PublicRequestError(413, 'A solicitação excede o tamanho permitido.');
  }

  if (request.body != null) {
    const serializedBody = Buffer.isBuffer(request.body)
      ? request.body
      : Buffer.from(typeof request.body === 'string' ? request.body : JSON.stringify(request.body));

    if (serializedBody.byteLength > maxBytes) {
      throw new PublicRequestError(413, 'A solicitação excede o tamanho permitido.');
    }

    try {
      return parseBodyValue(request.body);
    } catch {
      throw new PublicRequestError(400, 'O corpo da solicitação deve ser um JSON válido.');
    }
  }

  const chunks = [];
  let receivedBytes = 0;

  for await (const chunk of request) {
    const buffer = Buffer.from(chunk);
    receivedBytes += buffer.byteLength;
    if (receivedBytes > maxBytes) {
      throw new PublicRequestError(413, 'A solicitação excede o tamanho permitido.');
    }
    chunks.push(buffer);
  }

  try {
    return parseBodyValue(Buffer.concat(chunks));
  } catch {
    throw new PublicRequestError(400, 'O corpo da solicitação deve ser um JSON válido.');
  }
};

export const getClientIp = (request) => {
  const forwardedFor = getHeader(request, 'x-forwarded-for');
  return forwardedFor.split(',')[0]?.trim()
    || getHeader(request, 'x-real-ip')
    || request.socket?.remoteAddress
    || 'unknown';
};

export const createRateLimiter = ({ limit, windowMs, maxEntries = 5_000 }) => {
  const buckets = new Map();

  return (key, now = Date.now()) => {
    const bucketKey = String(key || 'unknown');
    const existing = buckets.get(bucketKey);
    const activeBucket = !existing || now >= existing.resetAt
      ? { count: 0, resetAt: now + windowMs }
      : existing;

    activeBucket.count += 1;
    buckets.set(bucketKey, activeBucket);

    if (buckets.size > maxEntries) {
      for (const [storedKey, bucket] of buckets) {
        if (now >= bucket.resetAt) buckets.delete(storedKey);
        if (buckets.size <= maxEntries) break;
      }
    }

    return {
      allowed: activeBucket.count <= limit,
      remaining: Math.max(0, limit - activeBucket.count),
      retryAfterSeconds: Math.max(1, Math.ceil((activeBucket.resetAt - now) / 1_000)),
    };
  };
};

export const isAllowedOrigin = (request, configuredSiteUrl) => {
  const origin = getHeader(request, 'origin');
  if (!origin || !configuredSiteUrl) return true;

  try {
    return new URL(origin).origin === new URL(configuredSiteUrl).origin;
  } catch {
    return false;
  }
};

export const applyApiSecurityHeaders = (response) => {
  response.setHeader('Cache-Control', 'no-store');
  response.setHeader('X-Content-Type-Options', 'nosniff');
  response.setHeader('Referrer-Policy', 'same-origin');
};
