import { useCallback, useEffect, useRef, useState } from 'react';
import type { ServerWsMessage } from '../contracts/ws';
import {
  NimbusRealtimeClient,
  type RealtimeCredential,
  type RealtimeStatus,
} from '../lib/realtime-client';

export interface UseRealtimeConnectionOptions {
  readonly matchId: string | null;
  readonly credential: RealtimeCredential | null;
  readonly onMessage?: (message: ServerWsMessage) => void;
  readonly onCredential?: (credential: RealtimeCredential) => void;
}

export function useRealtimeConnection(options: UseRealtimeConnectionOptions) {
  const clientRef = useRef<NimbusRealtimeClient | null>(null);
  const credentialRef = useRef(options.credential);
  credentialRef.current = options.credential;
  const messageHandlerRef = useRef(options.onMessage);
  const credentialHandlerRef = useRef(options.onCredential);
  const [status, setStatus] = useState<RealtimeStatus>('idle');
  const [lastMessage, setLastMessage] = useState<ServerWsMessage | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    messageHandlerRef.current = options.onMessage;
    credentialHandlerRef.current = options.onCredential;
  }, [options.onMessage, options.onCredential]);

  useEffect(() => {
    const initialCredential = credentialRef.current;
    if (!options.matchId || !initialCredential) {
      setStatus('idle');
      return;
    }

    const client = new NimbusRealtimeClient({
      matchId: options.matchId,
      credential: initialCredential,
      onStatus: setStatus,
      onMessage: (message) => {
        setLastMessage(message);
        messageHandlerRef.current?.(message);
      },
      onCredential: (credential) => credentialHandlerRef.current?.(credential),
      onError: (cause) => setError(cause.message),
      onProtocolError: setError,
    });
    clientRef.current = client;
    client.connect();

    return () => {
      client.close();
      if (clientRef.current === client) clientRef.current = null;
    };
  }, [options.matchId, Boolean(options.credential)]);

  const send = useCallback((message: Parameters<NimbusRealtimeClient['send']>[0]) => {
    return clientRef.current?.send(message) ?? false;
  }, []);

  const disconnect = useCallback(() => {
    clientRef.current?.close();
    clientRef.current = null;
  }, []);

  return { status, lastMessage, error, send, disconnect };
}
