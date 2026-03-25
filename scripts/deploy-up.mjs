import fs from "node:fs/promises";
import path from "node:path";
import { spawn } from "node:child_process";
import { gzipSync } from "node:zlib";
import Arweave from "arweave";
import mime from "mime-types";
import { createData, ArweaveSigner } from "arbundles";

const root = process.cwd();
const distDir = path.join(root, "dist");
const DEFAULT_GATEWAY = "https://arweave.net";
const DEFAULT_UPLOAD_SERVICE = "https://up.arweave.net";
const DEFAULT_FORKED_FROM = "bSpWJvwsHtzoFuJY8u8gCbTZVaLhhcq8lZnjwGwv0LQ";

function parseArg(name) {
  const raw = process.argv.find((arg) => arg.startsWith(`--${name}=`));
  if (!raw) return "";
  return raw.slice(name.length + 3).trim();
}

function buildGatewayConfig(gateway) {
  const parsed = new URL(gateway);
  return {
    host: parsed.hostname,
    port: parsed.port ? Number.parseInt(parsed.port, 10) : parsed.protocol === "https:" ? 443 : 80,
    protocol: parsed.protocol.replace(":", "")
  };
}

function toDefaultAppName(packageName) {
  if (!packageName) return "Arweave-Lite-App";
  return packageName
    .split("-")
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join("-");
}

async function readPackageMeta() {
  const packagePath = path.join(root, "package.json");
  try {
    const raw = await fs.readFile(packagePath, "utf8");
    const pkg = JSON.parse(raw);
    return {
      name: String(pkg?.name || "").trim(),
      version: String(pkg?.version || "").trim()
    };
  } catch {
    return { name: "", version: "" };
  }
}

async function readForkOrigin() {
  const originPath = path.join(root, "data", "fork-origin.json");
  try {
    const raw = await fs.readFile(originPath, "utf8");
    const parsed = JSON.parse(raw);
    const value = String(parsed?.forkedFrom || "").trim();
    if (value) return value;
  } catch {
    // Ignore missing or invalid file.
  }
  return "";
}

async function listFiles(dir) {
  const entries = await fs.readdir(dir, { withFileTypes: true });
  const nested = await Promise.all(
    entries.map(async (entry) => {
      const absolutePath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        return listFiles(absolutePath);
      }
      return [absolutePath];
    })
  );
  return nested.flat().sort();
}

async function pathExists(targetPath) {
  try {
    await fs.access(targetPath);
    return true;
  } catch {
    return false;
  }
}

function runBinary(command, args, cwd) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd,
      stdio: ["ignore", "pipe", "pipe"]
    });

    const stdoutChunks = [];
    let stderr = "";

    child.stdout.on("data", (chunk) => {
      stdoutChunks.push(chunk);
    });

    child.stderr.on("data", (chunk) => {
      stderr += chunk.toString();
    });

    child.on("error", (error) => {
      reject(error);
    });

    child.on("close", (code) => {
      if (code !== 0) {
        reject(new Error(`${command} exited with code ${code}${stderr ? `: ${stderr.trim()}` : ""}`));
        return;
      }

      resolve({
        stdout: Buffer.concat(stdoutChunks),
        stderr
      });
    });
  });
}

async function createCodeArchiveBuffer() {
  const { stdout } = await runBinary(
    "tar",
    ["--exclude=./node_modules", "--exclude=./wallet.json", "--exclude=./.git", "-cf", "-", "."],
    root
  );
  return gzipSync(stdout);
}

