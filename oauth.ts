import { randomBytes } from 'node:crypto';
import type { OAuthClientProvider } from '@modelcontextprotocol/sdk/client/auth.js';
import type { OAuthClientInformationMixed, OAuthClientMetadata, OAuthTokens } from '@modelcontextprotocol/sdk/shared/auth.js';

export class InMemoryOAuthProvider implements OAuthClientProvider {
  private readonly redirect: string;
  private registered?: OAuthClientInformationMixed;
  private currentTokens?: OAuthTokens;
  private verifier?: string;
  private stateValue?: string;
  authorizationUrl?: string;

  constructor(redirectUrl: string) {
    this.redirect = redirectUrl;
  }

  get redirectUrl(): string {
    return this.redirect;
  }

  get clientMetadata(): OAuthClientMetadata {
    return {
      client_name: 'Spoke Direct Delivery',
      redirect_uris: [this.redirect],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
    };
  }

  state(): string {
    this.stateValue = randomBytes(16).toString('hex');
    return this.stateValue;
  }

  currentState(): string | undefined {
    return this.stateValue;
  }

  clientInformation(): OAuthClientInformationMixed | undefined {
    return this.registered;
  }

  saveClientInformation(clientInformation: OAuthClientInformationMixed): void {
    this.registered = clientInformation;
  }

  tokens(): OAuthTokens | undefined {
    return this.currentTokens;
  }

  saveTokens(tokens: OAuthTokens): void {
    this.currentTokens = tokens;
    if (this.verifier !== undefined) {
      // Tokens saved while a PKCE verifier is pending come from an authorization-code exchange.
      // State, verifier and authorization URL are single-use, so clear them to stop a refreshed
      // callback tab from replaying a spent code.
      this.stateValue = undefined;
      this.verifier = undefined;
      this.authorizationUrl = undefined;
    }
  }

  accessToken(): string | undefined {
    return this.currentTokens?.access_token;
  }

  redirectToAuthorization(authorizationUrl: URL): void {
    this.authorizationUrl = authorizationUrl.toString();
  }

  saveCodeVerifier(codeVerifier: string): void {
    this.verifier = codeVerifier;
  }

  codeVerifier(): string {
    if (!this.verifier) throw new Error('No PKCE code verifier is stored for this authorization.');
    return this.verifier;
  }

  invalidateCredentials(scope: 'all' | 'client' | 'tokens' | 'verifier' | 'discovery' = 'all'): void {
    if (scope === 'all') {
      this.registered = undefined;
      this.currentTokens = undefined;
      this.verifier = undefined;
      this.stateValue = undefined;
      this.authorizationUrl = undefined;
    } else if (scope === 'client') {
      this.registered = undefined;
    } else if (scope === 'tokens') {
      this.currentTokens = undefined;
    } else if (scope === 'verifier') {
      this.verifier = undefined;
    }
  }
}
