import assert from 'node:assert/strict';
import test from 'node:test';
import { assertHttpsOrLoopbackUrl, assertHttpsUrl } from '../src/safeUrl.js';

test('requires HTTPS for validation base URL', () => {
  assert.equal(assertHttpsUrl('https://api.example.test', 'validation.baseUrl').protocol, 'https:');
  assert.throws(() => assertHttpsUrl('http://api.example.test', 'validation.baseUrl'), /must use HTTPS/);
});

test('allows loopback HTTP only for Meta API base URL', () => {
  assert.equal(assertHttpsOrLoopbackUrl('http://127.0.0.1:4000', 'metapi.baseUrl').protocol, 'http:');
  assert.equal(assertHttpsOrLoopbackUrl('https://metapi.example.test', 'metapi.baseUrl').protocol, 'https:');
  assert.throws(() => assertHttpsOrLoopbackUrl('http://metapi.example.test', 'metapi.baseUrl'), /must use HTTPS/);
});
