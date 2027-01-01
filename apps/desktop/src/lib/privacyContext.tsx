import { createContext, useContext, type ReactNode } from 'react';

export interface PrivacyContextValue {
  privacyMode: boolean;
  togglePrivacyMode: () => void;
  /** 当前已知的设备序列号（用于路径、备份 ID、日志等场景的顺带脱敏） */
  knownSerials: readonly string[];
}

const PrivacyContext = createContext<PrivacyContextValue>({
  privacyMode: false,
  togglePrivacyMode: () => {},
  knownSerials: [],
});

export function PrivacyProvider({
  privacyMode,
  togglePrivacyMode,
  knownSerials,
  children,
}: PrivacyContextValue & { children: ReactNode }) {
  return (
    <PrivacyContext.Provider
      value={{ privacyMode, togglePrivacyMode, knownSerials }}
    >
      {children}
    </PrivacyContext.Provider>
  );
}

export function usePrivacy(): PrivacyContextValue {
  return useContext(PrivacyContext);
}
