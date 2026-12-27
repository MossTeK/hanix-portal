import * as oidc from "openid-client";

export interface OidcSettings {
  issuer: string;
  clientId: string;
  redirectUri: string;
  clientSecret: string;
}

export interface OidcTransaction {
  state: string;
  nonce: string;
  codeVerifier: string;
  authorizationUrl: string;
}

export interface VerifiedOidcIdentity {
  issuer: string;
  subject: string;
  claims: { preferred_username?: unknown; name?: unknown; groups?: unknown };
}

export interface PortalOidcFlow {
  readonly issuer: string;
  begin(): Promise<OidcTransaction>;
  finish(currentUrl: URL, transaction: Pick<OidcTransaction, "state" | "nonce" | "codeVerifier">): Promise<VerifiedOidcIdentity>;
  callbackUrl(request: Request): URL;
}

export class PortalOidcUnavailableError extends Error {
  constructor() {
    super("Authentik sign-in is temporarily unavailable. Try again shortly.");
    this.name = "PortalOidcUnavailableError";
  }
}

export class PortalOidcClient implements PortalOidcFlow {
  private constructor(
    private readonly settings: OidcSettings,
    private readonly configuration: oidc.Configuration,
  ) {}

  get issuer() { return this.settings.issuer; }

  static async discover(settings: OidcSettings) {
    const issuer = new URL(settings.issuer);
    const redirect = new URL(settings.redirectUri);
    if (issuer.protocol !== "https:" || issuer.username || issuer.password || issuer.search || issuer.hash) {
      throw new Error("Portal OIDC issuer must be a clean HTTPS issuer URL.");
    }
    if (redirect.protocol !== "https:" || redirect.username || redirect.password || redirect.search || redirect.hash) {
      throw new Error("Portal OIDC redirect must be a clean HTTPS callback URL.");
    }
    if (!settings.clientId || settings.clientId.length > 128 || !settings.clientSecret) {
      throw new Error("Portal OIDC client credentials are unavailable.");
    }

    const configuration = await oidc.discovery(
      issuer,
      settings.clientId,
      settings.clientSecret,
      oidc.ClientSecretPost(settings.clientSecret),
    );
    const metadata = configuration.serverMetadata();
    if (metadata.issuer !== issuer.href) throw new Error("Portal OIDC discovery issuer did not match the configured issuer.");
    if (!metadata.response_types_supported?.includes("code")) throw new Error("Portal OIDC provider does not support authorization code flow.");
    if (!metadata.code_challenge_methods_supported?.includes("S256")) throw new Error("Portal OIDC provider does not support PKCE S256.");
    return new PortalOidcClient(settings, configuration);
  }

  async begin(): Promise<OidcTransaction> {
    const state = oidc.randomState();
    const nonce = oidc.randomNonce();
    const codeVerifier = oidc.randomPKCECodeVerifier();
    const codeChallenge = await oidc.calculatePKCECodeChallenge(codeVerifier);
    const authorizationUrl = oidc.buildAuthorizationUrl(this.configuration, {
      redirect_uri: this.settings.redirectUri,
      response_type: "code",
      scope: "openid profile",
      state,
      nonce,
      code_challenge: codeChallenge,
      code_challenge_method: "S256",
    });
    return { state, nonce, codeVerifier, authorizationUrl: authorizationUrl.href };
  }

  async finish(currentUrl: URL, transaction: Pick<OidcTransaction, "state" | "nonce" | "codeVerifier">): Promise<VerifiedOidcIdentity> {
    const redirect = new URL(this.settings.redirectUri);
    if (currentUrl.origin !== redirect.origin || currentUrl.pathname !== redirect.pathname) {
      throw new Error("Portal OIDC callback did not match the registered redirect URI.");
    }
    const tokens = await oidc.authorizationCodeGrant(this.configuration, currentUrl, {
      expectedState: transaction.state,
      expectedNonce: transaction.nonce,
      pkceCodeVerifier: transaction.codeVerifier,
      idTokenExpected: true,
    });
    const claims = tokens.claims();
    if (!claims || claims.iss !== this.settings.issuer || typeof claims.sub !== "string" || !claims.sub) {
      throw new Error("Portal OIDC returned an invalid identity token.");
    }
    const audiences = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
    if (!audiences.includes(this.settings.clientId)) throw new Error("Portal OIDC token audience did not match this client.");
    return {
      issuer: claims.iss,
      subject: claims.sub,
      claims: { preferred_username: claims.preferred_username, name: claims.name, groups: claims.groups },
    };
  }

  callbackUrl(request: Request) {
    const current = new URL(request.url);
    const callback = new URL(this.settings.redirectUri);
    callback.search = current.search;
    return callback;
  }
}

export class RetryingPortalOidcProvider implements PortalOidcFlow {
  private client: PortalOidcFlow | undefined;
  private discovery: Promise<PortalOidcFlow> | undefined;
  private retryAfter = 0;

  constructor(
    readonly issuer: string,
    private readonly redirectUri: string,
    private readonly discover: () => Promise<PortalOidcFlow>,
    private readonly retryDelayMs = 5_000,
  ) {}

  async begin() {
    return (await this.current()).begin();
  }

  async finish(currentUrl: URL, transaction: Pick<OidcTransaction, "state" | "nonce" | "codeVerifier">) {
    return (await this.current()).finish(currentUrl, transaction);
  }

  callbackUrl(request: Request) {
    const callback = new URL(this.redirectUri);
    callback.search = new URL(request.url).search;
    return callback;
  }

  private async current(): Promise<PortalOidcFlow> {
    if (this.client) return this.client;
    if (this.discovery) return this.discovery;
    if (Date.now() < this.retryAfter) throw new PortalOidcUnavailableError();

    const discovery = Promise.resolve()
      .then(() => this.discover())
      .then((client) => {
        this.client = client;
        this.retryAfter = 0;
        return client;
      })
      .catch(() => {
        this.retryAfter = Date.now() + this.retryDelayMs;
        throw new PortalOidcUnavailableError();
      });
    this.discovery = discovery;
    try {
      return await discovery;
    } finally {
      if (this.discovery === discovery) this.discovery = undefined;
    }
  }
}
