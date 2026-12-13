const { Buffer } = require('node:buffer');
const crypto = require('crypto');
const express = require('express');
const request = require('supertest');
let initializeApp;
let cert;
let deleteApp;
let getAuth;
let verifyToken;

const projectId = 'paysplit-auth-fixture';
const keys = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const otherKey = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey;
const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
let firebaseApp;
let verifySpy;
let server;

function token(changes = {}, key = keys.privateKey) {
  const now = Math.floor(Date.now() / 1000);
  const header = encode({ alg: 'RS256', typ: 'JWT', kid: 'fixture-key' });
  const payload = encode({
    iss: `https://securetoken.google.com/${projectId}`,
    aud: projectId,
    sub: 'verified-user',
    email: 'fixture@example.invalid',
    iat: now,
    exp: now + 3600,
    auth_time: now,
    firebase: { sign_in_provider: 'custom', identities: {} },
    ...changes,
  });
  const input = `${header}.${payload}`;
  return `${input}.${crypto.sign('RSA-SHA256', Buffer.from(input), key).toString('base64url')}`;
}

beforeAll(async () => {
  // Bridge ESM into the SDK's CJS import for Node 22/Jest; use the real jose exports.
  const jose = await import('jose');
  jest.doMock('jose', () => jose);
  ({ initializeApp, cert, deleteApp } = require('firebase-admin/app'));
  ({ getAuth } = require('firebase-admin/auth'));
  ({ verifyToken } = require('../src/config/firebase'));

  firebaseApp = initializeApp({
    projectId,
    credential: cert({
      projectId,
      clientEmail: 'fixture@example.invalid',
      privateKey: keys.privateKey.export({ type: 'pkcs8', format: 'pem' }),
    }),
  });
  const auth = getAuth(firebaseApp);
  // Replace certificate retrieval only: retain the SDK's real signature and claim checks.
  auth.idTokenVerifier.signatureVerifier.keyFetcher = {
    fetchPublicKeys: async () => ({
      'fixture-key': keys.publicKey.export({ type: 'spki', format: 'pem' }),
    }),
  };
  verifySpy = jest.spyOn(auth, 'verifyIdToken');
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  jest.spyOn(console, 'error').mockImplementation(() => {});
  server = express();
  server.get('/protected', verifyToken, (req, res) => {
    res.json({ uid: req.user.uid, email: req.user.email });
  });
});

beforeEach(() => verifySpy.mockClear());

afterAll(async () => {
  jest.restoreAllMocks();
  await deleteApp(firebaseApp);
});

test('configured Firebase ID token reaches the protected handler with verified claims', async () => {
  const jwt = token();
  const response = await request(server).get('/protected').set('Authorization', `Bearer ${jwt}`);
  expect(response.status).toBe(200);
  expect(response.body).toEqual({ uid: 'verified-user', email: 'fixture@example.invalid' });
  expect(verifySpy).toHaveBeenCalledWith(jwt);
});

test.each(['expired', 'wrong-audience', 'wrong-signature'])(
  '%s ID token is rejected by the SDK before the protected handler',
  async (scenario) => {
    const jwt =
      scenario === 'expired'
        ? token({ exp: 1 })
        : scenario === 'wrong-audience'
          ? token({ aud: 'another-project' })
          : token({}, otherKey);
    const response = await request(server).get('/protected').set('Authorization', `Bearer ${jwt}`);
    expect(response.status).toBe(403);
    expect(response.text).toBe('Unauthorized');
    expect(verifySpy).toHaveBeenCalledWith(jwt);
  }
);

test('the existing no-token demo fallback remains unchanged', async () => {
  const response = await request(server).get('/protected');
  expect(response.status).toBe(200);
  expect(response.body.uid).toBe('demo-user-123');
  expect(verifySpy).not.toHaveBeenCalled();
});
