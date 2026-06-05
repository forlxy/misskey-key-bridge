import { readFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';

function run(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: process.cwd(),
      shell: false,
      windowsHide: true,
      stdio: options.inherit ? 'inherit' : ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    if (!options.inherit) {
      child.stdout.on('data', (chunk) => {
        stdout += chunk;
      });
      child.stderr.on('data', (chunk) => {
        stderr += chunk;
      });
    }
    child.once('exit', (code, signal) => {
      const result = { code, signal, stdout: stdout.trim(), stderr: stderr.trim() };
      if (code === 0) resolve(result);
      else reject(new Error(`${command} ${args.join(' ')} failed: exit=${code} signal=${signal || 'none'}${result.stderr ? `: ${result.stderr}` : ''}`));
    });
    child.once('error', reject);
  });
}

function printHelp() {
  console.log(`Usage:
  npm run publish:private
  node scripts/publish-private.mjs

Runs verify:publish, then pushes the current branch and matching vX.Y.Z tag to the first configured git push remote.`);
}

async function resolvePushRemote() {
  const remotes = await run('git', ['remote', '-v']);
  const line = remotes.stdout.split(/\r?\n/g).find((item) => /\(push\)$/.test(item));
  const name = line?.split(/\s+/)[0];
  if (!name) throw new Error('no git push remote is configured; add a private remote with `git remote add origin <url>`');
  return name;
}

async function resolveCurrentBranch() {
  const branch = await run('git', ['branch', '--show-current']);
  if (!branch.stdout) throw new Error('cannot publish from detached HEAD; checkout a branch first');
  return branch.stdout;
}

async function main() {
  if (process.argv.includes('--help') || process.argv.includes('-h')) {
    printHelp();
    return;
  }

  const pkg = JSON.parse(await readFile('package.json', 'utf8'));
  const tag = `v${pkg.version}`;
  const [remote, branch] = await Promise.all([
    resolvePushRemote(),
    resolveCurrentBranch(),
  ]);

  await run(process.execPath, ['scripts/publish-check.mjs'], { inherit: true });
  await run('git', ['push', remote, `HEAD:refs/heads/${branch}`], { inherit: true });
  await run('git', ['push', remote, tag], { inherit: true });

  console.log(`publish-private: pushed ${branch} and ${tag} to ${remote}`);
}

main().catch((error) => {
  console.error(`fatal: ${error?.message || String(error)}`);
  process.exit(1);
});
