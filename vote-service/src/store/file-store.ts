import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  truncateSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { StoredVoteSchema } from './store';
import type { LoadResult, StoredVote, VoteStore } from './store';

const FILE_NAME = 'votes.jsonl';

export class FileStoreCorruptError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'FileStoreCorruptError';
  }
}

/**
 * Appends one JSON line per accepted vote to `<dir>/votes.jsonl` and rebuilds
 * from it at start-up. Each append is one synchronous write of a whole line,
 * so a crash can tear only the last line; that line is reported and cut off.
 * Any other bad line is corruption and stops start-up. (Writes reach the OS
 * before `append` returns, so a process crash loses nothing; there is no
 * fsync, so a power cut may.)
 */
export class FileVoteStore implements VoteStore {
  readonly kind = 'file' as const;
  readonly file: string;

  constructor(dir: string) {
    mkdirSync(dir, { recursive: true });
    this.file = path.join(dir, FILE_NAME);
  }

  load(): LoadResult {
    if (!existsSync(this.file)) return { votes: [], warnings: [] };
    const text = readFileSync(this.file, 'utf8');
    const warnings: string[] = [];
    const lines = text.split('\n');
    // After the last "\n" there is either nothing (clean) or a last line with no newline.
    const tail = lines.pop() ?? '';
    const votes = lines.flatMap((line, i) => (line.trim() === '' ? [] : [this.parse(line, i + 1)]));

    if (tail.trim() !== '') {
      const complete = tryParse(tail);
      if (complete) {
        votes.push(complete);
        appendFileSync(this.file, '\n'); // a whole vote that only lost its newline
      } else {
        const bytes = Buffer.byteLength(tail, 'utf8');
        truncateSync(this.file, Buffer.byteLength(text, 'utf8') - bytes);
        warnings.push(`${FILE_NAME}: ignored a torn last line (${bytes} bytes) and cut it off`);
      }
    }
    return { votes, warnings };
  }

  append(vote: StoredVote): void {
    appendFileSync(this.file, JSON.stringify(vote) + '\n');
  }

  clear(): void {
    writeFileSync(this.file, '');
  }

  private parse(line: string, lineNumber: number): StoredVote {
    const vote = tryParse(line);
    if (!vote) {
      throw new FileStoreCorruptError(
        `${FILE_NAME} line ${lineNumber} is not a stored vote; the file is corrupt (only the last line may be torn)`,
      );
    }
    return vote;
  }
}

function tryParse(line: string): StoredVote | undefined {
  try {
    const result = StoredVoteSchema.safeParse(JSON.parse(line));
    return result.success ? result.data : undefined;
  } catch {
    return undefined;
  }
}
