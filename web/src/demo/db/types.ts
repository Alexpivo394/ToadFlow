import type { GeneralSettings, NamingConfig, SystemEvent, UserRole, UserView } from '../../api/types';
import type { RouterUser } from '../server/router';
import type { Rng } from './rng';

/** Пользователь демо: то, что сервер отдаёт как UserView, плюс пароль (проверяется только при смене пароля). */
export interface DemoUser extends RouterUser, UserView {
  password: string;
}

/** Сущность из быстрого поиска (GlobalSearch на сервере собирает их из источников модулей). */
export interface SearchHit {
  kind: string;
  title: string;
  subtitle: string | null;
  link: string;
}

/**
 * Всё состояние фальшивого сервера. Модули дописывают сюда свои поля (выгрузка, LOI, коллизии, семейства, аналитика).
 * Изменения публикуются через <c>emit</c> — так же, как сервер публикует события IDomainEvents.
 */
export interface DemoDb {
  /** Момент «сейчас»: в демо — настоящие часы, в тестах — подменяемые. */
  now: () => Date;
  /** Поток случайностей для симуляции (данные генерирует своё зерно). */
  rng: Rng;
  organization: string;
  users: DemoUser[];
  /** Демо-пользователь каждой роли. */
  demoUsers: Record<UserRole, string>;
  currentUserId: string;
  settings: GeneralSettings;
  naming: NamingConfig;
  /** Журнал действий (/api/events). */
  events: SystemEvent[];
  serverStartedAt: string;
  /** Источники быстрого поиска, по модулю. */
  search: ((q: string, user: DemoUser) => SearchHit[])[];
  /** Счётчик для числовых идентификаторов. */
  seq: Record<string, number>;
  /** Модели, которые знает сервис (/api/naming/models): заполняет модуль выгрузки. */
  knownModels?: () => { name: string; path: string }[];
  /** Публикация изменения: сущность и id — как changed(entity, id) хаба SignalR. */
  emit: (entity: string, id?: string) => void;
  /** Уведомление пользователю (личный хаб). */
  notifyHub: (userId: string) => void;
}
