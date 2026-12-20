import {createHash, randomBytes, timingSafeEqual} from 'node:crypto';
import {AppError} from './domain.js';

export function createAccess(keyHash) {
  if (!/^[a-f0-9]{64}$/.test(keyHash || '')) throw Error('Configure KHAATA_KEY_HASH before hosting.');
  const sessions = new Map();
  const ttl = 7 * 24 * 3600;
  const cookie = '__Host-khaata';
  function token(req) {
    return (req.headers.cookie || '').split(';').map(s => s.trim())
      .find(s => s.startsWith(cookie + '='))?.slice(cookie.length + 1);
  }
  function setCookie(res, value, seconds) {
    res.setHeader('Set-Cookie', cookie + '=' + value + '; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=' + seconds);
  }
  let attempts = 0, resetAt = 0;
  return {
    signedIn(req) {
      return sessions.get(token(req)) > Date.now();
    },
    login(req, res, key) {
      const now = Date.now();
      if (now >= resetAt) { attempts = 0; resetAt = now + 60000; }
      if (attempts >= 10) throw new AppError('LIMIT', 'Try again in a minute.', 429);
      const digest = createHash('sha256').update(typeof key === 'string' ? key : '').digest();
      if (!timingSafeEqual(digest, Buffer.from(keyHash, 'hex'))) {
        attempts++;
        throw new AppError('UNAUTHORIZED', 'Incorrect sign-in key.', 401);
      }
      sessions.delete(token(req));
      for (const [id, expiry] of sessions) if (expiry <= now) sessions.delete(id);
      const id = randomBytes(32).toString('hex');
      sessions.set(id, now + ttl * 1000);
      setCookie(res, id, ttl);
    },
    logout(req, res) {
      sessions.delete(token(req));
      setCookie(res, '', 0);
    }
  };
}
