import { useEffect, useRef, useState } from 'react';
import type { LogAnswer, LogRequest } from '../../contract.ts';
import { post, toFailure, type Host } from '../service.ts';

export type LogFilter = Pick<LogRequest, 'scope' | 'base' | 'query' | 'author' | 'since' | 'file'>;
type Log = LogAnswer & { isFiltered: boolean; version: string; key: string; fileKey: string };

/** The commits read so far. `version` changes with whatever could change the history. */
export function useLog(host: Host, root: string, filter: LogFilter, version: string) {
  const [log, setLog] = useState<Log>();
  // `loaded` is what the failed request was to add to.
  const [failure, setFailure] = useState<{ message: string; loaded?: Log }>();
  const [isLoading, setLoading] = useState(false);
  // Only the answer to the last request counts.
  const turn = useRef(0);
  const key = JSON.stringify(filter);
  const fileKey = JSON.stringify(filter.file ?? null);

  const read = async (loaded?: Log) => {
    turn.current += 1;
    const mine = turn.current;
    setLoading(true);
    try {
      // A later page of a file's history goes by the name the first one found.
      const file = filter.file && loaded?.path ? { path: loaded.path } : filter.file;
      const from = filter.scope === 'since' && !filter.file ? loaded?.from : undefined;
      const next = await post<LogAnswer>(host, '/log', { repo: root, ...filter, file, tips: loaded?.tips, skip: loaded?.commits.length ?? 0, ...(from ? { from } : {}) });
      if (turn.current !== mine) return;
      const isFiltered = Boolean(filter.query || filter.author || filter.since);
      setLog(loaded ? { ...loaded, commits: [...loaded.commits, ...next.commits], isDone: next.isDone } : { ...next, isFiltered, version, key, fileKey });
      setFailure(undefined);
    } catch (error) {
      if (turn.current !== mine) return;
      const { message, output } = toFailure(error);
      setFailure({ message: output?.trim() || message, loaded });
    }
    setLoading(false);
  };

  // A caller that waited for something else first still reads with the filter in use by then.
  const latest = useRef(read);
  latest.current = read;

  useEffect(() => {
    void read();
    return () => {
      turn.current += 1;
    };
  }, [host, root, key]);

  return {
    // The commits of another file's history, or of the whole one, say nothing about this file.
    log: log?.fileKey === fileKey ? log : undefined,
    failure: failure?.message,
    isLoading,
    reload: () => void latest.current(),
    /** Repeats the request that failed. */
    retry: () => void read(failure?.loaded),
    // Until another filter's first page is in, the commits shown are not its own to add to.
    readMore: log && log.key === key && !log.isDone && !isLoading && !failure ? () => void read(log) : undefined,
  };
}
