// A simple async mutex: calls of run() execute one after another, in call order.
interface Lock {
  run<T>(task: () => Promise<T> | T): Promise<T>;
}

export function createLock(): Lock {
  let tail: Promise<unknown> = Promise.resolve();
  return {
    run(task) {
      const result = tail.then(task);
      // The next task waits for this one, whether it succeeds or fails.
      tail = result.catch(() => {});
      return result;
    },
  };
}

/** One lock per key (e.g. per source id). */
export function createKeyedLock(): (key: string) => Lock {
  const locks = new Map<string, Lock>();
  return (key) => {
    let lock = locks.get(key);
    if (!lock) locks.set(key, (lock = createLock()));
    return lock;
  };
}
