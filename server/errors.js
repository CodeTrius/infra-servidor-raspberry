export class HttpError extends Error {
  constructor(status, message, code = 'INVALID_REQUEST') { super(message); this.status = status; this.code = code; }
}
export function assert(ok, message = 'Solicitação inválida.', status = 400) {
  if (!ok) throw new HttpError(status, message);
}

