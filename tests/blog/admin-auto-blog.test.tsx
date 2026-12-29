import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, cleanup, fireEvent, act } from '@testing-library/react';

const svc = vi.hoisted(() => ({
  getAutoBlogStatus: vi.fn(),
  updateAutoBlogSettings: vi.fn(),
  getAutoBlogTopics: vi.fn(),
  addAutoBlogTopic: vi.fn(),
  deleteAutoBlogTopic: vi.fn(),
  getAutoBlogRuns: vi.fn(),
  generateAutoBlogNow: vi.fn()
}));
vi.mock('../../services/autoBlogService', async (importOriginal) => ({ ...(await importOriginal<any>()), ...svc }));

import AdminAutoBlog from '../../pages/admin/AdminAutoBlog';

const status = (over: Record<string, any> = {}, settings: Record<string, any> = {}, today: Record<string, any> = {}) => ({
  settings: { paused: true, dailyLimit: 3, suggestTopics: true, updatedBy: null, updatedAt: null, ...settings },
  today: { day: '2025-03-01', count: 0, limit: 3, running: false, failed: 0, ...today },
  queuedTopics: 0,
  geminiConfigured: true,
  model: 'gemini-2.5-flash',
  schedulerEnabled: true,
  ...over
});
const topic = (over: Record<string, any> = {}) => ({
  id: 't1',
  title: 'Photosynthesis basics',
  kind: 'explainer',
  notes: '',
  source: 'owner',
  status: 'queued',
  attempts: 0,
  postId: null,
  createdAt: '2025-03-01T00:00:00.000Z',
  usedAt: null,
  ...over
});
const run = (over: Record<string, any> = {}) => ({
  id: 'r1',
  runDay: '2025-03-01',
  slotNo: 1,
  trigger: 'manual',
  status: 'succeeded',
  topicId: 't0',
  topicTitle: 'Old topic',
  kind: 'explainer',
  postId: 'p1',
  postTitle: 'Old topic explained',
  postSlug: 'old-topic-explained',
  postStatus: 'draft',
  model: 'gemini-2.5-flash',
  errorCode: null,
  errorMessage: null,
  startedAt: '2025-03-01T05:00:00.000Z',
  finishedAt: '2025-03-01T05:01:00.000Z',
  ...over
});

