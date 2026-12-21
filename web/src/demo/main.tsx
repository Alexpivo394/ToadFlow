import { useState } from 'react';
import { AppRoot, mount } from '../bootstrap';
import type { UserRole } from '../api/types';
import { DemoShell } from './DemoShell';
import { DemoRouter } from './server/router';
import { installFakeFetch } from './server/fetch';

// Демо: вместо сервера — фальшивый сервер в этой вкладке.
const router = new DemoRouter(() => null);
installFakeFetch(router);

const installUrl = import.meta.env.VITE_DEMO_INSTALL_URL ?? 'https://github.com/Alexpivo394/ToadFlow/wiki/Server';
const basename = import.meta.env.BASE_URL.replace(/\/$/, '');

function Demo() {
  const [role, setRole] = useState<UserRole>('Admin');
  return (
    <DemoShell role={role} onRole={setRole} onReset={() => {}} installUrl={installUrl}>
      {() => <AppRoot basename={basename} />}
    </DemoShell>
  );
}

mount(<Demo />);
