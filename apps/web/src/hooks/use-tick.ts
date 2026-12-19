'use client';
import { useEffect, useState } from 'react';

/** Her `intervalMs` milisaniyede bir güncellenen zaman damgası. */
export function useTick(intervalMs = 1000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(id);
  }, [intervalMs]);
  return now;
}
