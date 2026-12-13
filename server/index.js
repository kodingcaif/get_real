import 'dotenv/config';
import { randomBytes } from 'node:crypto';
import { createApp } from './app.js';

let secret = process.env.JWT_SECRET;
if (!secret) {
  if (process.env.NODE_ENV === 'production') throw new Error('Set JWT_SECRET');
  secret = randomBytes(32).toString('hex');
  console.log('No JWT_SECRET set: logins reset when the server restarts.');
}

const port = process.env.PORT || 3000;
createApp({ dbPath: 'data/happening.db', uploadDir: 'uploads', secret }).listen(port, () => {
  console.log(`Happening is running at http://localhost:${port}`);
  console.log(`Classifier: ${process.env.ANTHROPIC_API_KEY ? 'Claude' : 'keyword rules (set ANTHROPIC_API_KEY for AI)'}`);
});
