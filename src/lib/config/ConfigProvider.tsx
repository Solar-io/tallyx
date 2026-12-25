'use client';

import { createContext, useContext, useEffect, useState } from 'react';
import { BASE_PATH, IS_STATIC_TARGET } from './target';
import { EMPTY_CONFIG, readConfig, setLoadedConfig, type LoadedConfig, type TallyxConfig } from './tallyxConfig';
import { recordRelayChoices } from '@/lib/devsync/relayChoice';

export interface ConfigState {
  config: TallyxConfig;
  /** False until the config file has been read (static target only). */
  ready: boolean;
}

const ConfigContext = createContext<ConfigState>({ config: EMPTY_CONFIG, ready: !IS_STATIC_TARGET });

/**
 * Before the built-in relay can apply, each library already on this device records the relay it
 * uses now (or none). If that cannot be written, the built-in relay is not offered this time.
 */
export async function settleConfig({ config, known }: LoadedConfig): Promise<TallyxConfig> {
  if (!known) return config;
  try {
    await recordRelayChoices(config.relay && !config.relay.builtIn ? config.relay.url : undefined);
    return config;
  } catch {
    if (!config.relay?.builtIn) return config;
    return { ...config, relay: undefined };
  }
}

/**
 * Reads tallyx-config.json once at boot in the static target. In the server target it does
 * nothing: no fetch, the server build keeps its environment-driven behaviour.
 */
export function ConfigProvider({ children }: { children: React.ReactNode }) {
  const [state, setState] = useState<ConfigState>({ config: EMPTY_CONFIG, ready: !IS_STATIC_TARGET });

  useEffect(() => {
    if (!IS_STATIC_TARGET) return;
    let cancelled = false;
    void readConfig(BASE_PATH).then(settleConfig).then((config) => {
      if (cancelled) return;
      setLoadedConfig(config); // before `ready`, so isServerConfigured() is right when consumers re-run
      setState({ config, ready: true });
    });
    return () => { cancelled = true; };
  }, []);

  return <ConfigContext.Provider value={state}>{children}</ConfigContext.Provider>;
}

export function useTallyxConfig(): ConfigState {
  return useContext(ConfigContext);
}
