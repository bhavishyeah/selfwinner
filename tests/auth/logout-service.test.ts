import { describe, it, expect, vi, beforeEach } from 'vitest';

const post = vi.fn((..._args: unknown[]) => new Promise(() => {}));
vi.mock('../../services/api', () => ({ default: { post: (...a: unknown[]) => post(...a), get: vi.fn() } }));

import authService from '../../services/authService';

beforeEach(() => {
  localStorage.clear();
  post.mockClear();
});

describe('authService.logout', () => {
  it('clears storage before the server answers and sends the old token', () => {
    localStorage.setItem('token', 'abc');
    localStorage.setItem('user', '{"id":"u1"}');
    void authService.logout();
    expect(localStorage.getItem('token')).toBeNull();
    expect(localStorage.getItem('user')).toBeNull();
    expect(post).toHaveBeenCalledWith('/auth/logout', undefined, { headers: { Authorization: 'Bearer abc' } });
  });
});

