import { build } from 'esbuild';
import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';

export async function stageDocuments(root, output, verifyInputs) {
  // File parsers are loaded only by the options page, in a cancellable local module worker.
  await mkdir(resolve(output, 'vendor'), { recursive: true });
  await cp(resolve(root, 'node_modules/pdfjs-dist/legacy/build/pdf.mjs'), resolve(output, 'vendor/pdf.mjs'));
  await cp(resolve(root, 'node_modules/pdfjs-dist/legacy/build/pdf.worker.mjs'), resolve(output, 'vendor/pdf.worker.mjs'));
  await cp(resolve(root, 'node_modules/pdfjs-dist/cmaps'), resolve(output, 'vendor/cmaps'), { recursive: true });
  await cp(resolve(root, 'node_modules/pdfjs-dist/standard_fonts'), resolve(output, 'vendor/standard_fonts'), { recursive: true });
  const documentBundle = await build({ entryPoints: ['src/features/local-question-bank/import-worker.ts'], absWorkingDir: root,
    outfile: resolve(output, 'local-bank/import-worker.js'), bundle: true, format: 'esm', target: 'chrome119',
    platform: 'browser', charset: 'utf8', legalComments: 'linked', logLevel: 'info', metafile: true });
  verifyInputs(documentBundle.metafile);
  await cp(resolve(root, 'node_modules/pdfjs-dist/LICENSE'), resolve(output, 'vendor/PDFJS-LICENSE.txt'));
  await cp(resolve(root, 'node_modules/mammoth/LICENSE'), resolve(output, 'vendor/MAMMOTH-LICENSE.txt'));
  await cp(resolve(root, 'node_modules/@xmldom/xmldom/LICENSE'), resolve(output, 'vendor/XMLDOM-LICENSE.txt'));
  await cp(resolve(root, 'node_modules/minisearch/LICENSE.txt'), resolve(output, 'vendor/MINISEARCH-LICENSE.txt'));

  // Offline OCR assets. OEM 1 uses the compact integer LSTM language models.
  const ocrBundle = await build({ entryPoints: ['src/features/local-question-bank/ocr-host-worker.ts'], absWorkingDir: root,
    outfile: resolve(output, 'local-bank/ocr-host.js'), bundle: true, format: 'esm', target: 'chrome119',
    platform: 'browser', charset: 'utf8', legalComments: 'linked', logLevel: 'info', metafile: true });
  verifyInputs(ocrBundle.metafile);
  const ocrAssets = [
    ['tesseract.js/dist/worker.min.js', 'worker.min.js'],
    ...['', '-simd', '-relaxedsimd'].map(variant => [`tesseract.js-core/tesseract-core${variant}-lstm.wasm.js`, `core/tesseract-core${variant}-lstm.wasm.js`]),
    ...['chi_sim', 'eng'].map(lang => [`@tesseract.js-data/${lang}/4.0.0_best_int/${lang}.traineddata.gz`, `lang/${lang}.traineddata.gz`]),
  ];
  const ocrHashes = {};
  for (const [source, destination] of ocrAssets) {
    const target = resolve(output, 'vendor/ocr', destination);
    await mkdir(resolve(target, '..'), { recursive: true });
    await cp(resolve(root, 'node_modules', source), target);
    ocrHashes[destination] = createHash('sha256').update(await readFile(target)).digest('hex');
  }
  await writeFile(resolve(output, 'vendor/ocr/SHA256.json'), `${JSON.stringify(ocrHashes, null, 2)}\n`);
  for (const [pkg, label] of [['tesseract.js', 'TESSERACT'], ['tesseract.js-core', 'TESSERACT-CORE']]) {
    await cp(resolve(root, `node_modules/${pkg}/${pkg === 'tesseract.js' ? 'LICENSE.md' : 'LICENSE'}`), resolve(output, `vendor/ocr/${label}-LICENSE.txt`));
    await cp(resolve(root, `node_modules/${pkg}/package.json`), resolve(output, `vendor/ocr/${label}-package.json`));
  }
  for (const lang of ['chi_sim', 'eng']) {
    await cp(resolve(root, `node_modules/@tesseract.js-data/${lang}/package.json`), resolve(output, `vendor/ocr/${lang}-package.json`));
    await cp(resolve(root, `node_modules/@tesseract.js-data/${lang}/README.md`), resolve(output, `vendor/ocr/${lang}-README.md`));
  }
  await cp(resolve(root, 'public/vendor-notices'), resolve(output, 'vendor/ocr/notices'), { recursive: true });
}
