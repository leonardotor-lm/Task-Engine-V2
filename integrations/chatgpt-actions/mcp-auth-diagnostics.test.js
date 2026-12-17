import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPair, SignJWT } from 'jose';
import { oauthAccount } from './mcp-auth.js';

test('OAuth diagnostics are opt-in, fixed-category only, and do not change authorization', async (t) => {
    const { privateKey, publicKey } = await generateKeyPair('RS256');
    const env = {
        MCP_OAUTH_ISSUER: 'https://issuer.example/',
        MCP_OAUTH_JWKS_URL: 'https://issuer.example/jwks',
        MCP_RESOURCE_URL: 'https://mcp.example/mcp',
        MCP_SINGLE_ACCOUNT_SUBJECT: 'test-subject',
        MCP_AUTH_DIAGNOSTICS: 'true'
    };
    const account = { id: 'test-account', apiKey: 'fake-key', token: 'fake-token' };
    const makeToken = (overrides = {}) => new SignJWT({
        scope: 'tasks:read tasks:write',
        ...overrides
    }).setProtectedHeader({ alg: 'RS256' })
        .setIssuer(overrides.iss ?? env.MCP_OAUTH_ISSUER)
        .setAudience(overrides.aud ?? env.MCP_RESOURCE_URL)
        .setSubject(overrides.sub ?? env.MCP_SINGLE_ACCOUNT_SUBJECT)
        .setExpirationTime(overrides.exp ?? '5m')
        .sign(privateKey);
    const warning = t.mock.method(console, 'warn', () => {});
    const expectReason = async (token, expected, settings = env, accounts = [account]) => {
        const before = warning.mock.callCount();
        assert.equal(await oauthAccount(token, settings, accounts, publicKey), null);
        assert.equal(warning.mock.callCount(), before + 1);
        assert.deepEqual(warning.mock.calls.at(-1).arguments, ['Task Engine MCP OAuth rejected', expected]);
    };
    await expectReason(await makeToken({ aud: 'https://other.example/' }), 'token_audience_invalid');
    await expectReason(await makeToken({ iss: 'https://other-issuer.example/' }), 'token_issuer_invalid');
    await expectReason(await makeToken({ exp: 1 }), 'token_expired');
    await expectReason(await makeToken({ scope: 'openid email' }), 'missing_tasks_read_scope');
    await expectReason(await makeToken({ sub: 'other-subject' }), 'account_subject_binding_mismatch');
    await expectReason(await makeToken(), 'single_account_binding_invalid', env, [account, account]);

    const before = warning.mock.callCount();
    const validToken = await makeToken();
    assert.deepEqual(await oauthAccount(validToken, env, [account], publicKey), { account, canWrite: true });
    assert.deepEqual(await oauthAccount(await makeToken({ scope: 'tasks:read' }), env, [account], publicKey), { account, canWrite: false });
    assert.equal(await oauthAccount(await makeToken({ aud: 'wrong' }), { ...env, MCP_AUTH_DIAGNOSTICS: 'false' }, [account], publicKey), null);
    assert.equal(await oauthAccount('', env, [account], publicKey), null);
    assert.equal(warning.mock.callCount(), before);
});
