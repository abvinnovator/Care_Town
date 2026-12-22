// Shared helpers for the town's build tools.
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
// The agentify-website skill from the challenge repository, kept in vendor/ (Apache 2.0) at
// the version the conformance check was written for. Its runtime is copied into every site
// unchanged, and its build script writes each network file.
export const SKILL_DIR = resolve(process.env.AGENTIFY_SKILL_DIR || join(ROOT, "vendor", "skills", "agentify-website"));
const TEXT = /\.(html|css|js|mjs|json|hocon|md|txt|svg|toml)$|^_headers$/;

export function readJson(path) {
  return JSON.parse(readFileSync(path, "utf8"));
}

export function townConfig(target) {
  const config = readJson(join(ROOT, "town", "town.config.json"));
  const t = config.targets[target];
  if (!t) {
    throw new Error(`Unknown target "${target}". Use one of: ${Object.keys(config.targets).join(", ")}.`);
  }
  return { ...config, target, ...t };
}

export function parseArgs(argv) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i].startsWith("--")) {
      args[argv[i].slice(2)] = argv[i + 1] && !argv[i + 1].startsWith("--") ? argv[++i] : true;
    } else {
      args._.push(argv[i]);
    }
  }
  return args;
}

/**
 * Copy a folder fresh: the old copy is removed first, so no stale file survives.
 */
export function freshCopy(from, to) {
  if (existsSync(to)) {
    rmSync(to, { recursive: true, force: true });
  }
  mkdirSync(dirname(to), { recursive: true });
  cpSync(from, to, { recursive: true });
}

export function copyRuntime(site) {
  if (!existsSync(join(SKILL_DIR, "runtime", "index.js"))) {
    throw new Error(`The agentify-website runtime was not found in ${SKILL_DIR}. Set AGENTIFY_SKILL_DIR.`);
  }
  freshCopy(join(SKILL_DIR, "runtime"), join(site, "runtime"));
}

export function copyLib(site, names) {
  const dir = join(site, "js", "lib");
  mkdirSync(dir, { recursive: true });
  for (const name of names) {
    cpSync(join(ROOT, "lib", name), join(dir, name));
  }
}

/**
 * Replace every {{KEY}} in the site's text files, and fail on any left over.
 */
export function fillPlaceholders(site, values) {
  for (const file of walk(site)) {
    if (file.includes(`${join("", "runtime")}`) && file.startsWith(join(site, "runtime"))) {
      continue;
    }
    const name = file.split(/[\\/]/).pop();
    if (!TEXT.test(name)) {
      continue;
    }
    let text = readFileSync(file, "utf8");
    if (!text.includes("{{")) {
      continue;
    }
    text = text.replace(/\{\{([A-Z_]+)\}\}/g, (match, key) => {
      if (!(key in values)) {
        throw new Error(`${file}: no value for ${match}`);
      }
      return values[key];
    });
    writeFileSync(file, text);
  }
}

export function walk(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      out.push(...walk(path));
    } else {
      out.push(path);
    }
  }
  return out;
}

export function appendAssistantCss(site, marker) {
  const path = join(site, "styles.css");
  const skillCss = readFileSync(join(SKILL_DIR, "templates", "assistant.css"), "utf8")
    // The site sets its own --ns-* colours after these rules.
    .replace(/#agent-app \{[^}]*--ns-font[^}]*\}/, "");
  const text = readFileSync(path, "utf8");
  const at = text.indexOf(marker);
  writeFileSync(path, at >= 0 ? `${text.slice(0, at)}${skillCss}\n${text.slice(at)}` : `${text}\n${skillCss}`);
}

export function buildNetwork(site, network) {
  const out = execFileSync(process.execPath, [
    join(SKILL_DIR, "scripts", "build_network.mjs"),
    join(site, `${network}.hocon`),
    "--manifest",
    join(site, "agent-manifest.json"),
  ], { encoding: "utf8" });
  return out;
}