beforeEach(() => {
  Object.values(svc).forEach((fn) => fn.mockReset());
  svc.getAutoBlogStatus.mockResolvedValue(status());
  svc.getAutoBlogTopics.mockResolvedValue([topic()]);
  svc.getAutoBlogRuns.mockResolvedValue([run()]);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('status and runs', () => {
  it('shows the Gemini badge, paused state, queue and the run with the review label', async () => {
    render(<AdminAutoBlog />);
    expect(await screen.findByText('Gemini configured')).toBeTruthy();
    expect(screen.getByText('Paused')).toBeTruthy();
    expect(screen.getByText('Photosynthesis basics')).toBeTruthy();
    expect(screen.getByText('Old topic explained')).toBeTruthy();
    expect(screen.getByText('AI draft: needs review')).toBeTruthy();
  });

  it('shows Gemini as not configured', async () => {
    svc.getAutoBlogStatus.mockResolvedValue(status({ geminiConfigured: false }));
    render(<AdminAutoBlog />);
    expect(await screen.findByText('Gemini not configured')).toBeTruthy();
    expect((screen.getByText('Generate now') as HTMLButtonElement).disabled).toBe(true);
  });

  it('shows the error message of a failed run', async () => {
    svc.getAutoBlogRuns.mockResolvedValue([
      run({ status: 'failed', postId: null, postTitle: null, postSlug: null, errorCode: 'guard', errorMessage: 'Draft was too short' })
    ]);
    render(<AdminAutoBlog />);
    expect(await screen.findByText('Draft was too short')).toBeTruthy();
    expect(screen.getByText('failed')).toBeTruthy();
    expect(screen.queryByText('AI draft: needs review')).toBeNull();
  });
});

describe('settings', () => {
  it('resumes and pauses', async () => {
    svc.updateAutoBlogSettings.mockResolvedValueOnce(status({}, { paused: false }).settings);
    render(<AdminAutoBlog />);
    fireEvent.click(await screen.findByText('Resume'));
    await waitFor(() => expect(svc.updateAutoBlogSettings).toHaveBeenLastCalledWith({ paused: false }));
    expect(await screen.findByText('Pause')).toBeTruthy();
  });

  it('saves a valid daily limit and rejects an invalid one without calling the API', async () => {
    svc.updateAutoBlogSettings.mockResolvedValue(status({}, { dailyLimit: 5 }).settings);
    render(<AdminAutoBlog />);
    const input = (await screen.findByLabelText('Daily limit')) as HTMLInputElement;
    fireEvent.change(input, { target: { value: '11' } });
    fireEvent.click(screen.getByText('Save limit'));
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(svc.updateAutoBlogSettings).not.toHaveBeenCalled();
    fireEvent.change(input, { target: { value: '5' } });
    fireEvent.click(screen.getByText('Save limit'));
    await waitFor(() => expect(svc.updateAutoBlogSettings).toHaveBeenCalledWith({ dailyLimit: 5 }));
  });

  it('toggles suggest topics', async () => {
    svc.updateAutoBlogSettings.mockResolvedValue(status({}, { suggestTopics: false }).settings);
    render(<AdminAutoBlog />);
    fireEvent.click(await screen.findByLabelText('Suggest topics when the queue is empty'));
    await waitFor(() => expect(svc.updateAutoBlogSettings).toHaveBeenCalledWith({ suggestTopics: false }));
  });
});

describe('topics', () => {
  it('adds a topic', async () => {
    svc.addAutoBlogTopic.mockResolvedValue(topic({ id: 't2', title: 'Study plan for exams', kind: 'study_tip' }));
    render(<AdminAutoBlog />);
    fireEvent.change(await screen.findByLabelText('Topic title'), { target: { value: 'Study plan for exams' } });
    fireEvent.change(screen.getByLabelText('Kind'), { target: { value: 'study_tip' } });
    fireEvent.click(screen.getByText('Add topic'));
    await waitFor(() => expect(svc.addAutoBlogTopic).toHaveBeenCalledWith({ title: 'Study plan for exams', kind: 'study_tip', notes: '' }));
    expect(await screen.findByText('Study plan for exams')).toBeTruthy();
  });

  it('shows the maths hint and requires notes for class 10 maths', async () => {
    render(<AdminAutoBlog />);
    fireEvent.change(await screen.findByLabelText('Kind'), { target: { value: 'class10_maths' } });
    const notes = screen.getByLabelText('Notes') as HTMLInputElement;
    expect(notes.placeholder).toBe('chapter, exercise, question range');
    expect(notes.required).toBe(true);
  });

  it('deletes a topic', async () => {
    svc.deleteAutoBlogTopic.mockResolvedValue(undefined);
    render(<AdminAutoBlog />);
    fireEvent.click(await screen.findByLabelText('Delete topic Photosynthesis basics'));
    await waitFor(() => expect(svc.deleteAutoBlogTopic).toHaveBeenCalledWith('t1'));
    await waitFor(() => expect(screen.queryByText('Photosynthesis basics')).toBeNull());
  });
});

describe('generate now', () => {
  it('starts a run', async () => {
    svc.generateAutoBlogNow.mockResolvedValue({ runId: 'r2', message: 'Generation started' });
    render(<AdminAutoBlog />);
    fireEvent.click(await screen.findByText('Generate now'));
    await waitFor(() => expect(svc.generateAutoBlogNow).toHaveBeenCalledTimes(1));
    expect(await screen.findByText('Generation started')).toBeTruthy();
  });

  it('is disabled when the daily limit is reached', async () => {
    svc.getAutoBlogStatus.mockResolvedValue(status({}, {}, { count: 3, limit: 3 }));
    render(<AdminAutoBlog />);
    const button = (await screen.findByText('Generate now')) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
  });

  it('shows the server message when generation is refused', async () => {
    svc.generateAutoBlogNow.mockRejectedValue({ response: { data: { message: 'A run is already in progress' } } });
    render(<AdminAutoBlog />);
    fireEvent.click(await screen.findByText('Generate now'));
    expect(await screen.findByText('A run is already in progress')).toBeTruthy();
  });

  it('polls the runs every 4 seconds while a run is running', async () => {
    svc.getAutoBlogRuns.mockResolvedValue([run({ status: 'running', postId: null, postTitle: null, postSlug: null })]);
    vi.useFakeTimers({ shouldAdvanceTime: true });
    render(<AdminAutoBlog />);
    await screen.findByText('running');
    const before = svc.getAutoBlogRuns.mock.calls.length;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(4100);
    });
    expect(svc.getAutoBlogRuns.mock.calls.length).toBeGreaterThan(before);
  });
});
describe('news drafts', () => {
  it('saves the checked categories', async () => {
    svc.updateAutoBlogSettings.mockResolvedValue(status({}, { newsKinds: ['ai'], newsDailyMax: 1 }).settings);
    render(<AdminAutoBlog />);
    fireEvent.click(await screen.findByLabelText('AI'));
    await waitFor(() => expect(svc.updateAutoBlogSettings).toHaveBeenLastCalledWith({ newsKinds: ['ai'] }));
    fireEvent.click(await screen.findByLabelText('Tech'));
    await waitFor(() => expect(svc.updateAutoBlogSettings).toHaveBeenLastCalledWith({ newsKinds: ['ai', 'tech'] }));
    expect(screen.getByText(/Off by default\. News drafts use RSS headlines/)).toBeTruthy();
  });
  it('validates the per-day news max before calling the API', async () => {
    svc.updateAutoBlogSettings.mockResolvedValue(status({}, { newsDailyMax: 2 }).settings);
    render(<AdminAutoBlog />);
    const input = (await screen.findByLabelText('News drafts per day (max)')) as HTMLInputElement;
    fireEvent.change(input, { target: { value: '0' } });
    fireEvent.click(screen.getByText('Save news max'));
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(svc.updateAutoBlogSettings).not.toHaveBeenCalled();
    fireEvent.change(input, { target: { value: '2' } });
    fireEvent.click(screen.getByText('Save news max'));
    await waitFor(() => expect(svc.updateAutoBlogSettings).toHaveBeenCalledWith({ newsDailyMax: 2 }));
  });
  it('disables Generate news now until the category is enabled, then sends the category', async () => {
    svc.getAutoBlogStatus.mockResolvedValue(status({}, { newsKinds: ['tech'] }));
    svc.generateAutoBlogNow.mockResolvedValue({ runId: 'r9', message: 'Draft generation started' });
    render(<AdminAutoBlog />);
    const button = (await screen.findByText('Generate news now')) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('News category'), { target: { value: 'tech' } });
    expect(button.disabled).toBe(false);
    fireEvent.click(button);
    await waitFor(() => expect(svc.generateAutoBlogNow).toHaveBeenCalledWith('tech'));
  });
  it('shows source links and the news reminder in the run log', async () => {
    svc.getAutoBlogRuns.mockResolvedValue([
      run({
        kind: 'news_ai',
        sources: [
          { title: 'Acme raises funding', url: 'https://techcrunch.com/a', outlet: 'TechCrunch' },
          { title: 'Unsafe link', url: 'javascript:alert(1)', outlet: 'X' }
        ]
      })
    ]);
    render(<AdminAutoBlog />);
    const link = (await screen.findByText('Acme raises funding')) as HTMLAnchorElement;
    expect(link.getAttribute('href')).toBe('https://techcrunch.com/a');
    expect(link.getAttribute('target')).toBe('_blank');
    expect(link.getAttribute('rel')).toBe('noopener noreferrer');
    expect(screen.getByText('Unsafe link').closest('a')).toBeNull();
    expect(screen.getByText('News draft: check sources, delete the note')).toBeTruthy();
  });
});