async function loadWallet(arweave, walletArg) {
  const envWallet = process.env.ARWEAVE_WALLET?.trim();

  if (walletArg) {
    const absoluteWalletPath = path.resolve(root, walletArg);
    if (!(await pathExists(absoluteWalletPath))) {
      throw new Error(`Wallet file not found: ${absoluteWalletPath}`);
    }
    const jwkRaw = await fs.readFile(absoluteWalletPath, "utf8");
    return {
      walletPath: absoluteWalletPath,
      generated: false,
      jwk: JSON.parse(jwkRaw)
    };
  }

  if (envWallet) {
    const absoluteWalletPath = path.resolve(root, envWallet);
    if (!(await pathExists(absoluteWalletPath))) {
      throw new Error(`ARWEAVE_WALLET points to a missing file: ${absoluteWalletPath}`);
    }
    const jwkRaw = await fs.readFile(absoluteWalletPath, "utf8");
    return {
      walletPath: absoluteWalletPath,
      generated: false,
      jwk: JSON.parse(jwkRaw)
    };
  }

  const defaultWalletPath = path.join(root, "wallet.json");
  if (!(await pathExists(defaultWalletPath))) {
    const jwk = await arweave.wallets.generate();
    await fs.writeFile(defaultWalletPath, `${JSON.stringify(jwk, null, 2)}\n`, "utf8");
    return {
      walletPath: defaultWalletPath,
      generated: true,
      jwk
    };
  }

  const jwkRaw = await fs.readFile(defaultWalletPath, "utf8");
  return {
    walletPath: defaultWalletPath,
    generated: false,
    jwk: JSON.parse(jwkRaw)
  };
}

function toTagObjects(tags) {
  return tags.map(([name, value]) => ({ name: String(name), value: String(value) }));
}

async function postDataItem(uploadService, dataItem) {
  const url = `${uploadService.replace(/\/+$/, "")}/tx`;
  const response = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/octet-stream"
    },
    body: dataItem.getRaw()
  });

  if (!response.ok) {
    const body = await response.text();
    throw new Error(`Upload failed (${response.status} ${response.statusText}) at ${url}: ${body.slice(0, 500)}`);
  }
}

async function uploadDataItem(signer, uploadService, data, tags) {
  const dataItem = createData(data, signer, {
    tags: toTagObjects(tags)
  });
  await dataItem.sign(signer);
  await postDataItem(uploadService, dataItem);
  return dataItem.id;
}

async function resolveForkedFrom({ arweave, gateway, jwk, explicitForkedFrom, appName }) {
  if (explicitForkedFrom) return explicitForkedFrom;
  if (process.env.FORKED_FROM?.trim()) return process.env.FORKED_FROM.trim();
  if (process.env.ARWEAVE_FORKED_FROM?.trim()) return process.env.ARWEAVE_FORKED_FROM.trim();

  const ownerAddress = await arweave.wallets.jwkToAddress(jwk);

  try {
    const response = await fetch(`${gateway.replace(/\/+$/, "")}/graphql`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        query: `
          query LatestManifest($owners: [String!], $appName: String!) {
            transactions(
              first: 1
              owners: $owners
              tags: [
                { name: "App-Name", values: [$appName] }
                { name: "Type", values: ["manifest"] }
              ]
              sort: HEIGHT_DESC
            ) {
              edges {
                node {
                  id
                }
              }
            }
          }
        `,
        variables: {
          owners: [ownerAddress],
          appName
        }
      })
    });

    if (!response.ok) {
      throw new Error(`GraphQL query failed (${response.status})`);
    }

    const payload = await response.json();
    const manifestId = payload?.data?.transactions?.edges?.[0]?.node?.id;
    if (manifestId) {
      console.log(`Resolved forked-from from latest manifest: ${manifestId}`);
      return manifestId;
    }
  } catch (error) {
    const message = error?.message || String(error);
    console.warn(`Could not resolve latest manifest dynamically: ${message}`);
  }

  const origin = await readForkOrigin();
  if (origin) return origin;
  return DEFAULT_FORKED_FROM;
}

