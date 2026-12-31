const loads = new Map<string, Promise<unknown>>();
/** The page, the sidebar and the badge all load after the same signal, so they share one request. It is let go at once, so a later signal never gets an older answer. */
export function shared<T>(key: string, call: () => Promise<T>): Promise<T> {
  let load = loads.get(key) as Promise<T> | undefined;
  if (!load) {
    loads.set(key, (load = call()));
    setTimeout(() => loads.delete(key), 0);
  }
  return load;
}
