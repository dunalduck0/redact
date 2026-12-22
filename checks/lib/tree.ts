import { lstatSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/** Repository-relative POSIX paths of a file tree plus on-demand contents. */
export interface SourceTree {
  readonly paths: readonly string[];
  read(path: string): string;
}

const SKIPPED_DIRECTORIES = new Set(['.git']);
/** Directories reported by name only (third-party installs are never walked). */
export const MARKED_DIRECTORIES = new Set(['node_modules']);

export function loadTree(root: string): SourceTree {
  const paths: string[] = [];
  const walk = (relative: string): void => {
    for (const entry of readdirSync(join(root, relative), { withFileTypes: true })) {
      const path = relative === '' ? entry.name : `${relative}/${entry.name}`;
      if (entry.isDirectory()) {
        if (SKIPPED_DIRECTORIES.has(entry.name)) continue;
        if (MARKED_DIRECTORIES.has(entry.name)) {
          paths.push(`${path}/`);
          continue;
        }
        walk(path);
      } else {
        paths.push(path);
      }
    }
  };
  walk('');
  paths.sort();
  return {
    paths,
    read: (path) => {
      if (lstatSync(join(root, path)).isSymbolicLink()) throw new Error(`${path} is a symbolic link`);
      return readFileSync(join(root, path), 'utf8');
    },
  };
}

export function memoryTree(files: ReadonlyMap<string, string>): SourceTree {
  const paths = [...files.keys()].sort();
  return {
    paths,
    read: (path) => {
      const content = files.get(path);
      if (content === undefined) throw new Error(`${path} is not in the tree`);
      return content;
    },
  };
}

/** Reads a fixture directory into a path → content map. */
export function readFiles(root: string): Map<string, string> {
  const tree = loadTree(root);
  return new Map(tree.paths.map((path) => [path, tree.read(path)]));
}
