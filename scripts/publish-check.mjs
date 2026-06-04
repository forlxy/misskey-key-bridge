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
  clean git worktree
  package-lock root version matches package version
  release notes exist and name the package version
  HEAD tag matches package version
  at least one git remote is configured`);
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
  if (status.stdout) failures.push('git worktree is not clean');

  const describe = await runGit(['describe', '--tags', '--exact-match', 'HEAD']);
  if (describe.code !== 0 || describe.stdout !== expectedTag) {
    failures.push(`HEAD is not tagged as ${expectedTag}`);
  }

  const remotes = await runGit(['remote', '-v']);
  if (!remotes.stdout) failures.push('no git remote is configured');

  if (failures.length > 0) {
    throw new Error(`Publish check failed: ${failures.join('; ')}`);
  }

  console.log(`publish-check: ${expectedTag} is ready to push`);
  console.log(remotes.stdout);
}

main().catch((error) => {
  console.error(`fatal: ${error?.message || String(error)}`);
  process.exit(1);
});
