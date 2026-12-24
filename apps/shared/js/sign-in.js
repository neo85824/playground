/**
 * With the owner login on, an API call can answer 401 { login: "/login" }: the session ended while the page
 * was open. Goes there, to come back to this page afterwards. Use as an axios response error handler.
 */
export function signInAgain(error, at = globalThis.location) {
  const login = error.response?.status === 401 && error.response.data?.login;
  if (login) at.assign(`${login}?next=${encodeURIComponent(at.pathname + at.search)}`);
  return Promise.reject(error);
}
