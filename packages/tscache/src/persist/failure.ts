/** An error's name and message, as `persistStopped` reports them (§4.10.6). */
export type Failure = { name: string; message: string };

/**
 * The name and message of a thrown or rejected value. Total: it never
 * throws, whatever the value (a revoked `Proxy`, a throwing getter, an
 * object without a prototype), so a failure path that reports one always
 * runs to its end. Each field is read on its own, so a readable name
 * survives an unreadable message (step 144, residual 2): a field it cannot
 * read becomes `"Error"` (Codex gate round 5, R5-3; security lane run 4,
 * S4.1).
 */
export function failureOf(error: unknown): Failure {
  const source = (typeof error === "object" && error !== null ? error : {}) as {
    name?: unknown;
    message?: unknown;
  };
  // An unreadable field reads as "Error".
  const field = (key: "name" | "message"): unknown => {
    try {
      return source[key];
    } catch {
      return "Error";
    }
  };
  const name = field("name");
  const message = field("message");
  let text = "Error";
  if (typeof message === "string") text = message;
  else {
    try {
      text = String(error);
    } catch {
      // Keeps "Error".
    }
  }
  return { name: typeof name === "string" ? name : "Error", message: text };
}
