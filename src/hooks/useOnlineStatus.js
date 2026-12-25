import { useEffect, useRef, useState } from "react";

// Whether the browser reports a connection (navigator.onLine), kept current.
// `onReconnect` runs each time the connection comes back: pages use it to
// retry a load that failed while offline. A device that is "online" with no
// real signal still reads as online; there a load is simply slow.
export function useOnlineStatus(onReconnect) {
  const [online, setOnline] = useState(() => typeof navigator === "undefined" || navigator.onLine !== false);
  const onReconnectRef = useRef(onReconnect);

  useEffect(() => {
    onReconnectRef.current = onReconnect;
  });

  useEffect(() => {
    const handleOnline = () => {
      setOnline(true);
      onReconnectRef.current?.();
    };
    const handleOffline = () => setOnline(false);
    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", handleOffline);
    return () => {
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", handleOffline);
    };
  }, []);

  return online;
}
