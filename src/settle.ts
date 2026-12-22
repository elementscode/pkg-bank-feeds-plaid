/**
 * Returns the value of a promise, or of a hook that may be async. The build
 * awaits this call, so the functions that wait on Plaid are written like
 * the rest of the package, without `await`.
 *
 * @redirect to=settleAsync
 */
export function settle<T>(value: T | Promise<T>): T {
  return value as T;
}

export async function settleAsync<T>(value: T | Promise<T>): Promise<T> {
  return await value;
}
