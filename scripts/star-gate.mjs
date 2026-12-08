// Unlocks the README's "Download for Mac" button once the repo reaches STAR_GOAL stars.
// Usage: node scripts/star-gate.mjs <stars> [README path]
// The scheduled star-gate workflow passes the live star count from the GitHub API.
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

export const STAR_GOAL = 100;
const RELEASES_URL = 'https://github.com/DansiDanutz/PhoneExplorer/releases/latest';
const START = '<!-- download:start -->';
const END = '<!-- download:end -->';

const UNLOCKED_BLOCK = `${START}
<a href="${RELEASES_URL}"><img src="https://img.shields.io/badge/Download%20for%20Mac-Apple%20silicon-d8ff63?style=for-the-badge&logo=apple&logoColor=black" alt="Download for Mac"></a>

<sub>Thanks for the ${STAR_GOAL} stars. Signed with a Developer ID; on first launch, right-click the app and choose <b>Open</b>.</sub>
${END}`;

/**
 * Returns the README with the download block unlocked when `stars` reaches the goal.
 * @param {string} readme
 * @param {number} stars
 * @returns {string}
 */
export function applyStarGate(readme, stars) {
  if (!Number.isInteger(stars) || stars < 0) {
    throw new Error(`Invalid star count: ${stars}`);
  }
  const start = readme.indexOf(START);
  const end = readme.indexOf(END);
  if (start === -1 || end === -1 || end < start) {
    throw new Error('README is missing the download markers');
  }
  if (stars < STAR_GOAL) return readme;
  return readme.slice(0, start) + UNLOCKED_BLOCK + readme.slice(end + END.length);
}

async function main() {
  const stars = Number(process.argv[2]);
  const path = process.argv[3] ?? 'README.md';
  const readme = await readFile(path, 'utf8');
  const next = applyStarGate(readme, stars);
  if (next === readme) {
    process.stdout.write(`${stars} of ${STAR_GOAL} stars: README unchanged\n`);
    return;
  }
  await writeFile(path, next);
  process.stdout.write(`${stars} stars: download unlocked\n`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    process.stderr.write(`star-gate: ${error instanceof Error ? error.message : error}\n`);
    process.exit(1);
  });
}
