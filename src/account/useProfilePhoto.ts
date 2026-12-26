import { useEffect, useState } from 'react';
import { onGoogleSync } from '../../core/googleCalendar/sync';
import { updateProfilePhoto } from './googlePhoto';
import { type ProfilePhoto, readProfilePhoto } from './profilePhoto';

/** The photo saved on the phone, updated from Google after each sync. */
export function useProfilePhoto({ id, email }: { id: string; email: string }) {
  const [photo, setPhoto] = useState<ProfilePhoto>();
  useEffect(() => {
    let disposed = false;
    let updating = false;
    const idle = requestIdleCallback(() => {
      void readProfilePhoto(id).then(saved => {
        if (!disposed) setPhoto(current => current ?? saved);
      }).catch(() => { /* The avatar uses the local fallback. */ });
    }, { timeout: 800 });
    const stop = onGoogleSync(() => {
      if (updating) return;
      updating = true;
      void updateProfilePhoto({ id, email }).then(next => {
        if (!disposed && next) setPhoto(current => current?.uri === next.uri ? current : next);
      }).catch(() => undefined).finally(() => { updating = false; });
    });
    return () => { disposed = true; cancelIdleCallback(idle); stop(); };
  }, [id, email]);
  return photo;
}
