import { useEffect, useRef, useState } from 'react';

/**
 * Loading what a page needs, as four states: 'loading', 'ready', 'failed' (worth a retry) and 'missing'.
 * `load` returns a function that puts the answer on the page; an answer for another `key` is ignored.
 */
export function useLoad(key, load) {
  const [state, setState] = useState({ key, status: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const latest = useRef(load);
  latest.current = load;

  useEffect(() => {
    let current = true;
    setState({ key, status: 'loading' });
    latest.current().then(
      (apply) => { if (current) { apply(); setState({ key, status: 'ready' }); } },
      (e) => { if (current) setState({ key, status: e.response?.status === 404 ? 'missing' : 'failed' }); },
    );
    return () => { current = false; };
  }, [key, attempt]);

  return {
    status: state.key === key ? state.status : 'loading',
    retry: () => setAttempt((n) => n + 1),
    setMissing: () => setState({ key, status: 'missing' }),
  };
}
