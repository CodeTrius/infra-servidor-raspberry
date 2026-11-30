const normalizeSingleLine = (value) => String(value || '').trim().replace(/\s+/g, ' ');

const USERNAME_PATTERN = /^[a-z0-9_]{3,30}$/;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// Espelha public.normalize_username() do banco: sem acento, minúsculo, e o que
// não for letra ou número vira _. O Postgres continua sendo a autoridade final.
export const normalizeUsername = (value) => String(value || '')
  .normalize('NFD')
  .replace(/[\u0300-\u036f]/g, '')
  .toLowerCase()
  .replace(/[^a-z0-9]+/g, '_')
  .replace(/^_+|_+$/g, '')
  .slice(0, 30);

export const isValidUsername = (value) => USERNAME_PATTERN.test(String(value || ''));

export const validateLoginPayload = (body = {}) => {
  const identifier = normalizeSingleLine(body.identifier);
  const password = typeof body.password === 'string' ? body.password : '';

  if (identifier.length < 3 || identifier.length > 120) return { ok: false };
  if (password.length < 1 || password.length > 200) return { ok: false };

  return { ok: true, identifier, password };
};

export const validatePasswordResetPayload = (body = {}) => {
  const identifier = normalizeSingleLine(body.identifier);
  if (identifier.length < 3 || identifier.length > 120) return { ok: false };

  return { ok: true, identifier };
};

export const validateRegisterPayload = (body = {}) => {
  const email = normalizeSingleLine(body.email).toLowerCase();
  const fullName = normalizeSingleLine(body.fullName);
  const username = normalizeUsername(body.username);
  const password = typeof body.password === 'string' ? body.password : '';

  if (!EMAIL_PATTERN.test(email) || email.length > 254) {
    return { ok: false, error: 'Informe um e-mail válido.' };
  }
  if (fullName.length < 2 || fullName.length > 120) {
    return { ok: false, error: 'Informe seu nome.' };
  }
  if (!isValidUsername(username)) {
    return {
      ok: false,
      error: 'O nome de usuário deve ter de 3 a 30 caracteres, usando apenas letras, números e _.',
    };
  }
  if (password.length < 8 || password.length > 200) {
    return { ok: false, error: 'A senha deve ter ao menos 8 caracteres.' };
  }

  return { ok: true, submission: { email, fullName, username, password } };
};
