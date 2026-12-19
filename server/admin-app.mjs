import express from 'express';
import { limitar } from './limite-banco.mjs';
import { AdminAccessError, makeAdminGuard } from './admin-access.mjs';
import { site } from './store-config.mjs';

const css = `*{box-sizing:border-box}body{margin:0;background:#f4f5f2;color:#171915;font:16px system-ui,sans-serif}
main{max-width:32rem;margin:clamp(1rem,10vh,6rem) auto;padding:clamp(1rem,5vw,3rem);background:white;border:1px solid #dcded7;border-radius:18px}
small{font-weight:700;color:#365500;letter-spacing:.09em;text-transform:uppercase}h1{margin:.7rem 0}p{line-height:1.5}
label{display:block;margin:1rem 0 .35rem}input,button{font:inherit;min-height:3rem;border-radius:.5rem;padding:.5rem .75rem}
input{width:100%;border:1px solid #6a7163}button{color:#fff;background:#243900;border:0;margin-top:1rem;cursor:pointer}a{color:#365500}
:focus-visible{outline:3px solid #608800;outline-offset:3px}@media(max-width:35rem){main{margin:1rem}}`;
const html = (title, body) => `<!doctype html><html lang="pt-BR"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title} | ${site.name}</title><link rel="stylesheet" href="/admin/style.css"><main><small>${site.name}</small><h1>${title}</h1>${body}</main></html>`;
const login = (error = '') => html('Acesso administrativo', `
${error ? `<p role="alert">${error}</p>` : '<p>Entre com seu acesso administrativo.</p>'}
<form method="post" action="/admin/login">
<label for="email">E-mail</label><input id="email" name="email" type="email" autocomplete="username" maxlength="254" required>
<label for="password">Senha</label><input id="password" name="password" type="password" autocomplete="current-password" maxlength="1024" required>
<button>Entrar</button></form>`);
const invalid = 'E-mail ou senha inválidos, ou acesso administrativo não habilitado.';
const temporarilyUnavailable = 'Não foi possível entrar agora. Tente novamente mais tarde.';
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function createAdminApp({ origin, auth, db, trustProxy = false }) {
  const app = express();
  const target = new URL(origin);
  if (origin !== target.origin || (target.protocol !== 'https:' &&
    !(target.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(target.hostname)))) {
    throw new Error('APP_ORIGIN precisa ser uma origem HTTPS ou localhost para testes.');
  }
  const secure = target.protocol === 'https:';
  const name = secure ? '__Host-sports-admin' : 'sports-admin-dev';
  const cookieOptions = { httpOnly: true, secure, sameSite: 'strict', path: '/' };
  const tokenFrom = (req) => {
    const part = req.headers.cookie?.split(';').map((s) => s.trim()).find((s) => s.startsWith(name + '='));
    const token = part?.slice(name.length + 1);
    return token && /^[\w.-]{1,3500}$/.test(token) ? token : null;
  };
  const guard = makeAdminGuard({
    db,
    getVerifiedSession: async (req) => {
      const token = tokenFrom(req);
      if (!token) return null;
      const { data, error } = await auth.getUser(token);
      if (error) {
        if ([400, 401, 403].includes(error.status)) return null;
        throw new Error('Serviço de autenticação indisponível.');
      }
      if (!uuid.test(data?.user?.id ?? '')) return null;
      return { subjectId: data.user.id };
    },
  });
  app.disable('x-powered-by');
  app.set('trust proxy', trustProxy);
  app.use('/admin', (req, res, next) => {
    res.set({
      'Cache-Control': 'no-store',
      'Referrer-Policy': 'same-origin',
      'X-Content-Type-Options': 'nosniff',
      'X-Robots-Tag': 'noindex, nofollow',
      'Content-Security-Policy': "default-src 'none'; style-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
    });
    if (secure) res.set('Strict-Transport-Security', 'max-age=31536000');
    if (req.method === 'POST' && req.get('origin') !== origin) return res.status(403).type('html').send(login('Abra o painel no endereço correto e tente novamente.'));
    next();
  });
  app.get('/admin/style.css', (_, res) => res.type('text/css').send(css));
  app.get('/admin/login', (_, res) => res.type('html').send(login()));
  const limit = limitar('login-admin', { windowMs: 15 * 60_000, limit: 10, standardHeaders: 'draft-8', legacyHeaders: false,
    handler: (_, res) => res.status(429).type('html').send(login('Muitas tentativas. Aguarde e tente novamente.')) });
  app.post('/admin/login', limit, express.urlencoded({ extended: false, limit: '8kb', parameterLimit: 4 }), async (req, res) => {
    const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    const password = req.body?.password;
    if (!email || email.length > 254 || !email.includes('@') || typeof password !== 'string' || !password || password.length > 1024) {
      return res.status(400).type('html').send(login(invalid));
    }
    const { data, error } = await auth.signInWithPassword({ email, password });
    if (error?.status === 429) return res.status(429).type('html').send(login('Muitas tentativas. Aguarde e tente novamente.'));
    if (error && ![400, 401, 403, 422].includes(error.status)) return res.status(503).type('html').send(login(temporarilyUnavailable));
    const session = data?.session;
    if (error || !session || !uuid.test(data?.user?.id ?? '')) return res.status(401).type('html').send(login(invalid));
    const active = await db.query('SELECT 1 FROM sports.admins WHERE subject_id = $1 AND active', [data.user.id]);
    if (!active.rows.length) return res.status(401).type('html').send(login(invalid));
    // Perfil que exige 2FA (migração 049): esta tela simples não pede o código; o acesso é pelo painel.
    const conferido = await auth.getUser(session.access_token);
    if (conferido?.error?.code === 'MFA_NECESSARIO') return res.status(403).type('html').send(login('Seu perfil exige o código do app autenticador (2FA). Entre pelo painel administrativo.'));
    const life = Math.min(3600, Math.floor(Number(session.expires_at) - Date.now() / 1000));
    if (!Number.isFinite(life) || life <= 0 || !/^[\w.-]{1,3500}$/.test(session.access_token ?? '')) {
      return res.status(503).type('html').send(login(temporarilyUnavailable));
    }
    await db.query("INSERT INTO sports.admin_audit (actor_id, action) VALUES ($1, 'login')", [data.user.id]);
    // No refresh token is retained. Require a fresh login when this session expires.
    res.cookie(name, session.access_token, { ...cookieOptions, maxAge: life * 1000 }).redirect(303, '/admin');
  });
  app.get('/admin', async (req, res) => {
    try {
      const admin = await guard(req, 'orders:read');
      const role = admin.role === 'superadmin' ? 'Superadmin' : 'Administrador da loja';
      const integration = admin.role === 'superadmin' ? '<li><a href="/admin/integracoes">Status das integrações</a></li>' : '';
      res.type('html').send(html('Painel administrativo', `<p>Perfil: <strong>${role}</strong>.</p>
        ${integration ? `<ul>${integration}</ul>` : ''}<form method="post" action="/admin/logout"><button>Sair</button></form>`));
    } catch (e) {
      if (e instanceof AdminAccessError && e.status === 401) return res.redirect(303, '/admin/login');
      if (e instanceof AdminAccessError) return res.status(403).type('html').send(html('Acesso não autorizado', '<a href="/admin/login">Voltar ao login</a>'));
      throw e;
    }
  });
  app.get('/admin/integracoes', async (req, res) => {
    try {
      await guard(req, 'integrations:manage');
      res.type('html').send(html('Status das integrações', '<p>PIX e frete ainda não configurados nesta versão.</p><a href="/admin">Voltar ao painel</a>'));
    } catch (e) {
      if (e instanceof AdminAccessError) return res.status(e.status).type('html').send(html('Acesso não autorizado', '<a href="/admin/login">Voltar ao login</a>'));
      throw e;
    }
  });
  app.post('/admin/logout', async (req, res) => {
    const token = tokenFrom(req);
    if (token) {
      try { await auth.admin.signOut(token, 'local'); } catch { /* Always clear this browser's cookie. */ }
    }
    res.clearCookie(name, cookieOptions).redirect(303, '/admin/login');
  });
  app.use((err, req, res, next) => {
    if (res.headersSent) return next(err);
    if (err.status === 413) return res.sendStatus(413);
    res.status(503).type('html').send(html('Serviço temporariamente indisponível', '<p>Tente novamente mais tarde.</p>'));
  });
  return app;
}
