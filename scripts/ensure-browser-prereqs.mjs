import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';

const required = ['build/reftests.js', 'dist/html2canvas-pro.js', 'tests/assets/image.jpg'];

if (process.argv.includes('--build-if-missing') && required.some((file) => !existsSync(file))) {
    execFileSync('pnpm', ['build'], { stdio: 'inherit' });
}

for (const file of required) {
    if (!existsSync(file)) {
        console.error(`Missing ${file}. Check your checkout and run "pnpm build".`);
        process.exit(1);
    }
}
