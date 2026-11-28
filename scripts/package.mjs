// Licensed under GPLv3. See NOTICE for the Section 7(b) attribution terms.
import { readFile, readdir, mkdir, writeFile } from 'node:fs/promises';
import { resolve, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { zipSync, strToU8 } from 'fflate';

const root = fileURLToPath(new URL('..', import.meta.url));
const { version } = JSON.parse(await readFile(resolve(root, 'package.json'), 'utf8'));
const files = {};
async function collect(directory) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const filename = resolve(directory, entry.name);
    if (entry.isDirectory()) await collect(filename);
    else files[relative(resolve(root, 'dist'), filename).replaceAll('\\', '/')] = new Uint8Array(await readFile(filename));
  }
}
await collect(resolve(root, 'dist'));
for (const name of ['LICENSE', 'NOTICE', 'README.md']) {
  files[name] = new Uint8Array(await readFile(resolve(root, name)));
}
files['third-party/fflate-LICENSE'] = new Uint8Array(await readFile(resolve(root, 'node_modules/fflate/LICENSE')));
files['安装说明.txt'] = strToU8([
  `学习工具箱 ${version}`, '',
  '安装：解压到固定文件夹。在 edge://extensions 开启开发人员模式，点击“加载解压缩的扩展”，选择含 manifest.json 的目录。',
  '升级：先在平台保存正在编辑的答案。将新版解压到原安装目录，点击“重新加载”，再刷新已打开的学习通或浙学页面。',
  '使用：点击扩展图标或页面悬浮入口打开工具箱。独立考试和作业由本人核对、交卷。章节测验按章节学习设置处理。',
  '打开弹窗可收到每日更新提醒，也可在设置页手动检查。',
  '正式版：https://github.com/tiedan6273-spec/chaoxing-edge-toolbox/releases',
  '完整用法见 README.md，许可与署名见 LICENSE 和 NOTICE。', '',
].join('\r\n'));
await mkdir(resolve(root, 'release'), { recursive: true });
const destination = resolve(root, `release/chaoxing-edge-toolbox-${version}.zip`);
await writeFile(destination, zipSync(files, { level: 9 }));
console.log(`安装压缩包：${destination}`);
