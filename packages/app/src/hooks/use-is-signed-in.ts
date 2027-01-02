import { useEffect, useState } from 'react';
import { getSession } from '../api/client.js';

/** For the screens seen with or without a session. `false` until the server says otherwise. */
export function useIsSignedIn(): boolean {
  const [signedIn, setSignedIn] = useState(false);

  useEffect(() => {
    getSession()
      .then((session) => setSignedIn(Boolean(session)))
      .catch((err: unknown) => console.warn('could not read the session', err));
  }, []);

  return signedIn;
}
