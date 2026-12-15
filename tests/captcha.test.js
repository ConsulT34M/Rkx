import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { captchaEnabledFromEnv, captchaNeeded, createCaptcha, verifyCaptchaAnswer } from '../server/auth/captcha.js';

const id = '94acb21a-adae-4842-9f6d-abb8790d6f5c';
const baseUrl = 'https://captcha.example/api/v1.0';

test('CAPTCHA starts after the second failed login', () => {
  assert.equal(captchaNeeded(0), false);
  assert.equal(captchaNeeded(1), false);
  assert.equal(captchaNeeded(2), true);
  assert.equal(captchaNeeded(5), true);
});

test('CAPTCHA is enabled by default and only explicit false disables the gate', () => {
  for (const value of [undefined, '', 'true', 'False', '0', 'invalid']) {
    assert.equal(captchaEnabledFromEnv(value), true);
    assert.equal(captchaNeeded(2, captchaEnabledFromEnv(value)), true);
  }
  assert.equal(captchaEnabledFromEnv('false'), false);
  for (const attempts of [0, 1, 2, 5]) {
    assert.equal(captchaNeeded(attempts, false), false);
  }
});

test('browser clears a stored challenge when the server explicitly disables CAPTCHA', () => {
  const storageKey = 'rkx-captcha-required';
  const storage = new Map([[storageKey, '1']]);
  const elements = new Map();
  const document = { querySelector(id) {
    if (!elements.has(id)) elements.set(id, {
      value: '', classList: { add() {}, remove() {} },
      removeAttribute() {}, pause() {}, addEventListener() {}
    });
    return elements.get(id);
  } };
  let requests = 0;
  const window = {};
  runInNewContext(readFileSync(new URL('../public/features/auth/captcha.js', import.meta.url), 'utf8'), {
    window, document,
    sessionStorage: {
      getItem: key => storage.get(key),
      setItem: (key, value) => storage.set(key, value),
      removeItem: key => storage.delete(key)
    },
    fetch: () => { requests++; throw new Error('Unexpected CAPTCHA request'); }
  });
  assert.equal(window.rkxCaptcha.isRequired(), true);
  window.rkxCaptcha.configure(false, false);
  assert.equal(window.rkxCaptcha.isRequired(), false);
  assert.equal(storage.has(storageKey), false);
  window.rkxCaptcha.show();
  assert.equal(window.rkxCaptcha.isRequired(), false);
  assert.equal(requests, 0);
  window.rkxCaptcha.configure(false, true);
  window.rkxCaptcha.show();
  assert.equal(window.rkxCaptcha.isRequired(), true);
  assert.equal(storage.get(storageKey), '1');
  assert.equal(requests, 0);
});

test('CERN API challenge contains only a valid image and ID', async () => {
  const fetchImpl = async (url, options) => {
    assert.equal(url, `${baseUrl}/captcha`);
    assert.equal(options.headers.Accept, 'application/json');
    return { ok: true, json: async () => ({ id, img: 'data:image/jpeg;base64,/9j/4AA=' }) };
  };
  assert.deepEqual(await createCaptcha({ baseUrl, fetchImpl }), { id, img: 'data:image/jpeg;base64,/9j/4AA=' });
  await assert.rejects(createCaptcha({ baseUrl, fetchImpl: async () => ({ ok: true, json: async () => ({ id, img: 'javascript:alert(1)' }) }) }));
});

test('CERN API checks answers server-side and rejects expired or invalid challenges', async () => {
  const valid = async (url, options) => {
    assert.equal(url, `${baseUrl}/captcha`);
    assert.equal(options.method, 'POST');
    assert.deepEqual(JSON.parse(options.body), { id, answer: 'Ab12' });
    return { status: 200, ok: true, json: async () => ({ message: 'Valid' }) };
  };
  assert.equal(await verifyCaptchaAnswer({ baseUrl, id, answer: 'Ab12', fetchImpl: valid }), true);
  assert.equal(await verifyCaptchaAnswer({ baseUrl, id, answer: 'wrong', fetchImpl: async () => ({ status: 400 }) }), false);
  assert.equal(await verifyCaptchaAnswer({ baseUrl, id, answer: 'expired', fetchImpl: async () => ({ status: 404 }) }), false);
  assert.equal(await verifyCaptchaAnswer({ baseUrl, id: 'bad-id', answer: 'Ab12', fetchImpl: valid }), false);
  await assert.rejects(verifyCaptchaAnswer({ baseUrl, id, answer: 'Ab12', fetchImpl: async () => ({ status: 503, ok: false }) }));
});
