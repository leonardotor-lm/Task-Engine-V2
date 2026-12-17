import { createRemoteJWKSet, jwtVerify } from 'jose';

export function oauthMetadata(request, env) {
    if (!env.MCP_OAUTH_ISSUER || !env.MCP_RESOURCE_URL) return null;
    return {
        resource: env.MCP_RESOURCE_URL,
        authorization_servers: [env.MCP_OAUTH_ISSUER],
        scopes_supported: ['tasks:read', 'tasks:write'],
        bearer_methods_supported: ['header']
    };
}

// Opt-in diagnostics are internal only. Never log tokens, claims, account IDs,
// URLs, raw errors, or secrets; the client still receives the same generic 401.
function rejection(env, reason) {
    if (env.MCP_AUTH_DIAGNOSTICS === 'true') {
        console.warn('Task Engine MCP OAuth rejected', reason);
    }
    return null;
}

function verificationFailure(error) {
    switch (error?.code) {
        case 'ERR_JWT_EXPIRED': return 'token_expired';
        case 'ERR_JWT_CLAIM_VALIDATION_FAILED':
            switch (error.claim) {
                case 'aud': return 'token_audience_invalid';
                case 'iss': return 'token_issuer_invalid';
                case 'sub': return 'token_subject_invalid';
                case 'exp': return 'token_expiry_invalid';
                case 'nbf': return 'token_not_yet_valid';
                default: return 'token_claim_invalid';
            }
        case 'ERR_JWS_SIGNATURE_VERIFICATION_FAILED': return 'token_signature_invalid';
        case 'ERR_JOSE_ALG_NOT_ALLOWED': return 'token_algorithm_disallowed';
        case 'ERR_JWKS_NO_MATCHING_KEY': return 'jwks_key_not_found';
        case 'ERR_JWKS_TIMEOUT': return 'jwks_timeout';
        case 'ERR_JWKS_INVALID': return 'jwks_invalid';
        case 'ERR_JWS_INVALID':
        case 'ERR_JWT_INVALID': return 'token_format_invalid';
        default: return 'token_verification_failed';
    }
}

export async function oauthAccount(token, env, accounts, keySet) {
    if (!token) return null;
    if (!env.MCP_OAUTH_ISSUER || !env.MCP_OAUTH_JWKS_URL || !env.MCP_RESOURCE_URL) return rejection(env, 'oauth_config_incomplete');
    try {
        const {payload} = await jwtVerify(token, keySet || createRemoteJWKSet(new URL(env.MCP_OAUTH_JWKS_URL)), {
            issuer: env.MCP_OAUTH_ISSUER, audience: env.MCP_RESOURCE_URL,
            algorithms: ['RS256', 'ES256'], requiredClaims: ['exp', 'sub']
        });
        const scopes = new Set(String(payload.scope || '').split(' '));
        if (!scopes.has('tasks:read')) return rejection(env, 'missing_tasks_read_scope');
        // An explicit personal binding avoids replacing an existing encrypted secret.
        // It cannot select from multiple accounts or override an existing subject.
        const singleSubject = env.MCP_SINGLE_ACCOUNT_SUBJECT;
        if (singleSubject !== undefined && (
            typeof singleSubject !== 'string' || !singleSubject || accounts.length !== 1 ||
            (accounts[0].oauthSubject !== undefined && accounts[0].oauthSubject !== singleSubject)
        )) return rejection(env, 'single_account_binding_invalid');
        const matches = accounts.filter(account => (account.oauthSubject ?? singleSubject) === payload.sub);
        if (matches.length !== 1) return rejection(env, 'account_subject_binding_mismatch');
        return {account: matches[0], canWrite: scopes.has('tasks:write')};
    } catch (error) { return rejection(env, verificationFailure(error)); }
}
