import { randomBytes } from "node:crypto";
import type { Context, MiddlewareHandler } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import * as oidc from "openid-client";
import type { Db } from "./db.ts";
import { sha256 } from "./gateway.ts";

export type AuthConfig = {
  /** The address of the sign in service as the browser sees it. Tokens must carry exactly this issuer. */
  issuer: string;
  /** Where this process reaches the same service, if that is another address (inside Docker or Kubernetes). */
  internalUrl?: string;
  clientId: string;
  clientSecret: string;
  /** The address of this page, for the way back from the sign in. */
  publicUrl: string;
  /** Only people with this role may see and answer held calls. */
  role: string;
};

export type Person = { subject: string; name: string };
type SignIn = { state: string; nonce: string; verifier: string };
type SessionData = { person: Person } | { signIn: SignIn };

const COOKIE = "turnike_session";
const SIGN_IN_SECONDS = 10 * 60;
const SESSION_SECONDS = 8 * 60 * 60;

/** Sign in with OpenID Connect: authorization code with PKCE. Sessions are rows, so sign out really ends them. */
export class Auth {
  readonly #config: AuthConfig;
  readonly #db: Db;
  #provider: Promise<oidc.Configuration> | null = null;

  constructor(config: AuthConfig, db: Db) {
    this.#config = config;
    this.#db = db;
  }

  /** Read on the first sign in, so that agents keep working when the sign in service is down. */
  #discover(): Promise<oidc.Configuration> {
    this.#provider ??= this.#load().catch((error) => {
      this.#provider = null;
      throw error;
    });
    return this.#provider;
  }

  async #load(): Promise<oidc.Configuration> {
    const { issuer, internalUrl, clientId, clientSecret } = this.#config;
    const response = await fetch(`${internalUrl ?? issuer}/.well-known/openid-configuration`, {
      signal: AbortSignal.timeout(5_000),
    });
    if (!response.ok) throw new Error(`the sign in service answered ${response.status}`);
    const metadata = (await response.json()) as oidc.ServerMetadata;
    if (metadata.issuer !== issuer) {
      throw new Error(`the sign in service calls itself ${metadata.issuer}, expected ${issuer}`);
    }
    const provider = new oidc.Configuration(metadata, clientId, clientSecret);
    if (new URL(internalUrl ?? issuer).protocol === "http:") oidc.allowInsecureRequests(provider);
    return provider;
  }

  get #redirectUri() {
    return `${this.#config.publicUrl}/auth/callback`;
  }

  async #save(c: Context, data: SessionData, seconds: number): Promise<void> {
    const id = randomBytes(32).toString("base64url");
    await this.#db.query("DELETE FROM sessions WHERE expires_at < now()");
    await this.#db.query("INSERT INTO sessions VALUES ($1, $2, now() + make_interval(secs => $3))", [
      sha256(id),
      JSON.stringify(data),
      seconds,
    ]);
    setCookie(c, COOKIE, id, {
      httpOnly: true,
      secure: this.#config.publicUrl.startsWith("https:"),
      // Lax: the way back from the sign in service is a normal link and must carry the cookie.
      sameSite: "Lax",
      path: "/",
      maxAge: seconds,
    });
  }

  /** `end` removes the session, so that a started sign in can be finished only once. */
  async #session(c: Context, end = false): Promise<SessionData | null> {
    const id = getCookie(c, COOKIE);
    if (!id) return null;
    const { rows } = await this.#db.query<{ data: string }>(
      end
        ? "DELETE FROM sessions WHERE id_hash = $1 AND expires_at > now() RETURNING data"
        : "SELECT data FROM sessions WHERE id_hash = $1 AND expires_at > now()",
      [sha256(id)],
    );
    return rows[0] ? (JSON.parse(rows[0].data) as SessionData) : null;
  }

  signIn = async (c: Context): Promise<Response> => {
    const provider = await this.#discover();
    const signIn = { state: oidc.randomState(), nonce: oidc.randomNonce(), verifier: oidc.randomPKCECodeVerifier() };
    await this.#save(c, { signIn }, SIGN_IN_SECONDS);
    const url = oidc.buildAuthorizationUrl(provider, {
      redirect_uri: this.#redirectUri,
      scope: "openid profile",
      state: signIn.state,
      nonce: signIn.nonce,
      code_challenge: await oidc.calculatePKCECodeChallenge(signIn.verifier),
      code_challenge_method: "S256",
    });
    return c.redirect(url.href);
  };

  callback = async (c: Context): Promise<Response> => {
    const started = await this.#session(c, true);
    if (!started || !("signIn" in started)) return c.redirect("/?error=sign-in");
    let claims: oidc.IDToken | undefined;
    try {
      const url = new URL(this.#redirectUri);
      url.search = new URL(c.req.url).search;
      const tokens = await oidc.authorizationCodeGrant(await this.#discover(), url, {
        expectedState: started.signIn.state,
        expectedNonce: started.signIn.nonce,
        pkceCodeVerifier: started.signIn.verifier,
        idTokenExpected: true,
      });
      claims = tokens.claims();
    } catch (error) {
      console.error(JSON.stringify({ level: "warn", message: `sign in failed: ${(error as Error).message}` }));
      return c.redirect("/?error=sign-in");
    }
    const roles = Array.isArray(claims?.roles) ? claims.roles : [];
    if (!claims || !roles.includes(this.#config.role)) {
      deleteCookie(c, COOKIE);
      return c.redirect("/?error=role");
    }
    const name = String(claims.name ?? claims.preferred_username ?? claims.sub);
    // A new id after the sign in: a cookie that somebody planted before is worth nothing.
    await this.#save(c, { person: { subject: claims.sub, name } }, SESSION_SECONDS);
    return c.redirect("/");
  };

  signOut = async (c: Context): Promise<Response> => {
    await this.#session(c, true);
    deleteCookie(c, COOKIE);
    return c.body(null, 204);
  };

  /** Lets only signed in approvers through. */
  required: MiddlewareHandler<{ Variables: { person: Person } }> = async (c, next) => {
    const session = await this.#session(c);
    if (!session || !("person" in session)) return c.json({ error: "sign in first" }, 401);
    c.set("person", session.person);
    await next();
  };
}
