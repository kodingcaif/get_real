import { Router } from 'express';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { createHash, randomInt } from 'node:crypto';
import * as z from 'zod/v4';
import { HttpError, limit, parse } from './util.js';

const CODE_TTL = 10 * 60_000;
const RESEND_WAIT = 60_000;
const hash = (s) => createHash('sha256').update(s).digest('hex');

const Email = z.string().trim().toLowerCase().pipe(z.email());
const Signup = z.object({
  name: z.string().trim().min(2).max(50),
  email: Email,
  password: z.string().min(8, 'Password needs at least 8 characters').max(72),
});
const Login = z.object({ email: Email, password: z.string().max(72) });
const Code = z.object({ code: z.string().regex(/^\d{6}$/, 'Enter the 6-digit code') });

export const publicUser = (u) => u && { id: u.id, name: u.name, email: u.email, verified: !!u.verified };

export function authMiddleware(db, secret) {
  return (req, _res, next) => {
    try {
      const { sub } = jwt.verify(req.cookies.session, secret, { algorithms: ['HS256'] });
      req.user = db.prepare('SELECT * FROM users WHERE id = ?').get(Number(sub));
    } catch {
      req.user = undefined;
    }
    next();
  };
}

export function requireUser(req, _res, next) {
  if (!req.user) throw new HttpError(401, 'Log in first');
  next();
}

export function requireVerified(req, _res, next) {
  if (!req.user) throw new HttpError(401, 'Log in first');
  if (!req.user.verified) throw new HttpError(403, 'Verify your email first');
  next();
}

export function authRoutes(db, secret, sendCode) {
  const router = Router();

  function startSession(res, user) {
    const token = jwt.sign({}, secret, { subject: String(user.id), expiresIn: '7d' });
    res.cookie('session', token, {
      httpOnly: true,
      sameSite: 'lax',
      secure: process.env.NODE_ENV === 'production',
      maxAge: 7 * 86_400_000,
    });
  }

  async function issueCode(user) {
    const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
    db.prepare('UPDATE users SET code_hash=?, code_expires=?, code_attempts=0, code_sent_at=? WHERE id=?')
      .run(hash(code), Date.now() + CODE_TTL, Date.now(), user.id);
    await sendCode(user.email, code);
  }

  router.post('/signup', limit(10), async (req, res) => {
    const { name, email, password } = parse(Signup, req.body);
    const passwordHash = await bcrypt.hash(password, 11);
    let id;
    try {
      id = db.prepare('INSERT INTO users (name, email, password_hash) VALUES (?,?,?)')
        .run(name, email, passwordHash).lastInsertRowid;
    } catch (err) {
      if (/UNIQUE/.test(err.message)) throw new HttpError(409, 'That email already has an account. Log in instead.');
      throw err;
    }
    const user = db.prepare('SELECT * FROM users WHERE id=?').get(id);
    startSession(res, user);
    // The account exists even if mail fails; the user can ask for a new code.
    await issueCode(user).catch((err) => console.error('Could not send code:', err.message));
    res.status(201).json({ user: publicUser(user) });
  });

  router.post('/login', limit(10), async (req, res) => {
    const { email, password } = parse(Login, req.body);
    const user = db.prepare('SELECT * FROM users WHERE email=?').get(email);
    if (!user || !(await bcrypt.compare(password, user.password_hash))) {
      throw new HttpError(401, 'Wrong email or password');
    }
    startSession(res, user);
    res.json({ user: publicUser(user) });
  });

  router.post('/verify', requireUser, (req, res) => {
    const { code } = parse(Code, req.body);
    const u = req.user;
    if (u.verified) return res.json({ user: publicUser(u) });
    if (!u.code_hash || Date.now() > u.code_expires || u.code_attempts >= 5) {
      throw new HttpError(400, 'Code expired. Ask for a new one.');
    }
    if (hash(code) !== u.code_hash) {
      db.prepare('UPDATE users SET code_attempts = code_attempts + 1 WHERE id=?').run(u.id);
      throw new HttpError(400, 'Wrong code');
    }
    db.prepare('UPDATE users SET verified=1, code_hash=NULL WHERE id=?').run(u.id);
    res.json({ user: publicUser({ ...u, verified: 1 }) });
  });

  router.post('/resend', requireUser, async (req, res) => {
    if (Date.now() - (req.user.code_sent_at ?? 0) < RESEND_WAIT) {
      throw new HttpError(429, 'Wait a minute before asking again');
    }
    await issueCode(req.user);
    res.json({ ok: true });
  });

  router.post('/logout', (_req, res) => {
    res.clearCookie('session').json({ ok: true });
  });

  router.get('/me', (req, res) => res.json({ user: publicUser(req.user) ?? null }));

  return router;
}
