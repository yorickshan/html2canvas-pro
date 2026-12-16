// The browser bundler accepts extensionless paths. Consumers using NodeNext
// need explicit file paths in the published ESM declarations.
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import ts from 'typescript';

const root = 'dist/types';
for (const path of readdirSync(root, { recursive: true })) {
    if (!path.endsWith('.d.ts')) continue;
    const file = join(root, path);
    const source = readFileSync(file, 'utf8');
    let result = source;
    // Edit from right to left to preserve the compiler's original offsets.
    for (const { fileName, end } of ts.preProcessFile(source).importedFiles.reverse()) {
        if (!fileName.startsWith('.') || fileName.endsWith('.js')) continue;
        const target = join(dirname(file), fileName);
        const suffix = existsSync(target + '.d.ts') ? '.js' : '/index.js';
        if (suffix === '/index.js' && !existsSync(join(target, 'index.d.ts'))) {
            throw new Error(`Cannot resolve ${fileName} in ${file}`);
        }
        result = result.slice(0, end + 1) + suffix + result.slice(end + 1);
    }
    if (result !== source) writeFileSync(file, result);
}
