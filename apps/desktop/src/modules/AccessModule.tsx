import { AdbAccessCard } from './access/AdbAccessCard.js';
import { SshAccessCard } from './access/SshAccessCard.js';
import type { AccessModuleProps } from './access/types.js';
import { WirelessPairingCard } from './access/WirelessPairingCard.js';

/** 连接与授权：谁能连上这支笔。服务的启停在「系统服务」，与这里互不影响。 */
export function AccessModule(props: AccessModuleProps) {
  return (
    <div className="flex flex-col gap-4">
      <WirelessPairingCard {...props} />
      <SshAccessCard {...props} />
      <AdbAccessCard {...props} />
    </div>
  );
}
