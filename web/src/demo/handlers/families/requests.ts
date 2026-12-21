import type { RequestFile, RequestKind, RequestResolution, RequestState, RequestUrgency } from '../../../pages/families/api';

// Заявки на семейства — данные; обработчики добавляет задача 16.

export interface DemoRequest {
  id: string;
  number: number;
  title: string;
  text: string;
  reason: string | null;
  section: string;
  urgency: RequestUrgency;
  project: string;
  state: RequestState;
  authorId: string;
  assigneeId: string | null;
  cardId: string | null;
  kind: RequestKind;
  directionId: string | null;
  neededBy: string | null;
  promisedBy: string | null;
  blocksIssue: boolean;
  revitYear: number | null;
  targetCardId: string | null;
  resolution: RequestResolution | null;
  reviewSince: string | null;
  createdAt: string;
  updatedAt: string;
  closedAt: string | null;
  members: { userId: string; joinedAt: string }[];
  messages: { id: string; authorId: string | null; text: string; isEvent: boolean; at: string; fileIds: string[] }[];
  files: (RequestFile & { blobKey: string })[];
  seenAt: Record<string, string>;
}
