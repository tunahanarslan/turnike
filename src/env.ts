import type { AuthConfig } from "./auth.ts";

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`the environment variable ${name} is not set`);
  return value;
}

export function logKeyFromEnv(): string {
  const key = required("TURNIKE_LOG_KEY");
  if (key.length < 32) throw new Error("TURNIKE_LOG_KEY needs at least 32 characters");
  return key;
}

export const databaseUrl = () => required("DATABASE_URL");
export const configPath = () => process.env.TURNIKE_CONFIG ?? "config/turnike.yaml";
export const publicUrl = () => required("PUBLIC_URL").replace(/\/$/, "");

export const authFromEnv = (): AuthConfig => ({
  issuer: required("OIDC_ISSUER"),
  ...(process.env.OIDC_INTERNAL_URL && { internalUrl: process.env.OIDC_INTERNAL_URL }),
  clientId: required("OIDC_CLIENT_ID"),
  clientSecret: required("OIDC_CLIENT_SECRET"),
  publicUrl: publicUrl(),
  role: process.env.OIDC_ROLE ?? "turnike-approver",
});
