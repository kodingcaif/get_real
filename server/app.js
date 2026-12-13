import express from 'express';
import cookieParser from 'cookie-parser';
import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { openDb } from './db.js';
import { authMiddleware, authRoutes } from './auth.js';
import { eventRoutes } from './events.js';
import { classify as defaultClassify } from './classify.js';
import { sendCode as defaultSendCode } from './mail.js';
import { HttpError } from './util.js';

export function createApp({ dbPath, uploadDir, secret, sendCode = defaultSendCode, classify = defaultClassify }) {
  mkdirSync(uploadDir, { recursive: true });
  const db = openDb(dbPath);
  const app = express();
  app.disable('x-powered-by');

  app.use((_req, res, next) => {
    res.set({
      'Content-Security-Policy': "default-src 'self'; img-src 'self' blob:; frame-ancestors 'none'",
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'same-origin',
    });
    next();
  });
  app.use(express.static(fileURLToPath(new URL('../public', import.meta.url))));
  app.use('/uploads', express.static(uploadDir));

  app.use(express.json({ limit: '20kb' }));
  app.use(cookieParser());
  app.use('/api', (req, _res, next) => {
    // Other sites can't set this header without a CORS preflight, which we never allow.
    if (req.method !== 'GET' && req.get('X-Requested-With') !== 'happening') {
      throw new HttpError(403, 'Missing request header');
    }
    next();
  });
  app.use('/api', authMiddleware(db, secret));
  app.use('/api/auth', authRoutes(db, secret, sendCode));
  app.use('/api/events', eventRoutes(db, { classify, uploadDir }));
  app.use('/api', () => { throw new HttpError(404, 'Not found'); });

  app.use((err, _req, res, _next) => {
    const status = err.status ?? (err.name === 'MulterError' ? 400 : 500);
    if (status >= 500) console.error(err);
    const message = err.code === 'LIMIT_FILE_SIZE' ? 'Image must be under 5 MB'
      : status >= 500 ? 'Something went wrong' : err.message;
    res.status(status).json({ error: message });
  });

  app.locals.db = db;
  return app;
}
