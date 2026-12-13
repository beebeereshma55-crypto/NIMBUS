import { useCallback, useEffect, useRef, useState } from 'react';
import type { ServerWsMessage } from '../contracts/ws';
import {
  NimbusRealtimeClient,
  type FatalWsAuthError,
  type RealtimeCredential,
  type RealtimeStatus,
} from '../lib/realtime-client';

export interface UseRealtimeConnectionOptions {
  readonly matchId: string | null;
  readonly credential: RealtimeCredential | null;
  readonly baseUrl?: string;
  readonly onMessage?: (message: ServerWsMessage) => void;
  readonly onCredential?: (credential: RealtimeCredential) => void;
  readonly onFatalAuthError?: (detail: FatalWsAuthError) => void;
}

export function useRealtimeConnection(options: UseRealtimeConnectionOptions) {
  const clientRef = useRef<NimbusRealtimeClient | null>(null);
  const credentialRef = useRef(options.credential);
  credentialRef.current = options.credential;
  const messageHandlerRef = useRef(options.onMessage);
  const credentialHandlerRef = useRef(options.onCredential);
  const fatalAuthHandlerRef = useRef(options.onFatalAuthError);

  const [status, setStatus] = useState<RealtimeStatus>('idle');
  const [error, setError] = useState<string | null>(null);
  const [fatalAuthError, setFatalAuthError] = useState<FatalWsAuthError | null>(null);

  useEffect(() => {
    messageHandlerRef.current = options.onMessage;
    credentialHandlerRef.current = options.onCredential;
    fatalAuthHandlerRef.current = options.onFatalAuthError;
  }, [options.onMessage, options.onCredential, options.onFatalAuthError]);

  const hasCredential = Boolean(options.credential);

  useEffect(() => {
    const initialCredential = credentialRef.current;
    if (!options.matchId || !initialCredential) {
      setStatus('idle');
      return;
    }

    setError(null);
    setFatalAuthError(null);

    const client = new NimbusRealtimeClient({
      matchId: options.matchId,
      credential: initialCredential,
      baseUrl: options.baseUrl,
      onStatus: (nextStatus) => {
        setStatus(nextStatus);
        if (nextStatus === 'connected') {
          setError(null);
        }
      },
      onMessage: (message) => {
        messageHandlerRef.current?.(message);
      },
      onCredential: (credential) => credentialHandlerRef.current?.(credential),
      onError: (cause) => setError(cause.message),
      onFatalAuthError: (detail) => {
        setFatalAuthError(detail);
        setError(detail.message);
        fatalAuthHandlerRef.current?.(detail);
      },
      onProtocolError: setError,
    });
    clientRef.current = client;
    client.connect();

    return () => {
      client.close();
      if (clientRef.current === client) clientRef.current = null;
    };
  }, [options.matchId, options.baseUrl, hasCredential]);

  const send = useCallback((message: Parameters<NimbusRealtimeClient['send']>[0]) => {
    return clientRef.current?.send(message) ?? false;
  }, []);

  const disconnect = useCallback(() => {
    clientRef.current?.close();
    clientRef.current = null;
  }, []);

  return { status, error, fatalAuthError, send, disconnect };
}