async function main() {
  const walletArg = parseArg("wallet");
  const gatewayArg = parseArg("gateway");
  const uploadServiceArg = parseArg("upload-service");
  const forkedFromArg = parseArg("forked-from");
  const appNameArg = parseArg("app-name");
  const appVersionArg = parseArg("app-version");

  const gateway = gatewayArg || process.env.ARWEAVE_GATEWAY || DEFAULT_GATEWAY;
  const uploadService = uploadServiceArg || process.env.UP_UPLOAD_SERVICE || DEFAULT_UPLOAD_SERVICE;

  const packageMeta = await readPackageMeta();
  const appName = (
    appNameArg ||
    process.env.APP_NAME ||
    toDefaultAppName(packageMeta.name)
  ).trim();
  const appVersion = (
    appVersionArg ||
    process.env.APP_VERSION ||
    packageMeta.version ||
    "1.0.0"
  ).trim();

  await fs.access(distDir);

  const arweave = Arweave.init({
    ...buildGatewayConfig(gateway),
    timeout: 30_000,
    logging: false
  });

  const { walletPath, generated, jwk } = await loadWallet(arweave, walletArg);
  const signer = new ArweaveSigner(jwk);

  const forkedFrom = await resolveForkedFrom({
    arweave,
    gateway,
    jwk,
    explicitForkedFrom: forkedFromArg,
    appName
  });

  if (generated) {
    console.log(`Generated wallet: ${walletPath}`);
  } else {
    console.log(`Using wallet: ${walletPath}`);
  }
  console.log(`Gateway: ${gateway}`);
  console.log(`Upload service: ${uploadService}`);
  console.log(`App-Name: ${appName}`);
  console.log(`App-Version: ${appVersion}`);
  console.log(`Forked from: ${forkedFrom}`);

  const filePaths = await listFiles(distDir);
  if (!filePaths.length) {
    throw new Error("dist/ is empty. Run npm run build first.");
  }

  const codeArchiveData = await createCodeArchiveBuffer();
  const codeArchiveId = await uploadDataItem(signer, uploadService, codeArchiveData, [
    ["Content-Type", "application/gzip"],
    ["Content-Encoding", "gzip"],
    ["App-Name", appName],
    ["App-Version", appVersion],
    ["Type", "code-archive"],
    ["Archive-Root", "."],
    ["forked-from", forkedFrom]
  ]);
  console.log(`Uploaded code archive: ${codeArchiveId}`);

  const pathMap = {};

  for (const absolutePath of filePaths) {
    const relativePath = path.relative(distDir, absolutePath).replace(/\\/g, "/");
    const contentType = mime.lookup(relativePath) || "application/octet-stream";
    const data = await fs.readFile(absolutePath);

    const txId = await uploadDataItem(signer, uploadService, data, [
      ["Content-Type", String(contentType)],
      ["App-Name", appName],
      ["App-Version", appVersion],
      ["Type", "app-asset"],
      ["File-Path", relativePath],
      ["code", codeArchiveId],
      ["Code-Archive", codeArchiveId],
      ["forked-from", forkedFrom]
    ]);

    pathMap[relativePath] = { id: txId };
    console.log(`Uploaded ${relativePath}: ${txId}`);
  }

  const manifest = {
    manifest: "arweave/paths",
    version: "0.2.0",
    index: { path: "index.html" },
    paths: pathMap
  };

  const manifestId = await uploadDataItem(
    signer,
    uploadService,
    Buffer.from(JSON.stringify(manifest)),
    [
      ["Content-Type", "application/x.arweave-manifest+json"],
      ["App-Name", appName],
      ["App-Version", appVersion],
      ["Type", "manifest"],
      ["code", codeArchiveId],
      ["Code-Archive", codeArchiveId],
      ["forked-from", forkedFrom]
    ]
  );

  const appUrl = `${gateway.replace(/\/+$/, "")}/${manifestId}/`;
  const codeArchiveUrl = `${gateway.replace(/\/+$/, "")}/${codeArchiveId}`;

  console.log("");
  console.log(`Code Archive ID: ${codeArchiveId}`);
  console.log(`Code Archive URL: ${codeArchiveUrl}`);
  console.log(`Manifest ID (AppArweaveID): ${manifestId}`);
  console.log(`App URL: ${appUrl}`);
}

main().catch((error) => {
  console.error(error.message || error);
  process.exitCode = 1;
});
