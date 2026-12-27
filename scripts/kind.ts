import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Installs the Helm chart on a new kind cluster, runs the end to end check against it, kills a pod while a call waits
// for approval, and removes the cluster again. With --keep the cluster stays.
//   node scripts/kind.ts [--keep]

const IMAGE = "turnike:0.1.0";
const folder = mkdtempSync(join(tmpdir(), "turnike-"));
// A file of its own, so that the clusters and the current context of this computer stay as they are.
const env: NodeJS.ProcessEnv = { ...process.env, KUBECONFIG: join(folder, "kubeconfig") };
const started = Date.now();

function run(command: string, ...args: string[]): void {
  console.log(`\n[${Math.round((Date.now() - started) / 1000)} s] ${command} ${args.join(" ")}`);
  execFileSync(command, args, { stdio: "inherit", env });
}
const has = (command: string) => spawnSync(command, ["version"], { stdio: "ignore" }).status === 0;

/** Helm from this computer, or from a container next to the cluster if it is not installed. */
function helm(...args: string[]): void {
  if (has("helm")) {
    run("helm", ...args);
    return;
  }
  const inside = execFileSync("kind", ["get", "kubeconfig", "--name", "turnike", "--internal"]);
  writeFileSync(join(folder, "internal"), inside);
  const mounts = ["-v", `${process.cwd()}:/work:ro`, "-v", `${join(folder, "internal")}:/root/.kube/config:ro`];
  run("docker", "run", "--rm", "--network", "kind", ...mounts, "-w", "/work", "alpine/helm:4.3.3", ...args);
}

try {
  run("docker", "build", "-q", "-t", IMAGE, ".");
  run("kind", "create", "cluster", "--config", "deploy/kind/cluster.yaml", "--wait", "120s");
  run("docker", "save", "-o", join(folder, "image.tar"), IMAGE);
  run("kind", "load", "image-archive", join(folder, "image.tar"), "--name", "turnike");

  run("kubectl", "create", "configmap", "realm", "--from-file=deploy/keycloak/turnike-realm.json");
  run("kubectl", "apply", "-f", "deploy/kind/around.yaml");
  run("kubectl", "wait", "--for=condition=available", "deployment/db", "deployment/shop", "--timeout=180s");

  const config = ["--values", "deploy/kind/values.yaml", "--set-file", "config=config/turnike.yaml"];
  helm("upgrade", "--install", "turnike", "deploy/helm/turnike", ...config, "--wait", "--timeout", "3m");
  run("kubectl", "wait", "--for=condition=available", "deployment/keycloak", "--timeout=240s");

  env.TURNIKE_URL = "http://localhost:4205";
  run("node", "scripts/smoke.ts");
  run("node", "scripts/kill-pod.ts");
} catch (error) {
  console.error(`\nfailed: ${(error as Error).message}`);
  spawnSync("kubectl", ["get", "pods,events", "-o", "wide"], { stdio: "inherit", env });
  spawnSync("kubectl", ["logs", "-l", "app.kubernetes.io/name=turnike", "--tail=30"], { stdio: "inherit", env });
  process.exitCode = 1;
} finally {
  if (process.argv.includes("--keep")) {
    console.log(
      `\nThe cluster stays. export KUBECONFIG="${env.KUBECONFIG}"  Remove it: kind delete cluster --name turnike`,
    );
  } else {
    spawnSync("kind", ["delete", "cluster", "--name", "turnike"], { stdio: "inherit", env });
    rmSync(folder, { recursive: true });
  }
  console.log(`\n${Math.round((Date.now() - started) / 1000)} seconds`);
}
