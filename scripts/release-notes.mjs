import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

export const DEFAULT_REPOSITORY = 'tiedan6273-spec/chaoxing-edge-toolbox';
const releaseTag = /^v(?:0|[1-9]\d*)(?:\.(?:0|[1-9]\d*)){0,3}$/;

function git(cwd, ...args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
}

function compareTags(left, right) {
  const a = left.slice(1).split('.').map(BigInt);
  const b = right.slice(1).split('.').map(BigInt);
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const difference = (a[i] ?? 0n) - (b[i] ?? 0n);
    if (difference !== 0n) return difference < 0n ? -1 : 1;
  }
  return 0;
}

// Only lower-version release tags reachable from this tag belong to its changelog.
export function findPreviousTag(tag, cwd = process.cwd()) {
  if (!releaseTag.test(tag)) throw new Error(`无效的正式版标签：${tag}`);
  const tags = git(cwd, 'tag', '--merged', `refs/tags/${tag}`, '--list', 'v*').split(/\r?\n/);
  return tags.filter(name => releaseTag.test(name) && compareTags(name, tag) < 0)
    .sort((a, b) => compareTags(b, a))[0];
}

export function formatReleaseNotes({ tag, previousTag, commits, repository = DEFAULT_REPOSITORY }) {
  const groups = { '新功能': [], '问题修复': [], '其他变更': [] };
  for (const subject of commits) {
    const match = /^(\w+)(?:\([^)]+\))?!?:\s*(.+)$/.exec(subject);
    const group = match?.[1] === 'feat' ? '新功能' : match?.[1] === 'fix' ? '问题修复' : '其他变更';
    groups[group].push(`- ${match?.[2] ?? subject}`);
  }
  const sections = Object.entries(groups).filter(([, items]) => items.length)
    .map(([name, items]) => `## ${name}\n\n${items.join('\n')}`);
  const base = `https://github.com/${repository}`;
  const history = previousTag
    ? `[查看完整变更](${base}/compare/${previousTag}...${tag})`
    : `[查看提交记录](${base}/commits/${tag})`;
  return [...sections, history].join('\n\n') + '\n';
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { values: { tag, repo, out } } = parseArgs({ options: {
    tag: { type: 'string' }, repo: { type: 'string', default: DEFAULT_REPOSITORY }, out: { type: 'string' },
  } });
  const previousTag = findPreviousTag(tag);
  const range = previousTag ? `refs/tags/${previousTag}..refs/tags/${tag}` : `refs/tags/${tag}`;
  const commits = git(process.cwd(), 'log', '--no-merges', '--reverse', '--format=%s', range).split(/\r?\n/).filter(Boolean);
  const notes = formatReleaseNotes({ tag, previousTag, commits, repository: repo });
  if (out) {
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, notes);
  } else process.stdout.write(notes);
}
