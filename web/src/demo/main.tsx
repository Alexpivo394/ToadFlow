import { useState } from 'react';
import { AppRoot, mount } from '../bootstrap';
import { setToken } from '../api/client';
import type { UserRole } from '../api/types';
import { DemoShell } from './DemoShell';
import { getRuntime, resetRuntime, setRole } from './runtime';
import { installFakeFetch } from './server/fetch';

// Демо: вместо сервера — фальшивый сервер в этой вкладке; маршрутизатор берётся у текущего runtime (сброс меняет его).
installFakeFetch({ handle: (request, rawBody) => getRuntime().router.handle(request, rawBody) });
getRuntime().sim.start();
// Демо стартует уже вошедшим: токен в сессии вкладки, «Оставаться в системе» не нужно.
setToken('demo');

const installUrl = import.meta.env.VITE_DEMO_INSTALL_URL || 'https://github.com/Alexpivo394/ToadFlow/wiki/Server';
const basename = import.meta.env.BASE_URL.replace(/\/$/, '');

function Demo() {
  const [role, setRoleState] = useState<UserRole>('Admin');
  return (
    <DemoShell
      role={role}
      onRole={(next) => {
        setRole(next);
        setRoleState(next);
      }}
      onReset={() => {
        resetRuntime().sim.start();
        setRole(role);
      }}
      installUrl={installUrl}
    >
      {() => <AppRoot basename={basename} />}
    </DemoShell>
  );
}

mount(<Demo />);
