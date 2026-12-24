import { useEffect, useRef } from 'react';
import { mountStrip } from '@shared/js/strip.js';

export default function Strip({ reminders, now }) {
  const element = useRef(null);
  const strip = useRef(null);
  useEffect(() => {
    strip.current = mountStrip(element.current);
    return () => strip.current.destroy();
  }, []);
  useEffect(() => { strip.current.update(reminders, now); }, [reminders, now]);
  return <div className="strip" ref={element} />;
}
