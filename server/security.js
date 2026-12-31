import { randomBytes, scrypt, timingSafeEqual, createHash } from 'node:crypto';
import { promisify } from 'node:util';

const derive = promisify(scrypt);
const options = { N: 65536, r: 8, p: 2, maxmem: 128 * 1024 * 1024 };
const fallback = '00000000000000000000000000000000:' + '0'.repeat(64);

export function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

export function token() {
  return randomBytes(32).toString('base64url');
}

export function digest(value) {
  return createHash('sha256').update(value).digest('hex');
}

export function cookie(req, name) {
  return (req.headers.cookie ?? '').split(';').map(value => value.trim()).find(value => value.startsWith(name + '='))?.slice(name.length + 1) ?? '';
}

export function setCookie(res, name, value, age, secure) {
  res.setHeader('Set-Cookie', `${name}=${value}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${age}${secure ? '; Secure' : ''}`);
}

export function username(value) {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

export function validPassword(value) {
  return typeof value === 'string' && value.length >= 12 && Buffer.byteLength(value) <= 256;
}

export async function hashPassword(value) {
  const salt = randomBytes(16).toString('hex');
  const hash = await derive(value, salt, 32, options);
  return salt + ':' + hash.toString('hex');
}

export async function verifyPassword(value, stored) {
  if (typeof value !== 'string' || Buffer.byteLength(value) > 256) return false;
  const [salt, expected] = (stored ?? fallback).split(':');
  const hash = await derive(value, salt, 32, options);
  return timingSafeEqual(hash, Buffer.from(expected, 'hex')) && Boolean(stored);
}

export async function jsonBody(req, max = 32_768) {
  if (req.headers['content-type']?.split(';')[0] !== 'application/json') fail(415, 'Expected JSON.');
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > max) fail(413, 'Request is too large.');
    chunks.push(chunk);
  }
  let value;
  try { value = JSON.parse(Buffer.concat(chunks).toString()); }
  catch { fail(400, 'Invalid JSON.'); }
  if (!value || Array.isArray(value) || typeof value !== 'object') fail(400, 'Expected a JSON object.');
  return value;
}

export function clean(value, max, min = 0) {
  if (typeof value !== 'string') fail(400, 'Invalid text.');
  const result = value.trim();
  if (result.length > max || result.length < min) fail(400, `Text must contain ${min}–${max} characters.`);
  return result;
}

export function limiter() {
  const windows = new Map();
  let nextSweep = 0;
  return (key, max, duration = 60_000) => {
    const now = Date.now();
    if (now >= nextSweep) {
      for (const [id, window] of windows) if (window.end <= now) windows.delete(id);
      nextSweep = now + 60_000;
    }
    let window = windows.get(key);
    if (!window || window.end <= now) {
      if (windows.size >= 50_000) fail(429, 'Try again later.');
      window = { count: 0, end: now + duration };
      windows.set(key, window);
    }
    if (++window.count > max) fail(429, 'Too many requests. Try again shortly.');
  };
}
