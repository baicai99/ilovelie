import { existsSync } from 'node:fs';
import { defineConfig } from '@vscode/test-cli';

const localMacVsCode = '/Applications/Visual Studio Code.app/Contents/MacOS/Code';
const useLocalInstallation = !process.env.CI && process.platform === 'darwin' && existsSync(localMacVsCode);

export default defineConfig({
  files: 'out/integration/**/*.test.js',
  ...(useLocalInstallation
    ? { useInstallation: { fromPath: localMacVsCode } }
    : {}),
});
