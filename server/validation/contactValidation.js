const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const normalizeSingleLine = (value) => String(value || '').trim().replace(/\s+/g, ' ');

export const validateContactSubmission = (body = {}) => {
  if (normalizeSingleLine(body.website)) {
    return { ok: true, spam: true };
  }

  const name = normalizeSingleLine(body.name);
  const email = normalizeSingleLine(body.email).toLowerCase();
  const message = String(body.message || '').trim();

  if (name.length < 2 || name.length > 100) {
    return { ok: false, error: 'Informe um nome entre 2 e 100 caracteres.' };
  }
  if (email.length > 254 || !emailPattern.test(email)) {
    return { ok: false, error: 'Informe um endereço de e-mail válido.' };
  }
  if (message.length < 10 || message.length > 5_000) {
    return { ok: false, error: 'A mensagem deve ter entre 10 e 5.000 caracteres.' };
  }

  return {
    ok: true,
    spam: false,
    submission: { name, email, message },
  };
};
