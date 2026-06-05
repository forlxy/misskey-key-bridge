import { access, readFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';

function runGit(args) {
  return new Promise((resolve, reject) => {
    const child = spawn('git', args, {
      cwd: process.cwd(),
      shell: false,
      windowsHide: true,
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    child.once('exit', (code, signal) => {
      resolve({ code, signal, stdout: stdout.trim(), stderr: stderr.trim() });
    });
    child.once('error', reject);
  });
}

function printHelp() {
  console.log(`Usage:
  npm run verify:publish
  node scripts/publish-check.mjs

Checks:
  current Node version satisfies package engines
  clean git worktree
  package-lock root version matches package version
  release notes exist and name the package version
  HEAD tag matches package version
  at least one git push remote is configured`);
}

function parseVersion(version) {
  const match = /^v?(\d+)\.(\d+)\.(\d+)/.exec(version);
  if (!match) return null;
  return match.slice(1).map((part) => Number.parseInt(part, 10));
}

function compareVersions(left, right) {
  for (let index = 0; index < 3; index += 1) {
    if (left[index] > right[index]) return 1;
    if (left[index] < right[index]) return -1;
  }
  return 0;
}

function nodeSatisfiesEngine(currentVersion, requirement) {
  if (!requirement) return true;
  const match = /^>=\s*(\d+\.\d+\.\d+)$/.exec(requirement.trim());
  if (!match) {
    throw new Error(`unsupported package engines.node requirement: ${requirement}`);
  }

  const current = parseVersion(currentVersion);
  const minimum = parseVersion(match[1]);
  if (!current || !minimum) return false;
  return compareVersions(current, minimum) >= 0;
}

async function main() {
  if (process.argv.includes('--help') || process.argv.includes('-h')) {
    printHelp();
    return;
  }

  const pkg = JSON.parse(await readFile('package.json', 'utf8'));
  const lock = JSON.parse(await readFile('package-lock.json', 'utf8'));
  const expectedTag = `v${pkg.version}`;
  const releaseNotesPath = `docs/release-${pkg.version}.md`;
  const failures = [];

  if (!nodeSatisfiesEngine(process.versions.node, pkg.engines?.node)) {
    failures.push(`Node ${process.versions.node} does not satisfy engines.node ${pkg.engines.node}`);
  }

  const lockRoot = lock.packages?.[''];
  if (lock.version !== pkg.version || lockRoot?.version !== pkg.version) {
    failures.push('package-lock version does not match package version');
  }

  try {
    await access(releaseNotesPath);
    const releaseNotes = await readFile(releaseNotesPath, 'utf8');
    if (!releaseNotes.includes(`# Release ${pkg.version}`)) {
      failures.push(`${releaseNotesPath} does not mention Release ${pkg.version}`);
    }
  } catch {
    failures.push(`${releaseNotesPath} is missing`);
  }

  const status = await runGit(['status', '--short']);
  if (status.code !== 0) {
    failures.push(`git status failed${status.stderr ? `: ${status.stderr}` : ''}`);
  } else if (status.stdout) {
    failures.push('git worktree is not clean');
  }

  const matchingTag = await runGit(['tag', '--points-at', 'HEAD', '--list', expectedTag]);
  if (matchingTag.code !== 0) {
    failures.push(`git tag lookup failed${matchingTag.stderr ? `: ${matchingTag.stderr}` : ''}`);
  } else if (matchingTag.stdout.split(/\r?\n/g).filter(Boolean).includes(expectedTag) === false) {
    failures.push(`HEAD is not tagged as ${expectedTag}`);
  }

  const remotes = await runGit(['remote', '-v']);
  let pushRemotes = [];
  if (remotes.code !== 0) {
    failures.push(`git remote failed${remotes.stderr ? `: ${remotes.stderr}` : ''}`);
  } else {
    pushRemotes = remotes.stdout
      .split(/\r?\n/g)
      .filter((line) => /\(push\)$/.test(line));
    if (pushRemotes.length === 0) {
      failures.push('no git push remote is configured; add a private remote with `git remote add origin <url>`');
    }
  }

  if (failures.length > 0) {
    throw new Error(`Publish check failed: ${failures.join('; ')}`);
  }

  console.log(`publish-check: ${expectedTag} is ready to push`);
  console.log(pushRemotes.join('\n'));
}

main().catch((error) => {
  console.error(`fatal: ${error?.message || String(error)}`);
  process.exit(1);
});
