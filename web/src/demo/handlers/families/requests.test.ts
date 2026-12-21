import { beforeEach, describe, expect, it } from 'vitest';
import type { Page } from '../../../api/types';
import type { NotificationItem } from '../../../notifications/api';
import type { RequestListItem, RequestView } from '../../../pages/families/api';
import { getRuntime, resetRuntime, setRole } from '../../runtime';
import { setLatency } from '../../server/http';
import { call } from '../testkit';

setLatency(0);

async function upload(name: string): Promise<{ id: string }> {
  const form = new FormData();
  form.append('file', new Blob(['план этажа'], { type: 'text/plain' }), name);
  const res = await getRuntime().router.handle(new Request('http://demo.local/api/families/requests/uploads', { method: 'POST' }), form);
  return res.json();
}

describe('заявки на семейства', () => {
  beforeEach(() => {
    resetRuntime();
  });

  it('проектировщик создаёт заявку с файлом — координатор видит её и получает уведомление', async () => {
    setRole('Designer');
    const file = await upload('эскиз.txt');
    const created = await call('POST', '/api/families/requests', {
      title: 'Решётка ливневая', text: 'Нужна решётка 500×500 для паркинга', section: 'Сантехника', project: 'ЖК Северный', kind: 'New',
      urgency: 'Normal', directionId: null, neededBy: null, blocksIssue: false, revitYear: 2023, targetCardId: null, fileIds: [file.id],
    });
    expect(created.status).toBe(201);
    const id = (created.body as RequestListItem).id;
    setRole('Operator');
    const list = (await call('GET', '/api/families/requests?scope=all&pageSize=200')).body as Page<RequestListItem>;
    expect(list.items.some((r) => r.id === id)).toBe(true);
    const view = (await call('GET', `/api/families/requests/${id}`)).body as RequestView;
    expect(view.files.map((f) => f.fileName)).toEqual(['эскиз.txt']);
    const res = await getRuntime().router.handle(new Request(`http://demo.local/api/families/requests/${id}/files/${view.files[0].id}`));
    expect(await res.text()).toBe('план этажа');
    const bell = (await call('GET', '/api/notifications')).body as NotificationItem[];
    expect(bell.some((n) => n.kind === 'request.new')).toBe(true);
  });

  it('пустое «что нужно» — 400 текстом сервера', async () => {
    setRole('Designer');
    const r = await call('POST', '/api/families/requests', { title: ' ', text: '', section: '', project: '', kind: 'New', urgency: 'Normal', directionId: null, neededBy: null, blocksIssue: false, revitYear: null, targetCardId: null, fileIds: [] });
    expect(r.body.error).toBe('Напишите, какое семейство нужно');
  });

  it('путь заявки: взять → готово (на приёмку) → автор принимает; сообщения по порядку', async () => {
    const db = getRuntime().db;
    const req = db.families.requests.find((r) => r.state === 'New' && r.authorId === db.demoUsers.Designer)!;
    setRole('Operator');
    await call('POST', `/api/families/requests/${req.id}/take`, {});
    expect(req.state).toBe('InWork');
    const card = db.families.cards.find((c) => c.state === 'Approved')!;
    await call('POST', `/api/families/requests/${req.id}/done`, { cardId: card.id });
    expect(req.state).toBe('Review');
    setRole('Designer');
    expect((await call('POST', `/api/families/requests/${req.id}/accept`)).status).toBe(200);
    expect(req.state).toBe('Done');
    const view = (await call('GET', `/api/families/requests/${req.id}`)).body as RequestView;
    const ats = view.messages.map((m) => m.at);
    expect([...ats].sort()).toEqual(ats);
  });
});
