import { execFileSync } from "node:child_process";
import pg from "pg";
import type { TestProject } from "vitest/node";

// One throwaway PostgreSQL for all integration tests. Every test file makes its own database in it.

const NAME = "turnike-test-db";
const PORT = Number(process.env.TEST_DB_PORT ?? 4208);

declare module "vitest" {
  export interface ProvidedContext {
    postgres: string;
  }
}

export default async function setup(project: TestProject) {
  const remove = () => execFileSync("docker", ["rm", "-f", NAME], { stdio: "ignore" });
  remove();
  execFileSync("docker", [
    "run",
    "--rm",
    "-d",
    "--name",
    NAME,
    "-p",
    `127.0.0.1:${PORT}:5432`,
    "-e",
    "POSTGRES_PASSWORD=test",
    "--tmpfs",
    "/var/lib/postgresql",
    "postgres:18-alpine",
    "-c",
    "fsync=off",
    "-c",
    "max_connections=300",
  ]);
  const url = `postgres://postgres:test@127.0.0.1:${PORT}`;
  for (let attempt = 0; ; attempt++) {
    const client = new pg.Client(`${url}/postgres`);
    try {
      await client.connect();
      await client.end();
      break;
    } catch (error) {
      if (attempt > 100) throw error;
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
  }
  project.provide("postgres", url);
  return remove;
}
