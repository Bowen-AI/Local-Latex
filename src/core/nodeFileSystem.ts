import * as fs from 'fs';
import * as path from 'path';
import { FileSystemOps } from './mainFileResolver';
import { isPathInside } from './workspaceSafety';

export const nodeFileSystemOps: FileSystemOps = {
  exists: async (p) => {
    try {
      return fs.statSync(p, { throwIfNoEntry: false })?.isFile() ?? false;
    } catch {
      return false;
    }
  },
  readFile: async (p) => fs.readFileSync(p, 'utf-8'),
  realpath: async (p) => {
    try {
      return fs.realpathSync.native(p);
    } catch {
      return undefined;
    }
  },
  findFiles: async (root, pattern, options) => {
    const found: string[] = [];
    const visit = (dir: string): void => {
      const entries = fs.readdirSync(dir, { withFileTypes: true });
      for (const entry of entries) {
        if (entry.name === 'node_modules' || entry.name === '.git' || entry.name === 'out') {
          continue;
        }

        const fullPath = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          // Only directories on the path to the saved source can contain an enclosing root.
          if (!options || isPathInside(fullPath, options.ancestorsOf)) {
            visit(fullPath);
          }
          continue;
        }

        if (entry.isFile() && pattern.test(fullPath)) {
          found.push(fullPath);
        }
      }
    };

    visit(root);
    return found;
  },
};
