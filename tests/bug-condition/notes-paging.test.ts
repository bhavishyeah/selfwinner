// getNotes forwards page and limit to GET /notes, so load-more can reach notes beyond the first page.
import { describe, it, expect, vi } from 'vitest';
const { get } = vi.hoisted(() => ({ get: vi.fn(async () => ({ data: { success: true, notes: [] } })) }));
vi.mock('../../services/api', () => ({ default: { get } }));
import { getNotes } from '../../services/notesService';
describe('getNotes paging', () => {
  it('sends page and limit together with the filters', async () => {
    await getNotes({ college: 'NIT' }, 7, 8);
    expect(get).toHaveBeenCalledWith('/notes', { params: { college: 'NIT', page: 7, limit: 8 } });
  });
  it('sends only the filters when no page is given', async () => {
    await getNotes({ search: 'x' });
    expect(get).toHaveBeenLastCalledWith('/notes', { params: { search: 'x' } });
  });
});
