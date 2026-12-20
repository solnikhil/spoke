import { test } from 'node:test';
import assert from 'node:assert/strict';
import { InMemoryOAuthProvider } from './oauth.ts';

const tokens = (access: string) => ({ access_token: access, token_type: 'Bearer' });

function pendingAuthorization(provider: InMemoryOAuthProvider): string {
  const state = provider.state();
  provider.saveCodeVerifier('pkce-verifier');
  provider.redirectToAuthorization(new URL('https://auth.example/authorize?state=' + state));
  return state;
}

test('a completed code exchange clears the single-use state, verifier and authorization URL', () => {
  const provider = new InMemoryOAuthProvider('http://localhost/callback');
  provider.saveClientInformation({ client_id: 'spoke' });
  const state = pendingAuthorization(provider);
  assert.equal(provider.currentState(), state);
  assert.equal(provider.codeVerifier(), 'pkce-verifier');
  assert.match(provider.authorizationUrl ?? '', /^https:\/\/auth\.example\//);

  provider.saveTokens(tokens('first'));

  assert.equal(provider.currentState(), undefined);
  assert.throws(() => provider.codeVerifier(), /No PKCE code verifier/);
  assert.equal(provider.authorizationUrl, undefined);
  assert.equal(provider.accessToken(), 'first');
  assert.deepEqual(provider.clientInformation(), { client_id: 'spoke' });
});

test('a token refresh keeps the client registration and does not need a pending verifier', () => {
  const provider = new InMemoryOAuthProvider('http://localhost/callback');
  provider.saveClientInformation({ client_id: 'spoke' });
  pendingAuthorization(provider);
  provider.saveTokens({ ...tokens('first'), refresh_token: 'r1' });

  provider.saveTokens({ ...tokens('second'), refresh_token: 'r2' });

  assert.equal(provider.accessToken(), 'second');
  assert.equal(provider.tokens()?.refresh_token, 'r2');
  assert.deepEqual(provider.clientInformation(), { client_id: 'spoke' });
  assert.equal(provider.currentState(), undefined);
});

test('invalidateCredentials honours the requested scope', () => {
  const seeded = (): InMemoryOAuthProvider => {
    const provider = new InMemoryOAuthProvider('http://localhost/callback');
    provider.saveClientInformation({ client_id: 'spoke' });
    pendingAuthorization(provider);
    provider.saveTokens(tokens('access'));
    // Seed a pending authorization again so state/verifier are present alongside tokens.
    pendingAuthorization(provider);
    return provider;
  };

  const tokensOnly = seeded();
  tokensOnly.invalidateCredentials('tokens');
  assert.equal(tokensOnly.tokens(), undefined);
  assert.deepEqual(tokensOnly.clientInformation(), { client_id: 'spoke' });
  assert.equal(tokensOnly.codeVerifier(), 'pkce-verifier');

  const clientOnly = seeded();
  clientOnly.invalidateCredentials('client');
  assert.equal(clientOnly.clientInformation(), undefined);
  assert.equal(clientOnly.accessToken(), 'access');
  assert.equal(clientOnly.codeVerifier(), 'pkce-verifier');

  const verifierOnly = seeded();
  verifierOnly.invalidateCredentials('verifier');
  assert.throws(() => verifierOnly.codeVerifier(), /No PKCE code verifier/);
  assert.equal(verifierOnly.accessToken(), 'access');
  assert.deepEqual(verifierOnly.clientInformation(), { client_id: 'spoke' });

  for (const scope of ['all', undefined] as const) {
    const provider = seeded();
    provider.invalidateCredentials(scope);
    assert.equal(provider.tokens(), undefined);
    assert.equal(provider.clientInformation(), undefined);
    assert.equal(provider.currentState(), undefined);
    assert.equal(provider.authorizationUrl, undefined);
    assert.throws(() => provider.codeVerifier(), /No PKCE code verifier/);
  }
});
