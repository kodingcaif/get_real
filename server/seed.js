// Fills the database with made-up demo events. Usage: npm run seed -- [lat lng]
import 'dotenv/config';
import { randomBytes } from 'node:crypto';
import bcrypt from 'bcryptjs';
import { openDb } from './db.js';
import { classifyByRules } from './classify.js';

if (process.env.NODE_ENV === 'production') throw new Error('Do not seed a production database');
const [lat = 12.9716, lng = 77.5946] = process.argv.slice(2).map(Number); // default: Bengaluru

const db = openDb('data/happening.db');
const password = randomBytes(9).toString('base64url');
db.prepare(`INSERT INTO users (name,email,password_hash,verified) VALUES ('Demo Host','demo@example.com',?,1)
            ON CONFLICT(email) DO UPDATE SET password_hash=excluded.password_hash`).run(bcrypt.hashSync(password, 11));
const { id } = db.prepare("SELECT id FROM users WHERE email='demo@example.com'").get();
db.prepare('DELETE FROM events WHERE user_id=?').run(id);

const DEMO = [
  ['Cloud Developer Meetup', 'Lightning talks on cloud and devops, then pizza.', 'Demo Tech Hub'],
  ['Friday Standup Comedy Night', 'Five comics, one mic. Standup in English and Hindi.', 'The Demo Room'],
  ['Sunrise Trek', 'Easy 6 km trail with breakfast after. Bring water.', 'Demo Hills Gate'],
  ['Winter Food and Art Festival', 'Stalls, live dance and an art exhibition.', 'Demo Grounds'],
  ['Rooftop Year-End Party', 'DJ, dinner and a dance floor. Bring a friend.', 'Demo Terrace'],
  ['Weekend Badminton Tournament', 'Doubles tournament, all levels welcome.', 'Demo Sports Club'],
  ['Public Speaking Seminar', 'A two hour seminar with live practice.', 'Demo Library'],
  ['Open Air Movie Screening', 'A classic film under the stars. Carry a mat.', 'Demo Park'],
  ['Weekend AI Hackathon', 'Build something with AI in 24 hours. Teams of up to four developers.', 'Demo Campus'],
];
const insert = db.prepare(`INSERT INTO events (user_id,title,description,venue,lat,lng,starts_at,ends_at,category,tags,classified_by)
                           VALUES (?,?,?,?,?,?,?,?,?,?,?)`);
DEMO.forEach(([title, description, venue], i) => {
  const start = new Date().setHours(18, 0, 0, 0) + (i + 1) * 86_400_000;
  const label = classifyByRules({ title, description });
  insert.run(id, title, description, venue, lat + Math.sin(i) * 0.04, lng + Math.cos(i) * 0.04,
    new Date(start).toISOString(), new Date(start + 3 * 3_600_000).toISOString(),
    label.category, JSON.stringify(label.tags), label.by);
});
console.log(`Added ${DEMO.length} demo events.\nLog in as demo@example.com with password: ${password}`);
