/**
 * Async execution utilities for detectors.
 *
 * Provides a helper to run async functions from sync contexts, used by
 * detectors that call Model.stream() directly.
 */

/**
 * Run an async function in a separate thread to avoid event loop conflicts.
 *
 * This utility handles the common pattern of running async code from sync contexts
 * by using ThreadPoolExecutor to isolate the async execution.
 *
 * Node is single-threaded and cooperatively scheduled around one event loop, so
 * there is no equivalent event-loop-conflict problem and no thread isolation to
 * perform: awaiting the callable is sufficient. This is the one allowed structural
 * deviation from the Python source (see PORTING_CONVENTIONS.md).
 *
 * @param asyncFunc A callable that returns an awaitable.
 * @returns The result of the async function.
 */
export async function runAsync<T>(asyncFunc: () => Promise<T>): Promise<T> {
  return asyncFunc()
}
